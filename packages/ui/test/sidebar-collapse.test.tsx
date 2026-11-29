// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { OPEN_STORE_KEY, ancestorsOf, defaultOpen, loadOpen, useCollapse } from '../src/sidebar/useCollapse.ts';
import type { ProjectItem } from '../src/sidebar/tree.ts';

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('defaultOpen', () => {
  it('opens projects, keeps "Cũ hơn" closed', () => {
    expect(defaultOpen('project:P')).toBe(true);
    expect(defaultOpen('older:P')).toBe(false);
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
    expect(result.current.isOpen('older:H')).toBe(false);
    act(() => result.current.toggle('older:H'));
    expect(result.current.isOpen('older:H')).toBe(true);
    expect(JSON.parse(localStorage.getItem(OPEN_STORE_KEY)!)).toEqual({ 'older:H': true });
  });
  it('reads the persisted map on mount', () => {
    localStorage.setItem(OPEN_STORE_KEY, JSON.stringify({ 'project:P': true }));
    const { result } = renderHook(() => useCollapse());
    expect(result.current.isOpen('project:P')).toBe(true);
  });
  it('does not throw when setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const { result } = renderHook(() => useCollapse());
    expect(() => act(() => result.current.toggle('older:H'))).not.toThrow();
    expect(result.current.isOpen('older:H')).toBe(true);
  });
  it('openAll opens every key', () => {
    const { result } = renderHook(() => useCollapse());
    act(() => result.current.openAll(['older:H', 'older:H']));
    expect([result.current.isOpen('older:H'), result.current.isOpen('older:H')]).toEqual([true, true]);
  });
});

describe('ancestorsOf', () => {
  const s = (id: string) => ({ id }) as never;
  const tree: ProjectItem[] = [{ key: 'project:P', project: { id: 'P' } as never, running: false, sessions: { direct: [s('d1')], older: [s('o1')] } }];
  it('finds the path for every placement', () => {
    expect(ancestorsOf(tree, 'd1')).toEqual(['project:P']);
    expect(ancestorsOf(tree, 'o1')).toEqual(['project:P', 'older:P']);
    expect(ancestorsOf(tree, 'nope')).toBeNull();
  });
});
