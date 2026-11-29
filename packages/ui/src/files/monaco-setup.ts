import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';
import { THEMES } from '../themes/index.ts';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_id: string, label: string): Worker {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

// Viewer/editor without language services: no squiggles.
const off = { noSemanticValidation: true, noSyntaxValidation: true };
monaco.typescript.typescriptDefaults.setDiagnosticsOptions(off);
monaco.typescript.javascriptDefaults.setDiagnosticsOptions(off);
monaco.json.jsonDefaults.setDiagnosticsOptions({ validate: false });

for (const t of THEMES) {
  if (!t.editor) continue;
  monaco.editor.defineTheme(`af-${t.id}`, { base: 'vs-dark', inherit: true, rules: [], colors: {
    'editor.background': t.editor.bg, 'editor.foreground': t.editor.fg, 'editor.selectionBackground': t.editor.select,
    'editorLineNumber.foreground': t.editor.line, 'editorGutter.background': t.editor.bg,
  } });
}

/** Monaco's name for an app theme; Shapez keeps the stock dark theme. */
export const monacoThemeOf = (id: string): string => (THEMES.find((t) => t.id === id)?.editor ? `af-${id}` : 'vs-dark');

export { monaco };
