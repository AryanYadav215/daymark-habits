import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { daymarkServer } from "../server/http.mjs";
import { sampleState } from "../docs/assets/model.mjs";
import { acceptSync, projectAccount } from "../docs/assets/sync.mjs";

const day = "2027-01-08";
const edit = (command) => ({ id: randomUUID(), command });
const drink = () => edit({ type: "metric-edit", id: "water", day, relative: true, amount: 1 });

test("phone, desktop and a paired watch sync one private workspace", async (t) => {
  const origin = "http://localhost";
  const server = daymarkServer({ path: ":memory:", origin });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1/";
  async function call(route, { body, cookie, token, site = origin } = {}) {
    const response = await fetch(base + route, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Origin: site,
        ...(cookie && { Cookie: cookie }), ...(token && { Authorization: "Bearer " + token }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, cookie: response.headers.get("set-cookie"), data: await response.json() };
  }

  const password = "offline testing only example";
  const signup = await call("register", { body: { username: "planner", password, workspace: sampleState(day) } });
  assert.equal(signup.status, 200);
  assert.match(signup.cookie, /HttpOnly; SameSite=Strict/);
  const account = signup.data.account.id;
  const desktop = signup.cookie.split(";")[0];
  const login = await call("login", { body: { username: "planner", password } });
  const phone = login.cookie.split(";")[0];
  assert.equal(login.data.account.id, account);

  const first = drink();
  const second = drink();
  const write = (cookie, batch) => call("sync", { cookie, body: { account, batch } });
  const desktopSnapshot = await write(desktop, [first]);
  assert.equal(desktopSnapshot.data.snapshot.journal[day].water, 4);
  assert.equal((await write(phone, [second])).data.snapshot.journal[day].water, 5);
  const retry = await write(desktop, [first]);
  assert.equal(retry.data.snapshot.journal[day].water, 5);
  assert.equal(retry.data.revision, 2);

  const pair = await call("pair", { cookie: phone, body: { account } });
  const paired = await call("claim", { body: { code: pair.data.code } });
  const token = paired.data.token;
  assert.equal((await call("claim", { body: { code: pair.data.code } })).status, 401);
  const check = edit({ type: "habit-check", id: "sample-plan", day, done: true });
  const watch = await call("watch", { token, body: { day, batch: [check] } });
  assert.equal(watch.data.habits.find((habit) => habit.id === "sample-plan").done, true);
  assert.equal((await write(phone, [])).data.snapshot.habits.find((habit) => habit.id === "sample-plan").logs.at(-1), day);
  assert.equal((await call("sync", { token, body: { account, batch: [] } })).status, 403);

  const stranger = await call("register", { body: { username: "stranger", password } });
  const strangerCookie = stranger.cookie.split(";")[0];
  assert.equal((await write(strangerCookie, [])).status, 409);
  const theirData = await call("sync", { cookie: strangerCookie, body: { account: stranger.data.account.id, batch: [] } });
  assert.deepEqual(theirData.data.snapshot.habits, []);
  assert.equal((await call("sync", { cookie: desktop, site: "https://another.example", body: { account, batch: [] } })).status, 403);

  await call("unpair", { cookie: desktop, body: { account } });
  assert.equal((await call("watch?day=" + day, { token })).status, 401);
  await call("logout", { cookie: phone, body: { account } });
  assert.equal((await write(phone, [])).status, 401);
});

test("acknowledging a sent edit preserves new offline edits and ignores stale snapshots", () => {
  const sent = drink();
  const queued = drink();
  const snapshot = sampleState(day);
  snapshot.journal[day].water = 4;
  const record = { snapshot, revision: 2, batch: [sent, queued] };
  const response = { snapshot: sampleState(day), revision: 1 };
  assert.deepEqual(acceptSync(record, response, [sent]).batch, [queued]);
  assert.equal(projectAccount(record).journal[day].water, 5);
});
