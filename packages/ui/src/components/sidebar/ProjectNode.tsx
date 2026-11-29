import type { ProjectItem } from '../../sidebar/tree.ts';
import type { NodeCtx } from './ctx.ts';
import { Chevron } from './Chevron.tsx';

/** One project: its header, then its sessions (+ "Cũ hơn") and "+ Session". */
export function ProjectNode({ item, ctx }: { item: ProjectItem; ctx: NodeCtx }) {
  const { project: p, sessions } = item;
  const open = ctx.isOpen(item.key);
  const olderKey = `older:${p.id}`;
  const olderOpen = ctx.isOpen(olderKey);
  return (
    <div className="project-node" data-testid="sidebar-project">
      <button
        type="button"
        className="project-header sz-panel"
        title={p.root}
        aria-expanded={open}
        onClick={() => ctx.toggle(item.key)}
        onContextMenu={(e) => { e.preventDefault(); if (confirm(`Ẩn project ${p.name}?`)) ctx.onHide(p.id); }}
      >
        <Chevron open={open} />
        <span className="name">{p.name}</span>
        {p.branch && <span className="branch sz-chip" data-testid="project-branch" title={`Nhánh Git: ${p.branch}`}>⎇ {p.branch}</span>}
      </button>
      {open && (
        <div className={`project-body sz-belt${item.running ? ' run' : ''}`}>
          {sessions.direct.map(ctx.renderSession)}
          {sessions.older.length > 0 && (
            <button type="button" className="side-older" data-testid="older-toggle" aria-expanded={olderOpen} onClick={() => ctx.toggle(olderKey)}>
              <Chevron open={olderOpen} size={12} /> Cũ hơn ({sessions.older.length})
            </button>
          )}
          {olderOpen && sessions.older.map(ctx.renderSession)}
          <button type="button" className="add-session" onClick={() => ctx.onNewSession(p.id)}>+ Session</button>
        </div>
      )}
    </div>
  );
}
