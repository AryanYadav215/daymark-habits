import {
  canLog, changeSchedule, dateKey, emptyState, EVERY_DAY, KINDS, readBackup,
  dayEntry, metrics, sampleState, scheduleAt, shift, WEEKDAYS,
} from "./model.mjs";
import { openStore, transact } from "./storage.mjs";
import { escape, goalsView, header, icon, navigation, settingsView, sidebar, todayView, views, weekView } from "./view.mjs";

const nav = document.querySelector("#nav");
const main = document.querySelector("#main");
const pageHeader = document.querySelector("#header");
const content = document.querySelector("#view");
const editor = document.querySelector("#editor");
const status = document.querySelector("#status");
const footer = document.querySelector("#sidebar-footer");

let today = dateKey();
let selectedDay = null;
let taskDraft = "";
let state;
let database;
let channel;
let offset = 0;
let statusTimer;
let dialogAction;
let dialogTrigger;

function route() {
  const name = location.hash.slice(1);
  return Object.hasOwn(views, name) ? name : "today";
}

function focusAction(target, fallback = main) {
  const { action, id, key } = target?.dataset ?? {};
  const replacement = Array.from(document.querySelectorAll(".layout [data-action]")).find(
    (node) => node.dataset.action === action && node.dataset.id === id && node.dataset.key === key && !node.disabled,
  );
  if (replacement) replacement.focus({ preventScroll: true });
  else if (target?.isConnected) target.focus({ preventScroll: true });
  else fallback.focus({ preventScroll: true });
}

function render(keepFocus = false) {
  const target = document.activeElement;
  const view = route();
  today = dateKey();
  document.title = `${views[view]} · Daymark`;
  nav.innerHTML = navigation(view);
  footer.innerHTML = sidebar(state.demo);
  pageHeader.innerHTML = header(view, today, state.demo, selectedDay ?? today);
  const pages = {
    today: () => todayView(state, selectedDay ?? today),
    week: () => weekView(state, today, offset),
    goals: () => goalsView(state),
    settings: () => settingsView(state.demo),
  };
  content.innerHTML = pages[view]();
  const taskInput = document.querySelector("#add-task input");
  if (taskInput) taskInput.value = taskDraft;
  if (keepFocus && target?.name === "task" && taskInput) {
    taskInput.focus({preventScroll: true});
    return;
  }
  if (keepFocus && target !== document.body && !editor.open) focusAction(target);
}

function notice(message, persistent = false) {
  window.clearTimeout(statusTimer);
  status.textContent = message;
  status.hidden = false;
  if (!persistent) statusTimer = window.setTimeout(() => { status.hidden = true; }, 4600);
}

async function update(change, message = "") {
  try {
    if (!database) throw new Error("Storage unavailable");
    state = await transact(database, change);
    channel?.postMessage("refresh");
    render(true);
    if (message) notice(message);
    return true;
  } catch {
    notice("Daymark couldn’t save this change. Check that this browser allows storage and try again.");
    return false;
  }
}

function showDialog(title, body, submit, trigger = document.activeElement) {
  dialogAction = submit;
  if (!editor.open) dialogTrigger = trigger;
  editor.innerHTML = `
    <div class="dialog-head"><h2 id="dialog-title">${title}</h2>
      <button class="button icon-only" type="button" data-action="close" aria-label="Close">${icon("close")}</button>
    </div><form class="form-body">${body}<p class="form-error" role="alert" hidden></p></form>`;
  if (!editor.open) editor.showModal();
  (editor.querySelector("[autofocus]") ?? editor.querySelector("[data-action=close]")).focus();
}

function showError(message) {
  const error = editor.querySelector(".form-error");
  error.textContent = message;
  error.hidden = false;
}

function dialogButtons(label, removal = "") {
  return `<div class="dialog-actions">
    ${removal}<button class="button ghost" type="button" data-action="close">Cancel</button>
    <button class="button primary" type="submit">${label}</button></div>`;
}

function confirmChange(title, text, label, submit) {
  showDialog(title, `<p>${text}</p>${dialogButtons(label)}`, submit);
}

function editHabit(id) {
  const habit = state.habits.find((item) => item.id === id);
  const days = habit ? scheduleAt(habit, today) : EVERY_DAY;
  showDialog(habit ? "Edit habit" : "Add a habit", `
    <label class="field">Habit name<input name="name" maxlength="80" required autofocus value="${escape(habit?.name ?? "")}" placeholder="e.g. Walk for 20 minutes"></label>
    <div class="field-pair"><label class="field">Category
      <select name="kind">${Object.entries(KINDS).map(([key, [label]]) =>
        `<option value="${key}" ${(habit?.kind ?? "routine") === key ? "selected" : ""}>${label}</option>`).join("")}</select>
    </label><label class="field">Linked goal
      <select name="goalId"><option value="">None</option>${state.goals.map((goal) =>
        `<option value="${goal.id}" ${habit?.goalId === goal.id ? "selected" : ""}>${escape(goal.name)}</option>`).join("")}</select>
    </label></div>
    <fieldset class="field day-picker"><legend>Repeat on</legend><div class="day-options">
      ${WEEKDAYS.map(([number, short, full]) => `<label><input type="checkbox" name="day" value="${number}" aria-label="${full}" ${days.includes(number) ? "checked" : ""}>${short}</label>`).join("")}
    </div></fieldset>
    ${dialogButtons(habit ? "Save habit" : "Add habit", habit ?
      `<button class="button danger" type="button" data-action="delete-habit" data-id="${id}">Delete habit</button>` : "")}`, (data) => {
    const name = data.get("name").trim();
    const daysSelected = data.getAll("day").map(Number);
    if (!name || !daysSelected.length) {
      showError(name ? "Choose at least one day." : "Enter a habit name.");
      return false;
    }
    const day = dateKey();
    return update((current) => {
      const goalId = current.goals.find((goal) => goal.id === data.get("goalId"))?.id ?? "";
      const values = { name, kind: data.get("kind"), goalId };
      if (habit) {
        current.habits = current.habits.map((item) => item.id === id ?
          { ...item, ...values, schedule: changeSchedule(item, day, daysSelected) } : item);
      } else {
        current.habits.push({ ...values, id: uuid(), schedule: [{ from: day, days: daysSelected }], logs: [] });
      }
      return current;
    }, habit ? "Habit updated." : "Habit added.");
  });
}

function uuid() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, "0")).join("-");
}

function editGoal(id) {
  const goal = state.goals.find((item) => item.id === id);
  showDialog(goal ? "Edit goal" : "Add a goal", `
    <label class="field">Goal name<input name="name" maxlength="80" required autofocus value="${escape(goal?.name ?? "")}" placeholder="e.g. Read 12 books"></label>
    <div class="field-pair">
      <label class="field">Current<input type="number" name="current" min="0" max="1000000" step="any" required value="${goal?.current ?? 0}"></label>
      <label class="field">Target<input type="number" name="target" min="0.01" max="1000000" step="any" required value="${goal?.target ?? ""}"></label>
    </div>
    <label class="field">Unit (optional)<input name="unit" maxlength="24" value="${escape(goal?.unit ?? "")}" placeholder="e.g. books"></label>
    ${dialogButtons(goal ? "Save goal" : "Add goal", goal ?
      `<button class="button danger" type="button" data-action="delete-goal" data-id="${id}">Delete goal</button>` : "")}`, (data) => {
    const name = data.get("name").trim();
    if (!name) { showError("Enter a goal name."); return false; }
    const values = { name, current: Number(data.get("current")), target: Number(data.get("target")), unit: data.get("unit").trim() };
    return update((current) => {
      if (goal) current.goals = current.goals.map((item) => item.id === id ? { ...item, ...values } : item);
      else current.goals.push({ ...values, id: uuid() });
      return current;
    }, goal ? "Goal updated." : "Goal added.");
  });
}

function deleteItem(type, id) {
  if (type === "habit") {
    confirmChange("Delete habit?", "This deletes the habit and its check-in history.", "Delete habit", () =>
      update((current) => ({ ...current, habits: current.habits.filter((item) => item.id !== id) }), "Habit deleted."));
  } else {
    confirmChange("Delete goal?", "Your linked habits will stay in your workspace.", "Delete goal", () =>
      update((current) => ({
        ...current, goals: current.goals.filter((item) => item.id !== id),
        habits: current.habits.map((habit) => habit.goalId === id ? { ...habit, goalId: "" } : habit),
      }), "Goal deleted."));
  }
}

async function exportBackup() {
  try {
    const current = database ? await transact(database) : state;
    const file = new Blob([JSON.stringify(current, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `daymark-${dateKey()}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice("Backup downloaded.");
  } catch {
    notice("Daymark couldn’t export your backup.");
  }
}

async function importBackup(input) {
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  if (file.size > 8_000_000) { notice("Choose a Daymark backup smaller than 8 MB."); return; }
  try {
    const backup = readBackup(JSON.parse(await file.text()));
    if (!backup) throw new Error("Invalid backup");
    confirmChange("Restore backup?", "This replaces your current workspace with the contents of the backup.",
      "Restore", () => update(() => backup, "Backup restored."));
  } catch {
    notice("That file isn’t a valid Daymark backup.");
  }
}

function changeDay(day) {
  taskDraft = "";
  selectedDay = day === today ? null : day;
  render(true);
}

async function updateJournal(key, change) {
  return update((current) => {
    current.journal ??= {};
    const entry = dayEntry(current, key);
    change(entry);
    current.journal[key] = entry;
    return current;
  });
}

async function adjustMetric(id, direction) {
  const {step, limit} = metrics[id];
  const saved = await updateJournal(selectedDay ?? today, (entry) => {
    entry[id] = Math.max(0, Math.min(limit, entry[id] + direction * step));
  });
  if (saved) document.querySelector(`.metric.${id}`)?.classList.add("changed");
}

function editMetric(id) {
  const {label, unit, limit, step} = metrics[id];
  const key = selectedDay ?? today;
  showDialog(`Log ${label.toLowerCase()}`, `<label class="field">${unit}<input name="amount" type="number" min="0" max="${limit}" step="${step}" required autofocus value="${dayEntry(state, key)[id]}"></label>${dialogButtons("Save")}`,
    (data) => updateJournal(key, (entry) => { entry[id] = Number(data.get("amount")); }));
}

document.addEventListener("input", (event) => {
  if (event.target.closest("#add-task")) taskDraft = event.target.value;
});

document.addEventListener("submit", async (event) => {
  if (event.target.id !== "add-task") return;
  event.preventDefault();
  const text = taskDraft.trim();
  if (!text) return;
  const key = selectedDay ?? today;
  taskDraft = "";
  const saved = await updateJournal(key, (entry) => entry.tasks.push({id: uuid(), text, done: false}));
  if (!saved) taskDraft = text;
  document.querySelector("#add-task input")?.focus();
});

document.addEventListener("click", (event) => {
  if (event.target.closest(".skip-link")) {
    event.preventDefault();
    main.focus();
    return;
  }
  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const { action, id, key } = button.dataset;
  const actions = {
    "inspect-day": () => changeDay(key),
    "day-prev": () => changeDay(shift(selectedDay ?? today, -1)),
    "day-next": () => changeDay(shift(selectedDay ?? today, 1)),
    "day-today": () => changeDay(today),
    "metric-up": () => adjustMetric(id, 1),
    "metric-down": () => adjustMetric(id, -1),
    "metric-edit": () => editMetric(id),
    "task-toggle": () => updateJournal(selectedDay ?? today, (entry) => {
      const task = entry.tasks.find((item) => item.id === id);
      if (task) task.done = !task.done;
    }),
    "task-remove": () => updateJournal(selectedDay ?? today, (entry) => {
      entry.tasks = entry.tasks.filter((task) => task.id !== id);
    }),
    "edit-habit": () => editHabit(id),
    "edit-goal": () => editGoal(id),
    "delete-habit": () => deleteItem("habit", id),
    "delete-goal": () => deleteItem("goal", id),
    "prev-week": () => { offset--; render(true); },
    "next-week": () => { offset++; render(true); },
    toggle: () => update((current) => {
      const habit = current.habits.find((item) => item.id === id);
      if (habit && canLog(habit, key, dateKey())) {
        habit.logs = habit.logs.includes(key) ? habit.logs.filter((log) => log !== key) : [...habit.logs, key];
      }
      return current;
    }),
    fresh: () => confirmChange("Start fresh?", "This clears the sample workspace and any edits you made in it.",
      "Start fresh", () => update(() => emptyState(), "Your workspace is ready.")),
    export: exportBackup,
    import: () => document.querySelector("#backup-input").click(),
    close: () => editor.close(),
  };
  actions[action]?.();
});

document.addEventListener("change", (event) => {
  if (event.target.id === "backup-input") importBackup(event.target);
});

editor.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  try {
    if (await dialogAction(new FormData(event.target)) && editor.open) editor.close();
  } finally {
    submit.disabled = false;
  }
});

editor.addEventListener("close", () => focusAction(dialogTrigger));

window.addEventListener("hashchange", () => {
  offset = 0;
  render();
  main.focus();
  window.scrollTo(0, 0);
});

async function refresh() {
  if (database) {
    try { state = await transact(database); }
    catch { return; }
  }
  render(true);
}

try {
  database = await openStore();
  state = await transact(database);
  if ("BroadcastChannel" in window) {
    channel = new BroadcastChannel(database.name);
    channel.onmessage = refresh;
  }
} catch {
  state = sampleState(today);
  database = null;
  notice("Browser storage is unavailable. Daymark is showing sample data.", true);
}

render();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
window.setInterval(() => {
  if (dateKey() !== today) refresh();
}, 30000);

if ("serviceWorker" in navigator && isSecureContext) {
  navigator.serviceWorker.register("./sw.js").catch((error) => {
    console.warn("Daymark’s offline cache could not be initialized.", error);
  });
}
