import { useEffect, useRef } from 'react';
import { monaco, monacoThemeOf } from './monaco-setup.ts';
import { useTheme } from '../themes/index.ts';

interface Props { root: string; path: string; content: string }

/** View state (scroll/cursor) per file, shared between File mode and the panel. */
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();
const keyOf = (root: string, path: string) => `${root}\0${path}`;

export default function MonacoView({ root, path, content }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const cur = useRef<string | null>(null);
  const theme = useTheme();

  useEffect(() => { monaco.editor.setTheme(monacoThemeOf(theme)); }, [theme]);

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      readOnly: true,
      minimap: { enabled: false },
      theme: monacoThemeOf(theme),
      automaticLayout: true,
      scrollBeyondLastLine: false,
      fontSize: 12,
      model: null,
    });
    editor.current = ed;
    return () => {
      if (cur.current) viewStates.set(cur.current, ed.saveViewState());
      const m = ed.getModel();
      ed.dispose();
      m?.dispose();
      editor.current = null;
      cur.current = null;
    };
  }, []);

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    const key = keyOf(root, path);
    if (cur.current === key) {
      const model = ed.getModel();
      if (model && model.getValue() !== content) {
        const vs = ed.saveViewState();
        model.setValue(content);
        if (vs) ed.restoreViewState(vs);
      }
      return;
    }
    if (cur.current) viewStates.set(cur.current, ed.saveViewState());
    const old = ed.getModel();
    const uri = monaco.Uri.file(`${root}/${path}`);
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(content, undefined, uri);
    if (model.getValue() !== content) model.setValue(content);
    ed.setModel(model);
    if (old && old !== model) old.dispose();
    cur.current = key;
    const vs = viewStates.get(key);
    if (vs) ed.restoreViewState(vs);
  }, [root, path, content]);

  return <div ref={host} className="fs-monaco" />;
}
