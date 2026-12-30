import { validWorkout } from "./capture.mjs";
import { readUsage } from "./site-usage.mjs";

export const WEEKDAYS = [
  [1, "Mon", "Monday"], [2, "Tue", "Tuesday"], [3, "Wed", "Wednesday"],
  [4, "Thu", "Thursday"], [5, "Fri", "Friday"], [6, "Sat", "Saturday"],
  [0, "Sun", "Sunday"],
];
export const EVERY_DAY = WEEKDAYS.map(([number]) => number);
export const KINDS = {
  movement: ["Movement", "activity", "coral"],
  reading: ["Reading", "book", "violet"],
  water: ["Hydration", "drop", "blue"],
  routine: ["Routine", "spark", "green"],
};

const dayFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
const rangeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function dateKey(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, "0")}`;
}

export function fromKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

export function shift(key, days) {
  const date = fromKey(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

export function weekOf(key, offset = 0) {
  const sinceMonday = (fromKey(key).getDay() + 6) % 7;
  return WEEKDAYS.map((_, index) => shift(key, index - sinceMonday + offset * 7));
}

export const formatDay = (key) => dayFormat.format(fromKey(key));
export const formatRange = (week) => rangeFormat.formatRange(fromKey(week[0]), fromKey(week.at(-1)));
export const formatNumber = (value) => numbers.format(value);

export function scheduleAt(habit, key) {
  return habit.schedule.findLast(({ from }) => from <= key)?.days ?? [];
}

export function isDue(habit, key) {
  return habit.logs.includes(key) || scheduleAt(habit, key).includes(fromKey(key).getDay());
}

export function scheduleLabel(days) {
  if (days.length === 7) return "Daily";
  return WEEKDAYS.filter(([number]) => days.includes(number)).map(([, label]) => label).join(", ");
}

export function changeSchedule(habit, key, days) {
  const previous = habit.schedule.filter(({ from }) => from < key);
  const previousDays = previous.at(-1)?.days;
  if (previousDays?.length === days.length && days.every((day) => previousDays.includes(day))) {
    return previous;
  }
  return [...previous, { from: key, days }];
}

export function canLog(habit, key, today) {
  return key <= today && isDue(habit, key);
}

export function dayProgress(habits, key) {
  const due = habits.filter((habit) => isDue(habit, key));
  const done = due.filter((habit) => habit.logs.includes(key)).length;
  return { due, done, total: due.length, percent: due.length ? Math.round(done / due.length * 100) : 0 };
}

export function streak(habit, today) {
  let count = 0;
  let key = today;
  const first = habit.schedule[0].from;
  while (key >= first) {
    if (isDue(habit, key)) {
      if (habit.logs.includes(key)) count++;
      else if (key !== today) break;
    }
    key = shift(key, -1);
  }
  return count;
}

export function emptyState() {
  return { schema: 1, demo: false, habits: [], goals: [], journal: {} };
}

export const metrics = {
  water: { label: "Water", unit: "glasses", step: 1, target: 8, limit: 100 },
  sleep: { label: "Sleep", unit: "hours", step: 0.5, target: 8, limit: 24 },
  reading: { label: "Reading", unit: "pages", step: 1, target: 25, limit: 10000 },
};

export function dayEntry(state, key) {
  return state.journal?.[key] ?? { water: 0, sleep: 0, reading: 0, tasks: [] };
}

export function sampleState(today) {
  const first = shift(today, -15);
  const goals = [
    { id: "sample-goal-books", name: "Read 12 books", current: 4, target: 12, unit: "books" },
    { id: "sample-goal-workouts", name: "Move 50 times", current: 18, target: 50, unit: "sessions" },
    { id: "sample-fieldbook", name: "A Walk in the Woods", current: 86, target: 276, unit: "pages" },
  ];
  const items = [
    ["sample-move", "Morning movement", "movement", EVERY_DAY, goals[1].id],
    ["sample-read", "Read 10 pages", "reading", EVERY_DAY, goals[0].id],
    ["sample-water", "Drink 8 glasses of water", "water", EVERY_DAY, ""],
    ["sample-plan", "Plan tomorrow", "routine", EVERY_DAY, ""],
  ];
  const habits = items.map(([id, name, kind, days, goalId], index) => {
    const habit = { id, name, kind, goalId, schedule: [{ from: first, days }], logs: [] };
    for (let past = 15; past >= 0; past--) {
      const key = shift(today, -past);
      if (isDue(habit, key) && (past === 0 ? index < 2 : (past * 3 + index * 2) % 9 < 6)) {
        habit.logs.push(key);
      }
    }
    return habit;
  });
  const tasks = [
    { id: "sample-brief", text: "Review the week ahead", done: true },
    { id: "sample-walk", text: "Take a walk before lunch", done: false },
    { id: "sample-chapter", text: "Finish a chapter", done: false },
  ];
  return { schema: 1, demo: true, habits, goals, journal: { [today]: { water: 3, sleep: 7.5, reading: 12, tasks,
    records: [{id:"sample-training",text:"Squats 3×8 at 20 kg",kind:"workout",unit:"kg",
      sets:[true,true,false].map((done) => ({reps:8,load:20,done}))}],
  } } };
}

const isObject = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isText = (value, max) => typeof value === "string" && value === value.trim() && value.length <= max;
const isName = (value) => isText(value, 80) && value.length > 0;
const isId = (value) => typeof value === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(value);
const isDate = (value) => typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && dateKey(fromKey(value)) === value;
const isNumber = (value) => Number.isFinite(value) && value >= 0 && value <= 1000000;
const isUnique = (values) => new Set(values).size === values.length;

function readGoal(goal) {
  if (!isObject(goal)) return null;
  const { id, name, target, current, unit } = goal;
  if (!isId(id) || !isName(name) || !isNumber(target) || target === 0 || !isNumber(current) || !isText(unit, 24)) {
    return null;
  }
  const result = { id, name, target, current, unit };
  if ("steps" in goal) {
    if (!Array.isArray(goal.steps) || !goal.steps.every((s) => isObject(s) && isId(s.id) && isName(s.text) &&
        typeof s.done === "boolean") || !isUnique(goal.steps.map((s) => s.id))) return null;
    result.steps = goal.steps.map(({id,text,done}) => ({id,text,done}));
  }
  return result;
}

function readHabit(habit, goalIds) {
  if (!isObject(habit)) return null;
  const { id, name, kind, goalId, schedule, logs } = habit;
  if (!isId(id) || !isName(name) || !Object.hasOwn(KINDS, kind) || (goalId !== "" && !goalIds.includes(goalId))) {
    return null;
  }
  if (!Array.isArray(schedule) || !schedule.length || !Array.isArray(logs) || !isUnique(logs)) return null;
  const milestones = schedule.map((entry, index) => {
    if (!isObject(entry)) return null;
    const { from, days } = entry;
    if (!isDate(from) || (index && from <= schedule[index - 1]?.from)) return null;
    if (!Array.isArray(days) || !days.length || !isUnique(days) || !days.every((day) => EVERY_DAY.includes(day))) {
      return null;
    }
    return { from, days };
  });
  if (milestones.includes(null) || !logs.every((log) => isDate(log) && log >= milestones[0].from)) return null;
  return { id, name, kind, goalId, schedule: milestones, logs };
}

export function readBackup(value) {
  if (!isObject(value) || value.schema !== 1 || typeof value.demo !== "boolean" ||
      !Array.isArray(value.goals) || !Array.isArray(value.habits)) return null;
  const goals = value.goals.map(readGoal);
  if (goals.includes(null) || !isUnique(goals.map(({ id }) => id))) return null;
  const goalIds = goals.map(({ id }) => id);
  const habits = value.habits.map((habit) => readHabit(habit, goalIds));
  if (habits.includes(null) || !isUnique(habits.map(({ id }) => id))) return null;
  const journal = {};
  if (value.journal !== undefined) {
    if (!isObject(value.journal)) return null;
    for (const [key, entry] of Object.entries(value.journal)) {
      if (!isDate(key) || !isObject(entry) || !Array.isArray(entry.tasks)) return null;
      const day = { tasks: [] };
      for (const [id, { limit, step }] of Object.entries(metrics)) {
        const amount = entry[id];
        if (!Number.isFinite(amount) || !Number.isInteger(amount / step) || amount < 0 || amount > limit) return null;
        day[id] = amount;
      }
      for (const task of entry.tasks) {
        if (!isObject(task) || !isId(task.id) || !isName(task.text) || typeof task.done !== "boolean") return null;
        day.tasks.push({ id: task.id, text: task.text, done: task.done });
      }
      if (!isUnique(day.tasks.map((task) => task.id))) return null;
      for (const key of ["reflection", "intention", "letter"]) {
        if (key in entry) {
          if (!isText(entry[key], 320)) return null;
          day[key] = entry[key];
        }
      }
      if ("records" in entry) {
        if (!Array.isArray(entry.records) || !entry.records.every((item) => isObject(item) &&
            isId(item.id) && isName(item.text) && validWorkout(item) && ["workout", "meal", "supplement", "focus"].includes(item.kind)) ||
            !isUnique(entry.records.map((item) => item.id))) return null;
        day.records = entry.records.map(({id, text, kind, unit, sets}) => ({id, text, kind, ...(sets ? {unit,sets} : {})}));
      }
      journal[key] = day;
    }
  }
  const usage = readUsage(value.siteUsage === undefined ? [] : value.siteUsage);
  if (usage === null) return null;
  return { schema: 1, demo: value.demo, habits, goals, journal, ...(value.siteUsage === undefined ? {} : {siteUsage:usage}) };
}
