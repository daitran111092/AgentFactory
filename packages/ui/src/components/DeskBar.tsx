import { t } from '@af/shared';
import { useState } from 'react';
import { useStore } from '../state/store.ts';
import { deleteDesk, deskTitle, desks, newDesk, renameDesk, switchDesk, useDesks, type Desk } from '../state/desks.ts';
import { CloseIcon } from './icons.tsx';

function Tab({ desk, active, canClose, title }: { desk: Desk; active: boolean; canClose: boolean; title: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const done = (commit: boolean) => {
    setEditing(false);
    if (commit) desks.set((s) => renameDesk(s, desk.id, draft));
  };
  return (
    <div
      role="tab"
      aria-selected={active}
      data-testid="desk-tab"
      className={`desk-tab${active ? ' on' : ''}`}
      title={title}
      onClick={() => desks.set((s) => switchDesk(s, desk.id))}
      onDoubleClick={() => { setDraft(desk.name ?? ''); setEditing(true); }}
    >
      {editing ? (
        <input
          className="desk-tab-input"
          autoFocus
          aria-label={t('desk.name')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={() => done(true)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') done(true);
            else if (e.key === 'Escape') done(false);
          }}
        />
      ) : (
        <span className="desk-tab-name">{title}</span>
      )}
      {canClose && (
        <button
          type="button"
          className="desk-tab-x"
          aria-label={t('desk.close')}
          title={t('desk.close')}
          onClick={(e) => { e.stopPropagation(); desks.set((s) => deleteDesk(s, desk.id)); }}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

export function DeskBar() {
  const state = useDesks((s) => s);
  const sessions = useStore((s) => s.sessions);
  const titleOf = (id: string) => sessions[id]?.title;
  return (
    <div className="desk-bar">
      <div role="tablist" aria-label="Desk" className="desk-tabs">
        {state.desks.map((d) => (
          <Tab key={d.id} desk={d} active={d.id === state.activeId} canClose={state.desks.length > 1} title={deskTitle(d, titleOf)} />
        ))}
      </div>
      <button type="button" className="desk-new" data-testid="desk-new" title={t('desk.new')} aria-label={t('desk.new')} onClick={() => desks.set(newDesk)}>+</button>
    </div>
  );
}
