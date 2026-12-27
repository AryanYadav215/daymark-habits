import { changeSchedule, dayEntry, metrics, readBackup, WEEKDAYS } from "./model.mjs";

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
