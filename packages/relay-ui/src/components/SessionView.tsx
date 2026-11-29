import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AppEvent, InteractionAnswer } from '@af/shared';
import type { createStore } from '../store.ts';
import type { connectRelay } from '../api.ts';
import { Composer } from './Composer.tsx';
import { InteractionCard } from './InteractionCard.tsx';
import { saveSession } from '../cache.ts';
import { STATE_LABEL } from '../format.ts';

const PAGE = 10;
const isMsg = (e: AppEvent): e is Extract<AppEvent, { t: 'message.user' | 'message.assistant' }> => e.t === 'message.user' || e.t === 'message.assistant';

export function SessionView({ store, api, sessionId, onBack }: {
  store: ReturnType<typeof createStore>;
  api: ReturnType<typeof connectRelay> | null;
  sessionId: string;
  onBack: () => void;
}) {
  const st = store.getState();
  const session = st.sessions.find((s) => s.id === sessionId);
  const events = st.messages[sessionId] ?? [];
  const msgs = events.filter(isMsg);
  const pending = st.interactions.filter((i) => i.sessionId === sessionId);
  const hasMore = !!st.hasMore[sessionId];
  const tick = st.historyTick[sessionId] ?? 0;
  const box = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  /** beforeSeq of the older page we asked for; null when nothing is pending. */
  const inFlight = useRef<number | null>(null);
  /** Distance from the bottom when that page was asked for, restored after it is prepended. */
  const anchor = useRef<number | null>(null);
  /** The user is reading the end of the conversation: new messages keep the view pinned there. */
  const atBottom = useRef(true);
  const seenTick = useRef(tick);
  const firstSeq = msgs.length ? msgs[0]!.seq : 0;
  const lastSeq = msgs.length ? msgs[msgs.length - 1]!.seq : 0;
  useEffect(() => { api?.send({ t: 'getHistory', reqId: sessionId, sessionId, limit: PAGE }); }, [api, sessionId]);
  useEffect(() => { if (events.length) saveSession(sessionId, events).catch(() => { /* cache is best-effort */ }); }, [sessionId, events]);
  const loadOlder = () => {
    if (!hasMore || inFlight.current !== null || !msgs.length || !api) return;
    const el = box.current; if (!el) return;
    inFlight.current = firstSeq; setLoading(true);
    anchor.current = el.scrollHeight - el.scrollTop;
    api.send({ t: 'getHistory', reqId: `${sessionId}:${firstSeq}`, sessionId, beforeSeq: firstSeq, limit: PAGE });
    // The command can be dropped (socket reconnecting): give up after a while so the next scroll retries.
    const asked = firstSeq;
    setTimeout(() => { if (inFlight.current === asked) { inFlight.current = null; anchor.current = null; setLoading(false); } }, 15_000);
  };
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const answered = tick !== seenTick.current; seenTick.current = tick;
    if (anchor.current !== null && inFlight.current !== null && firstSeq < inFlight.current) {
      el.scrollTop = el.scrollHeight - anchor.current; // older page went in front: hold the reading position
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight; // first page, or a new message while reading the end
    }
    if (answered && inFlight.current !== null) { inFlight.current = null; anchor.current = null; setLoading(false); }
    // A page that does not fill the box can never be scrolled: ask for the next one by itself.
    if (el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 80) loadOlder();
  }, [firstSeq, lastSeq, msgs.length, pending.length, tick, hasMore]);
  const onScroll = () => {
    const el = box.current; if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop <= 80) loadOlder();
  };
  return (
    <div className="session-view">
      <div className="s-head">
        <button className="back cut" aria-label="Back" onClick={onBack}>‹</button>
        <span className="t">{session?.title || sessionId}</span>
        {session && <span className={`chip ${session.state}`}>{STATE_LABEL[session.state] ?? session.state}</span>}
      </div>
      <div className="messages" ref={box} onScroll={onScroll}>
        {loading && <div className="page-note">Đang tải…</div>}
        {!hasMore && msgs.length > 0 && <div className="page-note">Đầu cuộc trò chuyện</div>}
        {msgs.map((m) => {
          const sub = m.t === 'message.assistant' && 'agentRef' in m && String(m.agentRef).startsWith('sub:');
          return m.t === 'message.user'
            ? <div key={m.seq} className="msg me cut">{String(m.text)}</div>
            : <div key={m.seq} className={`msg ai cut${sub ? ' sub' : ''}`}>
                {sub && <span className="who">Subagent</span>}
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noreferrer" /> }}>{String(m.text)}</ReactMarkdown>
              </div>;
        })}
        {session?.state === 'running' && <div className="working"><i />Đang chạy</div>}
      </div>
      <div className="dock">
        {pending.map((i) => <InteractionCard key={i.id} interaction={i} onAnswer={(a: InteractionAnswer) => api?.send({ t: 'answer', interactionId: i.id, answer: a })} />)}
        <Composer disabled={!api} onSend={(text) => api?.send({ t: 'sendMessage', sessionId, text })} />
      </div>
    </div>
  );
}
