// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clientId } from '../src/api.ts';
import { PRESENCE_HEARTBEAT_MS, resyncPresence, setPresenceSession, startPresence } from '../src/state/presence.ts';

let fetchMock: ReturnType<typeof vi.fn>, hasFocus: boolean, visibility: DocumentVisibilityState, stop: (() => void) | null;
const sent = () => fetchMock.mock.calls.map(([url, init]) => ({ url, keepalive: init.keepalive, ...JSON.parse(init.body) }));
const lastSent = () => sent()[sent().length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
  hasFocus = true; visibility = 'visible';
  vi.spyOn(document, 'hasFocus').mockImplementation(() => hasFocus);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  setPresenceSession(null);
  stop = null;
});
afterEach(() => { stop?.(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('presence reporter', () => {
  it('reports on start with this tab clientId', () => {
    stop = startPresence();
    expect(sent()).toEqual([{ url: '/api/presence', keepalive: false, clientId, sessionId: null, focused: true }]);
  });

  it('reports right away when the open session changes, not when it stays the same', () => {
    stop = startPresence();
    setPresenceSession('X');
    expect(lastSent()).toMatchObject({ sessionId: 'X', focused: true });
    const n = sent().length;
    setPresenceSession('X');
    expect(sent()).toHaveLength(n);
    setPresenceSession(null);
    expect(lastSent()).toMatchObject({ sessionId: null });
  });

  it('reports blur as not focused and focus as focused', () => {
    stop = startPresence();
    setPresenceSession('X');
    hasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(lastSent()).toMatchObject({ sessionId: 'X', focused: false });
    hasFocus = true;
    window.dispatchEvent(new Event('focus'));
    expect(lastSent()).toMatchObject({ sessionId: 'X', focused: true });
  });

  it('reports visibilitychange (hidden = not focused)', () => {
    stop = startPresence();
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(lastSent()).toMatchObject({ focused: false });
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(lastSent()).toMatchObject({ focused: true });
  });

  it('pagehide sends a keepalive not-focused report', () => {
    stop = startPresence();
    window.dispatchEvent(new Event('pagehide'));
    expect(lastSent()).toMatchObject({ focused: false, keepalive: true });
  });

  it('heartbeats every 30 s only while focused', () => {
    stop = startPresence();
    const n = sent().length;
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS);
    expect(sent()).toHaveLength(n + 1);
    expect(lastSent()).toMatchObject({ focused: true });
    hasFocus = false;
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 3);
    expect(sent()).toHaveLength(n + 1);
  });

  it('resync re-sends the current state; nothing is sent before start or after stop', () => {
    setPresenceSession('X');
    resyncPresence();
    expect(sent()).toHaveLength(0);
    stop = startPresence();
    resyncPresence();
    expect(lastSent()).toMatchObject({ sessionId: 'X', focused: true });
    stop(); stop = null;
    const n = sent().length;
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS);
    setPresenceSession('Y');
    expect(sent()).toHaveLength(n);
  });

  it('a failed request does not throw', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    stop = startPresence();
    await vi.runOnlyPendingTimersAsync();
    expect(fetchMock).toHaveBeenCalled();
  });
});
