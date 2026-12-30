import {hostFor, hostPermissions} from "./tracker.mjs";
import {serverOrigin, serverPermission} from "./account-sync.mjs";

const pause = document.querySelector("#pause");
const status = document.querySelector("#status");
const list = document.querySelector("#sites");
const host = document.querySelector("#host");
const exportButton = document.querySelector("#export");
const presets = [...document.querySelectorAll("#presets button")];
const originField = document.querySelector("#origin");
const code = document.querySelector("#code");
const pairForm = document.querySelector("#pair");

async function call(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (result?.error) throw new Error(result.error);
  return result;
}

async function refresh() {
  const result = await call({action:"status"});
  pause.disabled = false;
  pause.checked = result.paused;
  exportButton.disabled = result.recorded === 0;
  pairForm.hidden = result.paired;
  document.querySelector("#paired").hidden = !result.paired;
  document.querySelector("#sync-status").textContent = result.syncStatus;
  if (!originField.value) originField.value = result.origin;
  for (const button of presets) {
    button.disabled = result.sites.some(({name,allowed}) => name === button.value && allowed);
  }
  list.replaceChildren(...result.sites.map(({name,allowed}) => {
    const row = document.createElement("li");
    const site = document.createElement("span");
    site.textContent = name + (allowed ? "" : " · access off");
    const button = document.createElement("button");
    button.textContent = "Disconnect";
    button.setAttribute("aria-label", "Disconnect " + name);
    button.addEventListener("click", () => run(async () => {
      await call({action:"disconnect",site:name});
      status.textContent = "Site disconnected. Saved totals remain available to export.";
    }));
    row.append(site,button);
    return row;
  }));
}

async function run(work) {
  try {
    await work();
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  }
}

async function connect(input) {
  const site = hostFor(input);
  if (!site) {
    status.textContent = "Enter a website domain, such as khanacademy.org.";
    return;
  }
  await run(async () => {
    if (!await chrome.permissions.request({origins:hostPermissions(site)})) {
      status.textContent = "Site access was declined.";
      return;
    }
    await call({action:"connect",site});
    host.value = "";
    status.textContent = `${site} connected.`;
  });
}

for (const button of presets) button.addEventListener("click", () => void connect(button.value));
document.querySelector("#connect").addEventListener("submit", (event) => {
  event.preventDefault();
  void connect(host.value);
});
pause.addEventListener("change", () => run(async () => {
  await call({action:"pause",paused:pause.checked});
  status.textContent = pause.checked ? "Tracking paused." : "Tracking resumed.";
}));
exportButton.addEventListener("click", () => run(async () => {
  const data = await call({action:"export"});
  if (!data.rows.length) return;
  const blob = new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "daymark-site-activity.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),10000);
  status.textContent = "Export ready to import into Daymark.";
}));
pairForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const origin = serverOrigin(originField.value.trim());
  if (!origin) { status.textContent = "Enter the HTTPS address of your Daymark server."; return; }
  void run(async () => {
    if (!await chrome.permissions.request({origins:[serverPermission(origin)]})) {
      status.textContent = "Server access was declined.";
      return;
    }
    await call({action:"pair-sync",origin,code:code.value});
    code.value = "";
  });
});
document.querySelector("#sync-now").addEventListener("click", () => run(() => call({action:"sync-now"})));
document.querySelector("#disconnect-sync").addEventListener("click", () => run(() => call({action:"disconnect-sync"})));
void run(async () => {});
