import { useEffect, useRef } from 'react';
import { monaco, monacoThemeOf } from './monaco-setup.ts';
import { useTheme } from '../themes/index.ts';

interface Props {
  root: string; path: string; content: string;
  /** View-only (truncated reads must never be saved back). */
  readOnly?: boolean;
  /** User edits only — loading `content` into the model is not reported. */
  onChange?(value: string): void;
  /** Cmd/Ctrl+S inside the editor (Monaco's command also blocks the browser's save dialog). */
  onSave?(): void;
}

/** Monaco strips a leading U+FEFF from the model; preserveBOM puts it back so saves keep the file's BOM. */
const textOf = (m: monaco.editor.ITextModel): string => m.getValue(undefined, true);

/** View state (scroll/cursor) per file, shared between File mode and the panel. */
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();
const keyOf = (root: string, path: string) => `${root}\0${path}`;

export default function MonacoView({ root, path, content, readOnly = false, onChange, onSave }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const cur = useRef<string | null>(null);
  const theme = useTheme();
  const applying = useRef(false);
  const cbs = useRef({ onChange, onSave, readOnly });
  cbs.current = { onChange, onSave, readOnly };

  useEffect(() => { monaco.editor.setTheme(monacoThemeOf(theme)); }, [theme]);

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      readOnly,
      minimap: { enabled: false },
      theme: monacoThemeOf(theme),
      automaticLayout: true,
      scrollBeyondLastLine: false,
      fontSize: 12,
      model: null,
    });
    editor.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { if (!cbs.current.readOnly) cbs.current.onSave?.(); });
    const sub = ed.onDidChangeModelContent(() => { if (!applying.current) { const m = ed.getModel(); if (m) cbs.current.onChange?.(textOf(m)); } });
    return () => {
      sub.dispose();
      if (cur.current) viewStates.set(cur.current, ed.saveViewState());
      const m = ed.getModel();
      ed.dispose();
      m?.dispose();
      editor.current = null;
      cur.current = null;
    };
  }, []);

  useEffect(() => { editor.current?.updateOptions({ readOnly }); }, [readOnly]);

  /** Loads text into a model without reporting it as an edit. */
  const apply = (m: monaco.editor.ITextModel, v: string) => {
    applying.current = true;
    try { m.setValue(v); } finally { applying.current = false; }
  };

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    const key = keyOf(root, path);
    if (cur.current === key) {
      const model = ed.getModel();
      if (model && textOf(model) !== content) {
        const vs = ed.saveViewState();
        apply(model, content);
        if (vs) ed.restoreViewState(vs);
      }
      return;
    }
    if (cur.current) viewStates.set(cur.current, ed.saveViewState());
    const old = ed.getModel();
    const uri = monaco.Uri.file(`${root}/${path}`);
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(content, undefined, uri);
    if (textOf(model) !== content) apply(model, content);
    ed.setModel(model);
    if (old && old !== model) old.dispose();
    cur.current = key;
    const vs = viewStates.get(key);
    if (vs) ed.restoreViewState(vs);
  }, [root, path, content]);

  return <div ref={host} className="fs-monaco" />;
}
