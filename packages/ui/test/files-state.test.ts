// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anyDirty, bufKey, closeTab, dropBuffer, editBuffer, emptyView, filesStore, hasConflict, keepMine, openTab, pinTab, requestCloseTab,
  reveal, setExpanded, syncRead, tabLabel, updateView,
} from '../src/files/state.ts';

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

describe('edit buffers', () => {
  const buf = (root: string, path: string) => filesStore.get().buffers?.[bufKey(root, path)];
  const reset = () => filesStore.set(() => ({ byRoot: { '/r': { expanded: [], tabs: [{ path: 'a', preview: true }], active: 'a' } }, rootFor: {} }));
  afterEach(() => vi.unstubAllGlobals());

  it('editBuffer marks dirty with the base mtime from the read, pins a preview tab; typing back to the disk text is clean', () => {
    reset();
    editBuffer('/r', 'a', 'x2', { content: 'x', mtimeMs: 100 });
    expect(buf('/r', 'a')).toEqual({ content: 'x2', baseMtimeMs: 100, dirty: true });
    expect(filesStore.get().byRoot['/r'].tabs[0].preview).toBe(false);
    expect(anyDirty()).toBe(true);
    editBuffer('/r', 'a', 'x3', { content: 'x', mtimeMs: 999 });
    expect(buf('/r', 'a')).toEqual({ content: 'x3', baseMtimeMs: 100, dirty: true });
    dropBuffer('/r', 'a');
    expect(buf('/r', 'a')).toBeUndefined();
    editBuffer('/r', 'a', 'x', { content: 'x', mtimeMs: 100 });
    expect(buf('/r', 'a')).toBeUndefined();
    expect(anyDirty()).toBe(false);
  });

  it('syncRead: clean buffer gives way to disk; dirty buffer records the disk mtime ⇒ conflict; keepMine rebases', () => {
    reset();
    filesStore.set((s) => ({ ...s, buffers: { [bufKey('/r', 'a')]: { content: 'saved', baseMtimeMs: 200, dirty: false } } }));
    syncRead('/r', 'a', { mtimeMs: 300 });
    expect(buf('/r', 'a')).toBeUndefined();
    editBuffer('/r', 'a', 'mine', { content: 'x', mtimeMs: 100 });
    syncRead('/r', 'a', { mtimeMs: 100 });
    expect(hasConflict(buf('/r', 'a'))).toBe(false);
    syncRead('/r', 'a', { mtimeMs: 150 });
    expect(hasConflict(buf('/r', 'a'))).toBe(true);
    keepMine('/r', 'a');
    expect(buf('/r', 'a')).toMatchObject({ content: 'mine', baseMtimeMs: 150, dirty: true });
    expect(hasConflict(buf('/r', 'a'))).toBe(false);
  });

  it('syncRead ignores a read older than the buffer base (it started before the save)', () => {
    reset();
    filesStore.set((s) => ({ ...s, buffers: { [bufKey('/r', 'a')]: { content: 'saved', baseMtimeMs: 200, dirty: false } } }));
    expect(syncRead('/r', 'a', { mtimeMs: 150 })).toBe(false);
    expect(buf('/r', 'a')).toEqual({ content: 'saved', baseMtimeMs: 200, dirty: false });
    editBuffer('/r', 'a', 'more', { content: 'x', mtimeMs: 1 });
    syncRead('/r', 'a', { mtimeMs: 150 });
    expect(hasConflict(buf('/r', 'a'))).toBe(false);
    expect(syncRead('/r', 'a', { mtimeMs: 250 })).toBe(true);
    expect(hasConflict(buf('/r', 'a'))).toBe(true);
  });

  it('requestCloseTab asks before dropping a dirty tab; cancel keeps tab and buffer', () => {
    reset();
    editBuffer('/r', 'a', 'mine', { content: 'x', mtimeMs: 1 });
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    requestCloseTab('/r', 'a');
    expect(confirm).toHaveBeenCalledWith('Discard unsaved changes?');
    expect(filesStore.get().byRoot['/r'].tabs).toHaveLength(1);
    expect(buf('/r', 'a')?.dirty).toBe(true);
    confirm.mockReturnValue(true);
    requestCloseTab('/r', 'a');
    expect(filesStore.get().byRoot['/r'].tabs).toHaveLength(0);
    expect(buf('/r', 'a')).toBeUndefined();
  });

  it('requestCloseTab on a clean tab does not ask', () => {
    reset();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    requestCloseTab('/r', 'a');
    expect(confirm).not.toHaveBeenCalled();
    expect(filesStore.get().byRoot['/r'].tabs).toHaveLength(0);
  });
});
