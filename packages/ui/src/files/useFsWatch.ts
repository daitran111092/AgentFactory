import { useEffect, useRef } from 'react';
import type { FsClientFrame, FsServerFrame } from '@af/shared';
import { fsWsUrl } from '../api.ts';

type Changed = FsServerFrame['changed'];
interface Sub { root: string; dirs: string[]; files: string[]; onChange: (c: Changed) => void }

const subs = new Set<Sub>();
let ws: WebSocket | null = null;
let backoff = 1000;
let retry: ReturnType<typeof setTimeout> | null = null;

function spec(): FsClientFrame {
  const m = new Map<string, { dirs: Set<string>; files: Set<string> }>();
  for (const s of subs) {
    const e = m.get(s.root) ?? { dirs: new Set<string>(), files: new Set<string>() };
    s.dirs.forEach((d) => e.dirs.add(d));
    s.files.forEach((f) => e.files.add(f));
    m.set(s.root, e);
  }
  return { watch: [...m].map(([root, e]) => ({ root, dirs: [...e.dirs], files: [...e.files] })) };
}

function push() {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(spec()));
}

function connect() {
  if (ws || subs.size === 0) return;
  const sock = new WebSocket(fsWsUrl());
  ws = sock;
  sock.onopen = () => { backoff = 1000; push(); };
  sock.onmessage = (e) => {
    let f: FsServerFrame;
    try { f = JSON.parse(String(e.data)) as FsServerFrame; } catch { return; }
    if (!Array.isArray(f.changed)) return;
    for (const s of [...subs]) {
      const mine = f.changed.filter((c) => c.root === s.root);
      if (mine.length) s.onChange(mine);
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    if (subs.size === 0) return;
    retry = setTimeout(() => { retry = null; connect(); }, backoff);
    backoff = Math.min(backoff * 2, 10000);
  };
}

function disconnect() {
  if (retry) { clearTimeout(retry); retry = null; }
  const s = ws;
  ws = null;
  s?.close();
}

/** One shared WebSocket; each mounted pane contributes its watch spec (re-sent in full on every change). */
export function useFsWatch(root: string | null, dirs: string[], files: string[], onChange: (c: Changed) => void): void {
  const cb = useRef(onChange);
  cb.current = onChange;
  const key = JSON.stringify([root, dirs, files]);
  useEffect(() => {
    if (!root) return;
    const sub: Sub = { root, dirs, files, onChange: (c) => cb.current(c) };
    subs.add(sub);
    connect();
    push();
    return () => {
      subs.delete(sub);
      if (subs.size === 0) disconnect();
      else push();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
