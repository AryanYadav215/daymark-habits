import {
  dayEntry, dayProgress, formatDay, formatNumber, formatRange, fromKey, isDue, KINDS, metrics, scheduleAt, scheduleLabel,
  streak, WEEKDAYS, weekOf,
} from "./model.mjs";
import { categories, muscleGroup, taskTime } from "./capture.mjs";
import { duration, summarizeUsage } from "./site-usage.mjs";

const shapes = {
  today: '<rect x="3.5" y="5.5" width="17" height="15" rx="2"/><path d="M7 3v5m10-5v5M4 10h16m-11 5h6"/>',
  week: '<rect x="3.5" y="5.5" width="17" height="15" rx="2"/><path d="M7 3v5m10-5v5M4 10h16m-9 4v3m4-3v3"/>',
  goals: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 4v4m8 2v4m-5 2v4"/>',
  shield: '<path d="M12 3l7 3v5c0 4-2.8 7-7 10-4.2-3-7-6-7-10V6z"/><path d="m9 12 2 2 4-4"/>',
  external: '<path d="M13 5h6v6m-1-5-8 8"/><path d="M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  edit: '<path d="m13 6 5 5m-13 3-1 5 5-1 10-10-4-4z"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  progress: '<path d="M4 4v16h16M8 15l4-5 3 2 5-7"/>',
  book: '<path d="M12 6c-3-2-6-2-9-1v13c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zm0 0v13"/>',
  drop: '<path d="M12 3c3 4 6.5 7.5 6.5 11A6.5 6.5 0 1 1 5.5 14C5.5 10.5 9 7 12 3Z"/><path d="M9 14c0 1.5.8 2.5 2 3"/>',
  spark: '<path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  flame: '<path d="M13 3c1 5 6 6.5 6 12a7 7 0 1 1-14 0c0-3 1.6-5 3-6 .2 2 1 3 2 3 0-4 2-6 3-9z"/><path d="M12 13c2 2 3 3 3 5a3 3 0 0 1-6 0c0-2 1-3 3-5z"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
};

const mainViews = { today: "Today", week: "This week", progress: "Progress", goals: "Goals", settings: "Settings" };
export const views = { ...mainViews, quick: "Quick log" };
export const sourceUrl = "https://github.com/AryanYadav215/daymark-habits";

export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
}

const replacements = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escape = (value) => String(value).replace(/[&<>"']/g, (character) => replacements[character]);

export function navigation(view) {
  return Object.entries(mainViews).map(([key, label]) => `
    <a class="nav-link" href="#${key}" ${key === view ? 'aria-current="page"' : ""}>
      ${icon(key)} <span>${label}</span>
    </a>`).join("");
}

export function sidebar(demo, account) {
  return `
    <div class="local-note">${icon("shield")} ${account ? escape(account.username) : demo ? "Sample workspace" : "Saved on this browser"}</div>
    <a class="source-link" href="${sourceUrl}" title="Source on GitHub" aria-label="Source on GitHub">${icon("external")}</a>`;
}

export function header(view, today, demo, day = today) {
  const action = { today:"habit", week:"habit", goals:"goal" }[view];
  return `
    <div><h1>${view === "today" ? "Field journal" : views[view]}</h1></div>
    <div class="header-actions">
      ${view === "today" ? `<div class="date-switch">
        <button data-action="day-prev" aria-label="Previous day">${icon("left")}</button>
        <button data-action="day-today" title="Return to today">${day === today ? "Today" : fromKey(day).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</button>
        <button data-action="day-next" aria-label="Next day" ${day === today ? "disabled" : ""}>${icon("right")}</button></div>` : ""}
      ${demo && view === "today" ? '<button class="button ghost" data-action="fresh">Start my journal</button>' : ""}
      ${view === "progress" ? '<button class="button primary" data-action="usage-add">Log activity</button>' : ""}
      ${action ? `<button class="button primary" data-action="edit-${action}">${icon("plus")} Add ${action}</button>` : ""}
    </div>`;
}

function editButton(type, item) {
  return `<button class="button icon-only" data-action="edit-${type}" data-id="${item.id}" aria-label="Edit ${escape(item.name)}">${icon("edit")}</button>`;
}

function checkButton(habit, key, today) {
  const pressed = habit.logs.includes(key);
  return `<button class="check" data-action="toggle" data-id="${habit.id}" data-key="${key}"
    aria-pressed="${pressed}" aria-label="${escape(habit.name)}, ${formatDay(key)}"
    ${key > today ? "disabled" : ""}>${icon("check")}</button>`;
}

function habitRow(habit, today, goals) {
  const [, symbol, accent] = KINDS[habit.kind];
  const goal = goals.find(({ id }) => id === habit.goalId);
  const details = [scheduleLabel(scheduleAt(habit, today)), goal?.name].filter(Boolean);
  return `<div class="habit-row">
    <span class="habit-symbol accent-${accent}">${icon(symbol)}</span>
    <div><span class="habit-name">${escape(habit.name)}</span>
    <span class="habit-meta">${escape(details.join(" · "))}</span></div>
    ${editButton("habit", habit)}${checkButton(habit, today, today)}
  </div>`;
}

function dayStrip(habits, today, selectedDay) {
  return `<div class="day-strip" role="group" aria-label="Choose a day">
    ${weekOf(selectedDay).map((key, index) => {
      const { done, total, percent } = dayProgress(habits, key);
      const upcoming = key > today;
      return `<button class="day-chip" type="button" data-action="select-day" data-key="${key}"
        aria-label="${formatDay(key)}, ${upcoming ? "upcoming" : `${done} of ${total} habits complete`}"
        aria-pressed="${key === selectedDay}" ${key === today ? 'aria-current="date"' : ""} ${upcoming ? "disabled" : ""}>
        <span aria-hidden="true">${WEEKDAYS[index][1]}</span><strong aria-hidden="true">${Number(key.slice(-2))}</strong>
        <span class="day-chip-progress" aria-hidden="true" style="--value:${upcoming ? 0 : percent}%"></span>
      </button>`;
    }).join("")}
  </div>`;
}

function weeklyCard(habits, today, selectedDay) {
  const week = weekOf(today);
  const progress = week.map((key) => dayProgress(habits, key));
  const completed = progress.reduce((sum, day, index) => sum + (week[index] <= today ? day.done : 0), 0);
  return `<section class="panel" aria-labelledby="snapshot-title">
    <div class="panel-head"><div><h2 id="snapshot-title">Weekly snapshot</h2><p>${formatRange(week)}</p></div>
      <a class="text-button" href="#week">View week</a></div>
    <div class="week-card-body">
      <div class="week-stat"><strong>${completed}</strong><span>check-ins this week</span></div>
      <div class="chart">${week.map((key, index) => {
        const { percent, done, total } = progress[index];
        return `<button class="chart-day ${key === today ? "is-today" : ""}" data-action="inspect-day" data-key="${key}" ${key > today ? "disabled" : ""}
          aria-pressed="${key === selectedDay}" title="${formatDay(key)} · ${done}/${total}"
          aria-label="View ${formatDay(key)}, ${key > today ? "upcoming" : `${done} of ${total} habits`}">
          <span class="chart-value" aria-hidden="true">${done}/${total}</span>
          <span class="chart-track" aria-hidden="true"><span class="chart-fill" style="--value:${key > today ? 0 : percent}"></span></span>
          <span aria-hidden="true">${WEEKDAYS[index][1]}</span>
        </button>`;
      }).join("")}</div>
    </div>
  </section>`;
}

function streakCard(habits, today) {
  const best = habits.map((habit) => ({ name: habit.name, count: streak(habit, today) }))
    .sort((left, right) => right.count - left.count)[0];
  return `<section class="panel streak-card">
    <span class="habit-symbol accent-coral">${icon("flame")}</span>
    <div><strong>${best?.count ? `${best.count} check-in streak` : "Current streak"}</strong>
    <p>${best?.count ? escape(best.name) : "Complete a habit to get started."}</p></div>
  </section>`;
}

function goalCard(goal, habits, editable) {
  const linked = habits.filter((habit) => habit.goalId === goal.id).length;
  const units = goal.unit ? ` ${escape(goal.unit)}` : "";
  return `<div class="goal">
    <div class="goal-top"><div><h3>${escape(goal.name)}</h3>
      <p class="goal-meta">${formatNumber(goal.current)} / ${formatNumber(goal.target)}${units}${linked ? ` · ${linked} linked ${linked === 1 ? "habit" : "habits"}` : ""}</p>
    </div>${editable ? editButton("goal", goal) : ""}</div>
    <progress class="meter" aria-label="${escape(goal.name)} progress" max="${goal.target}" value="${Math.min(goal.current, goal.target)}"></progress>
    ${editable ? `<div class="milestones">${(goal.steps ?? []).map((s) => `<button data-action="toggle-step" data-id="${goal.id}" data-key="${s.id}" aria-pressed="${s.done}"><span aria-hidden="true">${s.done ? "✓" : "○"}</span> ${escape(s.text)}</button>`).join("")}
      <button class="text-button" data-action="add-step" data-id="${goal.id}">Add milestone +</button></div>` : ""}
  </div>`;
}

function goalSection({ goals, habits }, full = false) {
  const items = full ? goals : goals.slice(0, 2);
  return `<section class="panel" aria-labelledby="goals-title">
    <div class="panel-head"><div><h2 id="goals-title">${full ? "Your goals" : "Goal progress"}</h2>
      ${full ? "<p>Set a target and link the habits that support it.</p>" : ""}</div>
      ${full ? "" : '<a class="text-button" href="#goals">View goals</a>'}</div>
    ${items.length ? `<div class="goal-list">${items.map((goal) => goalCard(goal, habits, full)).join("")}</div>`
      : '<p class="empty">Add a goal to give your habits a target. <button class="text-button" data-action="edit-goal">Add a goal</button></p>'}
  </section>`;
}

function metricCard(id, entry) {
  const { label, unit, limit, step, target } = metrics[id];
  const value = entry[id];
  return `<section class="panel metric ${id}" style="--fill:${Math.min(100, value / target * 100)}%">
    <h2>${icon({ water: "drop", sleep: "spark", reading: "book" }[id])} ${label}</h2>
    <div class="metric-reading"><button data-action="metric-edit" data-id="${id}" title="Set exact amount" aria-label="Edit ${label.toLowerCase()} amount">${value}</button><span>/ ${target} ${unit}</span></div>
    <div class="metric-art" aria-hidden="true"><i></i><b></b><em></em></div>
    <div class="metric-footer"><div class="segments" aria-hidden="true"><i></i></div>
      <button data-action="metric-down" data-id="${id}" aria-label="Decrease ${label.toLowerCase()}" ${value === 0 ? "disabled" : ""}>−</button>
      <button data-action="metric-up" data-id="${id}" aria-label="Increase ${label.toLowerCase()}" ${value + step > limit ? "disabled" : ""}>+</button></div>
    </section>`;
}

function sortedTasks(entry) {
  return [...entry.tasks].sort((a, b) => (taskTime(a.text) || "99").localeCompare(taskTime(b.text) || "99"));
}

function planner(entry) {
  const done = entry.tasks.filter((task) => task.done).length;
  return `<section class="panel planner"><div class="panel-head"><h2>Day plan</h2><small>${done} / ${entry.tasks.length} done</small></div>
    ${entry.tasks.length ? `<div class="plan-progress" aria-hidden="true"><span style="width:${done / entry.tasks.length * 100}%"></span></div>` : ""}
    <div class="tasks">${entry.tasks.length ? sortedTasks(entry).map((task) => `<div class="task">
      <button data-action="task-toggle" data-id="${task.id}" aria-pressed="${task.done}"><span>${task.done ? icon("check") : ""}</span>${escape(task.text)}</button>
      <button class="remove-task" data-action="task-remove" data-id="${task.id}" aria-label="Remove ${escape(task.text)}">${icon("close")}</button>
    </div>`).join("") : '<p class="empty">What would you like to get done?</p>'}</div>
    <form id="add-task"><input name="task" required maxlength="80" aria-label="Task name" placeholder="Add a task…" autocomplete="off"><button aria-label="Add task">${icon("plus")}</button></form>
    <button class="capture-launch" data-action="capture">Plan or log a sentence <span aria-hidden="true">↗</span></button>
    </section>`;
}

function ascent(percent) {
  const trail = [[38,92],[49,83],[46,76],[61,66],[57,57],[68,44],[65,40],[72,27],[71,20],[75.8,5]];
  const position = percent / 100 * (trail.length - 1);
  const index = Math.floor(position);
  const start = trail[index], end = trail[index + 1] ?? start;
  const marker = start.map((v, i) => v + (end[i] - v) * (position - index));
  const points = (line) => line.map((pair) => pair.join(",")).join(" ");
  return `<div class="relief" aria-hidden="true"><div class="plate">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none"><polyline class="route-line" points="${points(trail)}"/>
      <polyline class="route-done" points="${points([...trail.slice(0, index + 1), marker])}"/></svg>
    <i class="pin" style="left:${marker[0]}%;top:${marker[1]}%"></i></div></div>`;
}

const bodyRegions = {
  Chest: "M32 40 Q41 35 48 40 L47 51 Q38 54 31 49Z",
  Shoulders: "M31 36 Q23 37 23 53 L31 50 36 39Z",
  Arms: "M23 52 L31 51 27 70 18 88 14 86 20 65Z",
  Core: "M34 54 L47 55 47 77 39 79Z",
  Legs: "M36 84 L48 85 45 106 41 122 37 146 31 147 33 124 31 105Z",
  Back: "M31 40 L47 38 47 63 42 73 35 61Z",
  "Posterior chain": "M36 75 L47 75 47 93 43 107 37 117 33 99Z",
};

function trainingMap(muscles, side) {
  const groups = side === "back" ? ["Shoulders","Arms","Legs","Back","Posterior chain"] : ["Shoulders","Arms","Chest","Core","Legs"];
  return `<div class="training-map"><svg viewBox="0 0 96 154" aria-hidden="true">
    <ellipse cx="48" cy="19" rx="10" ry="13"/><path d="M42 29h12l1 6 10 2 9 9 9 39-5 6-12-22-4-11-2 15 5 25-3 27 3 23-10 1-6-43-1-7-2 7-5 43-10-1 3-23-3-27 5-25-2-15-5 14-11 20-6-6 10-40 9-8 10-2Z"/>
    ${groups.map((group) => `<g class="${muscles.includes(group) ? "worked" : ""}"><path d="${bodyRegions[group]}"/><path transform="translate(96 0) scale(-1 1)" d="${bodyRegions[group]}"/></g>`).join("")}</svg>
    <div><small>Training map</small><strong>${muscles.join(" · ")}</strong><div class="body-sides" role="group" aria-label="Muscle map view">
    ${["front","back"].map((s) => `<button data-action="body-side" data-key="${s}" aria-pressed="${s === side}">${s === "front" ? "Front" : "Back"}</button>`).join("")}</div></div></div>`;
}

function activityLog(entry, side) {
  const records = entry.records ?? [];
  const muscles = [...new Set(records.filter((r) => r.kind === "workout").map((r) => muscleGroup(r.text)))];
  return `<section class="panel logbook"><div class="panel-head"><h2>Activity log</h2><button class="text-button" data-action="capture">Add entry ↗</button></div>
    ${muscles.length ? trainingMap(muscles, side) : ""}
    ${records.length ? `<ul>${records.map((r) => `<li><small>${categories[r.kind]}</small><span>${escape(r.text)}</span><button class="button icon-only" data-action="record-remove" data-id="${r.id}" aria-label="Remove ${escape(r.text)}">${icon("close")}</button>
      ${r.sets ? `<div class="set-list">${r.sets.map((set,i) => `<button data-action="edit-set" data-id="${r.id}" data-key="${i}" aria-label="Edit set ${i+1}, ${set.reps} reps at ${set.load} ${r.unit}, ${set.done ? "complete" : "pending"}">
        <span>${set.done ? "✓" : "○"} Set ${i+1}</span>${set.reps} × ${set.load} ${r.unit}</button>`).join("")}</div>` : ""}</li>`).join("")}</ul>`
      : '<p class="empty">Log a workout, meal, or supplement to start this day’s record.</p>'}</section>`;
}

function bookshelf(state) {
  const books = state.goals.filter((g) => g.unit === "pages");
  return `<section class="panel bookshelf"><div class="panel-head"><h2>Reading shelf</h2><button class="text-button" data-action="add-book">Add book +</button></div>
    ${books.length ? books.map((book) => `<div class="book-spread"><div><small>Currently reading</small><h3>${escape(book.name)}</h3></div>
      <div><strong>${formatNumber(book.current)}</strong><small>of ${formatNumber(book.target)} pages</small>
      <progress class="meter" max="${book.target}" value="${Math.min(book.current, book.target)}" aria-label="${escape(book.name)} reading progress"></progress>
      <button class="text-button" data-action="book-pages" data-id="${book.id}" ${book.current >= book.target ? "disabled" : ""}>${book.current >= book.target ? "Finished ✓" : "Log pages +"}</button></div></div>`).join("")
      : '<p class="empty">Add a title and pick up from your last page.</p>'}</section>`;
}

export function quickView(state, day) {
  const { due, done, total } = dayProgress(state.habits, day);
  return `<section class="panel quick-card">
    <div class="panel-head"><div><h2>${formatDay(day)}</h2><p>${done} / ${total} done</p></div><a class="text-button" href="#settings">Settings</a></div>
    <button class="button primary quick-water" data-action="quick-water">${icon("drop")} +1 water · ${dayEntry(state, day).water}</button>
    <div class="habit-list">
      ${due.map((habit) => `<div class="quick-habit"><span>${escape(habit.name)}</span>${checkButton(habit, day, day)}</div>`).join("")}
      ${due.length ? "" : '<p class="empty">No habits scheduled today.</p>'}
    </div>
  </section>`;
}

export function todayView(state, today, selectedDay = today, side = "front") {
  const { habits, goals } = state;
  const { due, done, total, percent } = dayProgress(habits, selectedDay);
  const entry = dayEntry(state, selectedDay);
  const date = fromKey(selectedDay);
  const year = date.getFullYear();
  const start = Date.UTC(year, 0, 1);
  const ordinal = (Date.UTC(year, date.getMonth(), date.getDate()) - start) / 86400000 + 1;
  const length = (Date.UTC(year + 1, 0, 1) - start) / 86400000;
  const unscheduled = habits.filter((habit) => !due.includes(habit));
  return `
    <div class="opening"><section class="almanac" data-parallax aria-label="${formatDay(selectedDay)}">
      <div class="mountain-face">${ascent(percent)}
      <div class="mountain-air" aria-hidden="true">
        <div class="sky-stars"></div><div class="valley-mist"></div>
        <svg class="sky-flock" viewBox="0 0 100 34" fill="currentColor">
          <path d="M1 13q6-1 11 3 5-7 12-8-8 4-11 11-5-4-12-6z"/>
          <path d="M35 22q5-1 8 2 4-5 9-6-6 4-8 8-4-3-9-4z"/>
          <path d="M64 6q5 0 9 3 4-6 11-7-7 4-10 10-5-4-10-6z"/>
        </svg>
        <span class="valley-lights"></span>
      </div>
      <button type="button" class="scenery-toggle" data-action="scenery-motion" aria-label="Pause landscape animation" aria-pressed="false"><span aria-hidden="true"></span></button>
      <div class="almanac-main">
        <div class="almanac-date">
          <p class="almanac-weekday">${date.toLocaleDateString("en-US", {weekday:"long"})} <span>·</span> ${year}</p>
          <h2>${date.toLocaleDateString("en-US", {month:"short", day:"numeric"})}</h2>
          <div class="ordinal">Day ${ordinal} / ${length}</div>
        </div>
        <div class="ascent-stat">
          <button class="ascent-readout" type="button" data-action="jump-to-habits"
            aria-label="${done} of ${total} habits complete. Jump to habit check-in.">
            <strong>${percent}<em>%</em></strong><span>${total && done === total ? "Summit reached" : done + " / " + total + " habits"} ↗</span>
          </button>
        </div>
      </div></div>
      ${dayStrip(habits, today, selectedDay)}
    </section>${planner(entry)}</div>
    <div class="intention-line"><span>Day’s focus</span><button data-action="intention">${escape(entry.intention || "Set an intention")} ${icon("edit")}</button></div>
    <div class="metrics">${Object.keys(metrics).map((id) => metricCard(id, entry)).join("")}</div>
    <div class="dashboard">
      <div class="stack">
        <section class="panel check-in-panel" aria-labelledby="habit-title">
          <div class="panel-head"><div><h2 id="habit-title" tabindex="-1">Habit check-in</h2>
          <p>${done} of ${total} complete</p></div>
          <span class="journal-seal" style="--arc:${percent}%" aria-hidden="true"><b>${percent === 100 ? "&#10003;" : percent + "%"}</b></span></div>
          ${due.length ? `<div class="habit-list">${due.map((habit) => habitRow(habit, selectedDay, goals)).join("")}</div>`
            : '<p class="empty">No habits scheduled for this day. <button class="text-button" data-action="edit-habit">Add a habit</button></p>'}
          ${unscheduled.length ? '<p class="empty"><a class="text-button" href="#week">See all habits in your week</a></p>' : ""}
        </section>
        ${activityLog(entry,side)}${goalSection(state)}
      </div>
      <div class="stack">${weeklyCard(habits, today, selectedDay)}${streakCard(habits, today)}${bookshelf(state)}</div>
    </div>`;
}

export function weekView(state, today, offset) {
  const { habits } = state;
  const week = weekOf(today, offset);
  return `<section class="panel" aria-labelledby="week-title">
    <div class="panel-head">
      <div><h2 id="week-title">Habit check-ins</h2><p>Review your week or fill in a missed check-in.</p></div>
      <div class="week-controls">
        <button class="button icon-only" data-action="prev-week" aria-label="Previous week">${icon("left")}</button>
        <span class="week-range">${formatRange(week)}</span>
        <button class="button icon-only" data-action="next-week" aria-label="Next week">${icon("right")}</button>
      </div>
    </div>
    ${habits.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="Weekly habits table">
      <table class="week-table">
        <thead><tr><th scope="col">Habit</th>${week.map((key, index) => `
          <th scope="col" ${key === today ? 'class="day-today" aria-current="date"' : ""}>
            ${WEEKDAYS[index][1]}<span class="day-number">${Number(key.slice(-2))}</span>
          </th>`).join("")}</tr></thead>
        <tbody>${habits.map((habit) => `<tr><th scope="row">${escape(habit.name)} ${editButton("habit", habit)}</th>
          ${week.map((key) => `<td>${isDue(habit, key)
            ? checkButton(habit, key, today) : '<span class="week-blank" aria-label="Unscheduled">–</span>'}</td>`).join("")}
        </tr>`).join("")}</tbody>
      </table></div>` : '<p class="empty">Add your first habit to start tracking your week.</p>'}
  </section><section class="panel week-agenda"><div class="panel-head"><h2>Weekly agenda</h2></div>
    <div class="agenda-days">${week.map((key,i) => `<div><button data-action="plan-day" data-key="${key}" aria-label="Plan ${formatDay(key)}">${WEEKDAYS[i][1]} ${Number(key.slice(-2))} +</button>
      ${sortedTasks(dayEntry(state,key)).map(t => `<div class="agenda-task"><button data-action="task-toggle" data-id="${t.id}" data-key="${key}" aria-pressed="${t.done}" ${key > today ? "disabled" : ""}>${escape(t.text)}</button>
        <button data-action="task-remove" data-id="${t.id}" data-key="${key}" aria-label="Remove ${escape(t.text)}">${icon("close")}</button></div>`).join("")}</div>`).join("")}</div>
    </section><section class="panel reflection"><div class="panel-head"><h2>Weekly reflection</h2><div><button class="button ghost" data-action="replay" data-key="${week[0]}" ${week[0] > today ? "disabled" : ""}>Replay week</button> <button class="text-button" data-action="reflection" data-key="${week[0]}">Write ↗</button></div></div>
    <p>${escape(dayEntry(state,week[0]).reflection || "What would you do differently next week?")}</p></section>`;
}

export function goalsView(state, today) {
  const year = today.slice(0,4), key = year + "-01-01";
  return goalSection(state, true) + bookshelf(state) + `<section class="panel reflection"><div class="panel-head"><h2>Letter to December ${year}</h2>
    <button class="text-button" data-action="letter" data-key="${key}">Write ↗</button></div>
    <p>${escape(dayEntry(state,key).letter || "What would you like your future self to remember?")}</p></section>`;
}

export function progressDayDetail(state, day) {
  const { due, done, total, percent } = dayProgress(state.habits, day);
  const {totals: [seconds], sites} = summarizeUsage(state.siteUsage ?? [], [day]);
  return `<h3>${formatDay(day)}</h3>
    <div class="progress-day-columns">
      <section aria-labelledby="day-habits-title">
        <h4 id="day-habits-title">Habit check-ins <strong>${done} / ${total}</strong></h4>
        <div class="day-meter" aria-hidden="true"><i style="--value:${percent}%"></i></div>
        ${due.length ? `<ul class="day-habits">${due.map(habit => {
          const checked = habit.logs.includes(day);
          return `<li><span class="habit-flag" data-done="${checked}">${checked ? "Done" : "Due"}</span>${escape(habit.name)}</li>`;
        }).join("")}</ul>` : "<p>No habits scheduled.</p>"}
      </section>
      <section aria-labelledby="day-time-title">
        <h4 id="day-time-title">Site &amp; app time <strong>${escape(duration(seconds))}</strong></h4>
        ${sites.length ? `<ul class="day-services">${sites.map(row => `<li><span>${escape(row.site)}</span>
          <b>${escape(duration(row.seconds))}</b>
          <div class="day-meter" aria-hidden="true"><i style="--value:${seconds ? row.seconds / seconds * 100 : 0}%"></i></div></li>`).join("")}</ul>`
          : "<p>No site or app time recorded.</p>"}
      </section>
    </div>`;
}

export function progressView(state, today, offset, {activitySync, browserSession, activityDay} = {}) {
  const week = weekOf(today,offset);
  const {totals, lessons, sites} = summarizeUsage(state.siteUsage ?? [],week);
  const time = totals.reduce((sum,seconds) => sum + seconds,0);
  const days = week.filter((key) => key <= today);
  const habitsByDay = days.map(day => dayProgress(state.habits, day));
  const habitCount = habitsByDay.reduce((sum,day) => sum + day.done,0);
  const pages = days.reduce((sum,day) => sum + dayEntry(state,day).reading,0);
  const max = Math.max(...totals,1);
  const selected = days.includes(activityDay) ? activityDay : days.at(-1);
  return `<section class="panel progress-report" aria-labelledby="progress-title">
    <div class="progress-horizon" aria-hidden="true"><div class="sky-stars"></div><div class="valley-mist"></div></div>
    <div class="panel-head">
      <div><h2 id="progress-title">Weekly activity</h2><p>${formatRange(week)}</p></div>
      <div class="week-controls">
        <button class="button icon-only" data-action="prev-week" aria-label="Previous week">${icon("left")}</button>
        <button class="button icon-only" data-action="next-week" aria-label="Next week" ${offset === 0 ? "disabled" : ""}>${icon("right")}</button>
      </div>
    </div>
    <dl class="progress-totals"><div><dt>Site &amp; app time</dt><dd>${escape(duration(time))}</dd></div>
      <div><dt>Lessons logged</dt><dd>${lessons}</dd></div>
      <div><dt>Habit check-ins</dt><dd>${habitCount}</dd></div>
      <div><dt>Pages read</dt><dd>${pages}</dd></div></dl>
    <div class="progress-legend" aria-hidden="true"><span>Site &amp; app time</span><span>Habit completion</span></div>
    <ul class="usage-chart" aria-label="Site and app time relative to the busiest day, and share of habits done">${totals.map((seconds, i) => {
      const day = week[i];
      const habits = habitsByDay[i];
      const stats = habits ? `${duration(seconds)} site and app time, ${habits.done} of ${habits.total} habits complete` : "upcoming";
      return `<li><button data-action="activity-day" data-key="${day}" aria-controls="activity-detail"
        aria-label="${formatDay(day)}, ${escape(stats)}" aria-pressed="${day === selected}"
        ${day === today ? 'aria-current="date"' : ""} ${habits ? "" : "disabled"}>
        <span class="usage-tracks" aria-hidden="true">
          <span class="usage-track usage-time"><i style="--value:${habits ? seconds / max * 100 : 0}%"></i></span>
          <span class="usage-track usage-habits"><i style="--value:${habits?.percent ?? 0}%"></i></span>
        </span><strong>${WEEKDAYS[i][1]}</strong><small>${Number(day.slice(-2))}</small></button></li>`;
    }).join("")}</ul>
    <div class="activity-detail" id="activity-detail">${progressDayDetail(state, selected)}</div>
  </section>
  <div class="progress-details">
    <section class="panel"><div class="panel-head"><h2>Time by service</h2></div>
      ${sites.length ? `<ul class="site-breakdown">${sites.map((row) => `<li><div><strong>${escape(row.site)}</strong>
        <small>${escape(duration(row.seconds))}${row.lessons ? ` · ${row.lessons} ${row.lessons === 1 ? "lesson" : "lessons"}` : ""}</small>
        ${row.android || row.browser ? `<small>${[row.browser ? "Browser " + escape(duration(row.browser)) : "", row.android ? "Android " + escape(duration(row.android)) : ""].filter(Boolean).join(" · ")}</small>` : ""}</div>
        <button class="button icon-only" data-action="usage-remove" data-key="${escape(row.site)}" aria-label="Remove activity for ${escape(row.site)}">${icon("close")}</button></li>`).join("")}</ul>`
        : '<p class="empty">There’s no site activity for this week yet.</p>'}
    </section>
    <section class="panel activity-sources" aria-labelledby="sources-title"><div class="panel-head"><h2 id="sources-title">Add activity from other apps</h2></div>
      <p>Pair the browser extension or Android app to sync time automatically. Use Log activity to record completed lessons.</p>
      <div class="row-actions">
        ${activitySync && browserSession ? '<button class="button primary" data-action="manage-activity">Manage trackers</button>'
          : '<a class="text-button" href="#settings">Open sync settings</a>'}
        <a class="button ghost" href="./downloads/daymark-site-activity.zip" download>Download extension ZIP</a>
        <a class="button ghost" href="./android.html">Get the Android app</a>
        <button class="button ghost" data-action="usage-import">Import browser activity</button>
        <button class="text-button" data-action="usage-setup">Extension setup</button>
        <input id="site-usage-input" type="file" accept=".json,application/json" hidden>
      </div>
    </section>
  </div>`;
}

export function settingsView(demo, { account, service, registration, googleAvailable, emailAvailable, passwordSignup, browserSession, syncText }) {
  const googleSignIn = googleAvailable ? '<button class="google-button" type="button" data-action="google-sign-in"><img src="./assets/google-sign-in.png" width="180" height="40" alt="Sign in with Google"></button>' : "";
  return `<section class="panel settings" aria-labelledby="settings-title">
    <div class="panel-head"><h2 id="settings-title">Your workspace</h2></div>
    <div class="settings-block"><h3>Sync across devices</h3>
      ${account ? `<p><strong>${escape(account.username)}</strong> · ${escape(syncText)}</p>
        <div class="row-actions">
          <button class="button ghost" data-action="sync-now">Sync now</button>
          <button class="button ghost" data-action="sign-in">Sign in again</button>
          <button class="button ghost" data-action="sign-out">Sign out</button>
          ${browserSession && googleAvailable && !account.googleLinked ? '<button class="button ghost" data-action="google-link">Link Google</button>' : ""}
          ${browserSession && emailAvailable && (!account.email || account.emailVerified === false) && account.passwordEnabled
            ? `<button class="button ghost" data-action="add-email">${account.email ? "Verify sign-in email" : "Add sign-in email"}</button>` : ""}
          ${!browserSession && account.googleLinked ? googleSignIn : ""}
        </div>
        ${browserSession && account.email ? `<p>Email · ${escape(account.email)}</p>` : ""}
        ${browserSession && account.googleLinked ? '<p>Google is linked to your workspace.</p>' : ""}
        ` : service === "available" ? `<p>${registration
          ? "Use the same account on your phone, tablet, computer, or watch."
          : "New accounts are currently unavailable. You can keep a journal on this device or sign in to an existing account."}</p>
        <div class="row-actions">
          ${registration && (emailAvailable || passwordSignup) ? '<button class="button primary" data-action="sign-up">Create account</button>' : ""}
          <button class="button ghost" data-action="sign-in">Sign in</button>
          ${googleSignIn}
        </div>` : `<p>${service === "checking" ? "Checking availability…" : service === "static" ? "Cloud accounts are available on a Daymark sync server." : "Connect to your sync server to sign in."}</p>`}
    </div>
    <div class="settings-block"><h3>Android app</h3>
      <p>Install Daymark directly on your Android phone or tablet.</p>
      <div class="row-actions"><a class="button ghost" href="./android.html">Get the Android app</a></div>
    </div>
    <div class="settings-block"><h3>Quick logging</h3>
      <p>Check off habits and log water from a smaller screen.</p>
      <div class="row-actions">
        <a class="button ghost" href="#quick">Open quick log</a>
        ${account ? '<button class="button ghost" data-action="pair-watch">Pair watch</button><button class="button ghost" data-action="unpair-watches">Disconnect watches</button>' : ""}
      </div>
    </div>
    <div class="settings-block"><h3>Backup and restore</h3>
      <p>Download a copy of your workspace or restore it from a previous export.</p>
      <div class="row-actions">
        <button class="button ghost" data-action="export">Export backup</button>
        <button class="button ghost" data-action="import">Restore backup</button>
        <input id="backup-input" type="file" accept="application/json,.json" hidden>
      </div></div>
    ${demo ? `<div class="settings-block"><h3>Demo data</h3><p>Replace the sample workspace with a blank one.</p>
      <button class="button primary" data-action="fresh">Start fresh</button></div>` : ""}
    <div class="settings-block"><h3>About Daymark</h3><p>An open-source habit tracker designed to work offline.</p>
      <div class="row-actions">
        <a class="button ghost" href="${sourceUrl}">Source on GitHub ${icon("external")}</a>
        <a class="button ghost" href="./privacy.html">Privacy</a>
        ${account && browserSession ? '<button class="button danger" data-action="delete-account">Delete account</button>' : ""}
      </div></div>
  </section>`;
}
