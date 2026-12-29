"""SQLite storage compatible with existing Daymark installations."""

from contextlib import closing, contextmanager
from hashlib import scrypt, sha256
from hmac import compare_digest
import json
from pathlib import Path
from secrets import token_bytes, token_hex, token_urlsafe
import sqlite3
from threading import BoundedSemaphore
from time import time_ns
from uuid import uuid4

from .workspace import apply_command, empty_workspace, require, validate

SESSION_SECONDS = 60 * 86400
DUMMY_SALT = token_bytes(16)
DUMMY_HASH = token_bytes(32)
HASH_SLOTS = BoundedSemaphore(1)

SCHEMA = """
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt BLOB NOT NULL,
      password_hash BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 0, workspace TEXT NOT NULL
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
    Path(path).parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(connect(path)) as connection:
        connection.execute("PRAGMA journal_mode = WAL" if wal else "PRAGMA journal_mode = DELETE")
        connection.executescript(SCHEMA)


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

    def register(self, username, password, workspace):
        salt = token_bytes(16)
        hashed = password_hash(password, salt)
        key = str(uuid4())
        saved = encode({**workspace, "demo": False})
        require(len(saved) <= 8_000_000)
        result = self.db.execute(
            """INSERT INTO accounts (id, username, salt, password_hash, workspace) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (username) DO NOTHING""",
            (key, username, salt, hashed, saved.decode()),
        )
        return {"id": key, "username": username} if result.rowcount else None

    def verify(self, username, password):
        row = self.db.execute("SELECT id, salt, password_hash FROM accounts WHERE username = ?", (username,)).fetchone()
        hashed = password_hash(password, row["salt"] if row else DUMMY_SALT)
        matches = compare_digest(hashed, row["password_hash"] if row else DUMMY_HASH)
        return {"id": row["id"], "username": username} if row and matches else None

    def session(self, token, kind):
        return self.session_from_hash(digest(token), kind)

    def session_from_hash(self, token_hash, kind):
        return self.db.execute(
            """SELECT account_id AS id, username, kind FROM sessions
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
            """SELECT id, username FROM accounts JOIN google_identities ON accounts.id = google_identities.account_id
               WHERE subject = ?""", (subject,),
        ).fetchone()
        return dict(row) if row else None

    def sign_in_google(self, subject, registration):
        with self.transaction():
            account = self.google_account(subject)
            if account or not registration:
                return account
            account_id = str(uuid4())
            username = "google-" + account_id.replace("-", "")[:20]
            self.db.execute(
                "INSERT INTO accounts (id, username, salt, password_hash, workspace) VALUES (?, ?, ?, ?, ?)",
                (account_id, username, token_bytes(16), token_bytes(32), encode(empty_workspace()).decode()),
            )
            self.db.execute("INSERT INTO google_identities VALUES (?, ?, 1)", (subject, account_id))
            return {"id": account_id, "username": username}

    def link_google(self, account, subject):
        with self.transaction():
            existing = self.google_account(subject)
            if existing:
                return existing["id"] == account
            result = self.db.execute(
                "INSERT INTO google_identities VALUES (?, ?, 0) ON CONFLICT DO NOTHING", (subject, account),
            )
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

    def sync(self, account, batch):
        # Polls without edits do not need a write transaction.
        if not batch:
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
