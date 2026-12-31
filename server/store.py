"""SQLite storage compatible with existing Daymark installations."""

from contextlib import closing, contextmanager
from hashlib import scrypt, sha256
from hmac import compare_digest
import json
import os
from pathlib import Path
from secrets import token_bytes, token_hex, token_urlsafe
import sqlite3
from threading import BoundedSemaphore
from time import time_ns
from uuid import uuid4

from .workspace import MAX_USAGE_ROWS, apply_command, empty_workspace, read_usage, require, validate

SESSION_SECONDS = 60 * 86400
DUMMY_SALT = token_bytes(16)
DUMMY_HASH = token_bytes(32)
HASH_SLOTS = BoundedSemaphore(1)

SCHEMA = """
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt BLOB NOT NULL,
      password_hash BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 0, workspace TEXT NOT NULL,
      display_name TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL, kind TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS edits (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      id TEXT NOT NULL, PRIMARY KEY (account_id, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pairing (
      code_hash TEXT PRIMARY KEY, account_id TEXT UNIQUE NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS activity_pairing (
      code_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      source TEXT NOT NULL, expires INTEGER NOT NULL, UNIQUE (account_id, source)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS activity_devices (
      token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      device TEXT NOT NULL, source TEXT NOT NULL, expires INTEGER NOT NULL, UNIQUE (account_id, device)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS google_identities (
      subject TEXT PRIMARY KEY, account_id TEXT UNIQUE NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      google_only INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS google_flows (
      state_hash TEXT PRIMARY KEY, binding_hash TEXT NOT NULL,
      verifier TEXT NOT NULL, nonce TEXT NOT NULL, purpose TEXT NOT NULL,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, session_hash TEXT,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS account_emails (
      email TEXT PRIMARY KEY, account_id TEXT UNIQUE NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      verified INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS email_codes (
      challenge_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL, email TEXT NOT NULL,
      purpose TEXT NOT NULL, account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL, attempts INTEGER NOT NULL
    ) STRICT;
"""


def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def now():
    return time_ns() // 1_000_000


def digest(token):
    return sha256(token.encode("ascii")).hexdigest()


def password_hash(password, salt):
    with HASH_SLOTS:
        return scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=3, dklen=32, maxmem=64 * 1024**2)


def connect(path):
    connection = sqlite3.connect(path, timeout=5, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize(path, wal=True):
    database = Path(path)
    database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == "posix":
        descriptor = os.open(database, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            if os.fstat(descriptor).st_mode & 0o077:
                os.fchmod(descriptor, 0o600)
        finally:
            os.close(descriptor)
    with closing(connect(path)) as connection:
        connection.execute("PRAGMA journal_mode = WAL" if wal else "PRAGMA journal_mode = DELETE")
        connection.executescript(SCHEMA)
        with Store(connection).transaction():
            if not any(column["name"] == "display_name" for column in connection.execute("PRAGMA table_info(accounts)")):
                connection.execute("ALTER TABLE accounts ADD COLUMN display_name TEXT")
            if not any(column["name"] == "verified" for column in connection.execute("PRAGMA table_info(account_emails)")):
                connection.execute("ALTER TABLE account_emails ADD COLUMN verified INTEGER NOT NULL DEFAULT 1")


class Store:
    def __init__(self, connection):
        self.db = connection

    @contextmanager
    def transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK")
            raise

    def start_email(self, challenge, code, email, purpose, account):
        with self.transaction():
            self.db.execute("DELETE FROM email_codes WHERE expires <= ?", (now(),))
            self.db.execute("INSERT INTO email_codes VALUES (?, ?, ?, ?, ?, ?, 5)",
                            (digest(challenge), digest(challenge + code), email, purpose, account, now() + 600_000))

    def cancel_email(self, challenge):
        self.db.execute("DELETE FROM email_codes WHERE challenge_hash = ?", (digest(challenge),))

    def confirm_email(self, challenge, code, purpose, account=None):
        row = self.db.execute(
            """UPDATE email_codes SET attempts = attempts - 1
               WHERE challenge_hash = ? AND purpose = ? AND account_id IS ? AND expires > ? AND attempts > 0
               RETURNING email, code_hash""",
            (digest(challenge), purpose, account, now()),
        ).fetchone()
        if row and compare_digest(row["code_hash"], digest(challenge + code)):
            self.cancel_email(challenge)
            return row["email"]
        return None

    def email_profile(self, account):
        row = self.db.execute("SELECT email, verified FROM account_emails WHERE account_id = ?", (account,)).fetchone()
        return {"email": row["email"] if row else None, "emailVerified": bool(row and row["verified"])}

    def add_email(self, account, email, verified=True):
        return bool(self.db.execute(
            "INSERT INTO account_emails (email, account_id, verified) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
            (email, account, int(verified)),
        ).rowcount)

    def attach_email(self, account, challenge, code):
        with self.transaction():
            email = self.confirm_email(challenge, code, "link", account)
            if not email:
                return "invalid-code"
            current = self.email_profile(account)
            if not current["email"]:
                return "linked" if self.add_email(account, email) else "email-in-use"
            changed = self.db.execute(
                "UPDATE OR IGNORE account_emails SET email = ?, verified = 1 WHERE account_id = ? AND verified = 0",
                (email, account),
            ).rowcount
            return "linked" if changed else "email-in-use"

    def register(self, username, password, workspace, *, email=None, proof=None):
        salt = token_bytes(16)
        hashed = password_hash(password, salt)
        key = str(uuid4())
        saved = encode({**workspace, "demo": False})
        require(len(saved) <= 8_000_000)
        with self.transaction():
            if proof:
                email = self.confirm_email(*proof, "register")
            if not email:
                return None, "invalid-code"
            if self.db.execute("SELECT 1 FROM account_emails WHERE email = ?", (email,)).fetchone():
                return None, "email-in-use"
            self.db.execute(
                """INSERT INTO accounts (id, username, display_name, salt, password_hash, workspace)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (key, "email:" + key, username, salt, hashed, saved.decode()),
            )
            self.add_email(key, email, verified=bool(proof))
            return {"id": key, "username": username}, None

    def password_matches(self, row, password):
        hashed = password_hash(password, row["salt"] if row else DUMMY_SALT)
        return compare_digest(hashed, row["password_hash"] if row else DUMMY_HASH) and bool(row) and not row["google_only"]

    def verify(self, identifier, password, by_email=False):
        condition = "account_emails.email = ?" if by_email else "accounts.username = ?"
        row = self.db.execute(
            f"""SELECT id, COALESCE(display_name, username) AS name, salt, password_hash, google_only FROM accounts
                LEFT JOIN account_emails ON id = account_emails.account_id
                LEFT JOIN google_identities ON id = google_identities.account_id WHERE {condition}""",
            (identifier,),
        ).fetchone()
        return {"id": row["id"], "username": row["name"]} if self.password_matches(row, password) else None

    def verify_account(self, account, password):
        row = self.db.execute(
            """SELECT salt, password_hash, google_only FROM accounts
               LEFT JOIN google_identities ON id = google_identities.account_id WHERE id = ?""", (account,),
        ).fetchone()
        return self.password_matches(row, password)

    def session(self, token, kind):
        return self.session_from_hash(digest(token), kind)

    def session_from_hash(self, token_hash, kind):
        return self.db.execute(
            """SELECT account_id AS id, COALESCE(display_name, username) AS username, kind FROM sessions
               JOIN accounts ON accounts.id = sessions.account_id WHERE token_hash = ? AND expires > ? AND kind = ?""",
            (token_hash, now(), kind),
        ).fetchone()

    def google_options(self, account):
        identity = self.db.execute(
            "SELECT google_only FROM google_identities WHERE account_id = ?", (account,)
        ).fetchone()
        return {"googleLinked": identity is not None, "passwordEnabled": not (identity and identity["google_only"])}

    def start_google(self, state, binding, verifier, nonce, purpose, account, session):
        stamp = now()
        with self.transaction():
            self.db.execute("DELETE FROM google_flows WHERE expires <= ? OR binding_hash = ?", (stamp, digest(binding)))
            self.db.execute(
                "INSERT INTO google_flows VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (digest(state), digest(binding), verifier, nonce, purpose, account,
                 digest(session) if session else None, stamp + 300_000),
            )

    def take_google(self, state, binding):
        return self.db.execute(
            """DELETE FROM google_flows WHERE state_hash = ? AND binding_hash = ? AND expires > ?
               RETURNING verifier, nonce, purpose, account_id, session_hash""",
            (digest(state), digest(binding), now()),
        ).fetchone()

    def google_account(self, subject):
        row = self.db.execute(
            """SELECT id, COALESCE(display_name, username) AS username FROM accounts
               JOIN google_identities ON accounts.id = google_identities.account_id
               WHERE subject = ?""", (subject,),
        ).fetchone()
        return dict(row) if row else None

    def sign_in_google(self, subject, email, registration):
        with self.transaction():
            account = self.google_account(subject)
            if account:
                return account, "google-signed-in"
            if not registration:
                return None, "google-registration-closed"
            if not email:
                return None, "google-verify-email"
            if self.db.execute("SELECT 1 FROM account_emails WHERE email = ?", (email,)).fetchone():
                return None, "google-link-required"
            account_id = str(uuid4())
            username = email.split("@", 1)[0][:32]
            self.db.execute(
                """INSERT INTO accounts (id, username, display_name, salt, password_hash, workspace)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (account_id, "google:" + account_id, username, token_bytes(16), token_bytes(32),
                 encode(empty_workspace()).decode()),
            )
            self.add_email(account_id, email)
            self.db.execute("INSERT INTO google_identities VALUES (?, ?, 1)", (subject, account_id))
            return {"id": account_id, "username": username}, "google-signed-in"

    def link_google(self, account, subject, email):
        with self.transaction():
            existing = self.google_account(subject)
            if existing:
                return existing["id"] == account
            if email:
                owner = self.db.execute("SELECT account_id FROM account_emails WHERE email = ?", (email,)).fetchone()
                if owner and owner["account_id"] != account:
                    return False
            result = self.db.execute(
                "INSERT INTO google_identities VALUES (?, ?, 0) ON CONFLICT DO NOTHING", (subject, account),
            )
            if result.rowcount and email:
                if not self.add_email(account, email):
                    self.db.execute("UPDATE account_emails SET verified = 1 WHERE account_id = ? AND email = ?",
                                    (account, email))
            return bool(result.rowcount)

    def delete_account(self, account):
        self.db.execute("DELETE FROM accounts WHERE id = ?", (account,))

    def issue(self, account, kind):
        stamp = now()
        self.db.execute("DELETE FROM sessions WHERE expires <= ?", (stamp,))
        token = token_urlsafe(32)
        self.db.execute(
            "INSERT INTO sessions VALUES (?, ?, ?, ?)",
            (digest(token), account, stamp + SESSION_SECONDS * 1000, kind),
        )
        return token

    def logout(self, token):
        self.db.execute("DELETE FROM sessions WHERE token_hash = ?", (digest(token),))

    def pair(self, account):
        code = token_hex(5).upper()
        with self.transaction():
            self.db.execute("DELETE FROM pairing WHERE account_id = ? OR expires <= ?", (account, now()))
            self.db.execute("INSERT INTO pairing VALUES (?, ?, ?)", (digest(code), account, now() + 600_000))
        return code

    def claim(self, code):
        with self.transaction():
            row = self.db.execute(
                "DELETE FROM pairing WHERE code_hash = ? AND expires > ? RETURNING account_id",
                (digest(code), now()),
            ).fetchone()
            if row:
                account = row["account_id"]
                return {"token": self.issue(account, "watch"), "account": account}
        return None

    def unpair(self, account):
        with self.transaction():
            self.db.execute("DELETE FROM pairing WHERE account_id = ?", (account,))
            self.db.execute("DELETE FROM sessions WHERE account_id = ? AND kind = 'watch'", (account,))

    def pair_activity(self, account, source):
        code = token_hex(5).upper()
        with self.transaction():
            self.db.execute("DELETE FROM activity_pairing WHERE expires <= ? OR (account_id = ? AND source = ?)",
                            (now(), account, source))
            self.db.execute("INSERT INTO activity_pairing VALUES (?, ?, ?, ?)",
                            (digest(code), account, source, now() + 600_000))
        return code

    def claim_activity(self, code, source, device, previous_account):
        with self.transaction():
            found = self.db.execute(
                """DELETE FROM activity_pairing WHERE code_hash = ? AND source = ? AND expires > ?
                   RETURNING account_id""", (digest(code), source, now()),
            ).fetchone()
            if not found:
                return None
            account = found["account_id"]
            if previous_account and previous_account != account:
                device = str(uuid4())
            token = token_urlsafe(32)
            self.db.execute("DELETE FROM activity_devices WHERE expires <= ? OR (account_id = ? AND device = ?)",
                            (now(), account, device))
            self.db.execute("INSERT INTO activity_devices VALUES (?, ?, ?, ?, ?)",
                            (digest(token), account, device, source, now() + SESSION_SECONDS * 1000))
            return {"token": token, "account": account, "device": device}

    def activity_devices(self, account):
        return [dict(row) for row in self.db.execute(
            "SELECT device, source FROM activity_devices WHERE account_id = ? AND expires > ? ORDER BY source, device",
            (account, now()),
        )]

    def revoke_activity(self, account, device):
        self.db.execute("DELETE FROM activity_devices WHERE account_id = ? AND device = ?", (account, device))

    def upload_activity(self, token, entries):
        # Keep revocation and total updates serialized. A usage credential cannot read a workspace.
        with self.transaction():
            device = self.db.execute(
                "SELECT account_id, device, source FROM activity_devices WHERE token_hash = ? AND expires > ?",
                (digest(token), now()),
            ).fetchone()
            if not device:
                return False
            require(isinstance(entries, list) and len(entries) <= 1200)
            incoming = read_usage([
                {"device": device["device"], "day": row.get("day"), "site": row.get("site"),
                 "seconds": row.get("seconds"), "lessons": 0, "source": device["source"]}
                for row in entries if isinstance(row, dict)
            ])
            require(len(incoming) == len(entries))
            account = device["account_id"]
            saved = self.db.execute("SELECT workspace FROM accounts WHERE id = ?", (account,)).fetchone()
            snapshot = json.loads(saved["workspace"])
            rows = read_usage(snapshot.get("siteUsage", []))
            changed = False
            for key, value in incoming.items():
                previous = rows.get(key)
                if previous:
                    value["seconds"] = max(previous["seconds"], value["seconds"])
                    value["lessons"] = previous["lessons"]
                if previous != value:
                    rows[key] = value
                    changed = True
            if len(rows) > MAX_USAGE_ROWS:
                oldest = sorted((key for key, value in rows.items() if "source" in value), key=lambda key: (key[1], key))
                for key in oldest[:len(rows) - MAX_USAGE_ROWS]:
                    del rows[key]
            require(len(rows) <= MAX_USAGE_ROWS)
            if changed:
                snapshot["siteUsage"] = list(rows.values())
                saved = encode(snapshot)
                require(len(saved) <= 8_000_000)
                self.db.execute("UPDATE accounts SET workspace = ?, revision = revision + 1 WHERE id = ?",
                                (saved.decode(), account))
            self.db.execute("UPDATE activity_devices SET expires = ? WHERE token_hash = ?",
                            (now() + SESSION_SECONDS * 1000, digest(token)))
            return True

    def sync(self, account, batch, known_revision=None):
        if not batch:
            if type(known_revision) is int and known_revision >= 0:
                current = self.db.execute("SELECT revision FROM accounts WHERE id = ?", (account,)).fetchone()
                if current and current["revision"] == known_revision:
                    return {"unchanged": True, "revision": known_revision}
            row = self.db.execute("SELECT workspace, revision FROM accounts WHERE id = ?", (account,)).fetchone()
            return {"snapshot": json.loads(row["workspace"]), "revision": row["revision"]}

        with self.transaction():
            row = self.db.execute("SELECT workspace, revision FROM accounts WHERE id = ?", (account,)).fetchone()
            snapshot = json.loads(row["workspace"])
            revision = row["revision"]
            for edit in batch:
                record = self.db.execute("INSERT OR IGNORE INTO edits VALUES (?, ?)", (account, edit["id"]))
                if record.rowcount:
                    snapshot = apply_command(snapshot, edit["command"])
                    revision += 1
            if revision != row["revision"]:
                snapshot = validate(snapshot)
                snapshot["demo"] = False
                saved = encode(snapshot)
                require(len(saved) <= 8_000_000)
                self.db.execute(
                    "UPDATE accounts SET revision = ?, workspace = ? WHERE id = ?",
                    (revision, saved.decode(), account),
                )
            return {"snapshot": snapshot, "revision": revision}
