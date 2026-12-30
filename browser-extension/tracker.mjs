const dayWindow = 60;
const second = 1000;
const dayLength = 86400 * second;
const sitePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

export function localDay(time) {
  const date = new Date(time);
  const [month,day] = [date.getMonth() + 1,date.getDate()].map((n) => String(n).padStart(2,"0"));
  return `${date.getFullYear()}-${month}-${day}`;
}

export function hostFor(input) {
  try {
    const url = new URL(input.includes("://") ? input.trim() : "https://" + input.trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    const host = url.hostname.replace(/^www\./,"").replace(/\.$/,"");
    return host.length <= 253 && sitePattern.test(host) ? host : "";
  } catch {
    return "";
  }
}

export function hostPermissions(site) {
  const aliases = [site, "www." + site];
  if (["youtube.com","instagram.com"].includes(site)) aliases.push("m." + site);
  return aliases.flatMap((host) => [`https://${host}/*`,`http://${host}/*`]);
}

export function observedSite(url, sites) {
  const host = hostFor(url ?? "");
  if (!host) return "";
  if (sites.includes(host)) return host;
  if (["m.youtube.com","m.instagram.com"].includes(host) && sites.includes(host.slice(2))) return host.slice(2);
  return "";
}

export function collect(state, session, now, site) {
  const previous = state.cursor;
  const elapsed = now - (previous?.time ?? now);
  if (previous?.session === session && previous.site && elapsed > 0 && elapsed <= 70000) {
    const midnight = new Date(previous.time);
    midnight.setHours(24,0,0,0);
    const startDay = localDay(previous.time);
    const split = Math.min(now,midnight.getTime());
    add(state, startDay, previous.site, split - previous.time);
    if (now > split) add(state, localDay(now), previous.site, now - split);
  }
  state.cursor = {session,time:now,site};
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - dayWindow + 1);
  const oldest = localDay(cutoff.getTime());
  for (const day of Object.keys(state.daily)) {
    if (day < oldest) delete state.daily[day];
  }
}

function add(state, day, site, time) {
  const row = state.daily[day] ??= {};
  row[site] = Math.min(dayLength, (row[site] ?? 0) + time);
}

export function exportedRows(state) {
  return Object.keys(state.daily).sort().reverse().flatMap((day) =>
    Object.entries(state.daily[day]).flatMap(([site,value]) => {
      const seconds = Math.floor(value / second);
      return seconds ? [{device:state.device, day, site, seconds, lessons:0}] : [];
    })).slice(0,3000);
}
