import test from "node:test";
import assert from "node:assert/strict";
import {collect, exportedRows, observedSite} from "../browser-extension/tracker.mjs";
import {applyCommand} from "../docs/assets/commands.mjs";
import {emptyState, readBackup} from "../docs/assets/model.mjs";
import {readUsage, siteHost, summarizeUsage} from "../docs/assets/site-usage.mjs";
import {progressView} from "../docs/assets/view.mjs";

const device = "b8993979-b193-4d59-a6ca-dff46a4cad03";
const day = "2027-01-08";
const row = {device, day, site:"youtube.com", seconds:120, lessons:0};

test("site matching tracks only selected hosts and drops page paths", () => {
  assert.equal(observedSite("https://m.youtube.com/watch?v=abc",["youtube.com"]),"youtube.com");
  assert.equal(observedSite("https://youtube.com.example.org/watch",["youtube.com"]),"");
  assert.equal(observedSite("https://lab.school.edu/section",["school.edu"]),"");
  assert.equal(siteHost("https://WWW.school.edu/course/42"),"school.edu");
  assert.equal(siteHost("https://username:password@school.edu"),"");
});

test("sampling splits time at local midnight and excludes unfocused time and restarts", () => {
  const state = {daily:{},device};
  const midnight = new Date(2027,0,8).getTime();
  collect(state,"session1",midnight - 12000,"youtube.com");
  collect(state,"session1",midnight + 18000,"");
  collect(state,"session1",midnight + 25000,"youtube.com");
  collect(state,"session2",midnight + 55000,"youtube.com");
  collect(state,"session2",midnight + 135000,"youtube.com");
  assert.deepEqual(exportedRows(state),[{...row,seconds:18},{...row,day:"2027-01-07",seconds:12}]);
  assert.deepEqual(readUsage(exportedRows(state)),exportedRows(state));
});

test("repeat or older exports do not inflate totals and independent browsers add together", () => {
  let state = emptyState();
  function importRows(rows) { state = applyCommand(state,{type:"site-usage-import",id:"test",rows}); }
  importRows([row]);
  importRows([{...row,seconds:180}]);
  importRows([row]);
  importRows([{...row,device:"85999310-5a15-419a-865a-73e595f27263", seconds:60, lessons:2}]);
  assert.deepEqual(summarizeUsage(state.siteUsage,[day]),{
    totals:[240],lessons:2,sites:[{site:"youtube.com",seconds:240,lessons:2}],
  });
  assert.match(progressView(state,day,0),/4 min/);
  assert.deepEqual(readBackup(state),state);
  assert.equal(readUsage([row,row]),null);
  assert.equal(readUsage([{...row,site:"youtube.com/test"}]),null);
  assert.equal(readUsage([{...row,day:"2027-02-30"}]),null);
});
