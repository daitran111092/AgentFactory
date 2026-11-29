import type { AppEvent } from '@af/shared';
import { Api, ApiError, wsUrl } from '../api.ts';
import { store } from './store.ts';
import { applySnapshot, reduce, withItems } from './reduce.ts';

export function connect(onEvent?: (e: AppEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(open, delay);
    delay = Math.min(delay * 2, 10_000);
  };

  async function open() {
    try {
      const snap = await Api.state();
      if (stopped) return;
      store.set((s) => ({ ...applySnapshot(s, snap), authFailed: false }));
    } catch (err) {
      if (stopped) return;
      if (err instanceof ApiError && err.status === 401) { store.set((s) => ({ ...s, connected: false, authFailed: true })); return; }
      schedule();
      return;
    }
    if (stopped) return;
    ws = new WebSocket(wsUrl(store.get().lastSeq));
    ws.onopen = () => { if (!stopped) { delay = 1000; store.set((s) => ({ ...s, connected: true })); } };
    ws.onmessage = (m) => { if (!stopped) { const e = JSON.parse(String(m.data)) as AppEvent; store.set((s) => reduce(s, e)); onEvent?.(e); } };
    ws.onclose = () => { if (!stopped) { store.set((s) => ({ ...s, connected: false })); ws = null; schedule(); } };
  }

  void open();
  return () => { stopped = true; if (timer !== null) clearTimeout(timer); ws?.close(); };
}

export async function loadSession(id: string): Promise<void> {
  const events = await Api.sessionEvents(id);
  store.set((s) => withItems(s, id, events));
}
