import assert from "node:assert/strict";
import test from "node:test";

import { sampleState } from "../docs/assets/model.mjs";
import { todayView } from "../docs/assets/view.mjs";

test("the date strip selects a past day without disabling later dates through today", () => {
  const today = "2027-01-08";
  const markup = todayView(sampleState(today), today, "2027-01-06");

  assert.match(markup, /<section[^>]*aria-label="Wednesday, January 6"[^>]*>/);
  assert.match(markup, /data-action="select-day" data-key="2027-01-06"[^>]+aria-pressed="true"/);
  const friday = markup.match(/data-action="select-day" data-key="2027-01-08"[^>]+/)[0];
  assert.match(friday, /aria-current="date"/);
  assert.doesNotMatch(friday, /disabled/);
  assert.match(markup, /data-action="select-day" data-key="2027-01-09"[^>]+disabled/);
});
