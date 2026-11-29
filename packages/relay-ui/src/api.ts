import type { RelayCmd, RelayToPhone } from '@af/shared';

const MAX_BACKOFF_MS = 30_000;
export const reconnectDelayMs = (attempt: number) => Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);

/** Phone <-> relay socket with auto-reconnect (exponential backoff, capped). */
export function connectRelay(token: string, onMsg: (m: RelayToPhone) => void, onStatus?: (connected: boolean) => void) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/ws?access_token=${encodeURIComponent(token)}`;
  let ws: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const lost = (mine: WebSocket) => {
    if (ws !== mine) return; // stale socket
    ws = null;
    onStatus?.(false);
    if (closed || timer) return;
    timer = setTimeout(() => { timer = null; open(); }, reconnectDelayMs(attempt++));
  };
  function open() {
    if (closed) return;
    let sock: WebSocket;
    try { sock = new WebSocket(url); } catch { onStatus?.(false); timer = setTimeout(() => { timer = null; open(); }, reconnectDelayMs(attempt++)); return; }
    ws = sock;
    sock.onopen = () => { if (ws !== sock) return; attempt = 0; onStatus?.(true); };
    sock.onmessage = (e) => { try { onMsg(JSON.parse(e.data)); } catch { /* ignore */ } };
    sock.onclose = () => lost(sock);
    sock.onerror = () => lost(sock);
  }
  open();
  return {
    send: (cmd: RelayCmd) => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(cmd)); },
    close: () => { closed = true; if (timer) { clearTimeout(timer); timer = null; } const s = ws; ws = null; s?.close(); },
  };
}
