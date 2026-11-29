import type { AppEvent } from '@af/shared';
import { store } from './state/store.ts';

export function notifyOnEvent(e: AppEvent): void {
  if (e.t !== 'interaction.raised' || !document.hidden) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  // Session-less interactions can't be opened from the ❓ cue, so they don't ping either.
  const s = e.interaction.sessionId ? store.get().sessions[e.interaction.sessionId] : undefined;
  if (!s) return;
  const p = e.interaction.payload;
  const body = p.kind === 'permission' ? `Xin quyền dùng ${p.toolName}` : p.kind === 'question' ? p.questions[0]?.question ?? 'Có câu hỏi mới' : p.kind === 'spawn' ? `Tạo session mới: ${p.title}` : p.kind === 'spawn_batch' ? `Chia thành ${p.rows.length} session` : p.text;
  const n = new Notification(`Claude cần bạn · ${s.title}`, { body, tag: e.interaction.id });
  n.onclick = () => { window.focus(); n.close(); };
}

export const pendingTitle = (count: number) => (count > 0 ? `(${count}) Agent Factory` : 'Agent Factory');
