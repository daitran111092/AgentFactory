import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Tree, type NodeApi, type NodeRendererProps, type TreeApi } from 'react-arborist';
import type { FsEntry } from '@af/shared';
import { Api } from '../api.ts';
import { emptyView, setExpanded, updateView, useFiles } from './state.ts';
import { useFsWatch } from './useFsWatch.ts';
import './styles-files.css';

interface Node { id: string; name: string; entry?: FsEntry; more?: number; children?: Node[] }
interface Listing { entries: FsEntry[]; truncated?: number }

const ICONS: Record<string, string> = {
  ts: '🔷', tsx: '🔷', js: '🟨', jsx: '🟨', mjs: '🟨', cjs: '🟨', json: '🧾', md: '📝', css: '🎨', scss: '🎨',
  html: '🌐', yml: '⚙️', yaml: '⚙️', toml: '⚙️', sh: '🖥️', py: '🐍', go: '🐹', rs: '🦀', png: '🖼️', jpg: '🖼️',
  svg: '🖼️', lock: '🔒',
};
const iconFor = (name: string) => ICONS[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? '📄';
const isDir = (e?: FsEntry) => !!e && (e.kind === 'dir' || (e.kind === 'symlink' && e.target === 'dir'));
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

function build(dir: string, cache: Map<string, Listing>): Node[] {
  const l = cache.get(dir);
  if (!l) return [];
  const out: Node[] = l.entries.map((e) => {
    const id = join(dir, e.name);
    return { id, name: e.name, entry: e, children: isDir(e) && e.target !== 'outside' ? build(id, cache) : undefined };
  });
  if (l.truncated) out.push({ id: `${dir}\0more`, name: `… còn ${l.truncated} mục`, more: l.truncated });
  return out;
}

interface RowCtx { active: string | null; onOpen: (path: string, pin: boolean) => void }
const RowContext = createContext<RowCtx>({ active: null, onOpen: () => {} });

function Row({ node, style }: NodeRendererProps<Node>) {
  const { active, onOpen } = useContext(RowContext);
  const n = node.data;
  if (n.more) return <div style={style} className="fs-row is-more" data-testid={`fs-row-${n.id}`}>{n.name}</div>;
  const e = n.entry!;
  const dir = isDir(e);
  const outside = e.target === 'outside';
  const link = e.kind === 'symlink';
  const cls = ['fs-row', e.ignored && 'is-ignored', link && 'is-symlink', outside && 'is-outside', active === n.id && 'is-selected'].filter(Boolean).join(' ');
  return (
    <div
      style={style}
      className={cls}
      data-testid={`fs-row-${n.id}`}
      title={outside ? 'Trỏ ra ngoài thư mục' : undefined}
      onClick={() => { if (dir && !outside) node.toggle(); }}
      onDoubleClick={() => { if (!dir && !outside) onOpen(n.id, true); }}
    >
      <span className="fs-chev">{dir && !outside ? (node.isOpen ? '▾' : '▸') : ''}</span>
      <span className="fs-ico">{dir ? '📁' : iconFor(n.name)}</span>
      <span className="fs-name">{n.name}</span>
      {link && <span className="fs-link" aria-label="symlink">↪</span>}
    </div>
  );
}

export function FileTree({ root, height, onOpen }: { root: string; height: number; onOpen: (path: string, pin: boolean) => void }) {
  const view = useFiles((s) => s.byRoot[root]) ?? emptyView;
  const [cache, setCache] = useState<{ root: string; map: Map<string, Listing> }>({ root, map: new Map() });
  const [error, setError] = useState<{ root: string; msg: string } | null>(null);
  const treeRef = useRef<TreeApi<Node> | undefined>(undefined);
  const inflight = useRef(new Set<string>());
  const dirty = useRef(new Set<string>());
  const rootRef = useRef(root);
  rootRef.current = root;
  const map = cache.root === root ? cache.map : new Map<string, Listing>();

  const load = useCallback((dir: string) => {
    const k = `${root}\0${dir}`;
    if (inflight.current.has(k)) { dirty.current.add(k); return; }
    inflight.current.add(k);
    void Api.fsList(root, dir).then(
      (r) => {
        setCache((c) => (c.root !== root ? c : { root, map: new Map(c.map).set(dir, { entries: r.entries, truncated: r.truncated }) }));
        if (dir === '') setError((e) => (e?.root === root ? null : e));
      },
      (err) => {
        setCache((c) => {
          if (c.root !== root || !c.map.has(dir)) return c;
          const m = new Map(c.map);
          m.delete(dir);
          return { root, map: m };
        });
        if (dir === '') setError({ root, msg: err instanceof Error ? err.message : String(err) });
        else updateView(root, (v) => setExpanded(v, dir, false));
      },
    ).finally(() => {
      inflight.current.delete(k);
      if (dirty.current.delete(k) && rootRef.current === root) load(dir);
    });
  }, [root]);

  useEffect(() => {
    inflight.current.clear();
    dirty.current.clear();
    setCache({ root, map: new Map() });
    load('');
  }, [root, load]);

  useEffect(() => {
    for (const d of view.expanded) if (!map.has(d) && map.has(d.slice(0, Math.max(0, d.lastIndexOf('/'))))) load(d);
  }, [view.expanded, map, load]);

  const data = useMemo(() => build('', map), [map]);

  // Keep arborist's open state in sync with the store once nodes exist.
  useEffect(() => {
    const t = treeRef.current;
    if (!t) return;
    for (const d of view.expanded) {
      const n = t.get(d);
      if (n && !n.isOpen) t.open(d);
    }
  }, [data, view.expanded]);

  useEffect(() => {
    if (view.active && treeRef.current?.get(view.active)) treeRef.current.scrollTo(view.active);
  }, [view.active, data]);

  const watchDirs = useMemo(() => ['', ...view.expanded], [view.expanded]);
  const noFiles = useMemo<string[]>(() => [], []);
  useFsWatch(root, watchDirs, noFiles, (changed) => {
    for (const c of changed) if (c.kind === 'dir') load(c.path);
  });

  // Called by every open/close/toggle (mouse and keyboard alike). Loading the newly expanded dir is the expanded-effect's job.
  const onToggle = (id: string) => {
    const open = !!treeRef.current?.isOpen(id);
    updateView(root, (v) => setExpanded(v, id, open));
  };

  const onActivate = (node: NodeApi<Node>) => {
    const n = node.data;
    if (n.more || !n.entry || isDir(n.entry) || n.entry.target === 'outside') return;
    onOpen(n.id, false);
  };

  const ctx = useMemo(() => ({ active: view.active, onOpen }), [view.active, onOpen]);

  if (error?.root === root) return <div className="fs-error">{error.msg}</div>;

  return (
    <RowContext.Provider value={ctx}>
      <Tree<Node>
        key={root /* arborist reads initialOpenState once: a new root needs a fresh tree, not the old one's open dirs */}
        ref={treeRef}
        data={data}
        width="100%"
        height={height}
        rowHeight={22}
        indent={12}
        openByDefault={false}
        initialOpenState={Object.fromEntries(view.expanded.map((d) => [d, true]))}
        selection={view.active ?? undefined}
        onToggle={onToggle}
        onActivate={onActivate}
        disableDrag
        disableDrop
        disableEdit
        disableMultiSelection
      >
        {Row}
      </Tree>
    </RowContext.Provider>
  );
}
