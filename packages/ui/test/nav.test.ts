// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { NAV_KEY, initialNav, loadNav, nav, resolveMode, saveNav, type NavState } from '../src/state/nav.ts';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('persistence', () => {
  it('saves the mode and loads it back', () => {
    saveNav({ mode: 'files' });
    expect(JSON.parse(localStorage.getItem(NAV_KEY)!)).toEqual({ mode: 'files' });
    expect(loadNav()).toEqual({ mode: 'files' });
    expect(initialNav()).toEqual({ mode: 'files' });
  });

  it('History is a saved mode too', () => {
    saveNav({ mode: 'history' });
    expect(loadNav()).toEqual({ mode: 'history' });
  });

  it('an unknown saved mode (the removed Map) loads as no choice and resolves to Chat', () => {
    localStorage.setItem(NAV_KEY, JSON.stringify({ mode: 'map', focus: { projectId: 'P' } }));
    expect(loadNav()).toEqual({ mode: null });
    localStorage.setItem(NAV_KEY, JSON.stringify({ mode: 'weird' }));
    expect(resolveMode(loadNav())).toBe('chat');
  });

  it('corrupt or unavailable storage falls back to defaults', () => {
    localStorage.setItem(NAV_KEY, '{not json');
    expect(loadNav()).toEqual({ mode: null });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadNav()).toEqual({ mode: null });
    expect(() => saveNav({ mode: 'chat' })).not.toThrow();
  });

  it('nav.set notifies subscribers and persists; nav.replace does not persist', () => {
    const seen = vi.fn();
    const off = nav.subscribe(seen);
    nav.replace({ mode: null });
    nav.set((n) => ({ ...n, mode: 'files' }));
    expect(seen).toHaveBeenCalledTimes(2);
    expect(JSON.parse(localStorage.getItem(NAV_KEY)!).mode).toBe('files');
    off();
  });
});

describe('resolveMode', () => {
  it('follows the saved mode, and defaults to chat', () => {
    expect(resolveMode({ mode: 'files' })).toBe('files');
    expect(resolveMode({ mode: 'chat' })).toBe('chat');
    expect(resolveMode({ mode: 'history' })).toBe('history');
    expect(resolveMode({ mode: null })).toBe('chat');
    expect(resolveMode({ mode: 'map' } as unknown as NavState)).toBe('chat');
  });
});
