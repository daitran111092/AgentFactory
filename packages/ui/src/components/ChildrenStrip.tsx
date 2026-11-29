import { t } from '@af/shared';
import { useMemo, useState } from 'react';
import { Api } from '../api.ts';
import { useStore } from '../state/store.ts';
import { StatusDot, useBackgroundSessions } from './StatusDot.tsx';

const MAX = 4;

/** Children spawned by this session ("Session con"), above the composer. Hidden with no children.
 *  Without `onOpen` the chips are plain (no button role, focus or pointer): there is nothing to open. */
export function ChildrenStrip({ sessionId, onOpen }: { sessionId: string; onOpen?: (id: string) => void }) {
  const sessions = useStore((s) => s.sessions);
  const projects = useStore((s) => s.projects);
  const bg = useBackgroundSessions();
  const [expanded, setExpanded] = useState(false);
  const children = useMemo(() => Object.values(sessions).filter((c) => c.parentId === sessionId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [sessions, sessionId]);
  if (children.length === 0) return null;
  const shown = expanded ? children : children.slice(0, MAX);
  const more = children.length - shown.length;
  const follow = (e: React.MouseEvent, id: string, on: boolean) => { e.stopPropagation(); void Api.setFollowing(id, on).catch(() => {}); };
  return (
    <div className="children-strip" data-testid="children-strip">
      <span className="children-head">Session con</span>
      {shown.map((c) => (
        <div key={c.id} className={`child-chip${c.following ? '' : ' dim'}${onOpen ? '' : ' static'}`} data-testid="child-chip"
          {...(onOpen && { role: 'button', tabIndex: 0, onClick: () => onOpen(c.id),
            onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(c.id); } })}>
          <StatusDot session={c} background={bg.has(c.id)} />
          <span className="child-title">{c.title}</span>
          <span className="child-proj">{projects[c.projectId]?.name}</span>
          {c.following
            ? <button type="button" className="child-btn" title={t('spawn.unfollow')} aria-label={t('spawn.unfollow')} onClick={(e) => follow(e, c.id, false)}>✕</button>
            : <button type="button" className="child-btn" title={t('spawn.follow')} aria-label={t('spawn.follow')} onClick={(e) => follow(e, c.id, true)}>↺</button>}
        </div>
      ))}
      {more > 0 && <button type="button" className="child-more" onClick={() => setExpanded(true)}>+{more}</button>}
    </div>
  );
}
