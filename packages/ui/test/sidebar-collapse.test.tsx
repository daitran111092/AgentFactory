// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { OPEN_STORE_KEY, ancestorsOf, defaultOpen, loadOpen, useCollapse } from '../src/sidebar/useCollapse.ts';
import type { ProjectItem } from '../src/sidebar/tree.ts';

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('defaultOpen', () => {
  it('opens only hot nodes', () => {
    expect(defaultOpen('project:P', true)).toBe(true);
    expect(defaultOpen('project:P', false)).toBe(false);
    expect(defaultOpen('older:P', false)).toBe(false);
  });
});

describe('loadOpen', () => {
  it('returns {} for missing, broken or non-object JSON', () => {
    expect(loadOpen()).toEqual({});
    localStorage.setItem(OPEN_STORE_KEY, '{nope'); expect(loadOpen()).toEqual({});
    localStorage.setItem(OPEN_STORE_KEY, '[1,2]'); expect(loadOpen()).toEqual({});
    localStorage.setItem(OPEN_STORE_KEY, 'null'); expect(loadOpen()).toEqual({});
  });
  it('returns {} when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(loadOpen()).toEqual({});
  });
});

describe('useCollapse', () => {
  it('toggle flips from the default and persists', () => {
    const { result } = renderHook(() => useCollapse());
    expect(result.current.isOpen('project:H')).toBe(false);
    act(() => result.current.toggle('project:H'));
    expect(result.current.isOpen('project:H')).toBe(true);
    expect(JSON.parse(localStorage.getItem(OPEN_STORE_KEY)!)).toEqual({ 'project:H': true });
    // a hot node the user closed stays closed
    act(() => result.current.toggle('project:Q', true));
    expect(result.current.isOpen('project:Q', true)).toBe(false);
  });
  it('reads the persisted map on mount', () => {
    localStorage.setItem(OPEN_STORE_KEY, JSON.stringify({ 'project:P': true }));
    const { result } = renderHook(() => useCollapse());
    expect(result.current.isOpen('project:P')).toBe(true);
  });
  it('does not throw when setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const { result } = renderHook(() => useCollapse());
    expect(() => act(() => result.current.toggle('project:H'))).not.toThrow();
    expect(result.current.isOpen('project:H')).toBe(true);
  });
  it('openAll opens every key', () => {
    const { result } = renderHook(() => useCollapse());
    act(() => result.current.openAll(['project:H', 'older:H']));
    expect([result.current.isOpen('project:H'), result.current.isOpen('older:H')]).toEqual([true, true]);
  });
});

describe('ancestorsOf', () => {
  const s = (id: string) => ({ id }) as never;
  const tree: ProjectItem[] = [{
    key: 'project:H', project: { id: 'H' } as never, label: 'H', running: false, asking: false, awaiting: false, flagged: [], attention: false, lastActivity: null,
    sessions: { direct: [s('d1')], archived: [s('o1')], groups: [{ key: 'group:G', group: { id: 'G' } as never, sessions: [s('g1')], running: false, attention: false }] },
  }];
  it('finds the path for direct, grouped and archived sessions', () => {
    expect(ancestorsOf(tree, 'd1')).toEqual(['project:H']);
    expect(ancestorsOf(tree, 'g1')).toEqual(['project:H', 'group:G']);
    expect(ancestorsOf(tree, 'o1')).toEqual(['project:H', 'archived:H']);
    expect(ancestorsOf(tree, 'nope')).toBeNull();
  });
});
