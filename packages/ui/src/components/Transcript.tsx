import { t } from '@af/shared';
import { createContext, useContext, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChatNode } from '../state/reduce.ts';
import { groupIntoTurns, type Turn } from '../state/turns.ts';
import { PinIcon, ReuseIcon } from './icons.tsx';
import { ToolCard } from './ToolCard.tsx';
import { fmtCost, fmtTokens } from './format.ts';

/** Pinning for the transcript below it; absent (History) = messages are not pinnable. */
export const PinContext = createContext<{ pinned: ReadonlySet<number>; toggle: (seq: number, pinned: boolean) => void } | null>(null);

function PinButton({ seq }: { seq: number }) {
  const pins = useContext(PinContext);
  if (!pins) return null;
  const on = pins.pinned.has(seq);
  const label = on ? t('pin.unpin') : t('pin.pin');
  return (
    <button type="button" className={`ghost-icon pin-msg${on ? ' on' : ''}`} aria-label={label} title={label} aria-pressed={on}
      onClick={(e) => { e.stopPropagation(); pins.toggle(seq, on); }}><PinIcon /></button>
  );
}

function Node({ node, onReuse }: { node: ChatNode; onReuse?: (text: string) => void }) {
  const it = node.item;
  switch (it.kind) {
    case 'user':
      if (it.text.startsWith('[Agent Factory]')) return <div className="msg-system" data-seq={it.seq}>{it.text}</div>;
      return (
        <div className="msg user" data-seq={it.seq}>
          {onReuse && it.text.trim() && (
            <button type="button" className="ghost-icon reuse-prompt" aria-label={t('chat.reuse')} title={t('chat.reuse')}
              onClick={(e) => { e.stopPropagation(); onReuse(it.text); }}><ReuseIcon /></button>
          )}
          {it.text.trim() && <PinButton seq={it.seq} />}
          <div className="bubble">{it.text}{it.imageCount > 0 && <small> {t('chat.images', { n: it.imageCount })}</small>}
            {it.queued && <span className="queued-tag" data-testid="queued-tag" title={t('chat.queuedTitle')}>{t('chat.queued')}</span>}</div>
        </div>
      );
    case 'assistant':
      return <div className="msg assistant" data-seq={it.seq}><PinButton seq={it.seq} /><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noopener noreferrer" /> }}>{it.text}</ReactMarkdown></div>;
    case 'tool':
      return <ToolCard item={it} />;
    case 'agent':
      return (
        <div className={`subagent ${it.finished ? 'done' : ''}`}>
          <div className="subagent-head">Subagent · {it.agentKind}{it.description ? ` · ${it.description}` : ''}{!it.finished && <span className="live"> {t('chat.running')}</span>}</div>
          <div className="subagent-body">{node.children.map((c) => <Node key={c.item.seq} node={c} />)}</div>
        </div>
      );
    case 'turn':
      return <div className={`turn ${it.isError ? 'err' : ''}`}>{it.isError ? t('chat.turnStopped') : t('chat.turnDone')} · {(it.durationMs / 1000).toFixed(1)}s · {fmtTokens(it.usage.input + it.usage.output)} token {fmtCost(it.costUsd)}</div>;
    case 'notice':
      return <div className="turn notice">{it.text}</div>;
    case 'divider':
      return <div className="chat-divider" role="separator" data-testid="chat-divider" data-seq={it.seq}><span>{it.text}</span></div>;
  }
}

/** Build collapsed summary: "N tin nhắn · K tool call" */
function summariseTurn(followUps: ChatNode[]): string {
  const msgCount = followUps.filter((n) => n.item.kind === 'assistant').length;
  const toolCount = followUps.filter((n) => n.item.kind === 'tool').length;
  const parts: string[] = [];
  if (msgCount > 0) parts.push(t('chat.msgCount', { n: msgCount }));
  if (toolCount > 0) parts.push(`${toolCount} tool call`);
  return parts.length > 0 ? parts.join(' · ') : t('chat.itemCount', { n: followUps.length });
}

interface TurnBlockProps {
  turn: Turn;
  expanded: boolean;
  onToggle: () => void;
  onReuse?: (text: string) => void;
}

/** A drag-select ends in a click: don't toggle the turn when the user just selected text to copy. */
const hasSelection = () => !!window.getSelection()?.toString();

function TurnBlock({ turn, expanded, onToggle, onReuse }: TurnBlockProps) {
  const isPreTurn = turn.userNode === null;
  const hasFollowUps = turn.followUps.length > 0;

  if (isPreTurn) {
    return (
      <div className="turn-block pre-turn">
        <div className="turn-followups">
          {turn.followUps.map((n) => <Node key={n.item.seq} node={n} />)}
        </div>
      </div>
    );
  }

  return (
    <div className={`turn-block ${expanded ? 'expanded' : 'collapsed'}`} data-testid="turn-block">
      {/* Clickable header: user prompt + chevron + summary */}
      <div className="turn-header" role="button" aria-expanded={expanded} onClick={() => { if (!hasSelection()) onToggle(); }}>
        <span className="turn-chevron" aria-hidden="true">▸</span>
        <div className="turn-prompt">
          {turn.userNode && <Node node={turn.userNode} onReuse={onReuse} />}
          {!expanded && hasFollowUps && (
            <div className="turn-summary" data-testid="turn-summary">{summariseTurn(turn.followUps)}</div>
          )}
        </div>
      </div>
      {/* Follow-up nodes shown only when expanded */}
      {expanded && hasFollowUps && (
        <div className="turn-followups">
          {turn.followUps.map((n) => <Node key={n.item.seq} node={n} />)}
        </div>
      )}
    </div>
  );
}

export interface TranscriptHandle {
  /** Set of expanded turn IDs — can be reset by parent (ChatView). */
  expandedIds: Set<string>;
  setExpandedIds: (ids: Set<string>) => void;
}

export function Transcript({
  nodes,
  expandedIds,
  setExpandedIds,
  onReuse,
}: {
  nodes: ChatNode[];
  expandedIds: Set<string>;
  setExpandedIds: (ids: Set<string>) => void;
  /** Puts an old prompt back into the composer. */
  onReuse?: (text: string) => void;
}) {
  const turns = groupIntoTurns(nodes);

  const toggle = (id: string) => {
    const next = new Set(expandedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedIds(next);
  };

  return (
    <div className="transcript">
      {turns.map((turn) => (
        <TurnBlock
          key={turn.id}
          turn={turn}
          expanded={expandedIds.has(turn.id)}
          onToggle={() => toggle(turn.id)}
          onReuse={onReuse}
        />
      ))}
    </div>
  );
}
