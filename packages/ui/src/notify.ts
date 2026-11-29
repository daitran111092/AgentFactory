import type { AppEvent } from '@af/shared';
import { store } from './state/store.ts';

export function notifyOnEvent(e: AppEvent): void {
  if (e.t !== 'interaction.raised' || !document.hidden) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const s = e.interaction.sessionId ? store.get().sessions[e.interaction.sessionId] : undefined;
  const p = e.interaction.payload;
  const body = p.kind === 'permission' ? `Xin quyền dùng ${p.toolName}` : p.questions[0]?.question ?? 'Có câu hỏi mới';
  const n = new Notification(`Claude cần bạn · ${s?.title ?? 'Agent Factory'}`, { body, tag: e.interaction.id });
  n.onclick = () => { window.focus(); n.close(); };
}

export const pendingTitle = (count: number) => (count > 0 ? `(${count}) Agent Factory` : 'Agent Factory');
