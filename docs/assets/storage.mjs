import { dateKey, sampleState } from "./model.mjs";

export function openStore(instance = location.pathname.replace(/(?:index\.html)?$/, "").replace(/\/$/, "") || "/") {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`daymark:${instance}`, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("workspace");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Close older Daymark tabs and try again."));
  });
}

export function transact(database, update) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("workspace", "readwrite");
    const store = transaction.objectStore("workspace");
    const request = store.get("state");
    let result;
    let failure;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure ?? transaction.error);
    request.onsuccess = () => {
      try {
        const existing = request.result;
        const current = existing ?? sampleState(dateKey());
        const needsJournal = current.journal === undefined;
        if (needsJournal) current.journal = current.demo ? sampleState(dateKey()).journal : {};
        result = update ? update(current) : current;
        if (update || !existing || needsJournal) store.put(result, "state");
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
  });
}
