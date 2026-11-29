import { t } from '@af/shared';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { buildWorkTree, type TreeNode, type TreeStep } from '../line/work-tree.ts';
import { Wave } from './Wave.tsx';

const GLYPH: Record<LineUnit['kind'], string> = { idea: '●', spec: '■', plan: '⬢', task: '◆', rocket: '★' };
const MARK: Record<TreeStep['status'], string> = { done: '✔', current: '●', todo: '○' };
const WORD = (): Record<TreeStep['status'], string> => ({ done: t('worktree.done'), current: t('worktree.stepCurrent'), todo: t('worktree.stepTodo') });
const SECTION: Record<string, string> = { inbox: '📥 Inbox', ready: '📋 Ready', now: '⚡ Now', done: '✅ Done' };

function Row({ node, selected, open, onSelect, onToggle }:
  { node: TreeNode; selected: string | null; open: boolean; onSelect(id: string): void; onToggle(): void }) {
  const u = node.unit;
  return (
    <div className="wf-tree-row">
      <button type="button" className="wf-tree-chev" data-testid={`wf-tree-expand-${u.id}`} aria-expanded={open}
        aria-label={`${open ? t('common.collapse') : t('common.expand')} ${u.title}`} onClick={onToggle}>{open ? '▾' : '▸'}</button>
      <button type="button" className="wf-tree-main" data-testid={`wf-tree-${u.id}`} aria-current={selected === u.id ? 'true' : undefined}
        onClick={() => onSelect(u.id)}>
        <i style={{ color: node.color }} aria-hidden>{GLYPH[u.kind] ?? '●'}</i>
        <b title={u.title}>{u.tag && !u.title.startsWith(u.tag) ? `${u.tag} · ${u.title}` : u.title}</b>
        <small className={node.wait ? 'wait' : u.state === 'active' ? 'run' : undefined} title={node.wait}>{node.wait ? <><Wave /> {node.current.replace(/^👋\s*/, '')}</> : node.current}</small>
      </button>
    </div>
  );
}

function Steps({ node, children }: { node: TreeNode; children?: (s: TreeStep) => ReactNode }) {
  return (
    <ol className="wf-steps">
      {node.steps.map((s) => (
        <li key={s.station} className={`wf-step ${s.status}${s.wait ? ' wait' : ''}`} data-testid={`wf-step-${node.unit.id}-${s.station}`}
          title={s.wait ? node.wait : undefined}>
          <span className="wf-step-mark" aria-hidden>{s.wait ? <Wave /> : MARK[s.status]}</span> {s.label}
          {s.wait ? <small className="wf-step-wait"> · {t('line.subAwaiting')}</small> : <span className="sr-only"> ({WORD()[s.status]})</span>}
          {children?.(s)}
        </li>
      ))}
    </ol>
  );
}

/** Right column of the Workflow: each root's steps, the tasks under Implement; a click selects the unit (spec work-units §4). */
export const WorkTreePanel = memo(function WorkTreePanel({ line, selected, onSelect }:
  { line: SessionLineDTO; selected: string | null; onSelect(id: string): void }) {
  const tree = useMemo(() => buildWorkTree(line), [line]);
  const latest = useRef({ line, tree });
  latest.current = { line, tree };
  const box = useRef<HTMLDivElement>(null);
  /** Row to scroll to; `seen`: one render without it already passed (the reveal's render is the last chance). */
  const scrollTo = useRef<{ id: string; seen: boolean } | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const reveal = (...ids: string[]) => setOpen((s) => (ids.every((i) => s.has(i)) ? s : new Set([...s, ...ids])));
  // A unit picked on the canvas (or here) opens its branch once — not on every line update, so a collapse sticks.
  useEffect(() => {
    if (!selected) return;
    const { line: l, tree: t } = latest.current;
    const rootIds = new Set(t.map((r) => r.unit.id));
    let u = l.units.find((x) => x.id === selected);
    for (let i = 0; u && !rootIds.has(u.id) && i < l.units.length; i++) u = l.units.find((x) => x.id === u!.parentId);
    const root = t.find((r) => r.unit.id === (u?.id ?? l.units.find((x) => x.id === selected)?.rootId));
    if (!root) return;
    const kid = root.children.some((c) => c.unit.id === selected);
    reveal(...(kid ? [root.unit.id, selected] : [root.unit.id]));
    scrollTo.current = { id: kid || root.unit.id === selected ? selected : root.unit.id, seen: false };
  }, [selected]);
  useEffect(() => {
    if (!scrollTo.current) return;
    const id = `wf-tree-${scrollTo.current.id}`;
    const el = [...(box.current?.querySelectorAll<HTMLElement>('[data-testid]') ?? [])].find((e) => e.dataset.testid === id);
    // The branch opens on the next render: wait for that one; still no row then ⇒ drop it (no surprise scroll later).
    if (!el) { if (scrollTo.current.seen) scrollTo.current = null; else scrollTo.current.seen = true; return; }
    el.scrollIntoView?.({ block: 'nearest' });
    scrollTo.current = null;
  });

  return (
    <div className="wf-tree" id="wf-tree" data-testid="wf-tree" ref={box}>
      {tree.length === 0 && <p className="wf-tree-empty">{t('worktree.empty')}</p>}
      <ul>
        {tree.map((r) => (
          <li key={r.unit.id}>
            <Row node={r} selected={selected} open={open.has(r.unit.id)} onSelect={onSelect} onToggle={() => toggle(r.unit.id)} />
            {r.unit.copies?.length ? (
              <p className="wf-tree-copies" data-testid={`wf-tree-copies-${r.unit.id}`}>
                {t('worktree.copies', { sections: [...new Set(r.unit.copies.map((c) => SECTION[c.section] ?? c.section))].join(', ') })}
              </p>
            ) : null}
            {open.has(r.unit.id) && (
              <Steps node={r}>
                {(s) => s.station === 'implement' && r.children.length > 0 && (
                  <ul className="wf-tree-kids">
                    {r.children.map((c) => (
                      <li key={c.unit.id}>
                        <Row node={c} selected={selected} open={open.has(c.unit.id)} onSelect={onSelect} onToggle={() => toggle(c.unit.id)} />
                        {open.has(c.unit.id) && (
                          <>
                            <Steps node={c} />
                            {c.unit.lines?.length ? <ol className="wf-lines">{c.unit.lines.map((l, i) => <li key={i}><code>{l}</code></li>)}</ol> : null}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Steps>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
});
