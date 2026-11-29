import { t } from '@af/shared';
import { useMemo } from 'react';
import type { AgentMap, SessionDTO } from '@af/shared';
import { useStore } from '../state/store.ts';
import { stateLabel } from './format.ts';
import { FAMILY_COLORS } from '../familyColors.ts';
import { FileIcon, UI_ICONS } from '../files/fileIcons.tsx';

/** Sidebar-style status dot, shared by session rows and child chips. */
export function StatusDot({ session, background = false }: { session: SessionDTO; background?: boolean }) {
  // Green = a turn finished, not Mark Done yet ("Mark Done" → state done, grey; a new message clears it). Errors stay red.
  const parked = session.state === 'idle' || session.state === 'suspended' || session.state === 'done';
  // Background subagents still working ⇒ the session is running, whatever main's turn says.
  const bgRunning = background && parked;
  const review = !bgRunning && session.needsReview && parked;
  // "In Review" (waiting for verification) swaps the parked dot for a green 🔍; running / waiting / error still win.
  const inReview = !bgRunning && session.inReview && parked;
  // Family color replaces green only while the dot is running / review.
  const dotLit = inReview || review || bgRunning || session.state === 'running';
  const familyColor = session.familyColor ? FAMILY_COLORS[session.familyColor] : undefined;
  const familyStyle = dotLit && familyColor ? ({ '--dot-color': familyColor } as React.CSSProperties) : undefined;
  if (inReview) return <i className="dot in-review" style={familyStyle} aria-label={t('session.reviewLabel')}><FileIcon icon={UI_ICONS.review} /></i>;
  return <i className={`dot ${review ? 'review' : bgRunning ? 'running' : session.state}`} style={familyStyle} aria-label={review ? t('session.doneNeedsLook') : bgRunning ? t('session.subagentRunning') : stateLabel(session.state)} />;
}

/** Sessions whose main may be parked while background subagents keep working. */
export const backgroundSessions = (agents: AgentMap): Set<string> =>
  new Set(Object.values(agents).filter((a) => a.ref !== 'main' && a.status === 'running').map((a) => a.sessionId));

export function useBackgroundSessions(): Set<string> {
  const agents = useStore((s) => s.agents);
  return useMemo(() => backgroundSessions(agents), [agents]);
}
