import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { PinnedMessageDTO } from '@af/shared';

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

/** The right column's Pinned tab: the open session's pinned messages, newest first. */
export function PinnedPanel({ pins, visibleSeqs, onJump, onUnpin }: {
  pins: PinnedMessageDTO[];
  /** Seqs still present in the chat — a pin outside it (cleared / pruned) cannot be jumped to. */
  visibleSeqs: ReadonlySet<number>;
  onJump: (seq: number) => void;
  onUnpin: (seq: number) => void;
}) {
  return (
    <section className="pins-panel" data-testid="pins-panel" aria-label="Tin đã pin">
      {pins.length === 0
        ? <p className="rc-empty">Chưa pin tin nào. Rê chuột vào một tin nhắn rồi bấm icon pin.</p>
        : <ul className="pins-list">{pins.map((p) => (
          <PinCard key={p.seq} pin={p} canJump={visibleSeqs.has(p.seq)} onJump={() => onJump(p.seq)} onUnpin={() => onUnpin(p.seq)} />
        ))}</ul>}
    </section>
  );
}
