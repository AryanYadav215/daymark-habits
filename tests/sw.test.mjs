import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script = await readFile(new URL("../docs/sw.js", import.meta.url), "utf8");

test("the app shell serves offline navigations with query strings and view fragments", async () => {
  const scope = "https://example.test/daymark/";
  const listeners = new Map();
  const cached = new Response("App shell");
  runInNewContext(script, {
    URL,
    self: {
      registration: { scope },
      addEventListener: (name, callback) => listeners.set(name, callback),
    },
    caches: {
      open: async () => ({ match: async (key) => key === scope + "index.html" ? cached : undefined }),
    },
    fetch: async () => { throw new Error("Offline"); },
  });
  const handle = listeners.get("fetch");
  const navigate = (url) => {
    let response;
    handle({
      request: { method: "GET", mode: "navigate", url },
      respondWith: (value) => { response = value; },
    });
    return response;
  };
  assert.equal(await navigate(scope + "?source=bookmark#goals"), cached);
  assert.equal(await navigate(scope + "index.html#week"), cached);
  assert.equal(navigate(scope + "missing"), undefined);
});
