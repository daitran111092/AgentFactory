import { t, type AppEvent } from '@af/shared';
import { store } from './state/store.ts';

export function notifyOnEvent(e: AppEvent): void {
  if (e.t !== 'interaction.raised' || !document.hidden) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  // Session-less interactions can't be opened from the ❓ cue, so they don't ping either.
  const s = e.interaction.sessionId ? store.get().sessions[e.interaction.sessionId] : undefined;
  if (!s) return;
  const p = e.interaction.payload;
  const body = p.kind === 'permission' ? t('notify.permission', { tool: p.toolName }) : p.kind === 'question' ? p.questions[0]?.question ?? t('notify.question') : p.kind === 'spawn' ? t('notify.spawn', { title: p.title }) : p.kind === 'spawn_batch' ? t('notify.spawnBatch', { n: p.rows.length }) : p.text;
  const n = new Notification(t('notify.title', { title: s.title }), { body, tag: e.interaction.id });
  n.onclick = () => { window.focus(); n.close(); };
}

export const pendingTitle = (count: number) => (count > 0 ? `(${count}) Agent Factory` : 'Agent Factory');
