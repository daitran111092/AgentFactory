import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { FsReadResult, FsServerFrame } from '@af/shared';
import { Api, ApiError } from '../api.ts';
import { emptyView, useFiles } from './state.ts';
import { useFsWatch } from './useFsWatch.ts';
import { FileTabs } from './FileTabs.tsx';
import { HtmlView } from './HtmlView.tsx';
import { MarkdownView } from './MarkdownView.tsx';
import { useViewMode, viewKindOf } from './viewMode.ts';
import { useFullscreen } from './useFullscreen.ts';
import './styles-files.css';

const MonacoView = lazy(() => import('./MonacoView.tsx'));

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

type Loaded = { kind: 'ok'; data: FsReadResult } | { kind: 'gone' } | { kind: 'error'; message: string };

export function FileViewer({ root }: { root: string }) {
  const view = useFiles((s) => s.byRoot[root] ?? emptyView);
  const active = view.active;
  const [loaded, setLoaded] = useState<{ root: string; path: string; res: Loaded } | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const seq = useRef(0);

  const load = useCallback((path: string) => {
    const n = ++seq.current;
    Api.fsRead(root, path).then(
      (data) => { if (n === seq.current) setLoaded({ root, path, res: { kind: 'ok', data } }); },
      (e: unknown) => {
        if (n !== seq.current) return;
        if (e instanceof ApiError && e.status === 404) setLoaded({ root, path, res: { kind: 'gone' } });
        else setLoaded({ root, path, res: { kind: 'error', message: e instanceof Error ? e.message : String(e) } });
      },
    );
  }, [root]);

  useEffect(() => {
    if (active) load(active);
    else { seq.current++; setLoaded(null); }
  }, [active, load]);

  const files = view.tabs.map((t) => t.path);
  useFsWatch(root, [], files, (changed: FsServerFrame['changed']) => {
    for (const c of changed) {
      // Inactive tabs need no bookkeeping: selecting a tab always re-reads it.
      if (c.kind === 'file' && c.path === activeRef.current) load(c.path);
    }
  });

  let body: JSX.Element | null = null;
  // Until the active file's read lands, keep the previous text of this root on screen: Monaco stays mounted (no blank flash)
  // and swaps models once the new content arrives. Gone / error / binary replace the body.
  const sameRoot = loaded && loaded.root === root ? loaded : null;
  const current = sameRoot && sameRoot.path === active ? sameRoot.res : null;
  const keep = sameRoot && sameRoot.res.kind === 'ok' && !sameRoot.res.data.binary ? sameRoot : null;
  const res = current ?? keep?.res ?? null;
  const shownPath = current ? active : keep?.path ?? null;
  const kind = shownPath ? viewKindOf(shownPath) : null;
  const [mode, setMode] = useViewMode(root, shownPath ?? '');
  const rendered = kind !== null && mode === 'view';
  if (!active || !res || !shownPath) body = null;
  else if (res.kind === 'gone') body = <div className="fs-note">File đã bị xoá</div>;
  else if (res.kind === 'error') body = <div className="fs-error">{res.message}</div>;
  else if (res.data.binary) body = <div className="fs-note">File nhị phân · {formatBytes(res.data.size)} — không xem được</div>;
  else {
    body = (
      <>
        {res.data.truncated && !rendered && <Truncated size={res.data.size} />}
        {rendered ? (
          <RenderedPane path={shownPath} mode={mode} setMode={setMode} notice={res.data.truncated ? <Truncated size={res.data.size} /> : null}>
            {kind === 'markdown' ? <MarkdownView root={root} path={shownPath} content={res.data.content} />
              : <HtmlView path={shownPath} content={res.data.content} />}
          </RenderedPane>
        ) : (
          <>
            {kind && <ModeSwitch mode={mode} setMode={setMode} />}
            <Suspense fallback={<div className="fs-note">…</div>}>
              <MonacoView root={root} path={shownPath} content={res.data.content} />
            </Suspense>
          </>
        )}
      </>
    );
  }

  return (
    <div className="fs-viewer">
      <FileTabs root={root} />
      <div className="fs-viewer-body">{body}</div>
    </div>
  );
}

type Mode = 'view' | 'code';

function ModeSwitch({ mode, setMode }: { mode: Mode; setMode(m: Mode): void }) {
  return (
    <div className="fs-mode" role="group" aria-label="Chế độ xem">
      <button type="button" data-testid="fs-mode-view" className={mode === 'view' ? 'is-on' : ''} aria-pressed={mode === 'view'} onClick={() => setMode('view')}>Xem</button>
      <button type="button" data-testid="fs-mode-code" className={mode === 'code' ? 'is-on' : ''} aria-pressed={mode === 'code'} onClick={() => setMode('code')}>Mã</button>
    </div>
  );
}

/** Rendered markdown / HTML with its toolbar; the whole box goes fullscreen (toolbar included, so Mã and exit stay reachable). */
function RenderedPane({ path, mode, setMode, notice, children }: { path: string; mode: Mode; setMode(m: Mode): void; notice: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const { full, overlay, toggle, exit } = useFullscreen(box);
  const toCode = (m: Mode) => { if (m === 'code') exit(); setMode(m); };
  return (
    <div ref={box} tabIndex={-1} className={`fs-render${overlay ? ' is-overlay' : ''}${full ? ' is-full' : ''}`}>
      <div className="fs-render-bar">
        <ModeSwitch mode={mode} setMode={toCode} />
        {full && <span className="fs-full-name" data-testid="fs-full-name" title={path}>{path.slice(path.lastIndexOf('/') + 1)}</span>}
        <button type="button" className="fs-full-btn" data-testid="fs-fullscreen" aria-pressed={full}
          title={full ? 'Thoát toàn màn hình (Esc)' : 'Toàn màn hình (Esc để thoát)'} onClick={toggle}>{full ? '✕' : '⛶'}</button>
      </div>
      {notice}
      {children}
    </div>
  );
}

function Truncated({ size }: { size: number }) {
  return <div className="fs-trunc">Đang xem 1 MB đầu / {formatBytes(size)}</div>;
}
