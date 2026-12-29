from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import urlencode
from uuid import uuid4
from wsgiref.util import setup_testing_defaults

from server.app import create_app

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

    def subject(self, code, nonce, verifier):
        assert nonce == self.nonce and verifier == self.verifier
        return "subject-" + code


class SyncTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "daymark.sqlite"
        self.app = create_app(self.path, ORIGIN)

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

    def register(self, username, workspace=None):
        status, headers, data = self.api("register", {"username": username, "password": PASSWORD,
                                                       **({"workspace": workspace} if workspace else {})})
        self.assertEqual(status, 200)
        self.assertRegex(headers["Set-Cookie"], r"^__Host-daymark=.+HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$")
        return data["account"]["id"], headers["Set-Cookie"].split(";")[0]

    def test_paired_watch_and_two_browsers_share_one_workspace(self):
        account, desktop = self.register("planner", WORKSPACE)
        _, headers, profile = self.api("login", {"username": "planner", "password": PASSWORD})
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
        self.assertIn(b"Daymark", self.request("/")[2])
        self.assertEqual(self.request("/assets/app.mjs")[1]["Content-Type"], "text/javascript; charset=utf-8")
        self.assertEqual(self.request("/data/daymark.sqlite")[0], 404)
        self.assertEqual(self.request("/../data/daymark.sqlite")[0], 404)
        self.assertEqual(self.request("/api/status")[0], 404)

    def test_rollback_journal_host_preserves_account_and_edits(self):
        account, session = self.register("existing", WORKSPACE)
        body = {"account": account, "batch": [drink()]}
        self.assertEqual(self.api("sync", body, cookie=session)[0], 200)
        self.app = create_app(self.path, ORIGIN, wal=False)
        with closing(sqlite3.connect(self.path)) as connection:
            self.assertEqual(connection.execute("PRAGMA journal_mode").fetchone()[0], "delete")
        status, _, result = self.api("sync", body, cookie=session)
        self.assertEqual(status, 200)
        self.assertEqual(result["revision"], 1)
        self.assertEqual(result["snapshot"]["journal"][DAY]["water"], 4)

    def google_start(self, intent, account=None, session=None):
        status, headers, _ = self.api("google/start", {"purpose": intent, "account": account}, cookie=session)
        self.assertEqual(status, 200)
        self.assertIn("SameSite=Lax", headers["Set-Cookie"])
        return headers["Set-Cookie"].split(";")[0]

    def google_callback(self, flow, code):
        path = "google/callback?" + urlencode({"state": self.google.state, "code": code})
        return self.api(path, cookie=flow, origin="https://accounts.google.com")

    def test_google_links_existing_workspace_and_rejects_callback_replay(self):
        self.google = FakeGoogle()
        self.app = create_app(self.path, ORIGIN, google=self.google)
        account, desktop = self.register("existing", WORKSPACE)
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
        self.app = create_app(self.path, ORIGIN, google=self.google)
        _, headers, _ = self.google_callback(self.google_start("sign-in"), "first")
        session = headers["Set-Cookie"].split(";")[0]
        account = self.api("status", cookie=session)[2]["account"]
        self.assertFalse(account["passwordEnabled"])
        self.assertIn("google-mismatch",
                      self.google_callback(self.google_start("delete", account["id"], session), "different")[1]["Location"])
        self.assertIn("account-deleted",
                      self.google_callback(self.google_start("delete", account["id"], session), "first")[1]["Location"])
        self.assertEqual(self.api("sync", {"account": account["id"], "batch": []}, cookie=session)[0], 401)

    def test_password_account_deletion_checks_password(self):
        account, session = self.register("first", WORKSPACE)
        self.assertEqual(self.api("account/delete", {"account": account, "password": "incorrect password"}, cookie=session)[0], 401)
        self.assertEqual(self.api("account/delete", {"account": account, "password": PASSWORD}, cookie=session)[0], 200)
        self.assertEqual(self.api("login", {"username": "first", "password": PASSWORD})[0], 401)


if __name__ == "__main__":
    unittest.main()
