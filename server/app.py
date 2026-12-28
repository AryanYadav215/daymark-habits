"""Dependency-free WSGI app serving Daymark and its device sync API."""

from collections import Counter
from contextlib import closing
from http import HTTPStatus
from ipaddress import ip_address
import json
import logging
import os
from pathlib import Path
import re
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from .store import SESSION_SECONDS, Store, connect, encode, initialize
from .workspace import InvalidWorkspace, empty_workspace, is_day, validate, watch_summary

ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = ROOT / "docs"
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webmanifest": "application/manifest+json",
}
SECURITY_HEADERS = [
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
    ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
     "img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'"),
]
API_PATH = "/api/v1/"
MAX_BYTES = 8_500_000
TOKEN = re.compile(r"[a-zA-Z0-9_-]{43}")
EDIT_ID = re.compile(r"[a-f0-9-]{36}")
USERNAME = re.compile(r"[a-z0-9][a-z0-9._-]{2,31}")
LOGGER = logging.getLogger(__name__)


class HttpError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


class RateLimit:
    def __init__(self):
        self.lock = Lock()
        self.start = monotonic()
        self.counters = Counter()

    def check(self, key, limit):
        with self.lock:
            if monotonic() - self.start >= 60:
                self.counters.clear()
                self.start = monotonic()
            if len(self.counters) >= 8192 and key not in self.counters:
                raise HttpError(429, "Try again in a minute.")
            self.counters[key] += 1
            if self.counters[key] > limit:
                raise HttpError(429, "Try again in a minute.")


def settings():
    port = int(os.environ.get("PORT", "4173"))
    return {
        "path": os.environ.get("DAYMARK_DB", str(ROOT / "data" / "daymark.sqlite")),
        "origin": os.environ.get("DAYMARK_ORIGIN", f"http://localhost:{port}").rstrip("/"),
        "behind_proxy": os.environ.get("DAYMARK_PROXY") == "1",
        "registration": os.environ.get("DAYMARK_REGISTRATION") != "closed",
        "wal": os.environ.get("DAYMARK_SQLITE_WAL") != "0",
    }


def json_response(status, data, headers=()):
    return status, [("Content-Type", "application/json; charset=utf-8"), ("Cache-Control", "no-store"), *headers], encode(data)


def invalid_constant(_value):
    raise ValueError("Invalid number")


def payload(environ, limit=16384):
    if environ.get("CONTENT_TYPE", "").split(";", 1)[0].strip().lower() != "application/json":
        raise HttpError(415, "Send JSON.")
    try:
        size = int(environ.get("CONTENT_LENGTH") or 0)
        if not 0 < size <= limit:
            raise HttpError(413 if size > limit else 400, "Invalid request size.")
        data = json.loads(environ["wsgi.input"].read(size).decode("utf-8"), parse_constant=invalid_constant)
        if not isinstance(data, dict):
            raise ValueError("Expected an object")
    except (ValueError, RecursionError) as error:
        raise HttpError(400, "Invalid JSON.") from error
    return data


def tokens(environ, cookie_name):
    auth = environ.get("HTTP_AUTHORIZATION", "")
    if auth.startswith("Bearer ") and TOKEN.fullmatch(auth[7:]):
        return auth[7:], "watch"
    for cookie in environ.get("HTTP_COOKIE", "").split(";"):
        name, _, value = cookie.strip().partition("=")
        if name == cookie_name and TOKEN.fullmatch(value):
            return value, "browser"
    return "", "browser"


def edits(value):
    if not isinstance(value, list) or len(value) > 100:
        raise HttpError(400, "Invalid edit batch.")
    for edit in value:
        if (not isinstance(edit, dict) or not isinstance(edit.get("id"), str)
                or not EDIT_ID.fullmatch(edit["id"]) or not isinstance(edit.get("command"), dict)):
            raise HttpError(400, "Invalid edit batch.")
    return value


def static_file(route, method):
    if method not in ("GET", "HEAD"):
        raise HttpError(405, "Method unavailable.")
    asset = (WEB_ROOT / (route.lstrip("/") or "index.html")).resolve()
    if not asset.is_relative_to(WEB_ROOT) or asset.suffix not in MIME or not asset.is_file():
        raise HttpError(404, "Page not found.")
    return 200, [("Content-Type", MIME[asset.suffix]), ("Cache-Control", "no-cache")], asset.read_bytes()


def checked_origin(origin):
    parsed = urlsplit(origin)
    if (not parsed.hostname or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment
            or parsed.scheme not in ("http", "https")):
        raise ValueError("DAYMARK_ORIGIN must be a complete origin.")
    if parsed.scheme == "http":
        try:
            is_loopback = ip_address(parsed.hostname).is_loopback
        except ValueError:
            is_loopback = parsed.hostname == "localhost"
        if not is_loopback:
            raise ValueError("DAYMARK_ORIGIN must use HTTPS outside loopback.")
    return origin


def create_app(path, origin, behind_proxy=False, registration=True, wal=True):
    origin = checked_origin(origin)
    secure = origin.startswith("https:")
    cookie_name = "__Host-daymark" if secure else "daymark"
    initialize(path, wal=wal)
    rate = RateLimit()

    def cookie(value, age):
        attributes = f"{cookie_name}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}"
        return ("Set-Cookie", attributes + ("; Secure" if secure else ""))

    def login_or_register(environ, endpoint, db, token, kind, account, ip):
        rate.check("auth:" + ip, 12)
        rate.check("auth:global", 30)
        creating = endpoint == "register"
        if creating and not registration:
            raise HttpError(403, "Account registration is closed.")
        body = payload(environ, MAX_BYTES if creating else 4096)
        name, password = body.get("username"), body.get("password")
        username = name.strip().lower() if isinstance(name, str) else ""
        if not USERNAME.fullmatch(username) or not isinstance(password, str) or not 12 <= len(password) <= 128:
            raise HttpError(400, "Enter a valid username and a password of 12–128 characters.")
        try:
            password.encode("utf-8")
        except UnicodeEncodeError as error:
            raise HttpError(400, "Invalid password text.") from error
        if creating:
            try:
                seed = validate(body["workspace"]) if "workspace" in body else empty_workspace()
                signed_in = db.register(username, password, seed)
            except InvalidWorkspace as error:
                raise HttpError(400, "Invalid starting workspace.") from error
        else:
            signed_in = db.verify(username, password)
        if not signed_in:
            raise HttpError(409 if creating else 401, "That username is unavailable." if creating else "Username or password is incorrect.")
        if kind == "browser" and account:
            db.logout(token)
        next_token = db.issue(signed_in["id"], "browser")
        return json_response(200, {"account": signed_in}, [cookie(next_token, SESSION_SECONDS)])

    def watch(environ, method, account, db):
        rate.check("watch:" + account["id"], 180)
        query = parse_qs(environ.get("QUERY_STRING", ""))
        data = payload(environ) if method == "POST" else {"day": query.get("day", [None])[0], "batch": []}
        day = data.get("day")
        if not is_day(day):
            raise HttpError(400, "Invalid date.")
        batch = edits(data.get("batch"))
        for edit in batch:
            command = edit["command"]
            water = (command.get("type") == "metric-edit" and command.get("id") == "water"
                     and command.get("amount") == 1 and command.get("relative") is True)
            if command.get("day") != day or not (water or command.get("type") == "habit-check"):
                raise HttpError(400, "Invalid watch action.")
        try:
            result = db.sync(account["id"], batch)
        except InvalidWorkspace as error:
            raise HttpError(400, "Unable to apply check-in.") from error
        return json_response(200, watch_summary(result["snapshot"], day))

    def handle_api(environ, method, endpoint, db):
        request_origin = environ.get("HTTP_ORIGIN")
        if (request_origin and request_origin != origin) or environ.get("HTTP_SEC_FETCH_SITE") == "cross-site":
            raise HttpError(403, "Open Daymark directly to use sync.")
        token, kind = tokens(environ, cookie_name)
        account = db.session(token, kind) if token else None
        ip = environ.get("REMOTE_ADDR", "")
        if behind_proxy and environ.get("HTTP_X_FORWARDED_FOR"):
            ip = environ["HTTP_X_FORWARDED_FOR"].rsplit(",", 1)[-1].strip()

        if method == "GET" and endpoint == "status":
            profile = {"id": account["id"], "username": account["username"]} if account and kind == "browser" else None
            return json_response(200, {"version": 1, "registration": registration, "account": profile})
        if method == "POST" and endpoint in ("login", "register"):
            return login_or_register(environ, endpoint, db, token, kind, account, ip)
        if method == "POST" and endpoint == "claim":
            rate.check("pair:" + ip, 12)
            rate.check("pair:global", 100)
            code = payload(environ).get("code")
            normalized = code.strip().replace("-", "").upper() if isinstance(code, str) else ""
            found = db.claim(normalized) if re.fullmatch(r"[A-F0-9]{10}", normalized) else None
            if not found:
                raise HttpError(401, "Pairing code is invalid or expired.")
            return json_response(200, found)

        if not account:
            raise HttpError(401, "Sign in to sync.")
        if endpoint == "watch" and method in ("GET", "POST"):
            return watch(environ, method, account, db)
        if kind != "browser":
            raise HttpError(403, "Open Daymark on a phone or computer for this setting.")
        if method != "POST" or endpoint not in ("logout", "pair", "unpair", "sync"):
            raise HttpError(404, "Endpoint not found.")

        body = payload(environ, MAX_BYTES if endpoint == "sync" else 16384)
        key = account["id"]
        if body.get("account") != key:
            raise HttpError(409, "The signed-in account has changed.")
        if endpoint == "logout":
            db.logout(token)
            return json_response(200, {}, [cookie("", 0)])
        if endpoint == "pair":
            rate.check("issue-code:" + key, 10)
            return json_response(200, {"code": db.pair(key)})
        if endpoint == "unpair":
            db.unpair(key)
            return json_response(200, {})

        rate.check("sync:" + key, 180)
        try:
            return json_response(200, db.sync(key, edits(body.get("batch"))))
        except InvalidWorkspace as error:
            raise HttpError(400, "Unable to apply workspace changes.") from error

    def application(environ, start_response):
        method, route = environ["REQUEST_METHOD"], environ.get("PATH_INFO", "/")
        try:
            if route.startswith(API_PATH):
                with closing(connect(path)) as connection:
                    status, headers, body = handle_api(environ, method, route[len(API_PATH):], Store(connection))
            elif route.startswith("/api/"):
                raise HttpError(404, "Endpoint not found.")
            else:
                status, headers, body = static_file(route, method)
        except HttpError as error:
            status, headers, body = json_response(error.status, {"error": str(error)})
        except Exception:
            LOGGER.exception("Daymark request failed")
            status, headers, body = json_response(500, {"error": "Daymark could not finish the request."})
        start_response(f"{status} {HTTPStatus(status).phrase}",
                       [*SECURITY_HEADERS, *headers, ("Content-Length", str(len(body)))])
        return [] if method == "HEAD" else [body]

    return application
