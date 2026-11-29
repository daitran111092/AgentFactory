import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { connect } from '../src/state/connection.ts';
import { store } from '../src/state/store.ts';
import { tokenFromInput } from '../src/api.ts';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: ((this: WebSocket, ev: Event) => any) | null = null;
  onmessage: ((this: WebSocket, ev: MessageEvent) => any) | null = null;
  onclose: ((this: WebSocket, ev: CloseEvent) => any) | null = null;

  constructor() {
    FakeWebSocket.instances.push(this);
  }

  fire(type: 'open' | 'close' | 'message') {
    if (type === 'open') this.onopen?.call(this as any, new Event('open'));
    if (type === 'close') this.onclose?.call(this as any, new CloseEvent('close'));
    if (type === 'message') this.onmessage?.call(this as any, new MessageEvent('message', { data: '{}' }));
  }

  close() {
    this.onclose?.call(this as any, new CloseEvent('close'));
  }
}

describe('connect', () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    vi.stubGlobal('fetch', vi.fn(async () => {
      await gate;
      return new Response(JSON.stringify({ projects: [], sessions: [], interactions: [], lastSeq: 0 }), { status: 200 });
    }));
    vi.stubGlobal('WebSocket', FakeWebSocket as any);
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173' });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.restoreAllMocks();
  });

  it('stop while the snapshot is loading creates no socket', async () => {
    const stop = connect();
    stop();
    release();
    await vi.runAllTimersAsync();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('stop after a disconnect prevents reconnect', async () => {
    release();
    const stop = connect();
    await vi.runAllTimersAsync();
    expect(FakeWebSocket.instances).toHaveLength(1);

    FakeWebSocket.instances[0].fire('close');
    stop();
    await vi.advanceTimersByTimeAsync(20000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});

describe('connect after a daemon restart (token rotated)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })));
    vi.stubGlobal('WebSocket', FakeWebSocket as any);
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173' });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => { vi.clearAllTimers(); vi.restoreAllMocks(); store.set((s) => ({ ...s, authFailed: false })); });

  it('401 stops the retry loop and flags authFailed', async () => {
    const stop = connect();
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(store.get().authFailed).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(0);
    stop();
  });
});

describe('tokenFromInput', () => {
  it('accepts a full link with ?token= or a bare token', () => {
    expect(tokenFromInput('http://127.0.0.1:4870/?token=abc123')).toBe('abc123');
    expect(tokenFromInput('  Agent Factory ready: http://127.0.0.1:4870/?token=deadbeef  ')).toBe('deadbeef');
    expect(tokenFromInput(' deadbeef\n')).toBe('deadbeef');
    expect(tokenFromInput('http://127.0.0.1:4870/')).toBeNull();
    expect(tokenFromInput('   ')).toBeNull();
  });
});
