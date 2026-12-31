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
from secrets import randbelow, token_urlsafe
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from .email_auth import EmailDelivery, email_address
from .google_login import GoogleLogin
from .store import SESSION_SECONDS, Store, connect, digest, encode, initialize
from .workspace import DEVICE_PATTERN, InvalidWorkspace, empty_workspace, is_day, validate, watch_summary

ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = ROOT / "docs"
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".webmanifest": "application/manifest+json",
    ".json": "application/json",
    ".zip": "application/zip",
    ".apk": "application/vnd.android.package-archive",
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
EMAIL_CODE = re.compile(r"[0-9]{8}")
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
    origin = os.environ.get("DAYMARK_ORIGIN", f"http://localhost:{port}").rstrip("/")
    client_id = os.environ.get("DAYMARK_GOOGLE_CLIENT_ID")
    secret = os.environ.get("DAYMARK_GOOGLE_CLIENT_SECRET")
    smtp_user = os.environ.get("DAYMARK_SMTP_USER")
    smtp_password = os.environ.get("DAYMARK_SMTP_PASSWORD")
    return {
        "path": os.environ.get("DAYMARK_DB", str(ROOT / "data" / "daymark.sqlite")),
        "origin": origin,
        "behind_proxy": os.environ.get("DAYMARK_PROXY") == "1",
        "registration": os.environ.get("DAYMARK_REGISTRATION") != "closed",
        "password_signup": os.environ.get("DAYMARK_EMAIL_SIGNUP") == "password",
        "wal": os.environ.get("DAYMARK_SQLITE_WAL") != "0",
        "google": GoogleLogin(origin, client_id, secret) if client_id and secret else None,
        "email_delivery": EmailDelivery(os.environ.get("DAYMARK_SMTP_HOST", "smtp.gmail.com"),
                                       int(os.environ.get("DAYMARK_SMTP_PORT", "465")), smtp_user, smtp_password)
        if smtp_user and smtp_password else None,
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
    return read_cookie(environ, cookie_name), "browser"


def read_cookie(environ, cookie_name):
    for cookie in environ.get("HTTP_COOKIE", "").split(";"):
        name, _, value = cookie.strip().partition("=")
        if name == cookie_name and TOKEN.fullmatch(value):
            return value
    return ""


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
    if route == "/downloads/daymark-android-1.1.1.apk":
        return 302, [("Location", "/android.html"), ("Cache-Control", "no-cache")], b""
    asset = (WEB_ROOT / (route.lstrip("/") or "index.html")).resolve()
    if not asset.is_relative_to(WEB_ROOT) or asset.suffix not in MIME or not asset.is_file():
        raise HttpError(404, "Page not found.")
    headers = [("Content-Type", MIME[asset.suffix]), ("Cache-Control", "no-cache")]
    if asset.suffix in (".zip", ".apk"):
        headers.append(("Content-Disposition", "attachment"))
    return 200, headers, asset.read_bytes()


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


def password_text(password, message="Enter a password of 12–128 characters."):
    if not isinstance(password, str) or not 12 <= len(password) <= 128:
        raise HttpError(400, message)
    try:
        password.encode("utf-8")
    except UnicodeEncodeError as error:
        raise HttpError(400, "Invalid password text.") from error
    return password


def email_proof(body):
    challenge, code = body.get("challenge"), body.get("code")
    if not isinstance(challenge, str) or not TOKEN.fullmatch(challenge) or not isinstance(code, str) or not EMAIL_CODE.fullmatch(code):
        raise HttpError(400, "Enter the eight-digit code from your email.")
    return challenge, code


def verify_email_result(result):
    if result == "invalid-code":
        raise HttpError(400, "That code is incorrect or expired. Try again or request a new code.")
    if result == "email-in-use":
        raise HttpError(409, "This email is already attached to a Daymark account.")


def create_app(path, origin, behind_proxy=False, registration=True, wal=True, google=None, email_delivery=None,
               password_signup=False):
    origin = checked_origin(origin)
    secure = origin.startswith("https:")
    security_headers = SECURITY_HEADERS + ([("Strict-Transport-Security", "max-age=31536000")] if secure else [])
    cookie_name = "__Host-daymark" if secure else "daymark"
    google_cookie_name = "__Host-daymark-google"
    initialize(path, wal=wal)
    rate = RateLimit()

    def cookie(value, age):
        attributes = f"{cookie_name}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}"
        return ("Set-Cookie", attributes + ("; Secure" if secure else ""))

    def google_cookie(value, age):
        return ("Set-Cookie", f"{google_cookie_name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={age}; Secure")

    def google_start(environ, db, token, kind, account, ip):
        if not google:
            raise HttpError(404, "Google sign-in is unavailable.")
        rate.check("google:" + ip, 12)
        rate.check("google:global", 30)
        data = payload(environ)
        purpose = data.get("purpose")
        if purpose not in ("sign-in", "link", "delete") or kind != "browser":
            raise HttpError(400, "Invalid Google sign-in request.")
        if purpose == "sign-in" and account:
            raise HttpError(409, "Sign out to switch accounts, or link Google to this account.")
        if purpose != "sign-in" and (not account or account["id"] != data.get("account")):
            raise HttpError(401, "Sign in again first.")
        if purpose == "link":
            password = password_text(data.get("password"), "Enter your Daymark password to link Google.")
            if not db.verify_account(account["id"], password):
                raise HttpError(401, "That password didn’t match.")
        if purpose == "delete" and not db.google_options(account["id"])["googleLinked"]:
            raise HttpError(400, "Google is not linked to this account.")

        state, binding, verifier, nonce = (token_urlsafe(32) for _ in range(4))
        db.start_google(state, binding, verifier, nonce, purpose, account["id"] if account else None, token if account else None)
        location = google.authorization_url(state, nonce, verifier)
        return json_response(200, {"url": location}, [google_cookie(binding, 300)])

    def google_callback(environ, db):
        if not google:
            raise HttpError(404, "Google sign-in is unavailable.")
        query = parse_qs(environ.get("QUERY_STRING", ""))
        state = query.get("state", [""])[0]
        binding = read_cookie(environ, google_cookie_name)
        flow = db.take_google(state, binding) if TOKEN.fullmatch(state) and binding else None

        def finish(result, session_cookie=None):
            headers = [("Location", "/?account_action=" + result + "#settings"), ("Cache-Control", "no-store"),
                       ("Content-Type", "text/plain; charset=utf-8")]
            if flow:
                headers.append(google_cookie("", 0))
            if session_cookie:
                headers.append(session_cookie)
            return 303, headers, b""

        if not flow:
            return finish("google-expired")
        if "error" in query:
            return finish("google-cancelled")
        code = query.get("code", [""])[0]
        if not 0 < len(code) <= 2048:
            return finish("google-expired")
        try:
            subject, email = google.identity(code, flow["nonce"], flow["verifier"])
        except Exception:
            LOGGER.warning("Google rejected a Daymark sign-in")
            return finish("google-failed")

        if flow["purpose"] == "sign-in":
            signed_in, result = db.sign_in_google(subject, email, registration)
            if not signed_in:
                return finish(result)
            next_token = db.issue(signed_in["id"], "browser")
            return finish("google-signed-in", cookie(next_token, SESSION_SECONDS))

        previous = db.session_from_hash(flow["session_hash"], "browser")
        account = flow["account_id"]
        if not previous or previous["id"] != account:
            return finish("google-expired")
        if flow["purpose"] == "delete":
            identity = db.google_account(subject)
            if not identity or identity["id"] != account:
                return finish("google-mismatch")
            db.delete_account(account)
            return finish("account-deleted", cookie("", 0))
        if not db.link_google(account, subject, email):
            return finish("google-in-use")
        return finish("google-linked")

    def start_email(environ, db, kind, account, ip):
        if not email_delivery:
            raise HttpError(503, "Email verification is not configured on this server.")
        if kind != "browser":
            raise HttpError(403, "Open Daymark on a phone or computer for this setting.")
        body = payload(environ)
        purpose = body.get("purpose")
        if purpose == "register":
            if not registration or account or password_signup:
                raise HttpError(403, "New account registration is unavailable.")
        elif purpose == "link":
            if not account or account["id"] != body.get("account"):
                raise HttpError(401, "Sign in again first.")
            if db.email_profile(account["id"])["emailVerified"] or not db.google_options(account["id"])["passwordEnabled"]:
                raise HttpError(409, "This account cannot add an email address here.")
        else:
            raise HttpError(400, "Invalid email verification request.")
        recipient = email_address(body.get("email"))
        if not recipient:
            raise HttpError(400, "Enter a valid email address.")
        rate.check("email-ip:" + ip, 8)
        rate.check("email-address:" + digest(recipient.lower()), 2)
        rate.check("email:global", 20)
        challenge, code = token_urlsafe(32), f"{randbelow(100_000_000):08}"
        db.start_email(challenge, code, recipient.lower(), purpose, account["id"] if account else None)
        try:
            email_delivery(recipient, code)
        except (OSError, ValueError):
            db.cancel_email(challenge)
            LOGGER.warning("Daymark could not deliver a confirmation email")
            raise HttpError(503, "Daymark couldn’t send the code. Try again later.") from None
        return json_response(200, {"challenge": challenge})

    def login_or_register(environ, endpoint, db, token, kind, account, ip):
        rate.check("auth:" + ip, 12)
        rate.check("auth:global", 30)
        creating = endpoint == "register"
        if creating and not registration:
            raise HttpError(403, "Account registration is closed.")
        if creating and (not (email_delivery or password_signup) or kind != "browser" or account):
            raise HttpError(403, "Email registration is unavailable.")
        if creating and password_signup:
            rate.check("password-signup:" + ip, 5)
        body = payload(environ, MAX_BYTES if creating else 4096)
        password = password_text(body.get("password"))
        if creating:
            name = body.get("username")
            username = name.strip() if isinstance(name, str) else ""
            if not USERNAME.fullmatch(username.lower()) or not username.isascii():
                raise HttpError(400, "Choose a username of 3–32 letters, numbers, dots, underscores or hyphens.")
            email = None
            proof = None
            if password_signup:
                email = email_address(body.get("email"))
                if not email:
                    raise HttpError(400, "Enter a valid email address.")
                email = email.lower()
            else:
                proof = email_proof(body)
            try:
                seed = validate(body["workspace"]) if "workspace" in body else empty_workspace()
                signed_in, result = db.register(username, password, seed, email=email, proof=proof)
            except InvalidWorkspace as error:
                raise HttpError(400, "Invalid starting workspace.") from error
            verify_email_result(result)
        else:
            raw = body.get("identifier", body.get("username"))
            identifier = raw.strip().lower() if isinstance(raw, str) else ""
            email = email_address(raw)
            if email:
                signed_in = db.verify(email.lower(), password, by_email=True)
            elif USERNAME.fullmatch(identifier):
                signed_in = db.verify(identifier, password)
            else:
                raise HttpError(400, "Enter your email or existing username.")
        if not signed_in:
            raise HttpError(401, "The sign-in details or password are incorrect.")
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
        if method == "GET" and endpoint == "google/callback":
            return google_callback(environ, db)
        request_origin = environ.get("HTTP_ORIGIN")
        ip = environ.get("REMOTE_ADDR", "")
        if behind_proxy and environ.get("HTTP_X_FORWARDED_FOR"):
            ip = environ["HTTP_X_FORWARDED_FOR"].rsplit(",", 1)[-1].strip()
        if method == "POST" and endpoint in ("activity/claim", "activity/upload"):
            if request_origin and request_origin != origin and not re.fullmatch(r"chrome-extension://[a-p]{32}", request_origin):
                raise HttpError(403, "Open Daymark or its companion app.")
            if endpoint == "activity/claim":
                rate.check("activity-claim:" + ip, 15)
                rate.check("activity-claim:global", 120)
                data = payload(environ)
                code, source, device, owner = (data.get(k) for k in ("code", "source", "device", "previousAccount"))
                normalized = code.strip().replace("-", "").upper() if isinstance(code, str) else ""
                if (not re.fullmatch(r"[A-F0-9]{10}", normalized) or source not in ("browser", "android")
                        or not isinstance(device, str) or not DEVICE_PATTERN.fullmatch(device)
                        or (owner is not None and (not isinstance(owner, str) or not DEVICE_PATTERN.fullmatch(owner)))):
                    raise HttpError(400, "Check the pairing code and try again.")
                found = db.claim_activity(normalized, source, device, owner)
                if not found:
                    raise HttpError(401, "Activity pairing code is invalid or expired.")
                return json_response(200, found)
            authorization = environ.get("HTTP_AUTHORIZATION", "")
            token = authorization[7:] if authorization.startswith("Bearer ") else ""
            if not TOKEN.fullmatch(token):
                raise HttpError(401, "Pair the activity tracker again.")
            rate.check("activity-upload:" + digest(token), 12)
            try:
                accepted = db.upload_activity(token, payload(environ, 200_000).get("rows"))
            except InvalidWorkspace as error:
                raise HttpError(400, "Invalid activity totals.") from error
            if not accepted:
                raise HttpError(401, "Pair the activity tracker again.")
            return json_response(200, {"saved": True})
        if (request_origin and request_origin != origin) or environ.get("HTTP_SEC_FETCH_SITE") == "cross-site":
            raise HttpError(403, "Open Daymark directly to use sync.")
        token, kind = tokens(environ, cookie_name)
        account = db.session(token, kind) if token else None

        if method == "GET" and endpoint == "status":
            profile = ({"id": account["id"], "username": account["username"], **db.email_profile(account["id"]),
                        **db.google_options(account["id"])}
                       if account and kind == "browser" else None)
            return json_response(200, {"version": 1, "registration": registration and bool(google or email_delivery or password_signup),
                                       "account": profile, "google": bool(google), "email": bool(email_delivery),
                                       "passwordSignup": registration and password_signup, "activitySync": True})
        if method == "POST" and endpoint == "email/start":
            return start_email(environ, db, kind, account, ip)
        if method == "POST" and endpoint == "google/start":
            return google_start(environ, db, token, kind, account, ip)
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
        if method != "POST" or endpoint not in ("logout", "pair", "unpair", "sync", "account/delete", "account/email",
                                                "activity/pair", "activity/devices", "activity/revoke"):
            raise HttpError(404, "Endpoint not found.")

        body = payload(environ, MAX_BYTES if endpoint == "sync" else 16384)
        key = account["id"]
        if body.get("account") != key:
            raise HttpError(409, "The signed-in account has changed.")
        if endpoint == "activity/pair":
            rate.check("activity-pair:" + key, 10)
            source = body.get("source")
            if source not in ("browser", "android"):
                raise HttpError(400, "Choose a browser or Android tracker.")
            return json_response(200, {"code": db.pair_activity(key, source)})
        if endpoint == "activity/devices":
            return json_response(200, {"devices": db.activity_devices(key)})
        if endpoint == "activity/revoke":
            device = body.get("device")
            if not isinstance(device, str) or not DEVICE_PATTERN.fullmatch(device):
                raise HttpError(400, "Invalid tracker.")
            db.revoke_activity(key, device)
            return json_response(200, {"revoked": True})
        if endpoint == "logout":
            db.logout(token)
            return json_response(200, {}, [cookie("", 0)])
        if endpoint == "pair":
            rate.check("issue-code:" + key, 10)
            return json_response(200, {"code": db.pair(key)})
        if endpoint == "unpair":
            db.unpair(key)
            return json_response(200, {})
        if endpoint == "account/delete":
            rate.check("delete:" + key, 6)
            password = password_text(body.get("password"), "Enter your Daymark password to confirm deletion.")
            if not db.verify_account(key, password):
                raise HttpError(401, "That password didn’t match.")
            db.delete_account(key)
            return json_response(200, {}, [cookie("", 0)])
        if endpoint == "account/email":
            rate.check("attach-email:" + key, 8)
            password = password_text(body.get("password"), "Enter your Daymark password to confirm the email address.")
            challenge, code = email_proof(body)
            if not db.verify_account(key, password):
                raise HttpError(401, "That password didn’t match.")
            verify_email_result(db.attach_email(key, challenge, code))
            return json_response(200, {})

        rate.check("sync:" + key, 180)
        try:
            return json_response(200, db.sync(key, edits(body.get("batch")), body.get("knownRevision")))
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
                       [*security_headers, *headers, ("Content-Length", str(len(body)))])
        return [] if method == "HEAD" else [body]

    return application
