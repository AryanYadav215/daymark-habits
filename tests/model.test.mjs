import assert from "node:assert/strict";
import test from "node:test";
import {
  canLog, changeSchedule, dateKey, dayProgress, emptyState, readBackup, sampleState,
  scheduleAt, shift, streak, weekOf,
} from "../docs/assets/model.mjs";

test("calendar weeks start Monday and cross month and year boundaries", () => {
  assert.deepEqual(weekOf("2027-01-01"), [
    "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
    "2027-01-01", "2027-01-02", "2027-01-03",
  ]);
  assert.equal(shift("2027-03-14", 1), "2027-03-15");
  assert.equal(shift("2028-02-28", 1), "2028-02-29");
  assert.equal(dateKey(new Date(2027, 0, 1, 0, 15)), "2027-01-01");
});

test("streaks skip rest days and give an unfinished current day time", () => {
  const habit = {
    schedule: [{ from: "2027-01-04", days: [1, 3, 5] }],
    logs: ["2027-01-04", "2027-01-06"],
  };
  assert.equal(streak(habit, "2027-01-08"), 2);
  assert.equal(streak(habit, "2027-01-09"), 0);
  assert.equal(canLog(habit, "2027-01-08", "2027-01-07"), false);
  assert.equal(canLog(habit, "2027-01-07", "2027-01-08"), false);
});

test("a new recurrence preserves history and today's completed check-in", () => {
  const habit = {
    schedule: [{ from: "2027-01-04", days: [1, 3, 5] }],
    logs: ["2027-01-06", "2027-01-08"],
  };
  habit.schedule = changeSchedule(habit, "2027-01-08", [2, 4]);
  assert.deepEqual(scheduleAt(habit, "2027-01-06"), [1, 3, 5]);
  assert.deepEqual(scheduleAt(habit, "2027-01-08"), [2, 4]);
  assert.equal(dayProgress([habit], "2027-01-08").percent, 100);
  assert.equal(dayProgress([habit], "2027-01-11").total, 0);
});

test("backups preserve a valid workspace and reject corrupt dates and references", () => {
  assert.deepEqual(readBackup(emptyState()), emptyState());
  const sample = sampleState("2027-01-08");
  assert.equal(readBackup(sample).habits.length, 4);
  assert.equal(dayProgress(sample.habits, "2027-01-08").done, 2);
  sample.habits[0].logs.push("2027-02-30");
  assert.equal(readBackup(sample), null);
  const orphan = sampleState("2027-01-08");
  orphan.goals = [];
  assert.equal(readBackup(orphan), null);
});

test("journal entries survive restore and legacy backups start with an empty journal", () => {
  const day = "2027-01-08";
  const source = sampleState(day);
  const restored = readBackup(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.journal, source.journal);
  const legacy = { ...source };
  delete legacy.journal;
  assert.deepEqual(readBackup(legacy).journal, {});
  assert.deepEqual(readBackup(legacy).habits, source.habits);
  source.journal[day].sleep = 24.5;
  assert.equal(readBackup(source), null);
  source.journal[day].sleep = "7.5";
  assert.equal(readBackup(source), null);
});
