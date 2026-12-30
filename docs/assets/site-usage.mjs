const sitePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const devicePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const MAX_USAGE_ROWS = 3000;

export function siteHost(value) {
  try {
    const url = new URL(value.includes("://") ? value.trim() : "https://" + value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    const host = url.hostname.replace(/^www\./, "").replace(/\.$/, "");
    return host.length <= 253 && sitePattern.test(host) ? host : "";
  } catch {
    return "";
  }
}

export const usageKey = (row) => [row.device, row.day, row.site].join("/");

export function readUsage(rows) {
  if (!Array.isArray(rows) || rows.length > MAX_USAGE_ROWS) return null;
  const result = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== "object") return null;
    const {device, day, site, seconds, lessons, source} = row;
    if (typeof device !== "string" || device.length !== 36 || !devicePattern.test(device) ||
        typeof day !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day) ||
        Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day ||
        typeof site !== "string" || !site || site !== siteHost(site) ||
        !Number.isInteger(seconds) || seconds < 0 || seconds > 86400 ||
        !Number.isInteger(lessons) || lessons < 0 || lessons > 1000 || !(seconds || lessons) ||
        ("source" in row && !["browser","android"].includes(source))) return null;
    const key = usageKey(row);
    if (seen.has(key)) return null;
    seen.add(key);
    result.push({device, day, site, seconds, lessons, ...(source ? {source} : {})});
  }
  return result;
}

export function mergeUsage(current, incoming) {
  const rows = new Map(current.map((row) => [usageKey(row), row]));
  for (const row of incoming) {
    const key = usageKey(row);
    const previous = rows.get(key);
    const source = previous?.source ?? row.source;
    rows.set(key, previous ? {...row, seconds:Math.max(previous.seconds,row.seconds), lessons:Math.max(previous.lessons,row.lessons),
      ...(source ? {source} : {})} : row);
  }
  if (rows.size > MAX_USAGE_ROWS) throw new Error("Site activity workspace is full");
  return [...rows.values()];
}

export function summarizeUsage(rows, days) {
  const sites = new Map();
  const totals = days.map(() => 0);
  let lessons = 0;
  for (const row of rows) {
    const day = days.indexOf(row.day);
    if (day < 0) continue;
    totals[day] += row.seconds;
    lessons += row.lessons;
    const site = sites.get(row.site) ?? {site:row.site, seconds:0, lessons:0};
    site.seconds += row.seconds;
    site.lessons += row.lessons;
    if (row.source) site[row.source] = (site[row.source] ?? 0) + row.seconds;
    sites.set(row.site, site);
  }
  return {totals, lessons, sites:[...sites.values()].sort((a,b) => b.seconds - a.seconds || b.lessons - a.lessons || a.site.localeCompare(b.site))};
}

export function duration(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes && seconds) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
