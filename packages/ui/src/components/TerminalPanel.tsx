import { t as tr } from '@af/shared';
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { terminalWsUrl } from '../api.ts';

interface PanelProps {
  open: boolean;
  cwd?: string;
  onClose(): void;
}

interface TabState { id: string; cwd?: string; label: string }

/** Multiple shell tabs in one bottom panel, modeled on the file-viewer tabs: `+` opens a new PTY,
 *  click switches, `✕` on a tab ends that PTY, double-click the name to rename.
 *  The header `✕` only HIDES the panel — every tab's shell stays alive in the background, so
 *  reopening the panel finds them exactly where you left them. Hidden-while-mounted means we use
 *  `display:none` on the root instead of returning null (returning null would unmount every PTY). */
export function TerminalPanel({ open, cwd, onClose }: PanelProps) {
  const [tabs, setTabs] = useState<TabState[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const nextIdRef = useRef(1);

  const makeTab = (presetCwd?: string): TabState => {
    const id = `term-${nextIdRef.current++}`;
    return { id, cwd: presetCwd, label: labelFor(presetCwd, id) };
  };

  // First time the panel is opened — create the starter tab. After that, open/close just toggles
  // visibility; tabs persist, their shells keep running.
  useEffect(() => {
    if (open && tabs.length === 0) {
      const t = makeTab(cwd);
      setTabs([t]);
      setActiveId(t.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const addTab = () => {
    const t = makeTab(cwd);
    setTabs((xs) => [...xs, t]);
    setActiveId(t.id);
  };

  const closeTab = (id: string) => {
    setTabs((xs) => {
      const i = xs.findIndex((t) => t.id === id);
      if (i < 0) return xs;
      const next = xs.filter((t) => t.id !== id);
      if (next.length === 0) {
        // No shells left — nothing to show. Hide the panel so the user isn't staring at an empty bar.
        // On next open, the effect above creates a fresh tab.
        onClose();
        return [];
      }
      if (activeId === id) {
        // Fall back to the neighbor on the right, else on the left — matches VS Code / file-viewer feel.
        setActiveId((next[i] ?? next[i - 1] ?? next[0]).id);
      }
      return next;
    });
  };

  const renameTab = (id: string, label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    setTabs((xs) => xs.map((t) => (t.id === id ? { ...t, label: trimmed } : t)));
  };

  return (
    <div
      className="terminal-panel"
      data-testid="terminal-panel"
      role="region"
      aria-label="Terminal"
      aria-hidden={!open}
      style={{ display: open ? undefined : 'none' }}
    >
      <header className="terminal-head">
        <div className="terminal-tabs" role="tablist" data-testid="terminal-tabs">
          {tabs.map((t) => (
            <div
              key={t.id}
              role="tab"
              aria-selected={activeId === t.id}
              className={`terminal-tab${activeId === t.id ? ' is-active' : ''}`}
              title={t.cwd ?? t.label}
              onClick={() => { if (renamingId !== t.id) setActiveId(t.id); }}
              onDoubleClick={() => setRenamingId(t.id)}
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
              onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } }}
            >
              {renamingId === t.id ? (
                <TabRenameInput
                  initial={t.label}
                  onCommit={(v) => { renameTab(t.id, v); setRenamingId(null); }}
                  onCancel={() => setRenamingId(null)}
                />
              ) : (
                <span className="terminal-tab-name">{t.label}</span>
              )}
              <button
                type="button"
                className="terminal-tab-x"
                aria-label={tr('terminal.closeAria', { label: t.label })}
                onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}
                title={tr('terminal.closeTitle')}
              >✕</button>
            </div>
          ))}
          <button
            type="button"
            className="terminal-tab-add"
            aria-label={tr('terminal.newAria')}
            data-testid="terminal-add"
            onClick={addTab}
            title={tr('terminal.newTitle')}
          >+</button>
        </div>
        <span className="terminal-head-spacer" />
        <button
          type="button"
          className="btn ghost terminal-close"
          onClick={onClose}
          title={tr('terminal.hideTitle')}
          data-testid="terminal-close"
        >✕</button>
      </header>
      <div className="terminal-tabs-body">
        {tabs.map((t) => (
          <TerminalTab key={t.id} cwd={t.cwd} visible={open && t.id === activeId} />
        ))}
      </div>
    </div>
  );
}

interface RenameProps { initial: string; onCommit(v: string): void; onCancel(): void }

function TabRenameInput({ initial, onCommit, onCancel }: RenameProps) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <input
      ref={ref}
      className="terminal-tab-rename"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={() => onCommit(value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); onCommit(value); }
        else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      }}
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
    />
  );
}

function labelFor(cwd: string | undefined, id: string): string {
  if (cwd) {
    const base = cwd.replace(/\/+$/, '').split('/').pop();
    if (base) return base;
  }
  return id.replace('term-', 'Terminal ');
}

interface TabProps { cwd?: string; visible: boolean }

/** One xterm.js terminal + its PTY WebSocket. Mounted once, stays mounted — the parent toggles
 *  `visible`, which only flips a display:none, so the shell and scrollback survive tab switches. */
function TerminalTab({ cwd, visible }: TabProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

  // Mount xterm + open WS once on first render; dispose on unmount (parent removes the tab).
  useEffect(() => {
    if (!containerRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      allowProposedApi: true,
      theme: {
        background: '#0d1220',
        foreground: '#e6ecff',
        cursor: '#7bd389',
        cursorAccent: '#0d1220',
        selectionBackground: '#26314b',
        black: '#1a2238',
        red: '#e4836b',
        green: '#7bd389',
        yellow: '#f5c56a',
        blue: '#7aa6ff',
        magenta: '#c58af9',
        cyan: '#6bd1d1',
        white: '#cfd6e8',
        brightBlack: '#4a5578',
        brightRed: '#ff9a7d',
        brightGreen: '#8be098',
        brightYellow: '#ffd47a',
        brightBlue: '#8fb8ff',
        brightMagenta: '#d6a4ff',
        brightCyan: '#7ee0e0',
        brightWhite: '#ffffff',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    try { fit.fit(); } catch { /* container not laid out yet; the ResizeObserver below will catch it */ }
    termRef.current = term;
    fitRef.current = fit;

    const ws = new WebSocket(terminalWsUrl());
    let initialized = false;
    const sendInit = () => {
      if (initialized || ws.readyState !== WebSocket.OPEN) return;
      initialized = true;
      ws.send(JSON.stringify({ init: { cwd: cwd || undefined, cols: term.cols, rows: term.rows } }));
    };

    ws.onopen = sendInit;
    ws.onmessage = (e) => {
      try {
        const frame = JSON.parse(String(e.data));
        if (typeof frame.data === 'string') term.write(frame.data);
        else if (frame.exit) term.write(`\r\n\x1b[90m[process exited: code=${frame.exit.code ?? '?'} signal=${frame.exit.signal ?? '-'}]\x1b[0m\r\n`);
        else if (frame.error) term.write(`\r\n\x1b[31m[error] ${frame.error}\x1b[0m\r\n`);
      } catch { /* ignore malformed server frames */ }
    };
    ws.onerror = () => term.write('\r\n\x1b[31m[connection error]\x1b[0m\r\n');
    ws.onclose = () => term.write('\r\n\x1b[90m[disconnected]\x1b[0m\r\n');

    const dataSub = term.onData((d) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ data: d }));
    });

    const sendResize = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ resize: { cols: term.cols, rows: term.rows } }));
    };
    const resizeSub = term.onResize(sendResize);

    const refit = () => { try { fit.fit(); } catch { /* layout not ready */ } };
    window.addEventListener('resize', refit);
    const ro = new ResizeObserver(refit);
    ro.observe(containerRef.current);

    return () => {
      window.removeEventListener('resize', refit);
      ro.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      try { ws.close(); } catch { /* already closing */ }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // `cwd` set at init time; later cwd changes don't rebuild the shell (user can `cd` instead).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Just-shown tabs need a re-fit — the hidden container had width:0 so xterm sized to 0 cols.
  // Also focus the terminal so typing lands in the shell, not in the browser.
  useEffect(() => {
    if (!visible) return;
    const term = termRef.current;
    const fit = fitRef.current;
    // rAF so the display:flex flip has actually taken effect before we measure.
    const raf = requestAnimationFrame(() => {
      try { fit?.fit(); } catch { /* ignore */ }
      term?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [visible]);

  return (
    <div
      ref={containerRef}
      className="terminal-xterm"
      data-testid="terminal-xterm"
      style={{ display: visible ? 'block' : 'none' }}
    />
  );
}
