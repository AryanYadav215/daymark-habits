import { applyCommand } from "./commands.mjs";
import { emptyState } from "./model.mjs";

export const activeAccount = "daymark-active-account-v1";

export async function api(endpoint, body) {
  const options = { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) };
  if (body !== undefined) Object.assign(options, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const response = await fetch(`./api/v1/${endpoint}`, options);
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(json.error ?? "Sync service unavailable."), { status: response.status });
  return json;
}

export function cachedAccount() {
  try {
    const account = JSON.parse(localStorage.getItem(activeAccount));
    if (typeof account?.id === "string" && /^[a-f0-9-]{36}$/.test(account.id) && typeof account.username === "string") return account;
  } catch { /* Browser storage may be disabled. */ }
  return null;
}

export function rememberAccount(account) {
  if (account) {
    const { email, ...profile } = account;
    localStorage.setItem(activeAccount, JSON.stringify(profile));
  } else {
    localStorage.removeItem(activeAccount);
  }
}

export function accountTransaction(database, account, change) {
  return new Promise((resolve, reject) => {
    const tx = database.transaction("workspace", change ? "readwrite" : "readonly");
    const store = tx.objectStore("workspace");
    const key = `account:${account}`;
    const request = store.get(key);
    let result;
    let failure;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error);
    request.onsuccess = () => {
      try {
        const current = request.result ?? { snapshot: emptyState(), batch: [], revision: -1 };
        result = change ? change(current) : current;
        if (change) {
          if (result) store.put(result, key);
          else store.delete(key);
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
  });
}

export function projectAccount(record) {
  let state = structuredClone(record.snapshot);
  for (const { command } of record.batch) state = applyCommand(state, command);
  state.demo = false;
  return state;
}

const MAX_BATCH_SIZE = 8_400_000;

export function nextBatch(batch) {
  const result = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const edit of batch.slice(0, 100)) {
    bytes += encoder.encode(JSON.stringify(edit)).length + 1;
    if (bytes > MAX_BATCH_SIZE) break;
    result.push(edit);
  }
  return result;
}

export function acceptSync(record, response, batch) {
  const accepted = new Set(batch.map((item) => item.id));
  if (!response.unchanged && response.revision >= record.revision) {
    record.snapshot = response.snapshot;
    record.revision = response.revision;
  }
  record.batch = record.batch.filter(({ id }) => !accepted.has(id));
  return record;
}
