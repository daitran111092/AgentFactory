import { vi } from 'vitest';

/** jsdom has no canvas 2D, rAF queue control, or writable document.hidden — stub all three. */
export function installCanvasStubs() {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 1;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { const id = next++; frames.set(id, cb); return id; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : k === 'measureText' ? (s: string) => ({ width: s.length * 7 }) : () => {}),
    set: (t, k: string, v) => { t[k] = v; return true; },
  });
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as unknown as HTMLCanvasElement['getContext'];
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  return {
    frames,
    /** Runs every queued frame once (frames they request are queued for the next flush). */
    flush(now = performance.now()) { const cbs = [...frames.values()]; frames.clear(); cbs.forEach((cb) => cb(now)); },
    setHidden(h: boolean) { hidden = h; document.dispatchEvent(new Event('visibilitychange')); },
  };
}
