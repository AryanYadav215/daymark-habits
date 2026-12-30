import {exportedRows} from "./tracker.mjs";

export function serverOrigin(value) {
  try {
    const url = new URL(value);
    const loopback = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
    return (!url.username && !url.password && url.pathname === "/" && !url.search && !url.hash &&
      (url.protocol === "https:" || (url.protocol === "http:" && loopback))) ? url.origin : "";
  } catch {
    return "";
  }
}

export function serverPermission(origin) {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

async function api(origin, route, body, token) {
  const response = await fetch(`${origin}/api/v1/activity/${route}`, {
    method:"POST", credentials:"omit", redirect:"error", cache:"no-store",
    headers:{"Content-Type":"application/json", ...(token ? {Authorization:"Bearer " + token} : {})},
    body:JSON.stringify(body), signal:AbortSignal.timeout(8000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error ?? "Daymark sync server is unavailable."),{status:response.status});
  return result;
}

export async function pairAccount(state, origin, code) {
  const differentServer = state.owner && state.owner.origin !== origin;
  const result = await api(origin,"claim",{
    source:"browser", code, device:differentServer ? crypto.randomUUID() : state.device,
    previousAccount:differentServer ? null : state.owner?.account,
  });
  if (!/^[A-Za-z0-9_-]{43}$/.test(result.token) || !/^[a-f0-9-]{36}$/.test(result.account) ||
      !/^[a-f0-9-]{36}$/.test(result.device)) throw new Error("Invalid response from Daymark.");
  if (state.device !== result.device) {
    state.daily = {};
    state.device = result.device;
  }
  state.owner = {origin, account:result.account};
  state.sync = {origin, token:result.token, sent:{}, status:"Paired. Waiting for activity."};
}

export async function syncAccount(state, force = false) {
  const link = state.sync;
  const now = Date.now();
  if (!link?.token || (!force && now - (link.attempt ?? 0) < 300000)) return;
  const keyFor = (row) => row.day + "/" + row.site;
  const totals = exportedRows(state);
  const rows = totals.filter((row) => row.seconds > (link.sent[keyFor(row)] ?? 0)).slice(0,1200);
  if (!rows.length && !force) return;
  link.attempt = now;
  try {
    await api(link.origin,"upload",{rows:rows.map(({day,site,seconds}) => ({day,site,seconds}))},link.token);
    const sent = new Set(rows.map(keyFor));
    link.sent = Object.fromEntries(totals.map((row) => [keyFor(row),
      sent.has(keyFor(row)) ? row.seconds : (link.sent[keyFor(row)] ?? 0)]));
    link.status = "Synced " + new Date().toLocaleTimeString([], {hour:"numeric",minute:"2-digit"});
  } catch (error) {
    if (error.status === 401) {
      delete link.token;
      link.status = "Pair again to resume account sync.";
    } else link.status = "Sync pending. Daymark will retry.";
  }
}
