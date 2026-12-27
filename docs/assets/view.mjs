import {
  dayProgress, formatDay, formatNumber, formatRange, isDue, KINDS, scheduleAt, scheduleLabel,
  streak, WEEKDAYS, weekOf,
} from "./model.mjs";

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
  book: '<path d="M12 6c-3-2-6-2-9-1v13c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zm0 0v13"/>',
  drop: '<path d="M12 3c3 4 6.5 7.5 6.5 11A6.5 6.5 0 1 1 5.5 14C5.5 10.5 9 7 12 3Z"/><path d="M9 14c0 1.5.8 2.5 2 3"/>',
  spark: '<path d="M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  flame: '<path d="M13 3c1 5 6 6.5 6 12a7 7 0 1 1-14 0c0-3 1.6-5 3-6 .2 2 1 3 2 3 0-4 2-6 3-9z"/><path d="M12 13c2 2 3 3 3 5a3 3 0 0 1-6 0c0-2 1-3 3-5z"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
};

export const views = { today: "Today", week: "This week", goals: "Goals", settings: "Settings" };
export const sourceUrl = "https://github.com/AryanYadav215/daymark-habits";

export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
}

const replacements = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escape = (value) => String(value).replace(/[&<>"']/g, (character) => replacements[character]);

export function navigation(view) {
  return Object.entries(views).map(([key, label]) => `
    <a class="nav-link" href="#${key}" ${key === view ? 'aria-current="page"' : ""}>
      ${icon(key)} <span>${label}</span>
    </a>`).join("");
}

export function sidebar(demo) {
  return `
    <div class="local-note">${icon("shield")} ${demo ? "Sample workspace" : "Saved on this browser"}</div>
    <a class="source-link" href="${sourceUrl}">Open source ${icon("external")}</a>`;
}

export function header(view, today, demo) {
  const action = view === "settings" ? "" : view === "goals" ? "goal" : "habit";
  return `
    <div><p class="eyebrow">${formatDay(today)}</p><h1>${views[view]}</h1></div>
    <div class="header-actions">
      ${demo ? '<a class="badge" href="#settings">Demo data</a>' : ""}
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

function weeklyCard(habits, today) {
  const week = weekOf(today);
  const progress = week.map((key) => dayProgress(habits, key));
  const completed = progress.reduce((sum, day, index) => sum + (week[index] <= today ? day.done : 0), 0);
  return `<section class="panel" aria-labelledby="snapshot-title">
    <div class="panel-head"><h2 id="snapshot-title">Weekly snapshot</h2><a class="text-button" href="#week">View week</a></div>
    <div class="week-card-body">
      <div class="week-stat"><strong>${completed}</strong><span>check-ins this week</span></div>
      <div class="chart">${week.map((key, index) => {
        const { percent, done, total } = progress[index];
        return `<div class="chart-day ${key === today ? "is-today" : ""}"
          role="img" aria-label="${WEEKDAYS[index][2]}, ${key > today ? "upcoming" : `${done} of ${total} habits`}">
          <span class="chart-track" aria-hidden="true"><span class="chart-fill" style="--value:${key > today ? 0 : percent}"></span></span>
          <span aria-hidden="true">${WEEKDAYS[index][1]}</span>
        </div>`;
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

export function todayView(state, today) {
  const { habits, goals } = state;
  const { due, done, total, percent } = dayProgress(habits, today);
  const remaining = total - done;
  const message = total === 0 ? "No habits are scheduled for today."
    : remaining ? `${remaining} ${remaining === 1 ? "habit" : "habits"} left on your list today.`
      : "You checked off every habit on your list today.";
  const unscheduled = habits.filter((habit) => !due.includes(habit));
  return `
    <section class="hero" aria-labelledby="hero-title">
      <div><p class="hero-label">${icon("spark")} Daily progress</p>
      <h2 id="hero-title">${done} of ${total} complete</h2><p class="hero-copy">${message}</p></div>
      <div class="hero-ring" style="--progress:${percent}" aria-hidden="true"><div class="hero-ring-core"><strong>${percent}%</strong><span>complete</span></div></div>
    </section>
    <div class="dashboard">
      <div class="stack">
        <section class="panel" aria-labelledby="habit-title">
          <div class="panel-head"><div><h2 id="habit-title">Today's habits</h2>
          <p>${total} scheduled</p></div>${state.demo ? '<button class="text-button" data-action="fresh">Start fresh</button>' : ""}</div>
          ${due.length ? `<div class="habit-list">${due.map((habit) => habitRow(habit, today, goals)).join("")}</div>`
            : '<p class="empty">Nothing on the list today. <button class="text-button" data-action="edit-habit">Add a habit</button></p>'}
          ${unscheduled.length ? '<p class="empty"><a class="text-button" href="#week">See all habits in your week</a></p>' : ""}
        </section>
        ${goalSection(state)}
      </div>
      <div class="stack">${weeklyCard(habits, today)}${streakCard(habits, today)}</div>
    </div>`;
}

export function weekView({ habits }, today, offset) {
  const week = weekOf(today, offset);
  return `<section class="panel" aria-labelledby="week-title">
    <div class="panel-head">
      <div><h2 id="week-title">Habit check-ins</h2><p>Review your week or fill in a missed check-in.</p></div>
      <div class="week-controls">
        <button class="button icon-only" data-action="prev-week" aria-label="Previous week">${icon("left")}</button>
        <span class="week-range">${formatRange(week)}</span>
        <button class="button icon-only" data-action="next-week" aria-label="Next week" ${offset === 0 ? "disabled" : ""}>${icon("right")}</button>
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
  </section>`;
}

export const goalsView = (state) => goalSection(state, true);

export function settingsView(demo) {
  return `<section class="panel settings" aria-labelledby="settings-title">
    <div class="panel-head"><h2 id="settings-title">Your workspace</h2></div>
    <div class="settings-block"><h3>Backup and restore</h3>
      <p>Daymark saves your data in this browser. Keep a backup to restore it later or move it to a different browser or device.</p>
      <div class="row-actions">
        <button class="button ghost" data-action="export">Export backup</button>
        <button class="button ghost" data-action="import">Restore backup</button>
        <input id="backup-input" type="file" accept="application/json,.json" hidden>
      </div></div>
    ${demo ? `<div class="settings-block"><h3>Demo data</h3><p>Replace the sample workspace with a blank one.</p>
      <button class="button primary" data-action="fresh">Start fresh</button></div>` : ""}
    <div class="settings-block"><h3>About Daymark</h3><p>An open-source habit tracker designed to work offline.</p>
      <a class="button ghost" href="${sourceUrl}">Source on GitHub ${icon("external")}</a></div>
  </section>`;
}
