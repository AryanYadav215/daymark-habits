import { changeSchedule, dayEntry, metrics, readBackup, WEEKDAYS } from "./model.mjs";
import { validWorkout, validSet } from "./capture.mjs";
import { mergeUsage, readUsage, siteHost } from "./site-usage.mjs";

const id = (value) => typeof value === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(value);
const day = (value) => typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)
  && new Date(value + "T12:00:00Z").toISOString().startsWith(value);
const label = (value) => typeof value === "string" && value.length > 0 && value.trim() === value && value.length <= 80;
const find = (items, key) => items.find((item) => item.id === key);

export function applyCommand(state, command) {
  if (!command || !Object.hasOwn(commands, command.type)) throw new Error("Unknown edit");
  return commands[command.type](state, command);
}

const commands = {
  "site-usage-import"(state, {rows}) {
    const incoming = readUsage(rows);
    if (!incoming?.length) throw new Error("Invalid site activity");
    state.siteUsage = mergeUsage(state.siteUsage ?? [], incoming);
    return state;
  },
  "site-usage-remove"(state, {site}) {
    if (typeof site !== "string" || !site || siteHost(site) !== site) throw new Error("Invalid site");
    state.siteUsage = (state.siteUsage ?? []).filter((row) => row.site !== site);
    return state;
  },
  "day-capture"(state, {day: keyDay, items}) {
    if (!Array.isArray(items) || !items.length || items.length > 16) throw new Error("Invalid entry");
    return journalEdit(state, keyDay, (entry) => {
      for (const item of items) {
        if (!id(item.id) || !label(item.text)) throw new Error("Invalid entry");
        if (item.kind === "task") {
          if (!find(entry.tasks, item.id)) entry.tasks.push({id: item.id, text: item.text, done: false});
        } else if (Object.hasOwn(metrics, item.kind)) {
          const {limit, step} = metrics[item.kind];
          if (!Number.isInteger(item.amount / step) || item.amount <= 0 || item.amount > limit) throw new Error("Invalid amount");
          entry[item.kind] = Math.min(limit, entry[item.kind] + item.amount);
        } else if (["workout", "meal", "supplement", "focus"].includes(item.kind)) {
          entry.records ??= [];
          if (!validWorkout(item)) throw new Error("Invalid workout");
          if (!find(entry.records, item.id)) entry.records.push({id: item.id, text: item.text, kind: item.kind,
            ...(item.sets ? {unit:item.unit, sets:structuredClone(item.sets)} : {})});
        } else throw new Error("Unknown category");
      }
    });
  },
  "workout-set"(state, {id, day, index, set}) {
    if (!validSet(set) || !Number.isInteger(index) || index < 0 || index >= 30) throw new Error("Invalid set");
    return journalEdit(state, day, (entry) => {
      const workout = find(entry.records ?? [], id);
      if (workout?.sets?.[index]) workout.sets[index] = {...set};
    });
  },
  "record-remove"(state, {id, day}) {
    return journalEdit(state, day, (entry) => { entry.records = (entry.records ?? []).filter((row) => row.id !== id); });
  },
  "journal-note"(state, {day, id, text}) {
    if (!["reflection", "intention", "letter"].includes(id) || typeof text !== "string" || text !== text.trim() || text.length > 320) throw new Error("Invalid note");
    return journalEdit(state, day, (entry) => { entry[id] = text; });
  },
  "book-progress"(state, {id, day, amount}) {
    if (!Number.isInteger(amount) || amount <= 0 || amount > 10000) throw new Error("Invalid page count");
    const book = find(state.goals, id);
    if (!book || book.unit !== "pages") return state;
    return journalEdit(state, day, (entry) => {
      const pages = Math.max(0, Math.min(amount, Math.floor(book.target - book.current)));
      book.current += pages;
      entry.reading = Math.min(metrics.reading.limit, entry.reading + pages);
    });
  },
  "habit-save"(state, { id: key, day: keyDay, name, kind, goalId, days, create }) {
    if (!id(key) || !day(keyDay) || !Array.isArray(days) || !days.length ||
        days.some((number) => !WEEKDAYS.some(([valid]) => valid === number))) throw new Error("Invalid habit");
    const values = { name, kind, goalId: find(state.goals, goalId) ? goalId : "" };
    const habit = find(state.habits, key);
    if (habit) Object.assign(habit, values, { schedule: changeSchedule(habit, keyDay, days) });
    else if (create) state.habits.push({ ...values, id: key, schedule: [{ from: keyDay, days }], logs: [] });
    return state;
  },
  "goal-save"(state, { id: key, name, current, target, unit, create }) {
    if (!id(key)) throw new Error("Invalid goal");
    const values = { name, current, target, unit };
    const goal = find(state.goals, key);
    if (goal) Object.assign(goal, values);
    else if (create) state.goals.push({ ...values, id: key });
    return state;
  },
  "habit-remove"(state, { id: key }) {
    state.habits = state.habits.filter((habit) => habit.id !== key);
    return state;
  },
  "goal-remove"(state, { id: key }) {
    state.goals = state.goals.filter((goal) => goal.id !== key);
    for (const habit of state.habits) if (habit.goalId === key) habit.goalId = "";
    return state;
  },
  "goal-step"(state, {id:key, stepId, text, done}) {
    if (!id(stepId) || !label(text) || typeof done !== "boolean") throw new Error("Invalid milestone");
    const goal = find(state.goals,key);
    if (goal) {
      goal.steps ??= [];
      const step = find(goal.steps,stepId);
      if (step) step.done = done;
      else goal.steps.push({id:stepId,text,done});
    }
    return state;
  },
  "habit-check"(state, { id: key, day: keyDay, done }) {
    if (!id(key) || !day(keyDay) || typeof done !== "boolean") throw new Error("Invalid check-in");
    const habit = find(state.habits, key);
    if (!habit || keyDay < habit.schedule[0].from) return state;
    if (!done) habit.logs = habit.logs.filter((log) => log !== keyDay);
    else if (!habit.logs.includes(keyDay)) habit.logs.push(keyDay);
    return state;
  },
  "metric-edit"(state, { id: key, day: keyDay, amount, relative }) {
    if (!Object.hasOwn(metrics, key)) throw new Error("Unknown tracker");
    const { limit, step } = metrics[key];
    if (!Number.isFinite(amount) || !Number.isInteger(amount / step) ||
        (relative ? Math.abs(amount) !== step : amount < 0 || amount > limit)) throw new Error("Invalid tracker amount");
    return journalEdit(state, keyDay, (entry) => {
      entry[key] = relative ? Math.min(limit, Math.max(0, entry[key] + amount)) : amount;
    });
  },
  "task-add"(state, { day: keyDay, id: key, text }) {
    if (!id(key) || !label(text)) throw new Error("Invalid task");
    return journalEdit(state, keyDay, (entry) => {
      if (!find(entry.tasks, key)) entry.tasks.push({ id: key, text, done: false });
    });
  },
  "task-done"(state, { day: keyDay, id: key, done }) {
    if (!id(key) || typeof done !== "boolean") throw new Error("Invalid task");
    return journalEdit(state, keyDay, (entry) => {
      const task = find(entry.tasks, key);
      if (task) task.done = done;
    });
  },
  "task-remove"(state, { day: keyDay, id: key }) {
    return journalEdit(state, keyDay, (entry) => {
      entry.tasks = entry.tasks.filter((task) => task.id !== key);
    });
  },
  "workspace-restore"(_state, { data }) {
    const restored = readBackup(data);
    if (!restored) throw new Error("Invalid workspace");
    return restored;
  },
};

function journalEdit(state, key, edit) {
  if (!day(key)) throw new Error("Invalid date");
  state.journal ??= {};
  const entry = dayEntry(state, key);
  edit(entry);
  state.journal[key] = entry;
  return state;
}
