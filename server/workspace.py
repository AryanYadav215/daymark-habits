"""Daymark's workspace format and server-side rules for syncing client edits."""

from datetime import date
import re

TRACKERS = {"water": (100, 1), "sleep": (24, 0.5), "reading": (10000, 1)}
KINDS = ("movement", "reading", "water", "routine")
ID_PATTERN = re.compile(r"[a-zA-Z0-9-]{1,80}")
DATE_PATTERN = re.compile(r"[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}")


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
        goals.append({"id": key, **goal_values(goal)})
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
        journal[key] = log
    return {"schema": 1, "demo": workspace["demo"], "goals": goals, "habits": habits, "journal": journal}


def find(items, key):
    return next((item for item in items if item["id"] == key), None)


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
    if kind == "habit-save":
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
    elif kind in ("metric-edit", "task-add", "task-done", "task-remove"):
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
