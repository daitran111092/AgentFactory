import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { PinnedMessageDTO } from '@af/shared';
import { PinIcon } from './icons.tsx';

const OPEN_LS_KEY = 'af.pinsOpen';

/** Whether the pins panel was left open for this session (survives reloads). */
export function loadPinsOpen(sessionId: string): boolean {
  try { return !!(JSON.parse(localStorage.getItem(OPEN_LS_KEY) ?? '{}') as Record<string, boolean>)[sessionId]; } catch { return false; }
}
export function savePinsOpen(sessionId: string, open: boolean): void {
  try {
    const map = JSON.parse(localStorage.getItem(OPEN_LS_KEY) ?? '{}') as Record<string, boolean>;
    if (open) map[sessionId] = true; else delete map[sessionId];
    localStorage.setItem(OPEN_LS_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

const fmtAt = (iso: string) => new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
const isLong = (text: string) => text.length > 400 || text.split('\n').length > 8;

function PinCard({ pin, canJump, onJump, onUnpin }: { pin: PinnedMessageDTO; canJump: boolean; onJump: () => void; onUnpin: () => void }) {
  const long = isLong(pin.text);
  const [open, setOpen] = useState(false);
  return (
    <li className="pin-card" data-testid="pin-card">
      <div className="pin-card-head">
        <span className="pin-role">{pin.role === 'user' ? 'Bạn' : 'Assistant'}</span>
        <small>{fmtAt(pin.pinnedAt)}</small>
        <span className="pin-card-actions">
          <button type="button" className="btn-link" disabled={!canJump} title={canJump ? 'Cuộn tới tin nhắn trong chat' : 'Tin nhắn không còn trong chat'} onClick={onJump}>Đi tới</button>
          <button type="button" className="btn-link" onClick={onUnpin}>Bỏ pin</button>
        </span>
      </div>
      <div className={`pin-text ${pin.role}${long && !open ? ' clamped' : ''}`}>
        {pin.role === 'user' ? pin.text
          : <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noopener noreferrer" /> }}>{pin.text}</ReactMarkdown>}
      </div>
      {long && <button type="button" className="btn-link pin-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Thu gọn' : 'Xem thêm'}</button>}
    </li>
  );
}

/** Right column of a chat: the session's pinned messages, newest first. */
export function PinnedPanel({ pins, visibleSeqs, onJump, onUnpin, onClose }: {
  pins: PinnedMessageDTO[];
  /** Seqs still present in the chat — a pin outside it (cleared / pruned) cannot be jumped to. */
  visibleSeqs: ReadonlySet<number>;
  onJump: (seq: number) => void;
  onUnpin: (seq: number) => void;
  onClose: () => void;
}) {
  return (
    <aside className="pins-panel" data-testid="pins-panel" aria-label="Tin đã pin">
      <header className="pins-head">
        <PinIcon /><b>Đã pin ({pins.length})</b>
        <button type="button" className="ghost-icon" aria-label="Đóng" title="Đóng" onClick={onClose}>✕</button>
      </header>
      {pins.length === 0
        ? <p className="hint pins-empty">Chưa pin tin nào. Rê chuột vào một tin nhắn rồi bấm icon pin.</p>
        : <ul className="pins-list">{pins.map((p) => (
          <PinCard key={p.seq} pin={p} canJump={visibleSeqs.has(p.seq)} onJump={() => onJump(p.seq)} onUnpin={() => onUnpin(p.seq)} />
        ))}</ul>}
    </aside>
  );
}
