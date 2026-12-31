import {
  canLog, dateKey, emptyState, EVERY_DAY, KINDS, readBackup,
  dayEntry, dayProgress, formatDay, metrics, sampleState, scheduleAt, shift, WEEKDAYS,
} from "./model.mjs";
import { openStore, transact } from "./storage.mjs";
import { applyCommand } from "./commands.mjs";
import { categories, parseSentence, quantity, workoutSets } from "./capture.mjs";
import { acceptSync, accountTransaction, activeAccount, api, cachedAccount, nextBatch, projectAccount, rememberAccount } from "./sync.mjs";
import { escape, goalsView, header, icon, navigation, progressDayDetail, progressView, quickView, settingsView, sidebar, todayView, views, weekView } from "./view.mjs";
import { readUsage, siteHost } from "./site-usage.mjs";

const nav = document.querySelector("#nav");
const main = document.querySelector("#main");
const pageHeader = document.querySelector("#header");
const content = document.querySelector("#view");
const editor = document.querySelector("#editor");
const status = document.querySelector("#status");
const footer = document.querySelector("#sidebar-footer");
const portable = Boolean(document.querySelector('meta[name="daymark-portable"]'));
const depthPreference = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");

let today = dateKey();
let selectedDay = null;
let activityDay = null;
let trainingSide = "front";
let taskDraft = "";
let state;
let database;
let account;
let service = "checking";
let registration = true;
let googleAvailable = false;
let emailAvailable = false;
let passwordSignup = false;
let browserSession = false;
let activitySync = false;
let syncText = "";
let flight;
let signingOut = false;
let channel;
let offset = 0;
let statusTimer;
let dialogAction;
let dialogTrigger;
let depthFrame = 0;

const skyModes = { dawn: "Dawn", day: "Daylight", dusk: "Dusk", night: "Night" };
const skySelect = document.querySelector("#sky-mode");
function appearancePreference(key) {
  try { return localStorage.getItem("daymark." + key); } catch { return null; }
}
function saveAppearance(key, value) {
  try { localStorage.setItem("daymark." + key, value); } catch { /* Available for this visit. */ }
}
const savedSky = appearancePreference("sky");
skySelect.value = Object.hasOwn(skyModes, savedSky) ? savedSky : "auto";
let sceneryPaused = appearancePreference("sceneryPaused") === "true";

function updateLight() {
  const hour = new Date().getHours();
  const local = hour < 5 || hour >= 21 ? "night" : hour < 8 ? "dawn" : hour < 17 ? "day" : "dusk";
  const light = skySelect.value === "auto" ? local : skySelect.value;
  document.documentElement.dataset.light = light;
  document.documentElement.dataset.sceneryPaused = String(sceneryPaused);
  document.querySelector("#sky-label").textContent = skyModes[light];
  const chromeColor = { dawn: "#453e47", day: "#14382e", dusk: "#483543", night: "#192737" };
  document.querySelector('meta[name="theme-color"]').content = chromeColor[light];
  content.querySelector(".scenery-toggle")?.setAttribute("aria-pressed", String(sceneryPaused));
}
skySelect.addEventListener("change", () => {
  saveAppearance("sky", skySelect.value);
  updateLight();
});
updateLight();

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
  document.body.dataset.view = view;
  document.title = `${views[view]} · Daymark`;
  nav.innerHTML = navigation(view);
  footer.innerHTML = sidebar(state.demo, account);
  pageHeader.innerHTML = header(view, today, state.demo, selectedDay ?? today);
  const pages = {
    today: () => todayView(state, today, selectedDay ?? today, trainingSide),
    quick: () => quickView(state, today),
    week: () => weekView(state, today, offset),
    progress: () => progressView(state, today, offset, { activitySync, browserSession, activityDay }),
    goals: () => goalsView(state,today),
    settings: () => settingsView(state.demo, { account, service, registration, googleAvailable, emailAvailable, passwordSignup, browserSession, syncText }),
  };
  content.innerHTML = pages[view]();
  updateLight();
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
    if (!database || signingOut) throw new Error("Storage unavailable");
    const active = account;
    const commandFor = (workspace) => typeof change === "function" ? change(workspace) : change;
    if (active) {
      const result = await accountTransaction(database, active.id, (record) => {
        const command = commandFor(projectAccount(record));
        if (command) {
          applyCommand(projectAccount(record), command);
          const edit = { id: crypto.randomUUID(), command };
          if (!nextBatch([edit]).length) throw new Error("Edit is too large to sync");
          record.batch.push(edit);
        }
        return record;
      });
      if (account?.id === active.id) {
        state = projectAccount(result);
        syncText = "Saved here · waiting to sync";
        void syncAccount();
      }
    } else {
      const result = await transact(database, (workspace) => {
        const command = commandFor(workspace);
        return command ? applyCommand(workspace, command) : workspace;
      });
      if (!account) state = result;
    }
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
    return update({ type: "habit-save", id: id ?? uuid(), day: dateKey(), name, kind: data.get("kind"),
      goalId: data.get("goalId"), days: daysSelected, create: !habit }, habit ? "Habit updated." : "Habit added.");
  });
}

function uuid() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, "0")).join("-");
}

function editGoal(id, asBook = false) {
  const goal = state.goals.find((item) => item.id === id);
  showDialog(asBook ? "Add a book" : goal ? "Edit goal" : "Add a goal", `
    <label class="field">${asBook ? "Book title" : "Goal name"}<input name="name" maxlength="80" required autofocus value="${escape(goal?.name ?? "")}"></label>
    <div class="field-pair">
      <label class="field">${asBook ? "Current page" : "Current"}<input type="number" name="current" min="0" max="1000000" step="${asBook ? 1 : "any"}" required value="${goal?.current ?? 0}"></label>
      <label class="field">${asBook ? "Total pages" : "Target"}<input type="number" name="target" min="${asBook ? 1 : 0.01}" max="1000000" step="${asBook ? 1 : "any"}" required value="${goal?.target ?? ""}"></label>
    </div>
    ${asBook ? '<input type="hidden" name="unit" value="pages">' : `<label class="field">Unit (optional)<input name="unit" maxlength="24" value="${escape(goal?.unit ?? "")}" placeholder="e.g. books"></label>`}
    ${dialogButtons(asBook ? "Add book" : goal ? "Save goal" : "Add goal", goal ?
      `<button class="button danger" type="button" data-action="delete-goal" data-id="${id}">Delete goal</button>` : "")}`, (data) => {
    const name = data.get("name").trim();
    if (!name) { showError("Enter a goal name."); return false; }
    const values = { name, current: Number(data.get("current")), target: Number(data.get("target")), unit: data.get("unit").trim() };
    if (asBook && values.current > values.target) { showError("Current page exceeds the book length."); return false; }
    return update({ type: "goal-save", id: id ?? uuid(), create: !goal, ...values }, goal ? "Goal updated." : "Goal added.");
  });
}

function deleteItem(type, id) {
  if (type === "habit") {
    confirmChange("Delete habit?", "This deletes the habit and its check-in history.", "Delete habit", () =>
      update({ type: "habit-remove", id }, "Habit deleted."));
  } else {
    confirmChange("Delete goal?", "Your linked habits will stay in your workspace.", "Delete goal", () =>
      update({ type: "goal-remove", id }, "Goal deleted."));
  }
}

async function exportBackup() {
  try {
    const current = state;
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
    confirmChange("Restore backup?", account
      ? "This replaces your synced workspace across your devices with the contents of the backup."
      : "This replaces your current workspace with the contents of the backup.",
      "Restore", () => update({ type: "workspace-restore", data: backup }, "Backup restored."));
  } catch {
    notice("That file isn’t a valid Daymark backup.");
  }
}

async function importSiteUsage(input) {
  const file = input.files[0];
  input.value = "";
  if (!file) return;
  try {
    if (file.size > 1_500_000) throw new Error("File too large");
    const payload = JSON.parse(await file.text());
    const rows = payload?.format === "daymark-site-usage-v1" && readUsage(payload.rows);
    if (!rows?.length) throw new Error("Missing activity");
    const sites = [...new Set(rows.map((row) => row.site))].sort();
    const where = account ? "These totals will sync to your signed-in devices." : "These totals will be saved in this browser.";
    const active = account?.id;
    confirmChange("Import browser activity?", `Import totals for ${sites.length} ${sites.length === 1 ? "site" : "sites"} across ${new Set(rows.map((row) => row.day)).size} days. ${where}`,
      "Import totals", () => {
        if (account?.id !== active) { showError("Your workspace changed. Select the file again."); return false; }
        return update({type:"site-usage-import",id:uuid(),rows}, "Browser activity imported.");
      });
  } catch {
    notice("Choose a Daymark Site Activity export with saved totals.");
  }
}

function addSiteUsage() {
  showDialog("Log activity", `
    <label class="field">Website<input name="site" list="usage-sites" required maxlength="253" autofocus placeholder="youtube.com"></label>
    <datalist id="usage-sites"><option value="youtube.com"><option value="instagram.com"><option value="khanacademy.org"><option value="coursera.org"></datalist>
    <label class="field">Date<input type="date" name="day" value="${dateKey()}" max="${dateKey()}" required></label>
    <div class="field-pair"><label class="field">Minutes<input type="number" name="minutes" min="0" max="1440" step="1" value="0" required></label>
    <label class="field">Lessons completed<input type="number" name="lessons" min="0" max="1000" step="1" value="0" required></label></div>
    ${dialogButtons("Save activity")}`, (data) => {
    const site = siteHost(data.get("site"));
    if (!site) { showError("Enter a website domain, such as youtube.com."); return false; }
    const row = {device:crypto.randomUUID(), day:data.get("day"), site,
      seconds:Number(data.get("minutes"))*60, lessons:Number(data.get("lessons"))};
    if (!readUsage([row]) || row.day > dateKey()) { showError("Enter minutes or lessons for today or an earlier date."); return false; }
    return update({type:"site-usage-import",id:uuid(), rows:[row]}, "Activity logged.");
  });
}

async function pairActivity(source) {
  try {
    const {code} = await api("activity/pair",{account:account?.id,source});
    const label = source === "android" ? "Android" : "browser";
    showDialog(`Pair ${label} tracker`, `<p>${source === "android"
      ? 'Long-press the Daymark app icon and open App activity sync, or <a href="intent://usage#Intent;scheme=daymark;package=io.github.aryanyadav215.daymark;end">open Android sync settings</a>.'
      : "Open the Daymark Site Activity extension and choose Account sync."}</p>
      <p>Use this server and one-time code. The code expires in ten minutes.</p>
      <p><strong>${escape(location.origin)}</strong></p>
      <p class="pair-code"><strong>${escape(code.slice(0,5) + "-" + code.slice(5))}</strong></p>
      ${dialogButtons("Done")}`, () => true);
  } catch (error) { notice(error.message); }
}

async function manageActivity() {
  try {
    const {devices} = await api("activity/devices",{account:account?.id});
    showDialog("Activity trackers", `
      <p>Pair a tracker to send daily totals to this account automatically.</p>
      <div class="row-actions"><button type="button" class="button ghost" data-action="pair-activity" data-key="browser">Pair browser</button>
      <button type="button" class="button ghost" data-action="pair-activity" data-key="android">Pair Android</button></div>
      ${devices.length ? `<ul class="site-breakdown">${devices.map(({device,source}) => `<li>
        <span>${source === "android" ? "Android" : "Browser"} · ${escape(device.slice(-6))}</span>
        <button type="button" class="button ghost" data-action="revoke-activity" data-key="${escape(device)}">Disconnect</button>
      </li>`).join("")}</ul>` : "<p>No trackers paired yet.</p>"}${dialogButtons("Done")}`, () => true);
  } catch (error) { notice(error.message); }
}

function changeDay(day) {
  if (day > today) return;
  taskDraft = "";
  selectedDay = day === today ? null : day;
  render(true);
}

function selectActivityDay(button) {
  activityDay = button.dataset.key;
  const active = content.querySelector('.usage-chart [aria-pressed="true"]');
  active?.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-pressed", "true");
  const detail = content.querySelector("#activity-detail");
  detail.innerHTML = progressDayDetail(state, activityDay);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const motion = { duration: 430, easing: "cubic-bezier(.2,.75,.2,1)" };
  for (const bar of button.querySelectorAll(".usage-track i")) {
    bar.getAnimations().forEach(animation => animation.cancel());
    bar.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], motion);
  }
  for (const bar of detail.querySelectorAll(".day-meter i")) {
    bar.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], motion);
  }
}

async function adjustMetric(id, direction) {
  const saved = await update({ type: "metric-edit", id, day: selectedDay ?? today, relative: true,
    amount: direction * metrics[id].step });
  if (saved) document.querySelector(`.metric.${id}`)?.classList.add("changed");
}

async function toggleHabit(id, day) {
  let completed = false;
  const previous = content.querySelector(".pin")?.getBoundingClientRect();
  const saved = await update((current) => {
    const habit = current.habits.find((item) => item.id === id);
    if (habit && canLog(habit, day, dateKey())) {
      completed = !habit.logs.includes(day);
      return { type: "habit-check", id, day, done: completed };
    }
  });
  if (saved && completed) {
    const button = Array.from(content.querySelectorAll('.check[aria-pressed="true"]')).find(
      (item) => item.dataset.id === id && item.dataset.key === day,
    );
    button?.classList.add("just-checked");
    if ((selectedDay ?? today) === day) content.querySelector(".pin")?.classList.add("progress-updated");
  }
  const pin = content.querySelector(".pin");
  if (saved && previous && pin && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const next = pin.getBoundingClientRect();
    pin.animate([{transform:`translate(${previous.x-next.x}px,${previous.y-next.y}px)`},{transform:"translate(0,0)"}],
      {duration:500,easing:"cubic-bezier(.2,.8,.2,1)"});
  }
}

function editMetric(id) {
  const {label, unit, limit, step} = metrics[id];
  const key = selectedDay ?? today;
  showDialog(`Log ${label.toLowerCase()}`, `<label class="field">${unit}<input name="amount" type="number" min="0" max="${limit}" step="${step}" required autofocus value="${dayEntry(state, key)[id]}"></label>${dialogButtons("Save")}`,
    (data) => update({ type: "metric-edit", id, day: key, amount: Number(data.get("amount")) }));
}

function captureDay(day, planning = false) {
  showDialog(planning ? "Plan your day" : "Plan or log a sentence", `
    <label class="field">${formatDay(day)}<textarea name="sentence" rows="3" maxlength="800" required autofocus
      placeholder="${planning ? "Walk at 8am, write at 10am, lunch at noon" : "Drank 2 glasses of water, squats 3×8 at 40 kg, call Sam at 4pm"}"></textarea></label>
    ${dialogButtons("Review entries")}`, (data) => {
      const items = parseSentence(data.get("sentence"));
      if (!items.length || items.length > 16 || items.some((item) => item.text.length > 80)) {
        showError("Use up to 16 short entries, each under 81 characters."); return false;
      }
      showDialog("Review entries", items.map((item, index) => `<div class="capture-row">
        <label class="field">Entry ${index + 1}<input name="text${index}" maxlength="80" required value="${escape(item.text)}"></label>
        <label class="field">Save to<select name="kind${index}">${Object.entries(planning ? {task: categories.task} : categories)
          .map(([kind,label]) => `<option value="${kind}" ${kind === item.kind ? "selected" : ""}>${label}</option>`).join("")}</select></label></div>`).join("") + dialogButtons("Save entries"), (form) => {
        const entries = items.map((_, i) => {
          const kind = form.get("kind" + i), text = form.get("text" + i).trim();
          return {id: uuid(), kind, text, ...(Object.hasOwn(metrics, kind) ? {amount: quantity(kind, text)} : {}),
            ...(kind === "workout" ? workoutSets(text) : {})};
        });
        for (const entry of entries) {
          if (!entry.text) { showError("Give each entry a description."); return false; }
          if (Object.hasOwn(metrics, entry.kind)) {
            const {limit, step, unit} = metrics[entry.kind];
            if (!entry.amount || entry.amount > limit || !Number.isInteger(entry.amount / step)) {
              showError(`Include the amount in ${unit}, for example “2 ${unit}”.`); return false;
            }
          }
        }
        return update({type: "day-capture", day, id: uuid(), items: entries}, "Entries saved.");
      });
      return false;
    });
}

function writeNote(id, day) {
  const title = id === "letter" ? "Letter to my future self" : id === "reflection" ? "Weekly reflection" : "Day’s focus";
  showDialog(title, `<label class="field">${id === "letter" ? "What do you want to remember this December?" : id === "reflection" ? "What would you change next week?" : "What matters most today?"}
    <textarea name="note" autofocus maxlength="320" rows="3">${escape(dayEntry(state,day)[id] ?? "")}</textarea></label>${dialogButtons("Save")}`,
    (data) => update({type:"journal-note", day, id, text:data.get("note").trim()}, "Saved."));
}

function replayWeek(day) {
  const progress = dayProgress(state.habits,day);
  const entry = dayEntry(state,day);
  showDialog(formatDay(day), `<div class="replay-print"><strong>${progress.percent}%</strong><span>${progress.done} of ${progress.total} habits</span></div>
    <p>${entry.tasks.filter((t) => t.done).length} of ${entry.tasks.length} tasks complete · ${entry.reading} pages read · ${entry.water} glasses of water</p>
    ${entry.intention ? `<p>${escape(entry.intention)}</p>` : ""}
    <ul class="replay-list">${(entry.records ?? []).map((r) => `<li>${categories[r.kind]} · ${escape(r.text)}</li>`).join("")}</ul>
    ${dialogButtons(day >= today || new Date(day + "T12:00:00").getDay() === 0 ? "Finish" : "Next day →")}`, () => {
      if (day >= today || new Date(day + "T12:00:00").getDay() === 0) return true;
      replayWeek(shift(day,1));
      return false;
    });
}

function addStep(id) {
  showDialog("Add a milestone", `<label class="field">Next step<input name="step" maxlength="80" required autofocus></label>
    ${dialogButtons("Save milestone")}`, (data) => {
      const text = data.get("step").trim();
      if (!text) { showError("Enter a milestone."); return false; }
      return update({type:"goal-step", id, stepId:uuid(), text, done:false});
    });
}

function logPages(id) {
  const book = state.goals.find((g) => g.id === id);
  if (!book) return;
  const day = route() === "today" ? selectedDay ?? today : today;
  showDialog("Log pages", `<p>${escape(book.name)} · ${formatDay(day)}</p>
    <label class="field">Pages read<input type="number" name="amount" min="1" max="${Math.min(10000, Math.ceil(book.target-book.current))}" step="1" required autofocus></label>${dialogButtons("Save pages")}`,
    (data) => update({type:"book-progress", id, day, amount:Number(data.get("amount"))}, "Reading progress saved."));
}

function editSet(id, index) {
  const day = selectedDay ?? today;
  const workout = dayEntry(state,day).records?.find((r) => r.id === id);
  const set = workout?.sets?.[index];
  if (!set) return;
  showDialog(`Training · set ${index + 1}`, `<p>${escape(workout.text)}</p><div class="field-pair">
    <label class="field">Reps<input type="number" name="reps" min="1" max="999" required autofocus value="${set.reps}"></label>
    <label class="field">Weight (${workout.unit})<input type="number" name="load" min="0" max="2000" step="any" required value="${set.load}"></label></div>
    <label><input type="checkbox" name="done" ${set.done ? "checked" : ""}> Set complete</label>${dialogButtons("Save set")}`,
    (data) => update({type:"workout-set", day, id, index, set:{reps:Number(data.get("reps")), load:Number(data.get("load")), done:data.has("done")}}));
}

document.addEventListener("input", (event) => {
  if (event.target.closest("#add-task")) taskDraft = event.target.value;
});

content.addEventListener("pointermove", (event) => {
  const hero = event.target.closest("[data-parallax]");
  if (!hero || sceneryPaused || !depthPreference.matches || event.pointerType === "touch") return;
  window.cancelAnimationFrame(depthFrame);
  depthFrame = window.requestAnimationFrame(() => {
    if (!hero.isConnected) return;
    const rect = hero.getBoundingClientRect();
    hero.style.setProperty("--pointer-x", ((event.clientX - rect.left) / rect.width * 2 - 1).toFixed(3));
    hero.style.setProperty("--pointer-y", ((event.clientY - rect.top) / rect.height * 2 - 1).toFixed(3));
  });
});

content.addEventListener("pointerout", (event) => {
  const hero = event.target.closest("[data-parallax]");
  if (!hero || hero.contains(event.relatedTarget)) return;
  window.cancelAnimationFrame(depthFrame);
  hero.style.removeProperty("--pointer-x");
  hero.style.removeProperty("--pointer-y");
});

document.addEventListener("submit", async (event) => {
  if (event.target.id !== "add-task") return;
  event.preventDefault();
  const text = taskDraft.trim();
  if (!text) return;
  const key = selectedDay ?? today;
  taskDraft = "";
  const saved = await update({ type: "task-add", id: uuid(), day: key, text });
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
    "scenery-motion": () => {
      sceneryPaused = !sceneryPaused;
      saveAppearance("sceneryPaused", String(sceneryPaused));
      updateLight();
    },
    "manage-activity": manageActivity,
    "pair-activity": () => pairActivity(key),
    "revoke-activity": async () => {
      try { await api("activity/revoke",{account:account?.id,device:key}); await manageActivity(); }
      catch (error) { showError(error.message); }
    },
    "usage-add": addSiteUsage,
    "usage-setup": () => showDialog("Connect a browser", `<ol class="usage-steps">
      <li>On your computer, download the extension ZIP from Progress and extract it.</li>
      <li>Open <code>chrome://extensions</code> or <code>edge://extensions</code>. Enable <strong>Developer mode</strong>, choose <strong>Load unpacked</strong>, and select the extracted <code>browser-extension</code> folder.</li>
      <li>Open Daymark Site Activity from the Extensions menu and choose which sites to track.</li>
      ${activitySync && browserSession
        ? "<li>In Progress, open <strong>Manage trackers → Pair browser</strong>. Enter this server’s address and the code in the extension’s <strong>Account sync</strong> settings.</li>"
        : "<li>Choose <strong>Export for Daymark</strong> in the extension, then import that file here. For automatic sync, sign in on a Daymark sync server.</li>"}</ol>${dialogButtons("Done")}`, () => true),
    "usage-import": () => document.querySelector("#site-usage-input").click(),
    "usage-remove": () => confirmChange("Remove site activity?", `Remove all saved dates for ${escape(key)} from this workspace.`, "Remove totals",
      () => update({type:"site-usage-remove",id:uuid(),site:key}, "Site activity removed.")),
    capture: () => captureDay(selectedDay ?? today),
    "plan-day": () => captureDay(key, true),
    letter: () => writeNote("letter", key),
    replay: () => replayWeek(key),
    reflection: () => writeNote("reflection", key),
    intention: () => writeNote("intention", selectedDay ?? today),
    "add-book": () => editGoal(undefined, true),
    "book-pages": () => logPages(id),
    "edit-set": () => editSet(id, Number(key)),
    "body-side": () => { trainingSide = key; render(true); },
    "record-remove": () => update({type:"record-remove", id, day:selectedDay ?? today}),
    "select-day": () => changeDay(key),
    "activity-day": () => selectActivityDay(button),
    "inspect-day": () => {
      changeDay(key);
      content.querySelector('.day-chip[aria-pressed="true"]')?.focus({ preventScroll: true });
      main.scrollIntoView({ block: "start" });
    },
    "day-prev": () => changeDay(shift(selectedDay ?? today, -1)),
    "day-next": () => changeDay(shift(selectedDay ?? today, 1)),
    "day-today": () => changeDay(today),
    "jump-to-habits": () => {
      const heading = content.querySelector("#habit-title");
      heading?.scrollIntoView({ block: "center" });
      heading?.focus({ preventScroll: true });
    },
    "metric-up": () => adjustMetric(id, 1),
    "metric-down": () => adjustMetric(id, -1),
    "metric-edit": () => editMetric(id),
    "quick-water": () => update({ type: "metric-edit", id: "water", day: today, amount: 1, relative: true }),
    "task-toggle": () => update((current) => {
      const day = key ?? selectedDay ?? today;
      const task = dayEntry(current, day).tasks.find((item) => item.id === id);
      return task && { type: "task-done", id, day, done: !task.done };
    }),
    "task-remove": () => update({ type: "task-remove", id, day: key ?? selectedDay ?? today }),
    "sign-up": () => passwordSignup ? passwordSignupDialog() : emailDialog(true),
    "sign-in": signInDialog,
    "sign-out": signOut,
    "add-email": () => emailDialog(false),
    "google-sign-in": () => startGoogle("sign-in").catch((error) => notice(error.message)),
    "google-link": linkGoogleDialog,
    "delete-account": deleteAccountDialog,
    "sync-now": () => syncAccount(),
    "pair-watch": () => watchCode(),
    "unpair-watches": () => confirmChange("Disconnect watches?", "This disconnects every watch paired to your account.", "Disconnect", async () => {
      try { await api("unpair", { account: account?.id }); notice("Watches disconnected."); return true; }
      catch (error) { showError(error.message); return false; }
    }),
    "edit-habit": () => editHabit(id),
    "edit-goal": () => editGoal(id),
    "add-step": () => addStep(id),
    "toggle-step": () => update((workspace) => {
      const step = workspace.goals.find((g) => g.id === id)?.steps?.find((s) => s.id === key);
      return step && {type:"goal-step", id, stepId:key, text:step.text, done:!step.done};
    }),
    "delete-habit": () => deleteItem("habit", id),
    "delete-goal": () => deleteItem("goal", id),
    "prev-week": () => { offset--; render(true); },
    "next-week": () => { offset++; render(true); },
    toggle: () => toggleHabit(id, key),
    fresh: () => confirmChange("Start your journal?", "Replace this sample workspace and any edits in it with your own blank journal on this device.",
      "Start my journal", () => update({ type: "workspace-restore", data: emptyState() }, "Your journal is ready.")),
    export: exportBackup,
    import: () => document.querySelector("#backup-input").click(),
    close: () => editor.close(),
  };
  actions[action]?.();
});

document.addEventListener("change", (event) => {
  if (event.target.id === "backup-input") importBackup(event.target);
  if (event.target.id === "site-usage-input") importSiteUsage(event.target);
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
    const active = account;
    try {
      const next = active ? projectAccount(await accountTransaction(database, active.id)) : await transact(database);
      if (active !== account) return;
      state = next;
    }
    catch { return; }
  }
  render(true);
}

async function useAccount(active) {
  account = active;
  syncText = account ? "Connecting…" : "";
  await refresh();
}

async function discoverSync() {
  if (!database) return;
  try {
    const status = await api("status");
    if (status.version !== 1) throw new Error("Unknown sync service");
    service = "available";
    registration = status.registration;
    googleAvailable = status.google === true;
    emailAvailable = status.email === true;
    passwordSignup = status.passwordSignup === true;
    browserSession = Boolean(status.account);
    activitySync = status.activitySync === true;
    if (status.account) {
      if (account?.id !== status.account.id) {
        rememberAccount(status.account);
        await useAccount(status.account);
      } else {
        account = status.account;
        rememberAccount(status.account);
      }
      await syncAccount();
    } else if (account) {
      syncText = "Sign in again to send your saved edits";
    }
  } catch (error) {
    service = error.status === 404 ? "static" : "offline";
    if (account) syncText = "Offline · edits stay on this device";
  }
  render(true);
}

function syncAccount() {
  const active = account;
  if (!active || !database) return Promise.resolve(false);
  if (flight) return flight.then(() => false);
  flight = (async () => {
    try {
      while (account?.id === active.id) {
        const record = await accountTransaction(database, active.id);
        const batch = nextBatch(record.batch);
        const response = await api("sync", { account: active.id, batch, knownRevision: record.revision });
        if (response.unchanged && !record.batch.length && syncText === "Synced") return true;
        const next = await accountTransaction(database, active.id, (current) => acceptSync(current, response, batch));
        if (account?.id !== active.id) return false;
        const wasChanged = record.revision !== next.revision || batch.length > 0;
        state = projectAccount(next);
        const nextMessage = next.batch.length ? "Syncing saved edits…" : "Synced";
        if (wasChanged) channel?.postMessage("refresh");
        if (wasChanged || syncText !== nextMessage) {
          syncText = nextMessage;
          render(true);
        }
        if (!next.batch.length) return true;
      }
    } catch (error) {
      if (account?.id === active.id) {
        const message = error.status === 401 || error.status === 409
          ? "Sign in again to send your saved edits"
          : error.status ? "Sync paused · edits stay on this device" : "Offline · edits stay on this device";
        if (syncText !== message) {
          syncText = message;
          render(true);
        }
      }
    }
    return false;
  })().finally(() => { flight = undefined; });
  return flight;
}

async function completeSignIn(profile) {
  rememberAccount(profile);
  await useAccount(profile);
  await discoverSync();
}

function signInDialog() {
  showDialog("Sign in", `
    <label class="field">Email or existing username<input name="identifier" autocomplete="username" autocapitalize="none" maxlength="254" required autofocus></label>
    <label class="field">Password<input type="password" name="password" autocomplete="current-password" minlength="12" maxlength="128" required></label>
    ${dialogButtons("Sign in")}`, async (data) => {
    try {
      const result = await api("login", { identifier: data.get("identifier"), password: data.get("password") });
      await completeSignIn(result.account);
      return true;
    } catch (error) {
      showError(error.message);
      return false;
    }
  });
}

async function registerAccount(data, credentials) {
  const { account: profile } = await api("register", {
    ...credentials, password: data.get("password"), username: data.get("username"),
    workspace: data.has("copy") ? state : undefined,
  });
  await completeSignIn(profile);
}

function passwordSignupDialog() {
  showDialog("Create account", `
    <label class="field">Email<input type="email" name="email" autocomplete="email" maxlength="254" required autofocus></label>
    <label class="field">Username<input name="username" maxlength="32" required></label>
    <label class="field">Password<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <p>Sign in with your email and password. Save your password. Daymark doesn’t send password reset emails.</p>
    <label><input type="checkbox" name="copy"> Copy this device’s current workspace</label>
    ${dialogButtons("Create account")}`, async (data) => {
    try {
      await registerAccount(data, { email: data.get("email") });
      return true;
    } catch (error) {
      showError(error.message);
      return false;
    }
  });
}

function emailDialog(create) {
  const title = create ? "Create account" : account?.email ? "Verify sign-in email" : "Add sign-in email";
  const active = account?.id;
  const sendCode = async (data) => {
    try {
      const email = data.get("email");
      const { challenge } = await api("email/start", { email, purpose: create ? "register" : "link", account: active });
      if (editor.open && dialogAction === sendCode) confirmEmail(title, create, active, email, challenge);
    } catch (error) {
      if (editor.open && dialogAction === sendCode) showError(error.message);
    }
    return false;
  };
  showDialog(title, `<label class="field">Email<input type="email" name="email" autocomplete="email" maxlength="254" value="${escape(create ? "" : account?.email ?? "")}" required autofocus></label>
    ${dialogButtons("Send confirmation code")}`, sendCode);
}

function confirmEmail(title, create, active, email, challenge) {
  showDialog(title, `
    <p>Enter the eight-digit code sent to <strong>${escape(email)}</strong>. It expires in 10 minutes.</p>
    <label class="field">Confirmation code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" maxlength="8" required autofocus></label>
    ${create ? '<label class="field">Username<input name="username" maxlength="32" required></label><p>Usernames can be shared. Use your email to sign in.</p>' : ""}
    <label class="field">Password<input type="password" name="password" autocomplete="${create ? "new-password" : "current-password"}" minlength="12" maxlength="128" required></label>
    ${create ? '<label><input type="checkbox" name="copy"> Copy this device’s current workspace</label>' : ""}
    ${dialogButtons(title, `<button class="button ghost" type="button" data-action="${create ? "sign-up" : "add-email"}">Start over</button>`)}`, async (data) => {
    const proof = { challenge, code: data.get("code") };
    try {
      if (create) {
        await registerAccount(data, proof);
      } else {
        await api("account/email", { ...proof, password: data.get("password"), account: active });
        await discoverSync();
        notice("Email verified. You can use it to sign in.");
      }
      return true;
    } catch (error) {
      showError(error.message);
      return false;
    }
  });
}

async function signOut() {
  if (!account || signingOut) return;
  const active = account;
  signingOut = true;
  try {
    if (flight) await flight;
    const record = await accountTransaction(database, active.id);
    if (record.batch.length && !(await syncAccount())) {
      notice("Connect and finish syncing before signing out, or export a backup.");
      return;
    }
    await api("logout", { account: active.id });
    if (cachedAccount()?.id === active.id) rememberAccount(null);
    await accountTransaction(database, active.id, (current) => current.batch.length ? current : null);
    if (account?.id === active.id) await useAccount(null);
    browserSession = false;
    render(true);
    notice("Signed out on this device.");
  } catch (error) {
    notice(error.message);
  } finally {
    signingOut = false;
  }
}

const rememberDeletion = "daymark-google-delete";
const accountNotices = {
  "google-signed-in": "Signed in with Google.",
  "google-linked": "Google is linked to your Daymark account.",
  "google-in-use": "This Google account or its email is already associated with another Daymark account.",
  "google-link-required": "An account already uses this email. Sign in to Daymark first, then choose Link Google in Settings.",
  "google-verify-email": "Verify your email by creating a Daymark account, then choose Link Google in Settings.",
  "google-registration-closed": "New accounts are closed. Sign in to an existing Daymark account.",
  "google-expired": "This sign-in expired. Try again from Settings.",
  "google-cancelled": "Google sign-in cancelled.",
  "google-failed": "Google sign-in couldn’t finish. Try again from Settings.",
  "google-mismatch": "Choose the Google account linked to this Daymark account.",
  "account-deleted": "Your Daymark account and synced data were deleted.",
};

async function startGoogle(purpose, password) {
  const { url } = await api("google/start", { purpose, account: account?.id, password });
  if (purpose === "delete") sessionStorage.setItem(rememberDeletion, account.id);
  location.assign(url);
}

function linkGoogleDialog() {
  showDialog("Link Google", `<p>Confirm your Daymark password, then choose your Google account.</p>
    <label class="field">Daymark password<input name="password" type="password" autocomplete="current-password" required autofocus></label>
    ${dialogButtons("Continue to Google")}`, async (data) => {
    try {
      await startGoogle("link", data.get("password"));
      return true;
    } catch (error) {
      showError(error.message);
      return false;
    }
  });
}

async function clearDeletedAccount(id) {
  if (cachedAccount()?.id === id) rememberAccount(null);
  if (database) await accountTransaction(database, id, () => null);
  if (account?.id === id) await useAccount(null);
  browserSession = false;
  render(true);
}

async function handleAccountResult() {
  const url = new URL(location.href);
  const result = url.searchParams.get("account_action");
  if (!Object.hasOwn(accountNotices, result)) return;
  url.searchParams.delete("account_action");
  history.replaceState(null, "", url);
  const deleteId = sessionStorage.getItem(rememberDeletion);
  sessionStorage.removeItem(rememberDeletion);
  if (result === "account-deleted" && deleteId) {
    const status = await api("status").catch(() => null);
    if (status && status.account?.id !== deleteId) await clearDeletedAccount(deleteId);
  }
  notice(accountNotices[result]);
}

function deleteAccountDialog() {
  const active = account;
  if (!active) return;
  const googleOnly = active.passwordEnabled === false;
  const confirm = googleOnly
    ? '<p>Confirm with your linked Google account.</p>'
    : '<label class="field">Daymark password<input name="password" type="password" autocomplete="current-password" required autofocus></label>';
  showDialog("Delete Daymark account", `<p>This permanently deletes your synced habits, goals, daily logs, and watch connections. Export a backup first if you want a copy.</p>
    ${confirm}${dialogButtons(googleOnly ? "Confirm with Google" : "Delete account")}`, async (data) => {
    try {
      if (googleOnly) {
        await startGoogle("delete");
        return true;
      }
      await api("account/delete", { account: active.id, password: data.get("password") });
      await clearDeletedAccount(active.id);
      notice(accountNotices["account-deleted"]);
      return true;
    } catch (error) {
      showError(error.message);
      return false;
    }
  });
}

async function watchCode() {
  try {
    const { code } = await api("pair", { account: account?.id });
    const formatted = code.slice(0, 5) + "-" + code.slice(5);
    showDialog("Pair a watch", `<p>Enter this server address and code in Daymark on your watch. The code works once and expires in 10 minutes.</p>
      <p><strong>${escape(location.origin)}</strong></p>
      <p class="pair-code"><strong>${escape(formatted)}</strong></p>
      <div class="dialog-actions"><button class="button primary" type="button" data-action="close">Done</button></div>`,
      () => false);
  } catch (error) { notice(error.message); }
}

try {
  database = await openStore(portable ? "portable:" + location.pathname : undefined);
  account = portable ? null : cachedAccount();
  state = account ? projectAccount(await accountTransaction(database, account.id)) : await transact(database);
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
  if (!document.hidden) {
    updateLight();
    void refresh();
    if (account) void syncAccount();
  }
});
window.setInterval(() => {
  if (!document.hidden) updateLight();
  if (dateKey() !== today) refresh();
}, 30000);
window.setInterval(() => {
  if (account && !document.hidden && navigator.onLine) void syncAccount();
}, 8000);
if (portable) {
  service = "static";
  render();
} else {
  window.addEventListener("online", discoverSync);
  window.addEventListener("storage", (event) => {
    if (event.key === activeAccount) void useAccount(cachedAccount()).then(discoverSync);
  });
  void handleAccountResult().finally(discoverSync);
}

if (!portable && "serviceWorker" in navigator && isSecureContext) {
  navigator.serviceWorker.register("./sw.js").catch((error) => {
    console.warn("Daymark’s offline cache could not be initialized.", error);
  });
}
