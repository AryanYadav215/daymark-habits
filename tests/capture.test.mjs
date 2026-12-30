import test from "node:test";
import assert from "node:assert/strict";
import { parseSentence, quantity, taskTime, workoutSets } from "../docs/assets/capture.mjs";
import { applyCommand } from "../docs/assets/commands.mjs";
import { emptyState, readBackup } from "../docs/assets/model.mjs";

const day = "2027-01-08";
test("a mixed sentence becomes reviewable entries and preserves names with and", () => {
  const items = parseSentence("Drank 2 glasses of water, squats 3x8 at 20 kg, ate rice and beans, then call Sam at 4pm.");
  assert.deepEqual(items.map((i) => i.kind), ["water","workout","meal","task"]);
  assert.equal(quantity("water",items[0].text),2);
  assert.equal(taskTime(items[3].text),"16:00");
  assert.equal(taskTime("Call at 12am"),"00:00");
  assert.equal(items[2].text,"ate rice and beans");
});

test("activity, individual sets, notes, milestones and book pages survive a backup", () => {
  const state = emptyState();
  const items = [{id:"w",kind:"workout",text:"Squats",...workoutSets("3×8 at 20 lb")},
    {id:"water",kind:"water",text:"1 glass",amount:1}];
  applyCommand(state,{type:"day-capture",day,id:"c",items});
  applyCommand(state,{type:"workout-set",day,id:"w",index:1,set:{reps:7,load:25,done:true}});
  applyCommand(state,{type:"journal-note",day,id:"reflection",text:"Walk before lunch."});
  applyCommand(state,{type:"goal-save",id:"book",name:"Field notes",unit:"pages",target:100,current:96,create:true});
  applyCommand(state,{type:"goal-step",id:"book",stepId:"a",text:"Finish chapter 2",done:true});
  applyCommand(state,{type:"book-progress",day,id:"book",amount:10});
  assert.equal(state.journal[day].reading,4);
  assert.equal(state.goals[0].current,100);
  assert.deepEqual(state.journal[day].records[0].sets[1],{reps:7,load:25,done:true});
  assert.deepEqual(readBackup(state),state);
  state.journal[day].records[0].sets[0].reps = -1;
  assert.equal(readBackup(state),null);
});
