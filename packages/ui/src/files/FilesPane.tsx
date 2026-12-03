import { t } from '@af/shared';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { FsRootsResult, ProjectDTO } from '@af/shared';
import { Api } from '../api.ts';
import { ResizeHandle, loadWidth } from '../components/ResizeHandle.tsx';
import { Select } from '../components/Select.tsx';
import { filesStore, openTab, reveal, setExpanded, updateView, useFiles } from './state.ts';
import { FileTree } from './FileTree.tsx';
import { FileViewer } from './FileViewer.tsx';
import { QuickOpen } from './QuickOpen.tsx';
import { clearQuickOpen, useQuickOpenRequest } from './quickOpen.ts';
import { absPath, clearOpenFile, rootHolding, useOpenFileRequest } from './openRequest.ts';
import { store } from '../state/store.ts';
import { pushNotice } from '../state/reduce.ts';
import { isSaveKey, saveFile } from './save.ts';
import { ChevronIcon } from '../components/icons.tsx';
import './styles-files.css';

const ROOTS_POLL_MS = 10_000;
const TREE_W_KEY = 'af.filesTreeWidth';
const TREE_W = { def: 280, min: 160, max: 640 };
/** File tree hidden (the viewer takes the whole pane; Ctrl/Cmd+P still finds files). Remembered across reloads. */
const TREE_HIDDEN_KEY = 'af.filesTreeHidden';
const loadTreeHidden = (): boolean => { try { return localStorage.getItem(TREE_HIDDEN_KEY) === '1'; } catch { return false; } };

interface Props { sessionId: string | null; variant: 'full' | 'panel' }
interface Option { path: string; label: string }

const inside = (p: string, root: string) => p === root || p.startsWith(`${root}/`);
const rel = (p: string, root: string) => (p === root ? '' : p.slice(root.length + 1));
const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1) || p;
const setRoot = (key: string, path: string) =>
  filesStore.set((s) => (s.rootFor[key] === path ? s : { ...s, rootFor: { ...s.rootFor, [key]: path } }));

/** First show for a session (no rootFor yet): pick the start root and open the tree to where the agent last edited (R2). */
function firstShow(sessionId: string, r: FsRootsResult): void {
  if (filesStore.get().rootFor[sessionId] !== undefined) return;
  const cwd = (r.roots.find((x) => x.kind === 'cwd') ?? r.roots[0])?.path;
  if (!cwd) return;
  const root = r.recent && !inside(r.recent, cwd) ? r.recent : cwd;
  setRoot(sessionId, root);
  if (r.recentFile && inside(r.recentFile, root)) updateView(root, (v) => reveal(v, rel(r.recentFile!, root)));
  else if (r.recent && r.recent !== root && inside(r.recent, root)) {
    const dir = rel(r.recent, root);
    updateView(root, (v) => setExpanded(reveal(v, dir), dir, true));
  }
}

/** Polls the session's roots while shown; null session = nothing to fetch. */
function useSessionRoots(sessionId: string | null): { data: FsRootsResult | null; error: string | null } {
  const [res, setRes] = useState<{ id: string; data: FsRootsResult | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    const load = () => Api.fsRoots(sessionId).then(
      (data) => {
        if (!live) return;
        firstShow(sessionId, data);
        // The 10 s poll mostly returns the same roots: keep the old state so the pane does not re-render.
        setRes((p) => (p?.id === sessionId && !p.error && JSON.stringify(p.data) === JSON.stringify(data) ? p : { id: sessionId, data, error: null }));
      },
      (e: unknown) => { if (live) setRes((p) => ({ id: sessionId, data: p?.id === sessionId ? p.data : null, error: e instanceof Error ? e.message : String(e) })); },
    );
    void load();
    const t = setInterval(() => { void load(); }, ROOTS_POLL_MS);
    return () => { live = false; clearInterval(t); };
  }, [sessionId]);
  return res && res.id === sessionId ? res : { data: null, error: null };
}

function useVisibleProjects(enabled: boolean): ProjectDTO[] | null {
  const [projects, setProjects] = useState<ProjectDTO[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    Api.listProjects().then((ps) => { if (live) setProjects(ps.filter((p) => p.visible)); }, () => { if (live) setProjects([]); });
    return () => { live = false; };
  }, [enabled]);
  return projects;
}

/** Height of a box for the virtualized tree (needs a number, not CSS). */
function useHeight(): [(el: HTMLDivElement | null) => void, number] {
  const [h, setH] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    ro.current = new ResizeObserver((entries) => {
      const next = Math.floor(entries[0]?.contentRect.height ?? el.clientHeight);
      setH((p) => (p === next ? p : next));
    });
    ro.current.observe(el);
  }, []);
  return [ref, h];
}

export function FilesPane({ sessionId, variant }: Props) {
  const key = sessionId ?? 'none';
  const chosen = useFiles((s) => s.rootFor[key]);
  const roots = useSessionRoots(sessionId);
  const projects = useVisibleProjects(!sessionId);
  const [treeBox, height] = useHeight();
  const sideRef = useRef<HTMLDivElement>(null);
  const quickOpen = useQuickOpenRequest();
  // A request still pending when this pane goes away (picker left, panel closed) must not pop up later.
  useEffect(() => () => clearQuickOpen(), []);
  const [treeW, setTreeW] = useState(() => loadWidth(TREE_W_KEY, TREE_W.def, TREE_W.min, TREE_W.max));
  const [treeHidden, setTreeHiddenState] = useState(loadTreeHidden);
  const setTreeHidden = (v: boolean) => {
    setTreeHiddenState(v);
    try { localStorage.setItem(TREE_HIDDEN_KEY, v ? '1' : '0'); } catch { /* ignore */ }
  };

  const cwd = roots.data?.roots.find((r) => r.kind === 'cwd')?.path ?? roots.data?.roots[0]?.path;
  const root = chosen ?? (sessionId ? cwd : undefined);
  const onOpen = useCallback((path: string, pin: boolean) => {
    if (root) updateView(root, (v) => openTab(v, path, pin));
  }, [root]);

  // A Chat tool card asked to show a file of this session: switch to the root holding it, reveal and open it.
  const fileReq = useOpenFileRequest();
  useEffect(() => {
    if (!fileReq || !sessionId || fileReq.sessionId !== sessionId) return;
    if (!roots.data) { if (roots.error) clearOpenFile(fileReq); return; } // still loading: wait for the roots
    clearOpenFile(fileReq);
    const list = roots.data.roots.map((r) => r.path);
    const abs = absPath(fileReq.path, cwd ?? list[0] ?? '/');
    const target = rootHolding(abs, root, list);
    if (!target) { store.set((s) => pushNotice(s, t('files.notInRoots', { path: abs }))); return; }
    const path = rel(abs, target);
    setRoot(key, target);
    updateView(target, (v) => (path ? openTab(reveal(v, path), path, true) : v));
  }, [fileReq, sessionId, roots.data, roots.error, root, cwd, key]);

  if (!sessionId && !chosen) {
    return (
      <div className={`fs-pane ${variant}`} data-testid={`files-pane-${variant}`}>
        <div className="fs-pick">
          <div className="fs-pick-title">{t('files.pickProject')}</div>
          {projects?.map((p) => (
            <button key={p.id} type="button" className="fs-pick-item" title={p.root} onClick={() => setRoot('none', p.root)}>
              📁 {p.name}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const recent = roots.data?.recent ?? null;
  const options: Option[] = sessionId
    ? (roots.data?.roots ?? []).map((r) => ({ path: r.path, label: r.label }))
    : (projects ?? []).map((p) => ({ path: p.root, label: p.name }));
  if (root && !options.some((o) => o.path === root)) options.unshift({ path: root, label: baseName(root) });

  const full = variant === 'full';
  // Cmd/Ctrl+S with focus in the tree (the viewer and Monaco handle their own first): save the active tab, never the browser dialog.
  const onKeyDown = (e: KeyboardEvent) => {
    if (!isSaveKey(e) || e.defaultPrevented) return;
    e.preventDefault();
    const active = root ? filesStore.get().byRoot[root]?.active : null;
    if (root && active) void saveFile(root, active);
  };
  return (
    <div className={`fs-pane ${variant}`} data-testid={`files-pane-${variant}`} onKeyDown={onKeyDown}>
      {treeHidden ? (
        <div className="fs-side fs-side-hidden">
          <button type="button" className="ghost-icon" data-testid="fs-tree-show" aria-label={t('files.showTree')} data-tip={t('files.showTree')}
            aria-expanded={false} onClick={() => setTreeHidden(false)}><ChevronIcon dir="right" /></button>
        </div>
      ) : (
      <div className="fs-side" ref={sideRef} style={full ? { width: treeW } : undefined}>
        <div className="fs-head">
          <Select
            data-testid="files-root"
            className="fs-root"
            aria-label={t('files.rootAria')}
            value={root ?? ''}
            onChange={(v) => setRoot(key, v)}
            options={options.map((o) => ({ value: o.path, title: o.path, label: o.path === recent && o.path !== root ? `${o.label} ●` : o.label }))}
          />
          <button type="button" className="ghost-icon fs-tree-hide" data-testid="fs-tree-hide" aria-label={t('files.hideTree')} data-tip={t('files.hideTree')}
            aria-expanded onClick={() => setTreeHidden(true)}><ChevronIcon dir="left" /></button>
        </div>
        <div className="fs-tree" ref={treeBox}>
          {roots.error && !root && <div className="fs-error">{roots.error}</div>}
          {root && <FileTree root={root} height={height} onOpen={onOpen} />}
        </div>
        {full && (
          <ResizeHandle onResize={setTreeW} target={() => sideRef.current} min={TREE_W.min} max={TREE_W.max} def={TREE_W.def}
            storageKey={TREE_W_KEY} value={treeW} label={t('layout.resizeTree')} />
        )}
      </div>
      )}
      <div className="fs-main">{root && <FileViewer root={root} />}</div>
      {/* No root yet (project picker / roots loading): the request waits until there is one. */}
      {quickOpen && root && <QuickOpen key={root} root={root} onClose={clearQuickOpen} />}
    </div>
  );
}
