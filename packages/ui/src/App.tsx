import { t } from '@af/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { connect } from './state/connection.ts';
import { Api, setToken, tokenFromInput } from './api.ts';
import { store, useStore } from './state/store.ts';
import { pushNotice, type UiState } from './state/reduce.ts';
import { nav, resolveMode, useNav, type Mode } from './state/nav.ts';
import { RightColumn } from './components/RightColumn.tsx';
import { Sidebar, type SidebarAction } from './components/Sidebar.tsx';
import { ChatView } from './components/ChatView.tsx';
import { NewSession } from './components/NewSession.tsx';
import { McpStatus } from './components/McpStatus.tsx';
import { AddProjectDialog } from './components/AddProjectDialog.tsx';
import { AccountsDialog } from './components/AccountsDialog.tsx';
import { Notices } from './components/Notices.tsx';
import { TerminalPanel } from './components/TerminalPanel.tsx';
import { notifyOnEvent, pendingTitle } from './notify.ts';
import { waitingOnRail } from './sidebar/rail.ts';
import { ResizeHandle, loadSidebarWidth, loadWidth } from './components/ResizeHandle.tsx';
import { RIGHT_W, SPLIT_H, SPLIT_W, chatLayout, useViewportWidth } from './layoutWidths.ts';
import { SplitFilesIcon, TerminalIcon } from './components/icons.tsx';
import { onOpenFileRequest, openFileRequest } from './files/openRequest.ts';

const PINNED_KEY = 'af.sidebarPinned';
const loadSidebarPinned = (): boolean => { try { return localStorage.getItem(PINNED_KEY) === '1'; } catch { return false; } };
/** Chat | File split: the files panel shown beside the chat in Chat mode; remembered across reloads. */
const SPLIT_KEY = 'af.filesSplit';
const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const loadSplit = (): boolean => { try { return localStorage.getItem(SPLIT_KEY) === '1'; } catch { return false; } };
/** Tasks column collapsed to a rail: remembered apart for the split (default: collapsed, files need the room) and without it. */
const RC_KEYS = { split: 'af.rightCollapsed.split', solo: 'af.rightCollapsed' } as const;
const loadRc = (k: keyof typeof RC_KEYS, def: boolean): boolean => {
  try { const v = localStorage.getItem(RC_KEYS[k]); return v === null ? def : v === '1'; } catch { return def; }
};
import { FilesPane } from './files/FilesPane.tsx';
import { HistoryPane } from './components/HistoryPane.tsx';
import { ThemeDecor } from './themes/Decor.tsx';
import { ThemePicker } from './themes/ThemePicker.tsx';
import { requestQuickOpen } from './files/quickOpen.ts';
import { sessionFromHash } from './deeplink.ts';
import { resyncPresence, setPresenceSession, startPresence } from './state/presence.ts';
import {
  activeDesk, addPane, closePane, deskSessionIds, desks, emptyPaneIndex, fillPane, focusPane, focusedSession, forgetSession,
  openReplace, openSession, placeEmpty, setRatio, switchDesk, useDesks, type DesksState,
} from './state/desks.ts';
import { DeskPanes } from './components/DeskPanes.tsx';
import { DeskBar } from './components/DeskBar.tsx';
import { PaneActions } from './components/PaneActions.tsx';
import { paneDrafts } from './state/paneDrafts.ts';

/** Ids of empty panes (any Desk) whose new-session draft no longer has a home in `next` (closed, or filled). */
function staleDrafts(prev: DesksState, next: DesksState): string[] {
  const empty = (s: DesksState) => new Set(s.desks.flatMap((d) => d.panes.filter((p) => p.session === null).map((p) => p.id)));
  const still = empty(next);
  return [...empty(prev)].filter((id) => !still.has(id));
}

export function App() {
  const connected = useStore((s) => s.connected);
  const authFailed = useStore((s) => s.authFailed);
  const state = useStore((s) => s);
  const navState = useNav((n) => n);
  const desksState = useDesks((s) => s);
  const desk = activeDesk(desksState);
  const focusPaneObj = desk.panes[desk.focus] ?? desk.panes[0];
  // The rest of the app follows the active Desk's focused pane (spec).
  const viewSession = focusedSession(desksState);
  const deskIds = useMemo(() => deskSessionIds(desk), [desk]);
  const deskSig = deskIds.join('|');
  const onDesk = useMemo(() => new Set(deskIds), [deskSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const [attempt, setAttempt] = useState(0);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [sidebarW, setSidebarW] = useState(loadSidebarWidth);
  const [split, setSplitState] = useState(loadSplit);
  const splitRef = useRef(split);
  splitRef.current = split;
  const setSplit = (on: boolean) => {
    setSplitState(on);
    try { localStorage.setItem(SPLIT_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  };
  const [splitW, setSplitW] = useState(() => loadWidth(SPLIT_W.key, SPLIT_W.def, SPLIT_W.min, SPLIT_W.max));
  const [splitH, setSplitH] = useState(() => loadWidth(SPLIT_H.key, SPLIT_H.def, SPLIT_H.min, SPLIT_H.max));
  const [rcCollapsed, setRcCollapsed] = useState(() => ({ split: loadRc('split', true), solo: loadRc('solo', false) }));
  // Session panel: a 36px rail by default (spec #2); pinning it open (» / «) is remembered across reloads.
  const [sidebarOpen, setSidebarOpen] = useState(loadSidebarPinned);
  // `»` lives in the rail and `«` in the panel header, so each press unmounts the focused button:
  // hand focus to the one that replaced it, or the next Tab falls through to the mode toggle.
  const sideToggleRef = useRef<HTMLButtonElement>(null);
  const sideToggled = useRef(false);
  // Hover peek (collapsed only): the panel slides over the content as an overlay; the grid column stays 36px.
  const [peek, setPeek] = useState<'off' | 'enter' | 'open' | 'closing'>('off');
  const peekTimer = useRef<ReturnType<typeof setTimeout>>();
  const peekEl = useRef<HTMLDivElement>(null);
  const pointerIn = useRef(false);
  const suppressPeek = useRef(false);
  const clearPeekTimer = () => { clearTimeout(peekTimer.current); peekTimer.current = undefined; };
  const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const closePeek = () => {
    clearPeekTimer();
    if (reducedMotion()) { setPeek('off'); return; }
    setPeek((p) => (p === 'off' ? p : 'closing'));
    peekTimer.current = setTimeout(() => setPeek('off'), 160);
  };
  const enterPeekZone = () => {
    pointerIn.current = true;
    if (suppressPeek.current) return;
    clearPeekTimer();
    if (peek !== 'off') { setPeek('open'); return; }
    peekTimer.current = setTimeout(() => setPeek('enter'), 150);
  };
  const leavePeekZone = () => {
    pointerIn.current = false;
    suppressPeek.current = false;
    clearPeekTimer();
    if (peek === 'off') return;
    peekTimer.current = setTimeout(() => {
      if (peekEl.current?.contains(document.activeElement)) return; // keyboard focus inside: stay
      closePeek();
    }, 250);
  };
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  // 'enter' mounts the panel off-screen; the next tick flips it to 'open' so the CSS transition has a start frame.
  useEffect(() => {
    if (peek === 'enter') { const t = setTimeout(() => setPeek((p) => (p === 'enter' ? 'open' : p)), 20); return () => clearTimeout(t); }
    if (peek === 'off') pointerIn.current = false;
  }, [peek]);
  const toggleSidebar = (open: boolean) => {
    sideToggled.current = true; pointerIn.current = false; clearPeekTimer(); setPeek('off'); setSidebarOpen(open);
    try { localStorage.setItem(PINNED_KEY, open ? '1' : '0'); } catch { /* ignore */ }
  };
  useEffect(() => {
    if (!sideToggled.current) return;
    sideToggled.current = false;
    sideToggleRef.current?.focus();
  }, [sidebarOpen]);
  const interactions = useStore((s) => s.interactions);
  // Only questions that can be opened count (session-less gates have no ❓ target); same rule as openPending.
  const askers = useMemo(() => Object.values(interactions).filter((i) => i.sessionId && state.sessions[i.sessionId]), [interactions, state.sessions]);
  const pendingCount = askers.length;
  const waiting = useMemo(() => waitingOnRail(state), [state.sessions, state.lines, state.interactions]);
  useEffect(() => connect(notifyOnEvent), [attempt]);
  useEffect(() => { document.title = pendingTitle(pendingCount); }, [pendingCount]);

  const mode: Mode = resolveMode(navState);
  const setMode = (m: Mode) => nav.set((n) => (n.mode === m ? n : { ...n, mode: m }));
  const open = (id: string) => { desks.set((s) => openSession(s, id)); setMode('chat'); };
  const replace = (id: string) => { desks.set((s) => openReplace(s, id)); setMode('chat'); };
  // `#session=<id>` deep link (Ignition's notch). Held until the session arrives over the socket, then the hash is
  // cleared so the same link fired again still raises `hashchange`.
  const [linked, setLinked] = useState(() => sessionFromHash(location.hash));
  useEffect(() => {
    const onHash = () => setLinked(sessionFromHash(location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!linked || !state.sessions[linked]) return;
    open(linked);
    setLinked(null);
    history.replaceState(null, '', location.pathname + location.search);
  }, [linked, state.sessions]);
  // Topbar ❓: the only cue for questions from other sessions (Chat mode, Session panel hidden). Opens the
  // session that has been asking longest; interactions without a session are ignored.
  const openPending = () => {
    const asker = [...askers]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (asker?.sessionId) open(asker.sessionId);
  };

  // Ctrl/Cmd+P: Quick Open (spec). Capture phase so Monaco / the tree can't swallow it, and it works from
  // any field; preventDefault keeps the browser's print dialog away. Chat switches to File mode first, unless the
  // Chat | File split is showing: then the box opens in the files panel beside the chat.
  // Ctrl+P inside the terminal is left to the shell (history-prev); Cmd+P there still opens the box. While another
  // dialog is open nothing opens, but print is still blocked. Ignored mid IME composition (Telex). History switches too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.isComposing || e.key.toLowerCase() !== 'p') return;
      if (e.ctrlKey && !e.metaKey && e.target instanceof Element && e.target.closest('.terminal-panel')) return;
      e.preventDefault();
      if (addProjectOpen || accountsOpen || document.querySelector('[role="dialog"]:not(.fs-qo)')) return;
      const m = resolveMode(nav.get());
      if (m !== 'files' && !(m === 'chat' && splitRef.current)) nav.set((n) => ({ ...n, mode: 'files' }));
      requestQuickOpen();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [addProjectOpen, accountsOpen]);

  // Ctrl/Cmd+\: files beside the chat on/off (from File mode: back to Chat with the split on). Same guards as Ctrl+P;
  // Ctrl+\ inside the terminal stays the shell's (SIGQUIT). History has no split, so it is left alone there.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.isComposing || e.key !== '\\') return;
      if (e.ctrlKey && !e.metaKey && e.target instanceof Element && e.target.closest('.terminal-panel')) return;
      const m = resolveMode(nav.get());
      if (m === 'history') return;
      e.preventDefault();
      if (document.querySelector('[role="dialog"]:not(.fs-qo)')) return;
      if (m === 'files') { setSplit(true); nav.set((n) => ({ ...n, mode: 'chat' })); return; }
      setSplit(!splitRef.current);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  // A tool card's "show file": focus the pane of that session (the files panel follows the focused pane) and open
  // the split; the panel itself opens the file once it has that session's folders.
  useEffect(() => onOpenFileRequest(() => {
    const req = openFileRequest();
    if (!req) return;
    const d = activeDesk(desks.get());
    const i = d.panes.findIndex((p) => p.session === req.sessionId);
    if (i >= 0 && i !== d.focus) desks.set((s) => focusPane(s, i));
    if (!splitRef.current) setSplit(true);
    if (resolveMode(nav.get()) !== 'chat') nav.set((n) => ({ ...n, mode: 'chat' }));
  }), []);

  // Ctrl/Cmd+1…9: switch Desk (Chat mode only). Same guards as Ctrl+P. Digits with no Desk, or the already-active
  // Desk (so always with a single Desk), fall through untouched: the browser keeps its own Cmd/Ctrl+digit tab switch.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.isComposing || !/^[1-9]$/.test(e.key)) return;
      if (e.ctrlKey && !e.metaKey && e.target instanceof Element && e.target.closest('.terminal-panel')) return;
      if (resolveMode(nav.get()) !== 'chat') return;
      const s = desks.get();
      const target = s.desks[Number(e.key) - 1];
      if (!target || target.id === s.activeId) return;
      e.preventDefault();
      desks.set((s) => switchDesk(s, target.id));
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const dispatch = (action: SidebarAction) => {
    switch (action.type) {
      case 'openSession':
        open(action.id);
        break;
      case 'openReplace':
        replace(action.id);
        break;
      case 'newSession': {
        // A fresh start for that project: the reused empty pane's old draft must not override the preset.
        const d = activeDesk(desks.get());
        const e = emptyPaneIndex(d);
        if (e >= 0) paneDrafts.drop(d.panes[e].id);
        desks.set((s) => placeEmpty(s, state.projects[action.projectId]?.root));
        setMode('chat');
        break;
      }
      case 'hideProject':
        Api.patchProject(action.id, { visible: false }).catch(() => {});
        break;
      case 'deleteSession':
        // The daemon publishes session.removed on success; the reducer drops it from state
        // and the effect below empties every pane holding it.
        // A 409 ("còn live") must not fail silently — the sidebar row would stay put with no
        // hint why: surface it via the notice banner so the user sees the reason.
        Api.deleteSession(action.id).catch((err: Error) => {
          store.set((s) => pushNotice(s, t('sidebar.deleteFailed', { reason: err.message })));
        });
        break;
    }
  };

  // A session may vanish (deleted here, or from another client): every pane holding it, in any Desk, becomes empty.
  // Waits for the first snapshot (stored Desks name sessions the socket hasn't delivered yet), then sweeps stale ids
  // once; after that only sessions that were there and went away are forgotten — a session just created from an
  // empty pane may fill it before its session.created event lands.
  const hydrated = state.hydrated;
  const seenSessions = useRef<UiState['sessions'] | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    const prev = seenSessions.current;
    seenSessions.current = state.sessions;
    if (prev === state.sessions) return;
    const ids = new Set(desks.get().desks.flatMap((d) => deskSessionIds(d)));
    const gone = [...ids].filter((id) => !state.sessions[id] && (prev === null || prev[id]));
    if (gone.length) desks.set((s) => gone.reduce(forgetSession, s));
  }, [hydrated, state.sessions]);

  // An empty pane's unsent new-session draft is dropped once that pane is closed or filled.
  useEffect(() => {
    let prev = desks.get();
    return desks.subscribe(() => {
      const next = desks.get();
      for (const id of staleDrafts(prev, next)) paneDrafts.drop(id);
      prev = next;
    });
  }, []);
  // Presence (docs/ui-presence.md): the session being worked with = the one open in Chat mode.
  const presenceSession = mode === 'chat' ? viewSession : null;
  useEffect(() => startPresence(), []);
  useEffect(() => { setPresenceSession(presenceSession); }, [presenceSession]);
  useEffect(() => { if (connected) resyncPresence(); }, [connected]);
  // A Mark Done session goes to Archived once it is no longer in any pane of the active Desk (replaced, pane closed,
  // or Desk switched). It may stay in other Desks' panes.
  const prevDesk = useRef<string[]>(deskIds);
  useEffect(() => {
    const prev = prevDesk.current;
    prevDesk.current = deskIds;
    for (const id of prev) {
      if (deskIds.includes(id)) continue;
      const s = store.get().sessions[id];
      if (s && s.state === 'done' && s.archivedAt === null) Api.patchSession(s.id, { archived: true }).catch(() => {});
    }
  }, [deskSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const rightCol = mode === 'chat';
  const [rightW, setRightW] = useState(() => loadWidth(RIGHT_W.key, RIGHT_W.def, RIGHT_W.min, RIGHT_W.max));
  const showSplit = mode === 'chat' && split;
  const rcKey = showSplit ? 'split' : 'solo';
  const rightRail = rightCol && rcCollapsed[rcKey];
  const collapseRight = (c: boolean) => {
    setRcCollapsed((p) => ({ ...p, [rcKey]: c }));
    try { localStorage.setItem(RC_KEYS[rcKey], c ? '1' : '0'); } catch { /* ignore */ }
  };
  // With the split open the main area must hold the chat and the files panel: the side columns give way first,
  // and on a narrow window the files panel goes under the chat.
  const lay = chatLayout(useViewportWidth(), { side: sidebarOpen ? sidebarW : null, right: rightCol && !rightRail ? rightW : null,
    rightRail, split: showSplit, splitW });
  const fit = lay.fit;
  const sideCol = sidebarOpen ? `${fit.side}px` : '36px';
  const rightColW = rightRail ? '36px' : `${fit.right}px`;
  // From File mode the toggle goes back to Chat with the split on (same session, same open tabs).
  const toggleSplit = () => {
    if (mode !== 'chat') { setSplit(true); setMode('chat'); return; }
    setSplit(!split);
  };

  // Default cwd for the terminal: project root of the current session/view when we have one,
  // otherwise empty (the daemon falls back to its own cwd). Does not force-override once the
  // panel is open — TerminalPanel only picks this up while idle.
  const terminalCwd = (() => {
    if (viewSession) {
      const projectId = state.sessions[viewSession]?.projectId;
      return (projectId && state.projects[projectId]?.root) || '';
    }
    return focusPaneObj?.root ?? '';
  })();
  const chatSession = mode === 'chat' ? viewSession : null;

  const paneCount = desk.panes.length;
  const actionsFor = (i: number) => (
    <PaneActions count={paneCount} onSplit={(dir) => desks.set((s) => addPane(s, dir))}
      onAdd={() => desks.set((s) => addPane(s))} onClose={() => desks.set((s) => closePane(s, i))} />
  );

  return (
    <>
    <ThemeDecor />
    <div className={`app${terminalOpen ? ' has-terminal' : ''}`}>
      <header className="topbar">
        {/* Both labels share one grid cell so the brand keeps the wider one's width and Chat/File never shift. */}
        <b className={`brand ${connected ? 'on' : 'off'}`} data-testid="brand" data-conn={connected ? 'on' : 'off'}
          title={connected ? undefined : authFailed ? t('app.authInvalid') : t('app.reconnecting')}>
          <span className="brand-name" aria-hidden={!connected}>Agent Factory</span>
          <span className="brand-wait" aria-hidden={connected}>Connecting<span className="dots"><i>.</i><i>.</i><i>.</i></span></span>
        </b>
        <div className="mode-toggle" role="group" aria-label={t('app.mainMode')}>
          <button type="button" data-testid="mode-chat" aria-pressed={mode === 'chat'} className={mode === 'chat' ? 'on' : ''} onClick={() => setMode('chat')}>Chat</button>
          <button type="button" data-testid="mode-files" aria-pressed={mode === 'files'} className={mode === 'files' ? 'on' : ''} onClick={() => setMode('files')}>File</button>
          <button type="button" data-testid="mode-history" aria-pressed={mode === 'history'} className={mode === 'history' ? 'on' : ''} onClick={() => setMode('history')}>{t('history.title')}</button>
        </div>
        <button
          type="button"
          className={`btn ghost terminal-toggle ${terminalOpen ? 'on' : ''}`}
          data-testid="terminal-toggle"
          aria-pressed={terminalOpen}
          aria-label="Terminal"
          onClick={() => setTerminalOpen((v) => !v)}
          data-tip="Terminal (bottom panel)"
        >
          <TerminalIcon />
        </button>
        {mode !== 'history' && (
          <button type="button" className={`btn ghost files-toggle ${showSplit ? 'on' : ''}`} data-testid="files-split-toggle"
            aria-pressed={showSplit} aria-label={t('layout.filesSplit')} data-tip={`${t('layout.filesSplit')} (${modKey}+\\)`} onClick={toggleSplit}>
            <SplitFilesIcon />
          </button>
        )}
        {mode === 'chat' && <DeskBar />}
        <span className="topbar-spacer" />
        <McpStatus servers={(chatSession && state.mcp[chatSession]) || []}
          sessionId={chatSession ?? undefined} logins={state.mcpLogins} />
        {pendingCount > 0 && (
          <button type="button" className="btn ghost pending-open" data-testid="pending-open"
            aria-label={t('app.pendingQuestions', { n: pendingCount })} onClick={openPending}>❓ {pendingCount}</button>
        )}
        <ThemePicker />
      </header>
      <Notices />
      {authFailed && <Reauth onToken={(t) => { setToken(t); store.set((s) => ({ ...s, authFailed: false })); setAttempt((n) => n + 1); }} />}
      <div className="layout" style={{ gridTemplateColumns: rightCol ? `${sideCol} minmax(0, 1fr) ${rightColW}` : `${sideCol} minmax(0, 1fr)` }}>
        <div className={`sidebar-wrap${sidebarOpen ? '' : ' closed'}`}>
          {sidebarOpen ? (
            <>
              <Sidebar
                state={state}
                dispatch={dispatch}
                current={chatSession}
                onDesk={mode === 'chat' ? onDesk : undefined}
                onAddProject={() => setAddProjectOpen(true)}
                onHide={() => toggleSidebar(false)}
                toggleRef={sideToggleRef}
              />
              <ResizeHandle onResize={setSidebarW} value={fit.side} limit={fit.sideMax} label={t('layout.resizeSidebar')} />
            </>
          ) : (
            <div className="side-rail" onMouseEnter={enterPeekZone} onMouseLeave={leavePeekZone}>
              <button ref={peek === 'off' ? sideToggleRef : undefined} type="button" className="ghost-icon" data-testid={peek === 'off' ? 'sidebar-toggle' : 'rail-toggle'}
                aria-expanded={false} aria-controls="sidebar" aria-label={t('sidebar.show')} onClick={() => toggleSidebar(true)}>»</button>
              {([['wave', '👋', t('sidebar.railWave'), waiting.wave], ['ask', '💬', t('sidebar.railAsk'), waiting.ask]] as const).map(([k, icon, label, w]) => w && (
                <button key={k} type="button" className="ghost-icon rail-wait" data-testid={`rail-${k}`} title={w.titles.join(', ')}
                  aria-label={`${label}: ${w.titles.join(', ')}`}
                  onClick={() => { suppressPeek.current = true; clearPeekTimer(); open(w.oldest); }}>{icon}</button>
              ))}
            </div>
          )}
        </div>
        {!sidebarOpen && peek !== 'off' && (
          <div ref={peekEl} className={`sidebar-peek ${peek === 'open' ? 'open' : peek === 'closing' ? 'closing' : 'entering'}`} data-testid="sidebar-peek" style={{ width: sidebarW }}
            onMouseEnter={enterPeekZone} onMouseLeave={leavePeekZone}
            onBlur={(e) => { if (!pointerIn.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) leavePeekZone(); }}>
            <Sidebar
              state={state}
              dispatch={dispatch}
              current={chatSession}
              onDesk={mode === 'chat' ? onDesk : undefined}
              onAddProject={() => setAddProjectOpen(true)}
              onHide={() => toggleSidebar(true)}
              toggleRef={sideToggleRef}
              pinned={false}
            />
            {/* Same width as the pinned panel: resizing here is kept when it gets pinned. */}
            <ResizeHandle onResize={setSidebarW} target={() => peekEl.current} value={sidebarW} label={t('layout.resizeSidebar')} />
          </div>
        )}
        <main className="main">
          {mode === 'files' ? (
            <FilesPane sessionId={viewSession} variant="full" />
          ) : mode === 'history' ? (
            <HistoryPane onOpened={open} />
          ) : (
            <div className={`chat-split${showSplit ? ' on' : ''}${lay.stacked ? ' stacked' : ''}`}>
              <div className="chat-split-chat">
                <DeskPanes
                  key={desk.id}
                  desk={desk}
                  onFocus={(i) => desks.set((s) => focusPane(s, i))}
                  onRatio={(k, v) => desks.set((s) => setRatio(s, k, v))}
                  renderPane={(pane, i) => pane.session ? (
                    <ChatView key={pane.session} sessionId={pane.session} autoFocus={i === desk.focus} onOpenSession={open} actions={actionsFor(i)} />
                  ) : (
                    <>
                      {/* Empty panes have no header: when split, a slim bar holds the pane buttons (n=1 stays today's view). */}
                      {paneCount >= 2 && <div className="pane-bar" data-testid="pane-bar">{actionsFor(i)}</div>}
                      <NewSession key={`${pane.id}|${pane.root ?? ''}`} draftKey={pane.id} preset={{ root: pane.root }} autoFocus={i === desk.focus}
                        onCreated={(id) => { desks.set((s) => fillPane(s, pane.id, id)); setMode('chat'); }} />
                    </>
                  )}
                />
              </div>
              {showSplit && (
                <div className="chat-split-files" data-testid="chat-split-files" data-stacked={lay.stacked ? 'true' : undefined}
                  style={lay.stacked ? { height: `min(${splitH}px, calc(100% - 240px))` } : { width: lay.files }}>
                  {lay.stacked ? (
                    <ResizeHandle onResize={setSplitH} target={() => document.querySelector('.chat-split-files') as HTMLElement | null} edge="top"
                      min={SPLIT_H.min} max={SPLIT_H.max} def={SPLIT_H.def} storageKey={SPLIT_H.key} value={splitH} label={t('layout.resizeSplitH')} />
                  ) : (
                    <ResizeHandle onResize={setSplitW} target={() => document.querySelector('.chat-split-files') as HTMLElement | null} edge="left"
                      min={SPLIT_W.min} max={SPLIT_W.max} limit={lay.filesMax} def={SPLIT_W.def} storageKey={SPLIT_W.key} value={lay.files}
                      label={t('layout.resizeSplit')} />
                  )}
                  <FilesPane sessionId={viewSession} variant="full" />
                </div>
              )}
            </div>
          )}
        </main>
        {rightCol && <RightColumn accounts={state.accounts} settings={state.settings} lines={state.lines} sessionId={viewSession} onManage={() => setAccountsOpen(true)}
          collapsed={rightRail} onCollapse={collapseRight}
          resizer={<ResizeHandle onResize={setRightW} target={() => document.querySelector('.right-col') as HTMLElement | null} edge="left"
            min={RIGHT_W.min} max={RIGHT_W.max} limit={fit.rightMax} def={RIGHT_W.def} storageKey={RIGHT_W.key} value={fit.right} label={t('layout.resizeRight')} />} />}
      </div>
      <AddProjectDialog
        open={addProjectOpen}
        onClose={() => setAddProjectOpen(false)}
        onAdded={(project) => store.set((s) => ({ ...s, projects: { ...s.projects, [project.id]: project } }))}
      />
      <AccountsDialog open={accountsOpen} onClose={() => setAccountsOpen(false)} accounts={state.accounts} activeAccountId={state.settings?.activeAccountId ?? null} />
      <TerminalPanel open={terminalOpen} cwd={terminalCwd} onClose={() => setTerminalOpen(false)} />
    </div>
    </>
  );
}

function Reauth({ onToken }: { onToken(token: string): void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const tok = tokenFromInput(value);
    if (!tok) { setError(t('app.tokenNotFound')); return; }
    onToken(tok);
  };
  return (
    <form className="reauth" data-testid="reauth" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <p>{t('app.reauthHint')}</p>
      <div className="reauth-row">
        <input data-testid="reauth-input" value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} placeholder="http://127.0.0.1:4870/?token=…" />
        <button type="submit" className="btn primary" data-testid="reauth-submit">{t('app.reconnect')}</button>
      </div>
      {error && <div className="error">{error}</div>}
    </form>
  );
}
