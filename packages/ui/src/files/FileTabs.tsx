import { t as tr } from '@af/shared';
import { bufKey, emptyView, pinTab, requestCloseTab, tabLabel, updateView, useFiles } from './state.ts';
import './styles-files.css';

export function FileTabs({ root }: { root: string }) {
  const view = useFiles((s) => s.byRoot[root] ?? emptyView);
  const buffers = useFiles((s) => s.buffers);
  if (view.tabs.length === 0) return null;
  return (
    <div className="fs-tabs" role="tablist">
      {view.tabs.map((t) => {
        const { name, hint } = tabLabel(view.tabs, t.path);
        const dirty = !!buffers?.[bufKey(root, t.path)]?.dirty;
        const cls = ['fs-tab', t.preview ? 'is-preview' : '', view.active === t.path ? 'is-active' : ''].filter(Boolean).join(' ');
        return (
          <div
            key={t.path}
            role="tab"
            aria-selected={view.active === t.path}
            className={cls}
            title={t.path}
            onClick={() => updateView(root, (v) => (v.active === t.path ? v : { ...v, active: t.path }))}
            onDoubleClick={() => updateView(root, (v) => pinTab(v, t.path))}
            onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
            onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); requestCloseTab(root, t.path); } }}
          >
            <span className="fs-tab-name">{name}</span>
            {hint && <span className="fs-tab-hint">{hint}</span>}
            {dirty && <span className="fs-tab-dirty" title={tr('files.unsaved')}>●</span>}
            <button
              type="button"
              className="fs-tab-x"
              aria-label={tr('files.closeTab', { name })}
              onClick={(e) => { e.stopPropagation(); requestCloseTab(root, t.path); }}
            >✕</button>
          </div>
        );
      })}
    </div>
  );
}
