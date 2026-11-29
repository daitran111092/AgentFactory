import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { connectRelay } from '../src/api.ts';

class FakeWS {
  static OPEN = 1; static instances: FakeWS[] = [];
  readyState = 0; onopen: any; onclose: any; onerror: any; onmessage: any; sent: string[] = [];
  constructor(public url: string) { FakeWS.instances.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  get OPEN() { return 1; }
}

describe('connectRelay reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers(); FakeWS.instances = [];
    vi.stubGlobal('WebSocket', FakeWS);
    vi.stubGlobal('location', { protocol: 'https:', host: 'h' });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('reports status and reconnects with backoff after close', () => {
    const status = vi.fn();
    connectRelay('t', () => {}, status);
    const a = FakeWS.instances[0];
    a.onopen(); expect(status).toHaveBeenLastCalledWith(true);
    a.onclose(); expect(status).toHaveBeenLastCalledWith(false);
    expect(FakeWS.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(2);
    // error then close on same socket schedules only one reconnect
    const b = FakeWS.instances[1];
    b.onerror(); b.onclose();
    vi.advanceTimersByTime(1999); expect(FakeWS.instances).toHaveLength(2);
    vi.advanceTimersByTime(1); expect(FakeWS.instances).toHaveLength(3);
  });
  it('does not reconnect after explicit close()', () => {
    const c = connectRelay('t', () => {});
    c.close();
    FakeWS.instances[0].onclose?.();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances).toHaveLength(1);
  });
});
