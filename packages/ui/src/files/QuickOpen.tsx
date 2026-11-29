import { t } from '@af/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FsFilesResult } from '@af/shared';
import { Api } from '../api.ts';
import { rankFiles, type Match } from './fuzzy.ts';
import { emptyView, openTab, updateView, useFiles } from './state.ts';
import { onQuickOpenRequest } from './quickOpen.ts';

const LIMIT = 50;
/** Last file list per root: a reopen shows it at once while a fresh one loads. */
const cache = new Map<string, FsFilesResult>();

/** `text` (which starts at `offset` in the path) with the matched characters in bold. */
function marked(text: string, offset: number, hits: Set<number>): ReactNode[] {
  const out: ReactNode[] = [];
  let run = '';
  let bold = false;
  const flush = () => { if (run) out.push(bold ? <b key={out.length}>{run}</b> : run); run = ''; };
  for (let i = 0; i < text.length; i++) {
    const h = hits.has(offset + i);
    if (h !== bold) { flush(); bold = h; }
    run += text[i];
  }
  flush();
  return out;
}

export function QuickOpen({ root, onClose }: { root: string; onClose: () => void }) {
  const [list, setList] = useState<{ root: string; data: FsFilesResult | null; error: string | null }>(
    () => ({ root, data: cache.get(root) ?? null, error: null }),
  );
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const view = useFiles((s) => s.byRoot[root] ?? emptyView);
  const box = useRef<HTMLDivElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let live = true;
    setList((p) => (p.root === root ? p : { root, data: cache.get(root) ?? null, error: null }));
    Api.fsFiles(root).then(
      (data) => { cache.set(root, data); if (live) setList({ root, data, error: null }); },
      (e: unknown) => { if (live) setList((p) => ({ ...p, root, error: e instanceof Error ? e.message : String(e) })); },
    );
    return () => { live = false; };
  }, [root]);

  // Focus the input on open; on Esc / outside close hand focus back to where it was (if that element is still
  // there). After choosing a file it is left alone, for the newly opened tab/editor.
  const restoreFocus = useRef(true);
  useLayoutEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.querySelector('input')?.focus();
    return () => { if (restoreFocus.current && prev?.isConnected && prev !== document.body) prev.focus(); };
  }, []);
  // Ctrl/Cmd+P again while open: back to the input, query selected.
  useEffect(() => onQuickOpenRequest(() => {
    const el = box.current?.querySelector('input');
    el?.focus();
    el?.select();
  }), []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) closeRef.current(); };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, []);

  const data = list.root === root ? list.data : null;
  const items: Match[] = useMemo(() => {
    const files = data?.files ?? [];
    if (query.trim()) return rankFiles(query, files, LIMIT);
    const tabs = view.tabs.map((t) => t.path);
    const first = view.active && tabs.includes(view.active) ? [view.active, ...tabs.filter((p) => p !== view.active)] : tabs;
    const seen = new Set(first);
    return [...first, ...files.filter((p) => !seen.has(p))].slice(0, LIMIT).map((path) => ({ path, score: 0, hits: [] }));
  }, [data, query, view.tabs, view.active]);
  const cur = items.length ? Math.min(sel, items.length - 1) : -1;

  useEffect(() => {
    if (cur < 0) return;
    (listEl.current?.children[cur] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
  }, [cur]);

  const choose = (path: string) => {
    restoreFocus.current = false;
    updateView(root, (v) => openTab(v, path, true));
    onClose();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return; // IME (Telex): Enter / arrows / Esc belong to the composition
    const n = items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (n) setSel((cur + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Enter') {
      if (cur >= 0) choose(items[cur].path);
    } else if (e.key === 'Escape') {
      onClose();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const error = list.root === root ? list.error : null;
  return (
    <div className="fs-qo" role="dialog" aria-label={t('files.quickOpenAria')} data-testid="quick-open" ref={box}>
      <input
        className="fs-qo-input"
        data-testid="quick-open-input"
        placeholder={t('files.searchPh')}
        aria-controls="fs-qo-list"
        aria-activedescendant={cur >= 0 ? `fs-qo-${cur}` : undefined}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setSel(0); }}
        onKeyDown={onKey}
        spellCheck={false}
        autoComplete="off"
      />
      {data?.truncated && <div className="fs-qo-note">{t('files.truncatedNote')}</div>}
      <div className="fs-qo-list" id="fs-qo-list" role="listbox" ref={listEl}>
        {items.map((m, i) => {
          const cut = m.path.lastIndexOf('/');
          const hits = new Set(m.hits);
          return (
            <div
              key={m.path}
              id={`fs-qo-${i}`}
              role="option"
              aria-selected={i === cur}
              className={`fs-qo-item${i === cur ? ' is-selected' : ''}`}
              data-testid="quick-open-item"
              data-path={m.path}
              title={m.path}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(m.path)}
            >
              <span className="fs-qo-name">{marked(m.path.slice(cut + 1), cut + 1, hits)}</span>
              {cut > 0 && <span className="fs-qo-dir">{marked(m.path.slice(0, cut), 0, hits)}</span>}
            </div>
          );
        })}
      </div>
      {error && <div className="fs-error">{error}</div>}
      {!error && !data && <div className="fs-qo-note">{t('files.loadingList')}</div>}
      {data && !items.length && <div className="fs-qo-note">{t('files.noMatch')}</div>}
    </div>
  );
}
