from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
from secrets import token_bytes
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import urlencode
from uuid import uuid4
from wsgiref.util import setup_testing_defaults

from server.app import create_app
from server.email_auth import email_address
from server.google_login import verified_google_email
from server.store import password_hash

DAY = "2027-01-08"
ORIGIN = "https://daymark.example"
PASSWORD = "local preview test account"
WORKSPACE = {
    "schema": 1, "demo": False, "goals": [],
    "habits": [{"id": "demo-habit", "name": "Read", "kind": "reading", "goalId": "",
                "schedule": [{"from": DAY, "days": list(range(7))}], "logs": []}],
    "journal": {DAY: {"water": 3, "sleep": 7.5, "reading": 2, "tasks": []}},
}


def edit(command_type, **values):
    return {"id": str(uuid4()), "command": {"type": command_type, **values}}


def drink():
    return edit("metric-edit", id="water", day=DAY, relative=True, amount=1)


class FakeGoogle:
    def authorization_url(self, state, nonce, verifier):
        self.state = state
        self.nonce = nonce
        self.verifier = verifier
        return "https://accounts.google.com/?state=" + state

    def identity(self, code, nonce, verifier):
        assert nonce == self.nonce and verifier == self.verifier
        return "subject-" + code, f"{code}@gmail.com"


class SyncTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "daymark.sqlite"
        self.email_codes = {}
        self.app = create_app(self.path, ORIGIN, email_delivery=self.deliver)

    def deliver(self, address, code):
        self.email_codes[address] = code

    def request(self, path, body=None, *, cookie=None, token=None, origin=ORIGIN):
        environ = {}
        setup_testing_defaults(environ)
        route, _, query = path.partition("?")
        environ.update(PATH_INFO=route, QUERY_STRING=query, HTTP_ORIGIN=origin)
        if body is not None:
            content = json.dumps(body).encode()
            environ.update(REQUEST_METHOD="POST", CONTENT_TYPE="application/json",
                           CONTENT_LENGTH=str(len(content)), **{"wsgi.input": BytesIO(content)})
        if cookie:
            environ["HTTP_COOKIE"] = cookie
        if token:
            environ["HTTP_AUTHORIZATION"] = "Bearer " + token
        response = {}

        def start(status, headers):
            response["status"] = int(status.split()[0])
            response["headers"] = dict(headers)

        data = b"".join(self.app(environ, start))
        if response["headers"]["Content-Type"].startswith("application/json"):
            data = json.loads(data)
        return response["status"], response["headers"], data

    def api(self, path, *args, **kwargs):
        return self.request("/api/v1/" + path, *args, **kwargs)

    def email_proof(self, address, account=None, session=None):
        status, _, data = self.api("email/start", {"purpose": "link" if account else "register",
                                                 "account": account, "email": address}, cookie=session)
        self.assertEqual(status, 200)
        self.assertNotIn("code", data)
        return {"challenge": data["challenge"], "code": self.email_codes[email_address(address)], "password": PASSWORD}

    def register(self, username, workspace=None, email=None):
        proof = self.email_proof(email or f"{username}@example.test")
        status, headers, data = self.api("register", {"username": username, **proof,
                                                     **({"workspace": workspace} if workspace else {})})
        self.assertEqual(status, 200)
        self.assertRegex(headers["Set-Cookie"], r"^__Host-daymark=.+HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$")
        return data["account"]["id"], headers["Set-Cookie"].split(";")[0]

    def test_site_activity_merges_repeated_exports_and_can_be_removed(self):
        account, cookie = self.register("activity", WORKSPACE)
        row = {"device": str(uuid4()), "day": DAY, "site": "youtube.com", "seconds": 120, "lessons": 0}

        def sync(*edits):
            return self.api("sync", {"account": account, "batch": list(edits)}, cookie=cookie)

        self.assertEqual(sync(edit("site-usage-import", id="activity", rows=[row]))[0], 200)
        updated = {**row, "seconds": 180}
        status, _, snapshot = sync(edit("site-usage-import", id="activity", rows=[updated]),
                                   edit("site-usage-import", id="activity", rows=[row]))
        self.assertEqual(status, 200)
        self.assertEqual(snapshot["snapshot"]["siteUsage"], [updated])
        self.assertEqual(sync(edit("site-usage-import", id="activity", rows=[{**row, "site": "youtube.com/watch"}]))[0], 400)
        status, _, snapshot = sync(edit("site-usage-remove", id="activity", site="youtube.com"))
        self.assertEqual(status, 200)
        self.assertEqual(snapshot["snapshot"]["siteUsage"], [])

    def test_automatic_activity_uploads_share_totals_without_workspace_access(self):
        account, desktop = self.register("trackers")
        _, phone_headers, _ = self.api("login", {"identifier": "trackers@example.test", "password": PASSWORD})
        phone = phone_headers["Set-Cookie"].split(";")[0]
        device = str(uuid4())
        extension = "chrome-extension://" + "a" * 32

        def pair(source, tracker, client_origin=ORIGIN):
            status, _, pending = self.api("activity/pair", {"account": account, "source": source}, cookie=desktop)
            self.assertEqual(status, 200)
            body = {"code": pending["code"], "source": source, "device": tracker}
            self.assertEqual(self.api("activity/claim", body, origin="https://unrelated.example")[0], 403)
            self.assertEqual(self.api("claim", {"code": pending["code"]})[0], 401)
            status, _, result = self.api("activity/claim", body, origin=client_origin)
            self.assertEqual(status, 200)
            self.assertEqual(self.api("activity/claim", body, origin=client_origin)[0], 401)
            return result["token"]

        browser = pair("browser", device, extension)
        android = pair("android", str(uuid4()), None)
        rows = {"rows": [{"day": DAY, "site": "youtube.com", "seconds": 180}]}
        self.assertEqual(self.api("activity/upload", rows, token=browser, origin=extension)[0], 200)
        self.assertEqual(self.api("activity/upload", rows, token=browser, origin=extension)[0], 200)
        self.assertEqual(self.api("activity/upload", rows, token=android, origin=None)[0], 200)
        self.assertEqual(self.api("activity/upload", rows, origin=extension, cookie=desktop)[0], 401)
        self.assertEqual(self.api("sync", {"account": account, "batch": []}, token=browser)[0], 401)
        self.assertEqual(self.api("watch", {"day": DAY, "batch": []}, token=android)[0], 401)
        status, _, reply = self.api("sync", {"account": account, "batch": []}, cookie=phone)
        self.assertEqual(status, 200)
        self.assertEqual(reply["revision"], 2)
        self.assertEqual({row["source"]: row["seconds"] for row in reply["snapshot"]["siteUsage"]},
                         {"browser": 180, "android": 180})
        self.assertEqual(self.api("activity/revoke", {"account": account, "device": device}, cookie=desktop)[0], 200)
        self.assertEqual(self.api("activity/upload", rows, token=browser, origin=extension)[0], 401)
        self.assertEqual(self.api("activity/upload", rows, token=android, origin=None)[0], 200)

    def test_field_journal_syncs_and_rejects_partial_captures(self):
        account, desktop = self.register("journal")
        _, headers, _ = self.api("login", {"identifier": "journal@example.test", "password": PASSWORD})
        phone = headers["Set-Cookie"].split(";")[0]

        def sync(edits, session):
            return self.api("sync", {"account": account, "batch": edits}, cookie=session)

        rows = [{"id": "drink", "kind": "water", "text": "2 glasses", "amount": 2},
                {"id": "set", "kind": "workout", "text": "Bench press", "unit": "kg",
                 "sets": [{"reps": 8, "load": 20, "done": False}]}]
        first = edit("day-capture", id="capture", day=DAY, items=rows)
        status, _, _ = sync([first], desktop)
        self.assertEqual(status, 200)
        done = {"reps": 7, "load": 22, "done": True}
        self.assertEqual(sync([edit("workout-set", id="set", day=DAY, index=0, set=done)], phone)[0], 200)
        bad = edit("day-capture", id="bad", day=DAY, items=[rows[0], {"kind": "invalid"}])
        self.assertEqual(sync([bad], phone)[0], 400)
        status, _, result = sync([first], desktop)
        self.assertEqual(status, 200)
        entry = result["snapshot"]["journal"][DAY]
        self.assertEqual(entry["water"], 2)
        self.assertEqual(entry["records"][0]["sets"], [done])

    def test_paired_watch_and_two_browsers_share_one_workspace(self):
        account, desktop = self.register("planner", WORKSPACE)
        _, headers, profile = self.api("login", {"identifier": "planner@example.test", "password": PASSWORD})
        phone = headers["Set-Cookie"].split(";")[0]
        self.assertEqual(profile["account"]["id"], account)

        def sync(batch, device):
            return self.api("sync", {"account": account, "batch": batch}, cookie=device)

        first, second = drink(), drink()
        with ThreadPoolExecutor(2) as devices:
            a = devices.submit(sync, [first], desktop)
            b = devices.submit(sync, [second], phone)
            self.assertEqual(a.result()[0], 200)
            self.assertEqual(b.result()[0], 200)

        self.app = create_app(self.path, ORIGIN)
        _, _, retry = sync([first], desktop)
        self.assertEqual(retry["snapshot"]["journal"][DAY]["water"], 5)
        self.assertEqual(retry["revision"], 2)
        poll = {"account": account, "batch": [], "knownRevision": 2}
        self.assertEqual(self.api("sync", poll, cookie=phone)[2], {"unchanged": True, "revision": 2})

        _, _, pending = self.api("pair", {"account": account}, cookie=desktop)
        _, _, paired = self.api("claim", pending)
        self.assertEqual(paired["account"], account)
        self.assertEqual(self.api("claim", pending)[0], 401)
        token = paired["token"]
        check = edit("habit-check", id="demo-habit", day=DAY, done=True)
        status, _, result = self.api("watch", {"day": DAY, "batch": [check]}, token=token)
        self.assertEqual(status, 200)
        self.assertTrue(result["habits"][0]["done"])
        self.assertEqual(sync([], phone)[2]["snapshot"]["habits"][0]["logs"], [DAY])
        self.assertEqual(self.api("sync", poll, cookie=phone)[2]["snapshot"]["habits"][0]["logs"], [DAY])
        self.assertEqual(self.api("sync", {"account": account, "batch": []}, token=token)[0], 403)
        self.assertEqual(self.api("unpair", {"account": account}, cookie=desktop)[0], 200)
        self.assertEqual(self.api("watch?day=" + DAY, token=token)[0], 401)
        self.assertEqual(self.api("logout", {"account": account}, cookie=phone)[0], 200)
        self.assertEqual(sync([], phone)[0], 401)

    def test_account_boundaries_and_atomic_invalid_batch(self):
        account, desktop = self.register("first", WORKSPACE)
        other_id, stranger = self.register("stranger")
        target = {"account": account, "batch": []}
        self.assertEqual(self.api("sync", target, cookie=stranger)[0], 409)
        self.assertEqual(self.api("sync", target, cookie=desktop, origin="https://another.example")[0], 403)
        self.assertEqual(self.api("sync", {"account": other_id, "batch": []}, cookie=stranger)[2]["snapshot"]["habits"], [])

        first = drink()
        malformed = edit("metric-edit", id="sleep", day=DAY, amount=25)
        self.assertEqual(self.api("sync", {**target, "batch": [first, malformed]}, cookie=desktop)[0], 400)
        self.assertEqual(self.api("sync", target, cookie=desktop)[2]["revision"], 0)
        status, _, result = self.api("sync", {**target, "batch": [first]}, cookie=desktop)
        self.assertEqual(status, 200)
        self.assertEqual(result["snapshot"]["journal"][DAY]["water"], 4)

    def test_static_app_uses_correct_mime_and_does_not_expose_database(self):
        _, headers, page = self.request("/")
        self.assertIn(b"Daymark", page)
        self.assertEqual(headers["Strict-Transport-Security"], "max-age=31536000")
        self.assertTrue(self.api("status")[2]["registration"])
        self.app = create_app(self.path, ORIGIN)
        self.assertFalse(self.api("status")[2]["registration"])
        self.assertEqual(self.request("/assets/app.mjs")[1]["Content-Type"], "text/javascript; charset=utf-8")
        self.assertEqual(self.request("/data/daymark.sqlite")[0], 404)
        self.assertEqual(self.request("/../data/daymark.sqlite")[0], 404)
        self.assertEqual(self.request("/api/status")[0], 404)

    def test_rollback_journal_host_preserves_account_and_edits(self):
        account, session = self.register("existing", WORKSPACE)
        body = {"account": account, "batch": [drink()]}
        self.assertEqual(self.api("sync", body, cookie=session)[0], 200)
        self.app = create_app(self.path, ORIGIN, wal=False, email_delivery=self.deliver)
        with closing(sqlite3.connect(self.path)) as connection:
            self.assertEqual(connection.execute("PRAGMA journal_mode").fetchone()[0], "delete")
        status, _, result = self.api("sync", body, cookie=session)
        self.assertEqual(status, 200)
        self.assertEqual(result["revision"], 1)
        self.assertEqual(result["snapshot"]["journal"][DAY]["water"], 4)

    def google_start(self, intent, account=None, session=None):
        status, headers, _ = self.api("google/start", {"purpose": intent, "account": account, "password": PASSWORD},
                                      cookie=session)
        self.assertEqual(status, 200)
        self.assertIn("SameSite=Lax", headers["Set-Cookie"])
        return headers["Set-Cookie"].split(";")[0]

    def google_callback(self, flow, code):
        path = "google/callback?" + urlencode({"state": self.google.state, "code": code})
        return self.api(path, cookie=flow, origin="https://accounts.google.com")

    def test_google_links_existing_workspace_and_rejects_callback_replay(self):
        self.google = FakeGoogle()
        self.app = create_app(self.path, ORIGIN, google=self.google, email_delivery=self.deliver)
        account, desktop = self.register("existing", WORKSPACE, email="first@gmail.com")
        self.assertIn("google-link-required",
                      self.google_callback(self.google_start("sign-in"), "first")[1]["Location"])
        self.assertEqual(self.api("google/start", {"purpose": "link", "account": account, "password": "wrong password"},
                                  cookie=desktop)[0], 401)
        flow = self.google_start("link", account, desktop)
        self.assertIn("google-expired", self.google_callback(None, "first")[1]["Location"])
        self.assertIn("google-linked", self.google_callback(flow, "first")[1]["Location"])
        self.assertIn("google-expired", self.google_callback(flow, "first")[1]["Location"])
        self.assertTrue(self.api("status", cookie=desktop)[2]["account"]["googleLinked"])

        _, headers, _ = self.google_callback(self.google_start("sign-in"), "first")
        handset = headers["Set-Cookie"].split(";")[0]
        _, _, snapshot = self.api("sync", {"account": account, "batch": []}, cookie=handset)
        self.assertEqual(snapshot["snapshot"]["habits"][0]["id"], "demo-habit")
        other, session = self.register("separate")
        notice = self.google_callback(self.google_start("link", other, session), "first")[1]["Location"]
        self.assertIn("google-in-use", notice)

    def test_google_account_deletion_requires_linked_identity_and_revokes_sessions(self):
        self.google = FakeGoogle()
        self.app = create_app(self.path, ORIGIN, google=self.google, email_delivery=self.deliver)
        _, headers, _ = self.google_callback(self.google_start("sign-in"), "first")
        session = headers["Set-Cookie"].split(";")[0]
        account = self.api("status", cookie=session)[2]["account"]
        self.assertFalse(account["passwordEnabled"])
        self.assertEqual(account["email"], "first@gmail.com")
        self.assertEqual(self.api("login", {"identifier": account["email"], "password": PASSWORD})[0], 401)
        self.assertIn("google-mismatch",
                      self.google_callback(self.google_start("delete", account["id"], session), "different")[1]["Location"])
        self.assertIn("account-deleted",
                      self.google_callback(self.google_start("delete", account["id"], session), "first")[1]["Location"])
        self.assertEqual(self.api("sync", {"account": account["id"], "batch": []}, cookie=session)[0], 401)

    def test_password_account_deletion_checks_password(self):
        account, session = self.register("first", WORKSPACE)
        self.assertEqual(self.api("account/delete", {"account": account, "password": "incorrect password"}, cookie=session)[0], 401)
        self.assertEqual(self.api("account/delete", {"account": account, "password": PASSWORD}, cookie=session)[0], 200)
        self.assertEqual(self.api("login", {"identifier": "first@example.test", "password": PASSWORD})[0], 401)

    def test_email_registration_is_verified_and_usernames_can_repeat(self):
        first_proof = self.email_proof("First@Example.test")
        body = {"username": "SameName", **first_proof}
        wrong_code = "10000000" if body["code"] == "00000000" else "00000000"
        self.assertEqual(self.api("register", {**body, "code": wrong_code})[0], 400)
        status, _, response = self.api("register", body)
        self.assertEqual(status, 200)
        first = response["account"]["id"]
        self.assertEqual(self.api("register", body)[0], 400)

        second, session = self.register("SameName", email="second@example.test")
        self.assertNotEqual(first, second)
        profile = self.api("status", cookie=session)[2]["account"]
        self.assertEqual((profile["username"], profile["email"]), ("SameName", "second@example.test"))
        duplicate = self.email_proof("first@example.test")
        self.assertEqual(self.api("register", {"username": "another", **duplicate})[0], 409)
        credentials = {"identifier": "FIRST@example.test", "password": PASSWORD}
        self.assertEqual(self.api("login", credentials)[2]["account"]["id"], first)
        self.assertEqual(self.api("login", {**credentials, "identifier": "SameName"})[0], 401)
        self.assertEqual(self.api("account/delete", {"account": second, "password": PASSWORD}, cookie=session)[0], 200)
        self.assertEqual(self.api("login", credentials)[2]["account"]["id"], first)

    def test_password_signup_syncs_without_claiming_email_ownership(self):
        self.app = create_app(self.path, ORIGIN, password_signup=True)
        status = self.api("status")[2]
        self.assertTrue(status["registration"])
        self.assertTrue(status["passwordSignup"])
        self.assertFalse(status["email"])
        self.assertFalse(status["google"])
        body = {"email": "First@Example.test", "username": "SameName", "password": PASSWORD, "workspace": WORKSPACE}
        self.assertEqual(self.api("register", {**body, "email": "no-email"})[0], 400)
        code, headers, result = self.api("register", body)
        self.assertEqual(code, 200)
        account = result["account"]["id"]
        first = headers["Set-Cookie"].split(";")[0]
        profile = self.api("status", cookie=first)[2]["account"]
        self.assertEqual(profile["email"], "first@example.test")
        self.assertFalse(profile["emailVerified"])
        self.assertEqual(self.api("register", {**body, "email": "FIRST@example.test"})[0], 409)
        self.assertEqual(self.api("register", {**body, "email": "second@example.test"})[0], 200)

        _, headers, result = self.api("login", {"identifier": "first@example.test", "password": PASSWORD})
        self.assertEqual(result["account"]["id"], account)
        second = headers["Set-Cookie"].split(";")[0]
        self.assertEqual(self.api("sync", {"account": account, "batch": [drink()]}, cookie=first)[0], 200)
        snapshot = self.api("sync", {"account": account, "batch": []}, cookie=second)[2]["snapshot"]
        self.assertEqual(snapshot["journal"][DAY]["water"], 4)

        self.app = create_app(self.path, ORIGIN, email_delivery=self.deliver)
        proof = self.email_proof("first@example.test", account, first)
        self.assertEqual(self.api("account/email", {"account": account, **proof}, cookie=first)[0], 200)
        self.assertTrue(self.api("status", cookie=first)[2]["account"]["emailVerified"])

    def test_legacy_database_keeps_its_login_and_can_add_an_email(self):
        self.path = self.path.with_name("legacy.sqlite")
        account = str(uuid4())
        salt = token_bytes(16)
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute(
                """CREATE TABLE accounts (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt BLOB NOT NULL,
                   password_hash BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 0, workspace TEXT NOT NULL) STRICT"""
            )
            connection.execute("INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?)",
                               (account, "legacy", salt, password_hash(PASSWORD, salt), 12, json.dumps(WORKSPACE)))
        self.app = create_app(self.path, ORIGIN, email_delivery=self.deliver)
        status, headers, profile = self.api("login", {"username": "legacy", "password": PASSWORD})
        self.assertEqual((status, profile["account"]["id"]), (200, account))
        session = headers["Set-Cookie"].split(";")[0]
        proof = self.email_proof("legacy@example.test", account, session)
        self.assertEqual(self.api("register", {"username": "legacy", **proof})[0], 400)
        self.assertEqual(self.api("account/email", {"account": account, **proof}, cookie=session)[0], 200)
        _, headers, profile = self.api("login", {"identifier": "legacy@example.test", "password": PASSWORD})
        self.assertEqual(profile["account"]["id"], account)
        phone = headers["Set-Cookie"].split(";")[0]
        data = self.api("sync", {"account": account, "batch": []}, cookie=phone)[2]
        self.assertEqual((data["revision"], data["snapshot"]["journal"][DAY]["water"]), (12, 3))

    def test_google_email_ownership_requires_an_authoritative_verified_claim(self):
        personal = {"email": "Personal@Gmail.com", "email_verified": True}
        external = {"email": "external@example.test", "email_verified": True}
        self.assertEqual(verified_google_email(personal), "personal@gmail.com")
        self.assertIsNone(verified_google_email({**personal, "email_verified": False}))
        self.assertIsNone(verified_google_email(external))
        self.assertEqual(verified_google_email({**external, "hd": "example.test"}), "external@example.test")


if __name__ == "__main__":
    unittest.main()
