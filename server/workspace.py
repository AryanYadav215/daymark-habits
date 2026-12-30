"""Daymark's workspace format and server-side rules for syncing client edits."""

from datetime import date
import re

TRACKERS = {"water": (100, 1), "sleep": (24, 0.5), "reading": (10000, 1)}
KINDS = ("movement", "reading", "water", "routine")
ID_PATTERN = re.compile(r"[a-zA-Z0-9-]{1,80}")
DATE_PATTERN = re.compile(r"[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}")
SITE_PATTERN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}")
DEVICE_PATTERN = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
MAX_USAGE_ROWS = 3000


class InvalidWorkspace(ValueError):
    pass


def require(condition, message="Invalid workspace"):
    if not condition:
        raise InvalidWorkspace(message)


def is_id(value):
    return isinstance(value, str) and ID_PATTERN.fullmatch(value) is not None


def is_day(value):
    if not isinstance(value, str) or not DATE_PATTERN.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def text(value, limit):
    if not isinstance(value, str) or value != value.strip():
        return False
    try:
        return len(value.encode("utf-16-le")) <= limit * 2
    except UnicodeEncodeError:
        return False


def number(value, low, high):
    return type(value) in (int, float) and low <= value <= high


def tracker_value(value, limit, step):
    return number(value, 0, limit) and value % step == 0


def records(items):
    require(isinstance(items, list) and all(isinstance(item, dict) for item in items))
    return items


def unique(values):
    require(len(set(values)) == len(values))


def site_host(value):
    return (isinstance(value, str) and len(value) <= 253 and not value.startswith("www.")
            and SITE_PATTERN.fullmatch(value) is not None)


def read_usage(items):
    require(len(records(items)) <= MAX_USAGE_ROWS)
    rows = {}
    for row in items:
        device, day, site, seconds, lessons = (row.get(k) for k in ("device", "day", "site", "seconds", "lessons"))
        require(isinstance(device, str) and DEVICE_PATTERN.fullmatch(device) and is_day(day) and site_host(site)
                and type(seconds) is int and 0 <= seconds <= 86400
                and type(lessons) is int and 0 <= lessons <= 1000 and (seconds or lessons))
        key = (device, day, site)
        require(key not in rows)
        rows[key] = {"device": device, "day": day, "site": site, "seconds": seconds, "lessons": lessons}
        if "source" in row:
            require(row["source"] in ("browser", "android"))
            rows[key]["source"] = row["source"]
    return rows


def empty_workspace():
    return {"schema": 1, "demo": False, "habits": [], "goals": [], "journal": {}}


def empty_day():
    return {"water": 0, "sleep": 0, "reading": 0, "tasks": []}


def goal_values(goal):
    name, target, current, unit = (goal.get(field) for field in ("name", "target", "current", "unit"))
    require(text(name, 80) and name and number(target, 0, 1_000_000) and target > 0
            and number(current, 0, 1_000_000) and text(unit, 24))
    return {"name": name, "target": target, "current": current, "unit": unit}


def recurrence(days):
    require(isinstance(days, list) and bool(days) and all(type(day) is int and 0 <= day <= 6 for day in days))
    unique(days)
    return days


def habit_values(habit):
    name, kind, goal = (habit.get(field) for field in ("name", "kind", "goalId"))
    require(text(name, 80) and name and kind in KINDS and (goal == "" or is_id(goal)))
    return {"name": name, "kind": kind, "goalId": goal}


def validate(workspace):
    require(isinstance(workspace, dict) and type(workspace.get("schema")) is int
            and workspace["schema"] == 1 and isinstance(workspace.get("demo"), bool))
    goals = []
    for goal in records(workspace.get("goals")):
        key = goal.get("id")
        require(is_id(key))
        result = {"id": key, **goal_values(goal)}
        if "steps" in goal:
            result["steps"] = []
            for step in records(goal["steps"]):
                title = step.get("text")
                require(is_id(step.get("id")) and text(title, 80) and title and type(step.get("done")) is bool)
                result["steps"].append({"id": step["id"], "text": title, "done": step["done"]})
            unique([step["id"] for step in result["steps"]])
        goals.append(result)
    goal_ids = [goal["id"] for goal in goals]
    unique(goal_ids)

    habits = []
    for habit in records(workspace.get("habits")):
        key = habit.get("id")
        require(is_id(key))
        values = habit_values(habit)
        require(values["goalId"] == "" or values["goalId"] in goal_ids)
        schedule = []
        for interval in records(habit.get("schedule")):
            start = interval.get("from")
            require(is_day(start) and (not schedule or start > schedule[-1]["from"]))
            schedule.append({"from": start, "days": recurrence(interval.get("days"))})
        logs = habit.get("logs")
        require(bool(schedule) and isinstance(logs, list)
                and all(is_day(log) and log >= schedule[0]["from"] for log in logs))
        unique(logs)
        habits.append({"id": key, **values, "schedule": schedule, "logs": logs})
    unique([habit["id"] for habit in habits])

    raw_journal = workspace.get("journal", {})
    require(isinstance(raw_journal, dict))
    journal = {}
    for key, entry in raw_journal.items():
        require(is_day(key) and isinstance(entry, dict))
        log = {"tasks": []}
        for tracker, (limit, step) in TRACKERS.items():
            amount = entry.get(tracker)
            require(tracker_value(amount, limit, step))
            log[tracker] = amount
        for task in records(entry.get("tasks")):
            task_id, title, done = task.get("id"), task.get("text"), task.get("done")
            require(is_id(task_id) and text(title, 80) and title and isinstance(done, bool))
            log["tasks"].append({"id": task_id, "text": title, "done": done})
        unique([task["id"] for task in log["tasks"]])
        for field in ("reflection", "intention", "letter"):
            if field in entry:
                require(text(entry[field], 320))
                log[field] = entry[field]
        if "records" in entry:
            log["records"] = [activity(item) for item in records(entry["records"])]
            unique([item["id"] for item in log["records"]])
        journal[key] = log
    result = {"schema": 1, "demo": workspace["demo"], "goals": goals, "habits": habits, "journal": journal}
    if "siteUsage" in workspace:
        result["siteUsage"] = list(read_usage(workspace["siteUsage"]).values())
    return result


def find(items, key):
    return next((item for item in items if item["id"] == key), None)


def activity(item):
    key, title, kind = (item.get(field) for field in ("id", "text", "kind"))
    require(is_id(key) and text(title, 80) and title and kind in ("workout", "meal", "supplement", "focus"))
    result = {"id": key, "text": title, "kind": kind}
    if "sets" in item:
        sets = records(item["sets"])
        require(kind == "workout" and item.get("unit") in ("kg", "lb") and 0 < len(sets) <= 30)
        result.update(unit=item["unit"], sets=[workout_set(row) for row in sets])
    return result


def workout_set(row):
    require(isinstance(row, dict))
    reps, load, done = (row.get(field) for field in ("reps", "load", "done"))
    require(type(reps) is int and 1 <= reps <= 999 and number(load, 0, 2000) and type(done) is bool)
    return {"reps": reps, "load": load, "done": done}


def capture(entry, items):
    require(1 <= len(records(items)) <= 16)
    for item in items:
        key, title, kind = (item.get(field) for field in ("id", "text", "kind"))
        require(is_id(key) and text(title, 80) and title and isinstance(kind, str))
        if kind == "task":
            if not find(entry["tasks"], key):
                entry["tasks"].append({"id": key, "text": title, "done": False})
        elif kind in TRACKERS:
            amount = item.get("amount")
            limit, step = TRACKERS[kind]
            require(tracker_value(amount, limit, step) and amount > 0)
            entry[kind] = min(limit, entry[kind] + amount)
        else:
            record = activity(item)
            entries = entry.setdefault("records", [])
            if not find(entries, key):
                entries.append(record)


def save_habit(state, command, key, day):
    require(is_day(day))
    days = recurrence(command.get("days"))
    values = habit_values(command)
    if not find(state["goals"], values["goalId"]):
        values["goalId"] = ""
    habit = find(state["habits"], key)
    if habit is not None:
        schedule = [entry for entry in habit["schedule"] if entry["from"] < day]
        if not schedule or set(schedule[-1]["days"]) != set(days):
            schedule.append({"from": day, "days": days})
        habit.update(values, schedule=schedule)
    elif command.get("create"):
        state["habits"].append({"id": key, **values, "schedule": [{"from": day, "days": days}], "logs": []})


def edit_journal(state, command, kind, key, day):
    require(is_day(day))
    entry = state.setdefault("journal", {}).setdefault(day, empty_day())
    if kind == "day-capture":
        capture(entry, command.get("items"))
        return
    if kind == "journal-note":
        value = command.get("text")
        require(key in ("reflection", "intention", "letter") and text(value, 320))
        entry[key] = value
        return
    if kind == "record-remove":
        entry["records"] = [item for item in entry.get("records", []) if item["id"] != key]
        return
    if kind == "workout-set":
        index = command.get("index")
        require(type(index) is int and 0 <= index < 30)
        row = workout_set(command.get("set"))
        workout = find(entry.get("records", []), key)
        if workout and index < len(workout.get("sets", [])):
            workout["sets"][index] = row
        return
    if kind == "book-progress":
        amount = command.get("amount")
        require(type(amount) is int and 0 < amount <= 10000)
        book = find(state["goals"], key)
        if book and book["unit"] == "pages":
            pages = max(0, min(amount, int(book["target"] - book["current"])))
            book["current"] += pages
            entry["reading"] = min(TRACKERS["reading"][0], entry["reading"] + pages)
        return
    if kind == "metric-edit":
        require(key in TRACKERS)
        limit, step = TRACKERS[key]
        amount = command.get("amount")
        if command.get("relative"):
            require(type(amount) in (int, float) and abs(amount) == step)
            entry[key] = min(limit, max(0, entry[key] + amount))
        else:
            require(tracker_value(amount, limit, step))
            entry[key] = amount
        return

    task = find(entry["tasks"], key)
    if kind == "task-add":
        title = command.get("text")
        require(text(title, 80) and title)
        if task is None:
            entry["tasks"].append({"id": key, "text": title, "done": False})
    elif kind == "task-done":
        require(isinstance(command.get("done"), bool))
        if task is not None:
            task["done"] = command["done"]
    elif task is not None:
        entry["tasks"].remove(task)


def apply_command(state, command):
    kind, key, day = (command.get(field) for field in ("type", "id", "day"))
    if kind == "workspace-restore":
        return validate(command.get("data"))
    require(is_id(key))
    if kind == "site-usage-import":
        incoming = read_usage(command.get("rows"))
        require(bool(incoming))
        rows = read_usage(state.get("siteUsage", []))
        for row_key, row in incoming.items():
            previous = rows.get(row_key)
            if previous:
                row["seconds"] = max(previous["seconds"], row["seconds"])
                row["lessons"] = max(previous["lessons"], row["lessons"])
                if "source" in previous:
                    row["source"] = previous["source"]
            rows[row_key] = row
        require(len(rows) <= MAX_USAGE_ROWS)
        state["siteUsage"] = list(rows.values())
    elif kind == "site-usage-remove":
        site = command.get("site")
        require(site_host(site))
        state["siteUsage"] = [row for row in state.get("siteUsage", []) if row["site"] != site]
    elif kind == "habit-save":
        save_habit(state, command, key, day)
    elif kind == "goal-save":
        values = goal_values(command)
        goal = find(state["goals"], key)
        if goal is not None:
            goal.update(values)
        elif command.get("create"):
            state["goals"].append({"id": key, **values})
    elif kind == "habit-remove":
        state["habits"] = [habit for habit in state["habits"] if habit["id"] != key]
    elif kind == "goal-step":
        step_id, title, done = (command.get(field) for field in ("stepId", "text", "done"))
        require(is_id(step_id) and text(title, 80) and title and type(done) is bool)
        goal = find(state["goals"], key)
        if goal:
            steps = goal.setdefault("steps", [])
            step = find(steps, step_id)
            if step:
                step["done"] = done
            else:
                steps.append({"id": step_id, "text": title, "done": done})
    elif kind == "goal-remove":
        state["goals"] = [goal for goal in state["goals"] if goal["id"] != key]
        for habit in state["habits"]:
            if habit["goalId"] == key:
                habit["goalId"] = ""
    elif kind == "habit-check":
        done = command.get("done")
        require(is_day(day) and isinstance(done, bool))
        habit = find(state["habits"], key)
        if habit is not None and day >= habit["schedule"][0]["from"]:
            logged = day in habit["logs"]
            if done and not logged:
                habit["logs"].append(day)
            elif not done and logged:
                habit["logs"].remove(day)
    elif kind in ("metric-edit", "task-add", "task-done", "task-remove", "day-capture",
                  "journal-note", "record-remove", "book-progress", "workout-set"):
        edit_journal(state, command, kind, key, day)
    else:
        raise InvalidWorkspace("Unknown edit")
    return state


def watch_summary(state, day):
    weekday = (date.fromisoformat(day).weekday() + 1) % 7
    habits = []
    for habit in state["habits"]:
        schedule = next((entry["days"] for entry in reversed(habit["schedule"]) if entry["from"] <= day), [])
        done = day in habit["logs"]
        if done or weekday in schedule:
            habits.append({"id": habit["id"], "name": habit["name"], "done": done})
    journal = state.get("journal", {}).get(day, {})
    return {"water": journal.get("water", 0), "done": sum(habit["done"] for habit in habits),
            "total": len(habits), "habits": habits}
