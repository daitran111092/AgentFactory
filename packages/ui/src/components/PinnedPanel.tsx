import { t } from '@af/shared';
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
        <span className="pin-role">{pin.role === 'user' ? t('pin.you') : 'Assistant'}</span>
        <small>{fmtAt(pin.pinnedAt)}</small>
        <span className="pin-card-actions">
          <button type="button" className="btn-link" disabled={!canJump} title={canJump ? t('pin.jumpTitle') : t('pin.gone')} onClick={onJump}>{t('pin.jump')}</button>
          <button type="button" className="btn-link" onClick={onUnpin}>{t('pin.unpin')}</button>
        </span>
      </div>
      <div className={`pin-text ${pin.role}${long && !open ? ' clamped' : ''}`}>
        {pin.role === 'user' ? pin.text
          : <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noopener noreferrer" /> }}>{pin.text}</ReactMarkdown>}
      </div>
      {long && <button type="button" className="btn-link pin-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('common.collapse') : t('pin.more')}</button>}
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
    <section className="pins-panel" data-testid="pins-panel" aria-label={t('pin.listAria')}>
      {pins.length === 0
        ? <p className="rc-empty">{t('pin.empty')}</p>
        : <ul className="pins-list">{pins.map((p) => (
          <PinCard key={p.seq} pin={p} canJump={visibleSeqs.has(p.seq)} onJump={() => onJump(p.seq)} onUnpin={() => onUnpin(p.seq)} />
        ))}</ul>}
    </section>
  );
}
