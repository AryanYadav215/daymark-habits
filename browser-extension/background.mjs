import {collect, exportedRows, hostFor, hostPermissions, observedSite} from "./tracker.mjs";
import {pairAccount, serverOrigin, serverPermission, syncAccount} from "./account-sync.mjs";

const alarmName = "daymark-sample";
const idleSeconds = 300;
let pending = Promise.resolve();

function queue(work) {
  const result = pending.then(work);
  pending = result.catch(console.warn);
  return result;
}

async function focusedSite(state) {
  if (state.paused || !state.sites.length || await chrome.idle.queryState(idleSeconds) !== "active") return "";
  const window = await chrome.windows.getLastFocused({windowTypes:["normal"]}).catch(() => null);
  if (!window?.focused || window.incognito) return "";
  const [tab] = await chrome.tabs.query({active:true, windowId:window.id});
  return tab && !tab.incognito ? observedSite(tab.url,state.sites) : "";
}

async function tick(change, transmit = false) {
  const [{tracker}, {session:previousSession}] = await Promise.all([
    chrome.storage.local.get("tracker"),
    chrome.storage.session.get("session"),
  ]);
  const state = tracker ?? {device:crypto.randomUUID(), sites:[], daily:{}, paused:false};
  const session = previousSession ?? crypto.randomUUID();
  if (!previousSession) await chrome.storage.session.set({session});
  collect(state,session,Date.now(),await focusedSite(state));
  if (change) {
    await change(state);
    state.cursor.site = await focusedSite(state);
  }
  await chrome.storage.local.set({tracker:state});
  if (transmit) {
    await syncAccount(state, transmit === "now");
    await chrome.storage.local.set({tracker:state});
  }
  return state;
}

function start() {
  chrome.idle.setDetectionInterval(idleSeconds);
  void queue(async () => {
    if (!await chrome.alarms.get(alarmName)) await chrome.alarms.create(alarmName,{periodInMinutes:0.5});
    await tick(undefined,true);
  });
}

const sample = () => { void queue(() => tick()); };
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(({name}) => { if (name === alarmName) void queue(() => tick(undefined,true)); });
chrome.windows.onFocusChanged.addListener(sample);
chrome.idle.onStateChanged.addListener(sample);
chrome.tabs.onActivated.addListener(sample);
chrome.tabs.onUpdated.addListener((id,change,tab) => {
  if (tab.active && (change.url || change.status === "loading")) sample();
});
chrome.permissions.onRemoved.addListener(({origins}) => { if (origins?.length) sample(); });

async function respond(message) {
  let change;
  const site = hostFor(typeof message.site === "string" ? message.site : "");
  if (message.action === "connect") {
    if (!site || !await chrome.permissions.contains({origins:hostPermissions(site)})) throw new Error("Allow access to this site to connect it.");
    change = (state) => {
      if (state.sites.includes(site)) return;
      if (state.sites.length >= 20) throw new Error("Disconnect a site before adding another.");
      state.sites.push(site);
    };
  } else if (message.action === "disconnect") {
    if (!site) throw new Error("Choose a connected site.");
    change = async (state) => {
      state.sites = state.sites.filter((item) => item !== site);
      await chrome.permissions.remove({origins:hostPermissions(site)});
    };
  } else if (message.action === "pause") {
    change = (state) => { state.paused = message.paused === true; };
  } else if (message.action === "pair-sync") {
    const origin = serverOrigin(message.origin);
    if (!origin || !await chrome.permissions.contains({origins:[serverPermission(origin)]})) throw new Error("Allow access to your Daymark server.");
    change = (state) => pairAccount(state,origin,message.code);
  } else if (message.action === "disconnect-sync") {
    change = (state) => { delete state.sync; };
  } else if (!["status","export","sync-now"].includes(message.action)) {
    throw new Error("Unknown extension action.");
  }
  const state = await tick(change, ["pair-sync","sync-now"].includes(message.action) ? "now" : false);
  if (message.action === "export") return {format:"daymark-site-usage-v1", rows:exportedRows(state)};
  const sites = await Promise.all(state.sites.map(async (name) => ({
    name, allowed:await chrome.permissions.contains({origins:hostPermissions(name)}),
  })));
  return {sites, paused:state.paused, recorded:exportedRows(state).length, paired:Boolean(state.sync?.token),
    origin:state.sync?.origin ?? state.owner?.origin ?? "", syncStatus:state.sync?.status ?? "Pair your Daymark account to sync totals."};
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== "object") return false;
  void queue(() => respond(message)).then(reply, (error) => reply({error:error.message}));
  return true;
});
