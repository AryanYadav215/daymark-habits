import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { sampleState } from "../docs/assets/model.mjs";
import { acceptSync, projectAccount } from "../docs/assets/sync.mjs";

const day = "2027-01-08";
const edit = (command) => ({ id: randomUUID(), command });
const drink = () => edit({ type: "metric-edit", id: "water", day, relative: true, amount: 1 });

test("acknowledging a sent edit preserves new offline edits and ignores stale snapshots", () => {
  const sent = drink();
  const queued = drink();
  const snapshot = sampleState(day);
  snapshot.journal[day].water = 4;
  const record = { snapshot, revision: 2, batch: [sent, queued] };
  const response = { snapshot: sampleState(day), revision: 1 };
  assert.deepEqual(acceptSync(record, response, [sent]).batch, [queued]);
  assert.equal(projectAccount(record).journal[day].water, 5);
  assert.equal(acceptSync(record, { unchanged: true, revision: 2 }, []).snapshot, snapshot);
});
