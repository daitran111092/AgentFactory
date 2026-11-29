import { describe, expect, it } from 'vitest';
import { closeTab, emptyView, filesStore, openTab, pinTab, reveal, setExpanded, tabLabel, updateView } from '../src/files/state.ts';

describe('files state', () => {
  it('openTab preview/pin semantics', () => {
    let v = openTab(emptyView, 'a', false);
    expect(v.tabs).toEqual([{ path: 'a', preview: true }]);
    expect(v.active).toBe('a');
    v = openTab(v, 'b', false);
    expect(v.tabs).toEqual([{ path: 'b', preview: true }]);
    v = openTab(v, 'c', true);
    expect(v.tabs).toEqual([{ path: 'b', preview: true }, { path: 'c', preview: false }]);
    expect(v.active).toBe('c');
    v = openTab(v, 'b', true);
    expect(v.tabs).toEqual([{ path: 'b', preview: false }, { path: 'c', preview: false }]);
    expect(v.active).toBe('b');
  });

  it('preview replaces the existing preview in place', () => {
    let v = openTab(emptyView, 'b', false);
    v = openTab(v, 'x', true);
    v = openTab(v, 'd', false);
    expect(v.tabs.map((t) => t.path)).toEqual(['d', 'x']);
  });

  it('opening an existing tab without pin just activates it', () => {
    let v = openTab(openTab(emptyView, 'a', true), 'b', true);
    v = openTab(v, 'a', false);
    expect(v.active).toBe('a');
    expect(v.tabs).toEqual([{ path: 'a', preview: false }, { path: 'b', preview: false }]);
  });

  it('pinTab clears preview', () => {
    const v = pinTab(openTab(emptyView, 'a', false), 'a');
    expect(v.tabs[0].preview).toBe(false);
  });

  it('closeTab picks right, then left, then null', () => {
    let v = openTab(openTab(openTab(emptyView, 'a', true), 'b', true), 'c', true);
    v = { ...v, active: 'b' };
    v = closeTab(v, 'b');
    expect(v.active).toBe('c');
    v = closeTab(v, 'c');
    expect(v.active).toBe('a');
    v = closeTab(v, 'a');
    expect(v.active).toBeNull();
    expect(v.tabs).toEqual([]);
  });

  it('closing a non-active tab keeps active', () => {
    const v = closeTab(openTab(openTab(emptyView, 'a', true), 'b', true), 'a');
    expect(v.active).toBe('b');
  });

  it('setExpanded + reveal', () => {
    let v = setExpanded(emptyView, 'a', true);
    expect(v.expanded).toEqual(['a']);
    expect(setExpanded(v, 'a', true)).toBe(v);
    v = setExpanded(v, 'a', false);
    expect(v.expanded).toEqual([]);
    v = reveal(emptyView, 'a/b/c.ts');
    expect(v.expanded).toEqual(expect.arrayContaining(['a', 'a/b']));
    expect(v.expanded).not.toContain('');
    expect(reveal(v, 'a/b/c.ts')).toBe(v);
  });

  it('tabLabel disambiguates duplicate names', () => {
    const tabs = [{ path: 'src/index.ts', preview: false }, { path: 'test/index.ts', preview: false }, { path: 'x.ts', preview: false }];
    expect(tabLabel(tabs, 'src/index.ts')).toEqual({ name: 'index.ts', hint: 'src' });
    expect(tabLabel(tabs, 'x.ts')).toEqual({ name: 'x.ts' });
  });

  it('filesStore + updateView', () => {
    let n = 0;
    const off = filesStore.subscribe(() => n++);
    updateView('/r', (v) => openTab(v, 'a', true));
    expect(filesStore.get().byRoot['/r'].active).toBe('a');
    expect(n).toBe(1);
    updateView('/r', (v) => v);
    expect(n).toBe(1);
    off();
  });
});
