import assert from "node:assert/strict";
import test from "node:test";
import {pairAccount, serverOrigin, serverPermission, syncAccount} from "../browser-extension/account-sync.mjs";

const origin = "https://daymark.example";
const device = "fc6bed8e-32e2-4b0c-96df-75eb450bf55a";
const account = "ffa714c8-d0f6-4f11-9c56-86cc5ba5e12c";
const token = "a".repeat(43);
const date = "2026-12-30";

test("the extension permits HTTPS origins and limits HTTP to local testing", () => {
  assert.equal(serverOrigin(origin), origin);
  assert.equal(serverOrigin("https://user:password@daymark.example"), "");
  assert.equal(serverOrigin("https://daymark.example/other"), "");
  assert.equal(serverOrigin("http://daymark.example"), "");
  assert.equal(serverPermission(serverOrigin("http://localhost:4173")), "http://localhost/*");
});

test("the extension retries failed uploads, sends totals without cookies and stops on revocation", async (t) => {
  const requests = [];
  const results = [new Response(JSON.stringify({device,account,token})),
    new Response("{}",{status:503}), new Response("{}"), new Response("{}",{status:401})];
  t.mock.method(globalThis,"fetch",async (url, options) => {
    requests.push({url, ...options, body:JSON.parse(options.body)});
    return results.shift();
  });
  const state = {device, daily:{[date]:{"youtube.com":62000}}};
  await pairAccount(state,origin,"C0DE0-12345");
  await syncAccount(state,true);
  assert.match(state.sync.status,/retry/);
  await syncAccount(state,true);
  assert.deepEqual(requests[1].body,requests[2].body);
  assert.equal(requests[2].credentials,"omit");
  assert.equal(requests[2].redirect,"error");
  assert.equal(requests[2].headers.Authorization,"Bearer " + token);
  assert.deepEqual(requests[2].body,{rows:[{day:date,site:"youtube.com",seconds:62}]});
  await syncAccount(state,true);
  assert.deepEqual(requests[3].body,{rows:[]});
  assert.equal(state.sync.token,undefined);
});

test("switching accounts keeps earlier browser history out of the new account", async (t) => {
  const next = "7c36758c-b8a8-4d0e-86d6-1742cd9160b7";
  t.mock.method(globalThis,"fetch",async (_url, options) => {
    assert.equal(JSON.parse(options.body).previousAccount,account);
    return new Response(JSON.stringify({device:next,account:next,token}));
  });
  const state = {device, owner:{origin,account}, daily:{[date]:{"instagram.com":40000}}};
  await pairAccount(state,origin,"C0DE0-12345");
  assert.equal(state.device,next);
  assert.deepEqual(state.daily,{});
});
