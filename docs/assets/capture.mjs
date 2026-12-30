export const categories = {
  focus: "Deep work", task: "Agenda", workout: "Training", meal: "Food", supplement: "Supplement",
  water: "Water", reading: "Reading", sleep: "Sleep",
};

const exerciseGroups = [
  [/squats?|lunges?|leg press|cycling|running|\bran\b/i, "Legs"],
  [/deadlifts?|hip thrusts?|bridges?/i, "Posterior chain"],
  [/push[- ]?ups?|bench press|chest press/i, "Chest"],
  [/pull[- ]?ups?|rows?\b|lat pull/i, "Back"],
  [/shoulder press|overhead press|lateral raise/i, "Shoulders"],
  [/curls?|triceps?/i, "Arms"],
  [/planks?|crunches?|sit[- ]?ups?/i, "Core"],
];

export function muscleGroup(text) {
  return exerciseGroups.find(([pattern]) => pattern.test(text))?.[1] ?? "Other training";
}

export function workoutSets(text) {
  const prescription = text.match(/\b(\d+)\s*[x×]\s*(\d+)\b/i);
  if (!prescription) return {};
  const [, count, reps] = prescription.map(Number);
  const weight = text.match(/(\d+(?:\.\d+)?)\s*(kg|lb)s?\b/i);
  const load = Number(weight?.[1] ?? 0);
  if (count < 1 || count > 30 || reps < 1 || reps > 999 || load > 2000) return {};
  return {unit:weight?.[2]?.toLowerCase() ?? "kg", sets:Array.from({length:count}, () => ({reps, load, done:false}))};
}

export function validSet(set) {
  return set && Number.isInteger(set.reps) && set.reps >= 1 && set.reps <= 999 &&
    Number.isFinite(set.load) && set.load >= 0 && set.load <= 2000 && typeof set.done === "boolean";
}

export function validWorkout(record) {
  return record.sets === undefined || (record.kind === "workout" && ["kg","lb"].includes(record.unit) &&
    Array.isArray(record.sets) && record.sets.length > 0 && record.sets.length <= 30 && record.sets.every(validSet));
}

export function taskTime(text) {
  if (/\bat noon\b/i.test(text)) return "12:00";
  if (/\bat midnight\b/i.test(text)) return "00:00";
  const match = text.match(/(?:^|\bat\s+)(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\b/i);
  if (!match || (!match[2] && !match[3])) return "";
  let hour = Number(match[1]);
  if (match[3]) {
    if (!hour || hour > 12) return "";
    hour = hour % 12 + (match[3].toLowerCase() === "pm" ? 12 : 0);
  }
  return hour <= 23 ? String(hour).padStart(2, "0") + ":" + (match[2] ?? "00") : "";
}

function classify(source) {
  const text = source.replace(/^I\s+/i, "");
  if (taskTime(text) || /^(?:plan to|need to|will|tomorrow)\b/i.test(text)) return "task";
  if (/\b(?:drank|water|glasses of water)\b/i.test(text) && /\d/.test(text)) return "water";
  if (/\b(?:read|pages)\b/i.test(text) && /\d+\s*pages?\b/i.test(text)) return "reading";
  if (/\b(?:slept|sleep)\b/i.test(text) && /\d/.test(text)) return "sleep";
  if (/\b(?:focus(?:ed)?|deep work)\b/i.test(text)) return "focus";
  if (muscleGroup(text) !== "Other training" || /\b(workout|trained|training|yoga)\b/i.test(text)) return "workout";
  if (/^(?:took|supplement[s]?)\b/i.test(text)) return "supplement";
  if (/^(?:ate|had|breakfast|lunch|dinner|snack|food|meal)\b/i.test(text)) return "meal";
  return "task";
}

export function parseSentence(sentence) {
  return sentence.trim().replace(/[.!]$/, "").split(/\s*(?:[,;\n]|\band then\b|\bthen\b|\band\b(?=\s+(?:I\s+)?(?:\d|read\b|drank\b|ate\b|had\b|took\b|slept\b|did\b|trained\b)))\s*/i)
    .map((part) => part.trim()).filter(Boolean).map((text) => ({ text, kind: classify(text) }));
}

export function quantity(kind, text) {
  const patterns = {
    reading: /(\d+(?:\.\d+)?)\s*pages?\b/i,
    sleep: /(\d+(?:\.\d+)?)\s*(?:h\b|hours?\b)/i,
    water: /(\d+(?:\.\d+)?)\s*(?:glass(?:es)?|cups?)\b/i,
  };
  return Number(text.match(patterns[kind])?.[1]) || 0;
}
