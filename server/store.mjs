import { createHash, randomBytes, randomUUID, scrypt as deriveKey, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { applyCommand } from "../docs/assets/commands.mjs";
import { emptyState, readBackup } from "../docs/assets/model.mjs";

const scrypt = promisify(deriveKey);
const digest = (token) => createHash("sha256").update(token).digest("hex");
const passwordHash = (password, salt) => scrypt(password, salt, 32, { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 ** 2 });
const dayMs = 86_400_000;
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(32);

export function openDatabase(path) {
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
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
  `);
  const accountByName = db.prepare("SELECT * FROM accounts WHERE username = ?");
  const accountById = db.prepare("SELECT * FROM accounts WHERE id = ?");
  const create = db.prepare("INSERT INTO accounts (id, username, salt, password_hash, workspace) VALUES (?, ?, ?, ?, ?)");
  const getSession = db.prepare(`SELECT account_id AS id, username, kind FROM sessions
    JOIN accounts ON accounts.id = sessions.account_id WHERE token_hash = ? AND expires > ? AND kind = ?`);
  const createSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)");
  const removeSession = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const clearExpired = db.prepare("DELETE FROM sessions WHERE expires <= ?");
  const removeWatches = db.prepare("DELETE FROM sessions WHERE account_id = ? AND kind = 'watch'");
  const edit = db.prepare("INSERT OR IGNORE INTO edits VALUES (?, ?)");
  const save = db.prepare("UPDATE accounts SET revision = ?, workspace = ? WHERE id = ?");
  const deletePair = db.prepare("DELETE FROM pairing WHERE account_id = ? OR expires <= ?");
  const createPair = db.prepare("INSERT INTO pairing VALUES (?, ?, ?)");
  const claimPair = db.prepare("DELETE FROM pairing WHERE code_hash = ? AND expires > ? RETURNING account_id");

  function transaction(action) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    close: () => db.close(),
    async register(username, password, workspace) {
      const salt = randomBytes(16);
      const hash = await passwordHash(password, salt);
      return transaction(() => {
        if (accountByName.get(username)) return null;
        const id = randomUUID();
        create.run(id, username, salt, hash, JSON.stringify({ ...workspace, demo: false }));
        return { id, username };
      });
    },
    async verify(username, password) {
      const account = accountByName.get(username);
      const hash = await passwordHash(password, account?.salt ?? dummySalt);
      const matches = timingSafeEqual(hash, account?.password_hash ?? dummyHash);
      return account && matches ? { id: account.id, username } : null;
    },
    session(token, kind) {
      return getSession.get(digest(token), Date.now(), kind);
    },
    issue(id, kind) {
      clearExpired.run(Date.now());
      const token = randomBytes(32).toString("base64url");
      createSession.run(digest(token), id, Date.now() + 60 * dayMs, kind);
      return token;
    },
    logout(token) {
      removeSession.run(digest(token));
    },
    pair(id) {
      const code = randomBytes(5).toString("hex").toUpperCase();
      transaction(() => {
        deletePair.run(id, Date.now());
        createPair.run(digest(code), id, Date.now() + 600_000);
      });
      return code;
    },
    claim(code) {
      return transaction(() => {
        const entry = claimPair.get(digest(code), Date.now());
        return entry ? { token: this.issue(entry.account_id, "watch"), account: entry.account_id } : null;
      });
    },
    unpair(id) {
      transaction(() => {
        deletePair.run(id, Date.now());
        removeWatches.run(id);
      });
    },
    sync(account, batch = []) {
      return transaction(() => {
        const row = accountById.get(account);
        let snapshot = JSON.parse(row.workspace);
        let revision = row.revision;
        for (const { id, command } of batch) {
          if (!edit.run(account, id).changes) continue;
          snapshot = applyCommand(snapshot, command);
          revision++;
        }
        if (revision !== row.revision) {
          snapshot = readBackup(snapshot);
          if (!snapshot || JSON.stringify(snapshot).length > 8_000_000) throw new Error("Invalid workspace");
          snapshot.demo = false;
          save.run(revision, JSON.stringify(snapshot), account);
        }
        return { snapshot, revision };
      });
    },
  };
}

export const validatedWorkspace = (input) => input === undefined ? emptyState() : readBackup(input);
