import { useEffect, useMemo, useRef, useState } from 'react';
import { connect } from './state/connection.ts';
import { Api, setToken, tokenFromInput } from './api.ts';
import { store, useStore } from './state/store.ts';
import { pushNotice } from './state/reduce.ts';
import { nav, useNav, type Mode } from './state/nav.ts';
import { Sidebar, type SidebarAction } from './components/Sidebar.tsx';
import { ChatView } from './components/ChatView.tsx';
import { NewSession } from './components/NewSession.tsx';
import { EnableNotifications } from './components/EnableNotifications.tsx';
import { McpStatus } from './components/McpStatus.tsx';
import { AddProjectDialog } from './components/AddProjectDialog.tsx';
import { AccountsDialog } from './components/AccountsDialog.tsx';
import { Notices } from './components/Notices.tsx';
import { notifyOnEvent, pendingTitle } from './notify.ts';
import { waitingOnRail } from './sidebar/rail.ts';
import { ResizeHandle, loadSidebarWidth, loadWidth } from './components/ResizeHandle.tsx';
import { FilesPane } from './files/FilesPane.tsx';
import { ThemeDecor } from './themes/Decor.tsx';
import { ThemePicker } from './themes/ThemePicker.tsx';
import { requestQuickOpen } from './files/quickOpen.ts';

const FILES_W_KEY = 'af.filesPanelWidth';
const FILES_W = { def: 420, min: 280, max: 900 };

type View = { kind: 'session'; id: string } | { kind: 'new'; root?: string };

export function App() {
  const connected = useStore((s) => s.connected);
  const authFailed = useStore((s) => s.authFailed);
  const state = useStore((s) => s);
  const mode = useNav((n) => n.mode);
  const [view, setView] = useState<View>({ kind: 'new' });
  const [attempt, setAttempt] = useState(0);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesW, setFilesW] = useState(() => loadWidth(FILES_W_KEY, FILES_W.def, FILES_W.min, FILES_W.max));
  const filesPanelEl = useRef<HTMLDivElement>(null);
  const [sidebarW, setSidebarW] = useState(loadSidebarWidth);
  // Session panel: a 36px rail by default (spec #2) — like the Worktree column, not remembered across reloads.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sideCol = sidebarOpen ? `${sidebarW}px` : '36px';
  // `»` lives in the rail and `«` in the panel header, so each press unmounts the focused button:
  // hand focus to the one that replaced it.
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
  };
  useEffect(() => {
    if (!sideToggled.current) return;
    sideToggled.current = false;
    sideToggleRef.current?.focus();
  }, [sidebarOpen]);
  const interactions = useStore((s) => s.interactions);
  const pendingCount = Object.keys(interactions).length;
  const waiting = useMemo(() => waitingOnRail(state), [state.sessions, state.interactions]);
  useEffect(() => connect(notifyOnEvent), [attempt]);
  useEffect(() => { document.title = pendingTitle(pendingCount); }, [pendingCount]);

  const setMode = (m: Mode) => nav.set((n) => (n.mode === m ? n : { ...n, mode: m }));
  const chat = (v: View) => { setView(v); setMode('chat'); };
  const open = (id: string) => chat({ kind: 'session', id });
  // Topbar ❓: the only cue for questions from other sessions while the Session panel is hidden. Oldest asking session first.
  const openPending = () => {
    const asker = Object.values(interactions)
      .filter((i) => i.sessionId && state.sessions[i.sessionId])
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (asker?.sessionId) open(asker.sessionId);
  };

  // Ctrl/Cmd+P: Quick Open (spec). Capture phase so Monaco / the tree can't swallow it, and it works from
  // any field; preventDefault keeps the browser's print dialog away. Chat ⇒ the 📁 panel.
  // While another dialog is open nothing opens, but print is still blocked. Ignored mid IME composition (Telex).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.isComposing || e.key.toLowerCase() !== 'p') return;
      e.preventDefault();
      if (addProjectOpen || accountsOpen || document.querySelector('[role="dialog"]:not(.fs-qo)')) return;
      if (nav.get().mode === 'chat') setFilesOpen(true);
      requestQuickOpen();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [addProjectOpen, accountsOpen]);

  const dispatch = (action: SidebarAction) => {
    switch (action.type) {
      case 'openSession':
        open(action.id);
        break;
      case 'newSession':
        chat({ kind: 'new', root: state.projects[action.projectId]?.root });
        break;
      case 'hideProject':
        Api.patchProject(action.id, { visible: false }).catch(() => {});
        break;
      case 'deleteSession':
        // The daemon publishes session.removed on success; the reducer drops it from state
        // and the effect below flips the view back to NewSession if this was the open one.
        // A 409 ("còn live") must not fail silently — the sidebar row would stay put with no
        // hint why: surface it via the notice banner so the user sees the reason.
        Api.deleteSession(action.id).catch((err: Error) => {
          store.set((s) => pushNotice(s, `Không xoá được session: ${err.message}`));
        });
        break;
    }
  };

  // The open session may vanish (deleted here, or from another client): fall back to NewSession.
  useEffect(() => {
    if (view.kind === 'session' && !state.sessions[view.id]) setView({ kind: 'new' });
  }, [view, state.sessions]);

  // The session whose files the File mode / 📁 panel show.
  const viewSession = view.kind === 'session' ? view.id : null;
  const filesPanel = mode === 'chat' && filesOpen;

  return (
    <>
    <ThemeDecor />
    <div className="app">
      <header className="topbar">
        <b className="brand">Agent Factory</b>
        <div className="mode-toggle" role="group" aria-label="Chế độ vùng chính">
          <button type="button" data-testid="mode-chat" aria-pressed={mode === 'chat'} className={mode === 'chat' ? 'on' : ''} onClick={() => setMode('chat')}>Chat</button>
          <button type="button" data-testid="mode-files" aria-pressed={mode === 'files'} className={mode === 'files' ? 'on' : ''} onClick={() => setMode('files')}>File</button>
        </div>
        <McpStatus servers={(mode === 'chat' && view.kind === 'session' && state.mcp[view.id]) || []} />
        {pendingCount > 0 && (
          <button type="button" className="btn ghost pending-open" data-testid="pending-open"
            aria-label={`${pendingCount} câu hỏi đang chờ`} onClick={openPending}>❓ {pendingCount}</button>
        )}
        <ThemePicker />
        <EnableNotifications />
        <button
          type="button"
          className={`btn ghost files-toggle ${filesPanel ? 'on' : ''}`}
          data-testid="files-toggle"
          aria-pressed={filesPanel}
          disabled={mode !== 'chat'}
          onClick={() => setFilesOpen((v) => !v)}
          title="File (cột phải, chỉ ở Chat)"
        >
          📁 File
        </button>
        <span className={`conn ${connected ? 'on' : 'off'}`}>{connected ? 'Đã kết nối' : authFailed ? 'Mã truy cập không còn hợp lệ' : 'Mất kết nối, đang thử lại…'}</span>
      </header>
      <Notices />
      {authFailed && <Reauth onToken={(t) => { setToken(t); store.set((s) => ({ ...s, authFailed: false })); setAttempt((n) => n + 1); }} />}
      {/* A third column: the 📁 panel in Chat. */}
      <div className="layout" style={{ gridTemplateColumns: filesPanel ? `${sideCol} minmax(0, 1fr) ${filesW}px` : `${sideCol} minmax(0, 1fr)` }}>
        <div className={`sidebar-wrap${sidebarOpen ? '' : ' closed'}`}>
          {sidebarOpen ? (
            <>
              <Sidebar
                state={state}
                dispatch={dispatch}
                current={mode === 'chat' && view.kind === 'session' ? view.id : null}
                onManageAccounts={() => setAccountsOpen(true)}
                onAddProject={() => setAddProjectOpen(true)}
                onHide={() => toggleSidebar(false)}
                toggleRef={sideToggleRef}
              />
              <ResizeHandle onResize={setSidebarW} />
            </>
          ) : (
            <div className="side-rail" onMouseEnter={enterPeekZone} onMouseLeave={leavePeekZone}>
              <button ref={peek === 'off' ? sideToggleRef : undefined} type="button" className="ghost-icon" data-testid={peek === 'off' ? 'sidebar-toggle' : 'rail-toggle'}
                aria-expanded={false} aria-controls="sidebar" aria-label="Hiện Session" onClick={() => toggleSidebar(true)}>»</button>
              {waiting && (
                <button type="button" className="ghost-icon rail-wait" data-testid="rail-ask" title={waiting.titles.join(', ')}
                  aria-label={`Câu hỏi chờ: ${waiting.titles.join(', ')}`}
                  onClick={() => { suppressPeek.current = true; clearPeekTimer(); open(waiting.oldest); }}>💬</button>
              )}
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
              current={mode === 'chat' && view.kind === 'session' ? view.id : null}
              onManageAccounts={() => setAccountsOpen(true)}
              onAddProject={() => setAddProjectOpen(true)}
              onHide={() => toggleSidebar(true)}
              toggleRef={sideToggleRef}
              pinned={false}
            />
          </div>
        )}
        <main className="main">
          {mode === 'files' ? (
            <FilesPane sessionId={viewSession} variant="full" />
          ) : (
            <>
              {view.kind === 'session' && <ChatView key={view.id} sessionId={view.id} />}
              {view.kind === 'new' && <NewSession key={view.root ?? ''} onCreated={open} preset={{ root: view.root }} />}
            </>
          )}
        </main>
        {filesPanel && (
          <div className="files-side" ref={filesPanelEl}>
            <FilesPane sessionId={viewSession} variant="panel" />
            <ResizeHandle onResize={setFilesW} target={() => filesPanelEl.current} edge="left" min={FILES_W.min} max={FILES_W.max} storageKey={FILES_W_KEY} />
          </div>
        )}
      </div>
      <AddProjectDialog
        open={addProjectOpen}
        onClose={() => setAddProjectOpen(false)}
        onAdded={(project) => store.set((s) => ({ ...s, projects: { ...s.projects, [project.id]: project } }))}
      />
      <AccountsDialog open={accountsOpen} onClose={() => setAccountsOpen(false)} accounts={state.accounts} activeAccountId={state.settings?.activeAccountId ?? null} />
    </div>
    </>
  );
}

function Reauth({ onToken }: { onToken(token: string): void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const t = tokenFromInput(value);
    if (!t) { setError('Không tìm thấy mã token trong nội dung đã dán.'); return; }
    onToken(t);
  };
  return (
    <form className="reauth" data-testid="reauth" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <p>Daemon đã khởi động lại nên mã truy cập đã đổi. Dán link mới (dòng 'Agent Factory ready' trong ~/.agent-factory/daemon.log) hoặc mã token vào đây:</p>
      <div className="reauth-row">
        <input data-testid="reauth-input" value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} placeholder="http://127.0.0.1:4870/?token=…" />
        <button type="submit" className="btn primary" data-testid="reauth-submit">Kết nối lại</button>
      </div>
      {error && <div className="error">{error}</div>}
    </form>
  );
}
