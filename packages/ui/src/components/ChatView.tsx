import { useEffect, useMemo, useRef, useState } from 'react';
import { Api } from '../api.ts';
import { loadSession } from '../state/connection.ts';
import { groupItems, type ChatNode } from '../state/reduce.ts';
import { groupIntoTurns } from '../state/turns.ts';
import { useStore } from '../state/store.ts';
import { cycleMode } from '../state/settings.ts';
import { fillComposer } from '../state/draft.ts';
import { Composer } from './Composer.tsx';
import { InteractionCard } from './InteractionCard.tsx';
import { RunningIndicator } from './RunningIndicator.tsx';
import { SessionControls } from './SessionControls.tsx';
import { PinIcon, ResendIcon, ReuseIcon } from './icons.tsx';
import { PinnedPanel, loadPinsOpen, savePinsOpen } from './PinnedPanel.tsx';
import { PinContext, Transcript } from './Transcript.tsx';
import { STATE_LABEL, fmtCost, fmtTokens } from './format.ts';

const NO_PINS: never[] = [];
const hasSeq = (n: ChatNode, seq: number): boolean => n.item.seq === seq || n.children.some((c) => hasSeq(c, seq));

export function ChatView({ sessionId }: { sessionId: string }) {
  const session = useStore((s) => s.sessions[sessionId]);
  const projects = useStore((s) => s.projects);
  const rawItems = useStore((s) => s.items[sessionId]);
  const clearedAt = useStore((s) => s.clearedBySession[sessionId] ?? 0);
  // `/clear` writes clearedBySession[sessionId] = lastSeq at that moment; we
  // hide every item with seq <= that mark so the chat visually resets while
  // the underlying stream stays intact.
  const items = useMemo(() => (rawItems ? rawItems.filter((it) => it.seq > clearedAt) : rawItems), [rawItems, clearedAt]);
  const interactions = useStore((s) => s.interactions);
  // This session's open questions render in the chat itself, so answering doesn't need the inbox drawer.
  const pending = useMemo(() => Object.values(interactions)
    .filter((i) => i.sessionId === sessionId && i.status === 'pending')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [interactions, sessionId]);
  const pins = useStore((s) => s.pins[sessionId]) ?? NO_PINS;
  const pinCtx = useMemo(() => ({
    pinned: new Set(pins.map((p) => p.seq)),
    toggle: (seq: number, pinned: boolean) => { void (pinned ? Api.unpinMessage(sessionId, seq) : Api.pinMessage(sessionId, seq)).catch(() => {}); },
  }), [pins, sessionId]);
  const [pinsOpen, setPinsOpen] = useState(() => loadPinsOpen(sessionId));
  const togglePins = (open: boolean) => { setPinsOpen(open); savePinsOpen(sessionId, open); };
  const visibleSeqs = useMemo(() => new Set((items ?? []).map((it) => it.seq)), [items]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const sendAgain = async (text: string) => {
    setRetrying(true); setRetryError(null);
    try { await Api.send(sessionId, { text }); }
    catch (e) { setRetryError((e as Error).message); }
    finally { setRetrying(false); }
  };
  const retry = () => sendAgain('Tiếp tục công việc đang dở.');
  // A turn cut off by a daemon restart lost its answer: offer to resend the prompt (text only; images are not kept).
  const lastPrompt = useMemo(() => [...(rawItems ?? [])].reverse().find((it) => it.kind === 'user')?.text.trim() || null, [rawItems]);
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
    const t = groupIntoTurns(groupItems(items ?? []));
    return t.length ? new Set([t[t.length - 1].id]) : new Set();
  });
  // Tracks the turn we last auto-expanded so a NEW turn — a follow-up message sent while already
  // viewing this chat, not just the one present at mount (or arriving after, if loadSession was
  // still in flight) — gets expanded too. `expandedIds` above already holds it as its only member
  // when non-empty, so this reads that instead of recomputing turns a second time.
  const lastAutoExpandedRef = useRef<string | null>(expandedIds.size > 0 ? [...expandedIds][0] : null);
  useEffect(() => {
    const turns = groupIntoTurns(nodes);
    const last = turns[turns.length - 1];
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

  if (!session) return <div className="empty-state">Không tìm thấy session.</div>;
  const hasProcess = live || session.state === 'idle';

  return (
    <div className="chat-shell">
    <section className="chat">
      <header className="chat-head">
        <div>
          <h1 data-testid="chat-title">{session.title}</h1>
          <small>{projects[session.projectId]?.name} · {fmtTokens(session.tokensIn + session.tokensOut)} token {fmtCost(session.costUsd)}</small>
        </div>
        {session.needsReview && <button type="button" className="btn" data-testid="mark-done" title="Đã xem kết quả — bỏ chấm tím" onClick={() => Api.patchSession(sessionId, { needsReview: false }).catch(() => {})}>Mark Done</button>}
        <button type="button" className={`btn pins-toggle${pinsOpen ? ' on' : ''}`} data-testid="pins-toggle" aria-pressed={pinsOpen} title="Tin đã pin" onClick={() => togglePins(!pinsOpen)}><PinIcon />{pins.length > 0 && <span>{pins.length}</span>}</button>
        <SessionControls session={session} />
        <span className={`pill ${session.state}`} data-testid="chat-state">{STATE_LABEL[session.state]}</span>
        {live && <button type="button" className="btn" data-testid="stop-button" onClick={() => Api.interrupt(sessionId).catch(() => {})}>Dừng</button>}
        {hasProcess && <button type="button" className="btn" data-testid="close-button" title="Tắt tiến trình claude; gửi tin mới sẽ tiếp tục session" onClick={() => Api.close(sessionId).catch(() => {})}>Đóng</button>}
      </header>
      {session.state === 'error' && (
        <div className="error-box">
          <b>Session dừng bất thường.</b>
          <pre>{session.lastError}</pre>
          {/\bENOENT\b|\bnot logged in\b|\blog in\b|\blogin\b/i.test(session.lastError ?? '') && (
            <p className="hint">Có vẻ Claude Code chưa được cài hoặc chưa đăng nhập. Mở terminal, chạy <code>claude --version</code>, rồi chạy <code>claude</code> một lần để đăng nhập.</p>
          )}
          <button type="button" className="btn" disabled={retrying} onClick={() => void retry()}>Chạy lại</button>
          {retryError && <div className="error" data-testid="retry-error">{retryError}</div>}
        </div>
      )}
      {session.state === 'suspended' && session.lastError && (
        <div className="interrupted-box" data-testid="interrupted-box">
          <span className="interrupted-text">{session.lastError}</span>
          {lastPrompt && (
            <span className="icon-actions">
              <button type="button" className="ghost-icon" aria-label="Gửi lại" title="Gửi lại" disabled={retrying} onClick={() => void resend()}><ResendIcon /></button>
              <button type="button" className="ghost-icon" aria-label="Đưa vào khung chat" title="Đưa vào khung chat" onClick={() => fillComposer(sessionId, lastPrompt)}><ReuseIcon /></button>
            </span>
          )}
          {retryError && <div className="error" data-testid="resend-error">{retryError}</div>}
        </div>
      )}
      <div className="chat-scroll" ref={scrollRef}>
        {loadError && <div className="error">{loadError}</div>}
        {items === undefined ? <div className="empty-state">Đang tải…</div> : <PinContext.Provider value={pinCtx}><Transcript nodes={nodes} expandedIds={expandedIds} setExpandedIds={setExpandedIds} onReuse={(t) => fillComposer(sessionId, t)} /></PinContext.Provider>}
        {pending.length > 0 && (
          <div className="chat-pending" data-testid="chat-pending">
            {pending.map((i) => <InteractionCard key={i.id} interaction={i} quick inChat onOpenSession={() => {}} />)}
          </div>
        )}
        <RunningIndicator visible={live} />
        <div ref={endRef} />
      </div>
      <Composer key={sessionId} sessionId={sessionId} autoFocus onShiftTab={() => void cycleMode(sessionId)} onSubmit={async (input) => {
        // Re-arm the pending-bottom latch so the next nodes update (the user
        // message that echoes back + Claude's first tokens) forces a scroll
        // to the tail — the user sees the running-indicator animation without
        // having to scroll manually.
        pendingBottomForSession.current = sessionId;
        await Api.send(sessionId, input);
      }} />
    </section>
      {pinsOpen && <PinnedPanel pins={pins} visibleSeqs={visibleSeqs} onJump={jumpTo} onUnpin={(seq) => pinCtx.toggle(seq, true)} onClose={() => togglePins(false)} />}
    </div>
  );
}
