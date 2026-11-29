import type { AppEvent, BridgeSync } from '@af/shared';
const DB = 'relay-cache', STORE = 'sessions';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(STORE); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
export async function saveSession(id: string, events: AppEvent[]): Promise<void> {
  const d = await db(); await new Promise<void>((res, rej) => { const tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(events, id); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}
export async function loadSession(id: string): Promise<AppEvent[] | undefined> {
  const d = await db(); return new Promise((res, rej) => { const tx = d.transaction(STORE, 'readonly'); const g = tx.objectStore(STORE).get(id); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); });
}

const LIST_KEY = '__list';
/** The session list (sessions, pending cards, projects, groups) for an instant first paint next time. */
export async function saveList(list: BridgeSync): Promise<void> {
  const d = await db(); await new Promise<void>((res, rej) => { const tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(list, LIST_KEY); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
}
export async function loadList(): Promise<BridgeSync | undefined> {
  const d = await db(); return new Promise((res, rej) => { const tx = d.transaction(STORE, 'readonly'); const g = tx.objectStore(STORE).get(LIST_KEY); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); });
}
