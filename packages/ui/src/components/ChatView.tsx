import { t } from '@af/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Api } from '../api.ts';
import { loadSession } from '../state/connection.ts';
import { groupItems, type ChatNode } from '../state/reduce.ts';
import { groupIntoTurns, type Turn } from '../state/turns.ts';
import { store, useStore } from '../state/store.ts';
import { cycleMode } from '../state/settings.ts';
import { fillComposer } from '../state/draft.ts';
import { ChildrenStrip } from './ChildrenStrip.tsx';
import { Composer, COMPOSER_PLACEHOLDER } from './Composer.tsx';
import { VendorMark } from './AccountCard.tsx';
import { InteractionCard } from './InteractionCard.tsx';
import { RunningIndicator } from './RunningIndicator.tsx';
import { SessionControls } from './SessionControls.tsx';
import { HudBar } from './HudBar.tsx';
import { FileIcon, UI_ICONS } from '../files/fileIcons.tsx';
import { CheckIcon, CloseIcon, ResendIcon, ReuseIcon, StopIcon } from './icons.tsx';
import { onPinJump } from '../state/pinJump.ts';
import { PinContext, Transcript } from './Transcript.tsx';
import { OpenFileContext } from './ToolCard.tsx';
import { requestOpenFile } from '../files/openRequest.ts';

const NO_PINS: never[] = [];
const hasSeq = (n: ChatNode, seq: number): boolean => n.item.seq === seq || n.children.some((c) => hasSeq(c, seq));
/** The turn to auto-expand: the latest one with a prompt (a `/clear` divider after it must not fold it away). */
const latestTurn = (turns: Turn[]): Turn | undefined => [...turns].reverse().find((t) => t.userNode) ?? turns.at(-1);

/** `compact`: the bottom quarter of the Workflow screen — no header (the workflow crumbs carry it), no autofocus. */
/** The CLI's own "not installed / not logged in" failures. The daemon's own account errors (shared catalog, English)
 *  mention "login" too, but they say what is wrong already, so the hint stays off for them. */
export function looksUninstalledOrLoggedOut(err: string | null | undefined): boolean {
  const e = err ?? '';
  if ([t('account.notLoggedIn'), t('account.loginExpired'), t('account.loginIncomplete')].some((m) => e.includes(m))) return false;
  return /\bENOENT\b|\bnot logged in\b|\blog in\b|\blogin\b/i.test(e);
}

export function ChatView({ sessionId, compact = false, onOpenSession, autoFocus = true, actions }: { sessionId: string; compact?: boolean; onOpenSession?: (id: string) => void; autoFocus?: boolean; actions?: ReactNode }) {
  const session = useStore((s) => s.sessions[sessionId]);
  const projects = useStore((s) => s.projects);
  const groupName = useStore((s) => {
    const gid = s.sessions[sessionId]?.groupId;
    return gid ? s.groups[s.sessions[sessionId]!.projectId]?.find((g) => g.id === gid)?.name : undefined;
  });
  const items = useStore((s) => s.items[sessionId]);
  const hudEnv = useStore((s) => s.env[sessionId]);
  /** Subagents the agent projection says are still running (background ones outlive their turn). */
  const runningAgents = useStore((s) => Object.values(s.agents)
    .filter((a) => a.sessionId === sessionId && a.ref !== 'main' && a.status === 'running').map((a) => a.ref).sort().join('|'));
  // The daemon only pushes session.env when it changes (or while the process is live): fetch it once on open.
  useEffect(() => {
    let gone = false;
    // A session.env that arrived meanwhile is newer: keep it.
    Api.sessionEnv(sessionId).then((env) => { if (!gone) store.set((s) => (s.env[sessionId] ? s : { ...s, env: { ...s.env, [sessionId]: env } })); }).catch(() => {});
    return () => { gone = true; };
  }, [sessionId]);
  const hudAccount = useStore((s) => s.accounts[s.sessions[sessionId]?.accountId ?? s.settings?.activeAccountId ?? ''] ?? null);
  const interactions = useStore((s) => s.interactions);
  // This session's open questions render in the chat itself, so answering doesn't need the inbox drawer.
  const pending = useMemo(() => Object.values(interactions)
    .filter((i) => i.sessionId === sessionId && i.status === 'pending')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [interactions, sessionId]);
  const pins = useStore((s) => s.pins[sessionId]) ?? NO_PINS;
  const openFile = useCallback((path: string) => requestOpenFile(sessionId, path), [sessionId]);
  const pinCtx = useMemo(() => ({
    pinned: new Set(pins.map((p) => p.seq)),
    toggle: (seq: number, pinned: boolean) => { void (pinned ? Api.unpinMessage(sessionId, seq) : Api.pinMessage(sessionId, seq)).catch(() => {}); },
  }), [pins, sessionId]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const sendAgain = async (text: string) => {
    setRetrying(true); setRetryError(null);
    try { await Api.send(sessionId, { text }); }
    catch (e) { setRetryError((e as Error).message); }
    finally { setRetrying(false); }
  };
  const retry = () => sendAgain(t('chat.retryText'));
  // A turn cut off by a daemon restart lost its answer: offer to resend the prompt (text only; images are not kept).
  const lastPrompt = useMemo(() => [...(items ?? [])].reverse().find((it) => it.kind === 'user')?.text.trim() || null, [items]);
  const resend = () => sendAgain(lastPrompt!);
  const endRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { loadSession(sessionId).catch((e) => setLoadError(e.message)); }, [sessionId]);
  const nodes = useMemo(() => groupItems(items ?? []), [items]);

  // Expanded turn IDs — lazy-initialised from current items so the *first*
  // render on (re-)mount already expands the last turn. Without lazy init,
  // the first paint would render every turn collapsed, then an effect would
  // expand the last one on a second render — visible as a "blank" flash and
  // enough layout jitter to defeat the scroll-to-bottom latch below.
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const t = latestTurn(groupIntoTurns(groupItems(items ?? [])));
    return t ? new Set([t.id]) : new Set();
  });
  // Tracks the turn we last auto-expanded so a NEW turn — a follow-up message sent while already
  // viewing this chat, not just the one present at mount (or arriving after, if loadSession was
  // still in flight) — gets expanded too. `expandedIds` above already holds it as its only member
  // when non-empty, so this reads that instead of recomputing turns a second time.
  const lastAutoExpandedRef = useRef<string | null>(expandedIds.size > 0 ? [...expandedIds][0] : null);
  useEffect(() => {
    const last = latestTurn(groupIntoTurns(nodes));
    if (last && last.id !== lastAutoExpandedRef.current) {
      lastAutoExpandedRef.current = last.id;
      // Additive: a turn the user (or an earlier auto-expand) already opened stays open — sending
      // a new message shouldn't snap a manually-reviewed turn shut.
      setExpandedIds((prev) => (prev.has(last.id) ? prev : new Set(prev).add(last.id)));
    }
  }, [nodes]);

  // Jump to a pinned message: open its turn (follow-ups only exist in the DOM while expanded), then scroll + flash.
  const [jump, setJump] = useState<{ seq: number; n: number } | null>(null);
  const holdBottomUntil = useRef(0);
  const jumpTo = (seq: number) => {
    const turn = groupIntoTurns(nodes).find((t) => (t.userNode && hasSeq(t.userNode, seq)) || t.followUps.some((n) => hasSeq(n, seq)));
    if (!turn) return;
    setExpandedIds((prev) => (prev.has(turn.id) ? prev : new Set(prev).add(turn.id)));
    setJump((j) => ({ seq, n: (j?.n ?? 0) + 1 }));
  };
  // The Pinned tab (right column) asks for jumps; the ref keeps the latest `nodes` without resubscribing.
  const jumpRef = useRef(jumpTo);
  jumpRef.current = jumpTo;
  useEffect(() => onPinJump((sid, seq) => { if (sid === sessionId) jumpRef.current(seq); }), [sessionId]);
  useEffect(() => {
    if (!jump) return;
    const el = scrollRef.current?.querySelector(`[data-seq="${jump.seq}"]`);
    if (!el) return;
    holdBottomUntil.current = Date.now() + 2000;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('pin-flash');
    const t = setTimeout(() => el.classList.remove('pin-flash'), 1500);
    return () => { clearTimeout(t); el.classList.remove('pin-flash'); };
  }, [jump]);

  // Force scroll to bottom on session switch as soon as items land — the
  // "near-bottom" heuristic below fails on initial mount because scrollTop is 0
  // while the transcript already fills many screens. We latch a pending-scroll
  // per session and consume it on the first non-empty nodes render.
  const pendingBottomForSession = useRef<string | null>(sessionId);
  useEffect(() => { pendingBottomForSession.current = sessionId; }, [sessionId]);
  const live = session ? session.state === 'running' || session.state === 'waiting' : false;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (pendingBottomForSession.current === sessionId && nodes.length > 0) {
      pendingBottomForSession.current = null;
      const stick = () => { el.scrollTop = el.scrollHeight; };
      // rAF twice for React commit + layout paint. Then re-stick at 80/240ms:
      // RunningIndicator loads lottie-web via dynamic import, so the animation
      // SVG paints AFTER our initial rAF pass — without the follow-up sticks,
      // the scroll lands short and the user never sees the running indicator.
      requestAnimationFrame(() => requestAnimationFrame(stick));
      setTimeout(stick, 80);
      setTimeout(stick, 240);
      return;
    }
    if (Date.now() < holdBottomUntil.current) return; // a pin jump just scrolled: don't pull back to the tail
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
      endRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [nodes, sessionId, pending.length, live]);

  if (!session) return <div className="empty-state">{t('chat.notFound')}</div>;
  const codex = session.vendor === 'codex';
  const claudeOnly = session.vendor === 'claude';
  const hasProcess = live || session.state === 'idle';

  const chat = (
    <section className={`chat${compact ? ' compact' : ''}`}>
      {!compact && <header className="chat-head" data-testid="chat-head" data-state={session.state}>
        <div>
          <h1 data-testid="chat-title">{session.vendor !== 'claude' && <VendorMark vendor={session.vendor} compact />}{session.title}</h1>
          <div className="chat-sub">
            <small data-testid="chat-project">{projects[session.projectId]?.name}{groupName && <> / <span className="chat-group">{groupName}</span></>}</small>
          </div>
        </div>
        <div className="chat-actions">
          {live && <button type="button" className="ghost-icon head-icon" data-testid="stop-button" aria-label={t('chat.stop')} data-tip={t('chat.stopTitle')} onClick={() => Api.interrupt(sessionId).catch(() => {})}><StopIcon /></button>}
          {session.state !== 'done' && <button type="button" className={`btn outline head-icon review-toggle${session.inReview ? ' on' : ''}`} data-testid="in-review" aria-label="In Review" aria-pressed={session.inReview} data-tip={session.inReview ? t('chat.inReviewOnTitle') : t('chat.inReviewTitle')} onClick={() => Api.patchSession(sessionId, { inReview: !session.inReview }).catch(() => {})}><FileIcon icon={UI_ICONS.review} /></button>}
          {session.state !== 'running' && session.state !== 'done' && <button type="button" className="btn primary head-icon" data-testid="mark-done" aria-label="Mark Done" data-tip={t('chat.markDoneTitle')} onClick={() => Api.markDone(sessionId).catch(() => {})}><CheckIcon /></button>}
          {hasProcess && <button type="button" className="ghost-icon head-icon" data-testid="close-button" aria-label={t('chat.closeAria')} data-tip={t('chat.closeTitle')} onClick={() => Api.close(sessionId).catch(() => {})}><CloseIcon /></button>}
          {actions}
        </div>
      </header>}
      {session.state === 'error' && (
        <div className="error-box">
          <b>{t('chat.crashed')}</b>
          <pre>{session.lastError}</pre>
          {looksUninstalledOrLoggedOut(session.lastError) && (
            <p className="hint">{t('chat.noClaudeA')}<code>claude --version</code>{t('chat.noClaudeB')}<code>claude</code>{t('chat.noClaudeC')}</p>
          )}
          <button type="button" className="btn" disabled={retrying} onClick={() => void retry()}>{t('chat.rerun')}</button>
          {retryError && <div className="error" data-testid="retry-error">{retryError}</div>}
        </div>
      )}
      {session.state === 'suspended' && session.lastError && (
        <div className="interrupted-box" data-testid="interrupted-box">
          <span className="interrupted-text">{session.lastError}</span>
          {lastPrompt && (
            <span className="icon-actions">
              <button type="button" className="ghost-icon" aria-label={t('chat.resend')} title={t('chat.resend')} disabled={retrying} onClick={() => void resend()}><ResendIcon /></button>
              <button type="button" className="ghost-icon" aria-label={t('chat.reuse')} title={t('chat.reuse')} onClick={() => fillComposer(sessionId, lastPrompt)}><ReuseIcon /></button>
            </span>
          )}
          {retryError && <div className="error" data-testid="resend-error">{retryError}</div>}
        </div>
      )}
      <div className="chat-scroll" ref={scrollRef}>
        {loadError && <div className="error">{loadError}</div>}
        {items === undefined ? <div className="empty-state">{t('chat.loading')}</div> : <PinContext.Provider value={pinCtx}><OpenFileContext.Provider value={openFile}><Transcript nodes={nodes} expandedIds={expandedIds} setExpandedIds={setExpandedIds} onReuse={(t) => fillComposer(sessionId, t)} /></OpenFileContext.Provider></PinContext.Provider>}
        {pending.length > 0 && (
          <div className="chat-pending" data-testid="chat-pending">
            {pending.map((i) => <InteractionCard key={i.id} interaction={i} quick inChat onOpenSession={() => {}} />)}
          </div>
        )}
        <RunningIndicator visible={live} />
        <div ref={endRef} />
      </div>
      <HudBar session={session} account={hudAccount} items={items} projectName={projects[session.projectId]?.name}
        projectBranch={projects[session.projectId]?.branch} env={hudEnv} runningAgents={runningAgents} />
      <ChildrenStrip sessionId={sessionId} onOpen={onOpenSession} />
      <Composer key={sessionId} sessionId={sessionId} projectId={session.projectId} cwd={session.cwd} running={session.state === 'running'} autoFocus={autoFocus && !compact} placeholder={COMPOSER_PLACEHOLDER[session.vendor]} slashCommands={claudeOnly} controls={codex ? undefined : <SessionControls session={session} />} onShiftTab={codex ? undefined : () => void cycleMode(sessionId)} onSubmit={async (input) => {
        // Re-arm the pending-bottom latch so the next nodes update (the user
        // message that echoes back + Claude's first tokens) forces a scroll
        // to the tail — the user sees the running-indicator animation without
        // having to scroll manually.
        pendingBottomForSession.current = sessionId;
        await Api.send(sessionId, input);
      }} />
    </section>
  );
  if (compact) return chat;
  return <div className="chat-shell">{chat}</div>;
}
