import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openDatabase, validatedWorkspace } from "./store.mjs";
import { dayEntry, dayProgress } from "../docs/assets/model.mjs";

const webRoot = fileURLToPath(new URL("../docs/", import.meta.url));
const mime = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
const credential = /^[\w-]{43}$/;
const editId = /^[a-f0-9-]{36}$/;
const dateKeyPattern = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const MAX_BYTES = 8_500_000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function throttler() {
  const counters = new Map();
  const window = 60_000;
  return (key, limit) => {
    const now = Date.now();
    if (counters.size > 1024) for (const [name, entry] of counters) if (entry.until <= now) counters.delete(name);
    if (counters.size > 8192 && !counters.has(key)) throw new HttpError(429, "Try again in a minute.");
    let entry = counters.get(key);
    if (!entry || entry.until <= now) {
      entry = { until: now + window, count: 0 };
      counters.set(key, entry);
    }
    if (++entry.count > limit) throw new HttpError(429, "Try again in a minute.");
  };
}

async function payload(req, maxBytes = 16_384) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
    throw new HttpError(415, "Send JSON.");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new HttpError(413, "The request is too large.");
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected object");
    return data;
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

function tokens(req, cookieName) {
  const native = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
  const browser = req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  if (native) return { token: native, kind: "watch" };
  return { token: credential.test(browser ?? "") ? browser : "", kind: "browser" };
}

function editBatch(input) {
  if (!Array.isArray(input) || input.length > 100 || input.some((item) => !item || typeof item.id !== "string" ||
    !editId.test(item.id) || !item.command || typeof item.command !== "object")) {
    throw new HttpError(400, "Invalid edit batch.");
  }
  return input;
}

export function daymarkServer({ path, origin, secure = origin.startsWith("https:"), behindProxy = false, registration = true }) {
  const db = openDatabase(path);
  const throttle = throttler();
  const cookieName = secure ? "__Host-daymark" : "daymark";
  const cookie = (value, age) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;

  const server = createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
    const json = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };

    try {
      const url = new URL(req.url, origin);
      const route = url.pathname;
      if (!route.startsWith("/api/")) {
        if (!["GET", "HEAD"].includes(req.method)) throw new HttpError(405, "Method unavailable.");
        const path = resolve(webRoot, "." + decodeURIComponent(route === "/" ? "/index.html" : route));
        if (!path.startsWith(webRoot.replace(/[\\/]$/, "") + sep) || !mime[extname(path)]) throw new HttpError(404, "Page not found.");
        let bytes;
        try { bytes = await readFile(path); } catch { throw new HttpError(404, "Page not found."); }
        res.writeHead(200, { "Content-Type": mime[extname(path)] + (extname(path) === ".png" ? "" : "; charset=utf-8"),
          "Content-Length": bytes.length, "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : bytes);
        return;
      }

      if (req.headers.origin && req.headers.origin !== origin || req.headers["sec-fetch-site"] === "cross-site") {
        throw new HttpError(403, "Open Daymark directly to use sync.");
      }

      const { token, kind } = tokens(req, cookieName);
      const account = token ? db.session(token, kind) : null;
      const ip = behindProxy ? req.headers["x-forwarded-for"]?.split(",").at(-1)?.trim() ?? req.socket.remoteAddress : req.socket.remoteAddress;
      const key = req.method + " " + route.replace(/^\/api\/v1/, "");
      switch (key) {
        case "GET /status":
          return json(200, { version: 1, registration, account: account?.kind === "browser" ? { id: account.id, username: account.username } : null });
        case "POST /register":
        case "POST /login": {
          throttle("auth:" + ip, 12);
          throttle("auth:global", 30);
          const isRegistration = key.endsWith("/register");
          if (isRegistration && !registration) throw new HttpError(403, "Account registration is closed.");
          const { username: supplied, password, workspace } = await payload(req, isRegistration ? MAX_BYTES : 4096);
          const username = typeof supplied === "string" ? supplied.trim().toLowerCase() : "";
          if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) || typeof password !== "string" ||
              password.length < 12 || password.length > 128) throw new HttpError(400, "Enter a valid username and a password of 12–128 characters.");
          const seed = validatedWorkspace(isRegistration ? workspace : undefined);
          if (!seed) throw new HttpError(400, "Invalid starting workspace.");
          const signedIn = isRegistration ? await db.register(username, password, seed) : await db.verify(username, password);
          if (!signedIn) throw new HttpError(isRegistration ? 409 : 401, isRegistration ? "That username is unavailable." : "Username or password is incorrect.");
          if (kind === "browser" && account) db.logout(token);
          const next = db.issue(signedIn.id, "browser");
          res.setHeader("Set-Cookie", cookie(next, 60 * 86400));
          return json(200, { account: signedIn });
        }
        case "POST /claim": {
          throttle("pair:" + ip, 12);
          throttle("pair:global", 100);
          const { code } = await payload(req);
          const normalized = typeof code === "string" ? code.trim().replace(/-/g, "").toUpperCase() : "";
          const paired = /^[A-F0-9]{10}$/.test(normalized) ? db.claim(normalized) : null;
          if (!paired) throw new HttpError(401, "Pairing code is invalid or expired.");
          return json(200, paired);
        }
      }

      if (!account) throw new HttpError(401, "Sign in to sync.");
      if (key === "GET /watch" || key === "POST /watch") {
        throttle("watch:" + account.id, 180);
        const input = req.method === "POST" ? await payload(req) : { day: url.searchParams.get("day"), batch: [] };
        if (!dateKeyPattern.test(input.day ?? "") || !Number.isFinite(Date.parse(input.day + "T12:00:00Z")) ||
            new Date(input.day + "T12:00:00Z").toISOString().slice(0, 10) !== input.day) throw new HttpError(400, "Invalid date.");
        const batch = editBatch(input.batch);
        if (batch.some(({ command }) => command.day !== input.day ||
          (command.type === "metric-edit" ? command.id !== "water" || command.amount !== 1 || command.relative !== true : command.type !== "habit-check"))) {
          throw new HttpError(400, "Invalid watch action.");
        }
        let snapshot;
        try { ({ snapshot } = db.sync(account.id, batch)); }
        catch { throw new HttpError(400, "Unable to apply check-in."); }
        const { due, done, total } = dayProgress(snapshot.habits, input.day);
        const { water } = dayEntry(snapshot, input.day);
        return json(200, { water, done, total, habits: due.map((habit) => ({ id: habit.id, name: habit.name, done: habit.logs.includes(input.day) })) });
      }
      if (kind !== "browser") throw new HttpError(403, "Open Daymark on a phone or computer for this setting.");
      switch (key) {
        case "POST /logout":
          if ((await payload(req)).account !== account.id) throw new HttpError(409, "The signed-in account has changed.");
          db.logout(token);
          res.setHeader("Set-Cookie", cookie("", 0));
          return json(200, {});
        case "POST /pair":
          if ((await payload(req)).account !== account.id) throw new HttpError(409, "The signed-in account has changed.");
          throttle("issue-code:" + account.id, 10);
          return json(200, { code: db.pair(account.id) });
        case "POST /unpair":
          if ((await payload(req)).account !== account.id) throw new HttpError(409, "The signed-in account has changed.");
          db.unpair(account.id);
          return json(200, {});
        case "POST /sync": {
          throttle("sync:" + account.id, 180);
          const data = await payload(req, MAX_BYTES);
          if (data.account !== account.id) throw new HttpError(409, "Open this workspace again after switching accounts.");
          let result;
          try { result = db.sync(account.id, editBatch(data.batch)); }
          catch { throw new HttpError(400, "Unable to apply workspace changes."); }
          return json(200, result);
        }
        default:
          throw new HttpError(404, "Endpoint not found.");
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(error.status ?? 500, { error: error.status ? error.message : "Daymark could not finish the request." });
      if (!(error instanceof HttpError)) console.error(error.message);
    }
  });
  server.once("close", () => db.close());
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? "127.0.0.1";
  const origin = new URL(process.env.DAYMARK_ORIGIN ?? `http://localhost:${port}`).origin;
  if (!origin.startsWith("https:") && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) {
    throw new Error("DAYMARK_ORIGIN must use HTTPS outside loopback.");
  }
  const path = resolve(process.env.DAYMARK_DB ?? "./data/daymark.sqlite");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  daymarkServer({ path, origin, behindProxy: process.env.DAYMARK_PROXY === "1", registration: process.env.DAYMARK_REGISTRATION !== "closed" })
    .listen(port, host, () => console.log(`Daymark listening on ${origin}`));
}
