import { t } from '@af/shared';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { FsReadResult, FsServerFrame } from '@af/shared';
import { Api, ApiError } from '../api.ts';
import { bufKey, dropBuffer, editBuffer, emptyView, hasConflict, keepMine, syncRead, useFiles, type EditBuffer } from './state.ts';
import { isSaveKey, saveFile } from './save.ts';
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
      (data) => {
        if (n !== seq.current) return;
        if (!data.binary) syncRead(root, path, data);
        setLoaded({ root, path, res: { kind: 'ok', data } });
      },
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
  const buf = useFiles((s) => (shownPath ? s.buffers?.[bufKey(root, shownPath)] : undefined));
  // Binary / truncated / non-UTF-8 reads stay view-only: saving a partial or lossy text would damage the file.
  const editable = res?.kind === 'ok' && !res.data.binary && !res.data.truncated && !res.data.lossy;
  // Unsaved edits of a file that is no longer editable (grew past the read limit, turned non-UTF-8) stay visible, read-only.
  const stranded = res?.kind === 'ok' && !res.data.binary && !editable && !!buf?.dirty;
  const text = res?.kind === 'ok' ? ((editable || stranded) && buf ? buf.content : res.data.content) : '';
  const onEdit = (v: string) => {
    if (shownPath && res?.kind === 'ok' && editable) editBuffer(root, shownPath, v, res.data);
  };
  const onSave = () => { if (shownPath && editable) void saveFile(root, shownPath); };
  const status = (editable || stranded) && shownPath ? (
    <EditStatus buf={buf} onReload={() => { dropBuffer(root, shownPath); load(shownPath); }} onKeep={editable ? () => keepMine(root, shownPath) : undefined} />
  ) : null;
  if (!active || !res || !shownPath) body = null;
  else if (res.kind === 'gone') {
    // Unsaved edits of a file deleted on disk stay visible (read-only) so they can be copied out.
    body = (
      <>
        <div className="fs-note">{t('files.deleted')}</div>
        {buf?.dirty && (
          <Suspense fallback={<div className="fs-note">…</div>}>
            <MonacoView root={root} path={shownPath} content={buf.content} readOnly />
          </Suspense>
        )}
      </>
    );
  }
  else if (res.kind === 'error') body = <div className="fs-error">{res.message}</div>;
  else if (res.data.binary) body = <div className="fs-note">{t('files.binary', { size: formatBytes(res.data.size) })}</div>;
  else {
    body = (
      <>
        {status}
        {stranded && <div className="fs-note">{t('files.stranded')}</div>}
        {res.data.lossy && <Lossy />}
        {res.data.truncated && !rendered && <Truncated size={res.data.size} />}
        {rendered ? (
          <RenderedPane path={shownPath} mode={mode} setMode={setMode} editable={editable}
            notice={res.data.truncated ? <Truncated size={res.data.size} /> : null}>
            {kind === 'markdown' ? <MarkdownView root={root} path={shownPath} content={text} />
              : <HtmlView path={shownPath} content={text} />}
          </RenderedPane>
        ) : (
          <>
            {kind && <ModeSwitch mode={mode} setMode={setMode} />}
            <Suspense fallback={<div className="fs-note">…</div>}>
              <MonacoView root={root} path={shownPath} content={text} readOnly={!editable} onChange={onEdit} onSave={onSave} />
            </Suspense>
          </>
        )}
      </>
    );
  }

  return (
    <div className="fs-viewer" onKeyDown={(e) => {
      // Cmd/Ctrl+S anywhere in the viewer (tabs, rendered view); Monaco handles its own via addCommand.
      if (!isSaveKey(e) || e.defaultPrevented) return;
      e.preventDefault();
      // The tab on screen (shownPath) — `view.active` may already point at a tab whose read is still in flight.
      const target = shownPath ?? view.active;
      if (target && editable) void saveFile(root, target);
    }}>
      <FileTabs root={root} />
      <div className="fs-viewer-body">{body}</div>
    </div>
  );
}

type Mode = 'view' | 'code';

function ModeSwitch({ mode, setMode }: { mode: Mode; setMode(m: Mode): void }) {
  return (
    <div className="fs-mode" role="group" aria-label={t('files.viewMode')}>
      <button type="button" data-testid="fs-mode-view" className={mode === 'view' ? 'is-on' : ''} aria-pressed={mode === 'view'} onClick={() => setMode('view')}>{t('files.modeView')}</button>
      <button type="button" data-testid="fs-mode-code" className={mode === 'code' ? 'is-on' : ''} aria-pressed={mode === 'code'} onClick={() => setMode('code')}>{t('files.modeCode')}</button>
    </div>
  );
}

/** Rendered markdown / HTML with its toolbar; the whole box goes fullscreen (toolbar included, so Mã and exit stay reachable). */
function RenderedPane({ path, mode, setMode, editable, notice, children }: { path: string; mode: Mode; setMode(m: Mode): void; editable: boolean; notice: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const { full, overlay, toggle, exit } = useFullscreen(box);
  const toCode = (m: Mode) => { if (m === 'code') exit(); setMode(m); };
  return (
    <div ref={box} tabIndex={-1} className={`fs-render${overlay ? ' is-overlay' : ''}${full ? ' is-full' : ''}`}>
      <div className="fs-render-bar">
        <ModeSwitch mode={mode} setMode={toCode} />
        {editable && <button type="button" className="fs-edit-btn" data-testid="fs-edit" title={t('files.editTitle')} onClick={() => toCode('code')}>{t('files.edit')}</button>}
        {full && <span className="fs-full-name" data-testid="fs-full-name" title={path}>{path.slice(path.lastIndexOf('/') + 1)}</span>}
        <button type="button" className="fs-full-btn" data-testid="fs-fullscreen" aria-pressed={full}
          title={full ? t('files.exitFull') : t('files.enterFull')} onClick={toggle}>{full ? '✕' : '⛶'}</button>
      </div>
      {notice}
      {children}
    </div>
  );
}

/** Conflict banner (disk changed under unsaved edits) or the last save error. */
function EditStatus({ buf, onReload, onKeep }: { buf: EditBuffer | undefined; onReload(): void; /** Absent when the file is view-only: keeping edits can't lead to a save. */ onKeep?(): void }) {
  if (hasConflict(buf)) {
    return (
      <div className="fs-conflict" data-testid="fs-conflict" role="alert">
        {t('files.changedOnDisk')}<button type="button" onClick={onReload}>{t('files.reload')}</button>{onKeep && <> | <button type="button" title={t('files.keepTitle')} onClick={onKeep}>{t('files.keepMine')}</button></>}
      </div>
    );
  }
  if (buf?.error) return <div className="fs-error" data-testid="fs-save-error" role="alert">{t('files.saveError', { error: buf.error })}</div>;
  return null;
}

function Lossy() {
  return <div className="fs-trunc" data-testid="fs-lossy">{t('files.notUtf8')}</div>;
}

function Truncated({ size }: { size: number }) {
  return <div className="fs-trunc">{t('files.viewingFirst', { size: formatBytes(size) })}</div>;
}
