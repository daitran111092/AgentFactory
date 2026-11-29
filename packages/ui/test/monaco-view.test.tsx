// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A minimal fake of the monaco API surface MonacoView uses.
const h = vi.hoisted(() => {
  const state: { opts: Record<string, unknown> | null; commands: { key: number; run(): void }[]; listeners: (() => void)[]; value: string; updates: Record<string, unknown>[] } =
    { opts: null, commands: [], listeners: [], value: '', updates: [] };
  const model = {
    // Like Monaco: a leading U+FEFF is dropped unless preserveBOM.
    getValue: (_eol?: unknown, preserveBOM?: boolean) => (!preserveBOM && state.value.startsWith('\uFEFF') ? state.value.slice(1) : state.value),
    setValue: (v: string) => { state.value = v; state.listeners.forEach((f) => f()); },
    dispose: () => {},
  };
  const editor = {
    addCommand: (key: number, run: () => void) => { state.commands.push({ key, run }); return 'id'; },
    onDidChangeModelContent: (f: () => void) => { state.listeners.push(f); return { dispose: () => {} }; },
    updateOptions: (o: Record<string, unknown>) => { state.updates.push(o); },
    getModel: () => model, setModel: () => {}, getValue: () => model.getValue(),
    saveViewState: () => null, restoreViewState: () => {}, dispose: () => {},
  };
  const monaco = {
    KeyMod: { CtrlCmd: 2048 }, KeyCode: { KeyS: 49 },
    Uri: { file: (p: string) => p },
    editor: {
      create: (_el: unknown, o: Record<string, unknown>) => { state.opts = o; return editor; },
      setTheme: () => {},
      getModel: () => null,
      createModel: (v: string) => { state.value = v; return model; },
    },
  };
  return { state, monaco, model };
});
vi.mock('../src/files/monaco-setup.ts', () => ({ monaco: h.monaco, monacoThemeOf: () => 'vs-dark' }));
vi.mock('../src/themes/index.ts', () => ({ useTheme: () => 'x' }));
import MonacoView from '../src/files/MonacoView.tsx';

beforeEach(() => { h.state.commands.length = 0; h.state.listeners.length = 0; h.state.updates.length = 0; h.state.value = ''; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('MonacoView · BOM', () => {
  it('edits of a BOM file are reported with the BOM, and the model is not re-applied for unchanged content', () => {
    const onChange = vi.fn();
    const setValue = vi.spyOn(h.model, 'setValue');
    const { rerender } = render(<MonacoView root="/r" path="bom.ts" content={'\uFEFFhi'} onChange={onChange} />);
    setValue.mockClear();
    rerender(<MonacoView root="/r" path="bom.ts" content={'\uFEFFhi'} onChange={onChange} />);
    expect(setValue).not.toHaveBeenCalled();
    h.state.value = '\uFEFFhi!';
    h.state.listeners.forEach((f) => f());
    expect(onChange).toHaveBeenLastCalledWith('\uFEFFhi!');
  });
});

describe('MonacoView', () => {
  it('is editable, binds Cmd/Ctrl+S to onSave, reports user edits but not programmatic loads', () => {
    const onSave = vi.fn();
    const onChange = vi.fn();
    const { rerender } = render(<MonacoView root="/r" path="a.ts" content="A" onChange={onChange} onSave={onSave} />);
    expect(h.state.opts?.readOnly).toBe(false);
    const cmd = h.state.commands.find((c) => c.key === (2048 | 49));
    expect(cmd).toBeTruthy();
    cmd!.run();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    h.state.value = 'AB';
    h.state.listeners.forEach((f) => f()); // a keystroke
    expect(onChange).toHaveBeenCalledWith('AB');
    onChange.mockClear();
    rerender(<MonacoView root="/r" path="a.ts" content="DISK" onChange={onChange} onSave={onSave} />);
    expect(h.state.value).toBe('DISK');
    expect(onChange).not.toHaveBeenCalled();
    rerender(<MonacoView root="/r" path="a.ts" content="DISK" readOnly onChange={onChange} onSave={onSave} />);
    expect(h.state.updates).toContainEqual({ readOnly: true });
    onSave.mockClear();
    h.state.commands.find((c) => c.key === (2048 | 49))!.run();
    expect(onSave).not.toHaveBeenCalled();
  });
});
