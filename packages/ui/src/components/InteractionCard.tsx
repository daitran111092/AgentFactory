import { t } from '@af/shared';
import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Interaction, InteractionAnswer, PermissionMode } from '@af/shared';
import { Api, ApiError } from '../api.ts';
import { store, useStore } from '../state/store.ts';
import { pushNotice } from '../state/reduce.ts';
import { applySettings, isSettingsBusy, useSettingsBusy } from '../state/settings.ts';
import { primaryArg } from './format.ts';
import { SpawnBatchCard } from './SpawnBatchCard.tsx';
import { SpawnModeSelect, SpawnPromptField } from './SpawnFields.tsx';

/** Sent to Claude when "Chưa, tiếp tục lập kế hoạch" is pressed without a note (the model reads English). */
const KEEP_PLANNING = 'Not approved yet: keep planning and present a revised plan.';
const planText = (input: Record<string, unknown>): string =>
  typeof input.plan === 'string' && input.plan.trim() ? input.plan : t('interaction.noPlan');

interface Props {
  interaction: Interaction;
  onOpenSession(id: string): void;
  /** Map panel: a single single-choice question is answered by the option click itself (1.6-M3: ≤ 2 clicks). */
  quick?: boolean;
  /** Rendered inside that session's own chat: the "Mở session →" link would point back at itself. */
  inChat?: boolean;
}

export function InteractionCard({ interaction: i, onOpenSession, quick = false, inChat = false }: Props) {
  const session = useStore((s) => (i.sessionId ? s.sessions[i.sessionId] : undefined));
  // Also covers the mode-switch PATCH that approvePlan() fires after the answer resolves: without
  // this, the card's own local `busy` clears (the answer is done) while the PATCH is still in
  // flight, letting the three buttons re-enable mid-switch (carried from Task 4 review).
  const settingsBusy = useSettingsBusy(i.sessionId ?? '');
  const projects = useStore((s) => s.projects);
  const slice = useStore((s) => (i.sliceId ? s.slices.byId[i.sliceId] : undefined));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [spawnPrompt, setSpawnPrompt] = useState<string | null>(null); // null = unedited
  const [spawnMode, setSpawnMode] = useState<string | null>(null);
  // Quick cards (chat + map panel) start expanded so they are actionable immediately.
  const [collapsed, setCollapsed] = useState(!quick);

  async function send(answer: InteractionAnswer): Promise<boolean> {
    setBusy(true); setError(null);
    try {
      const result = await Api.answer(i.id, answer);
      // The daemon resolves the interaction (removing this card from the inbox) before we
      // learn whether routing failed, so a routing failure can't be shown as local card
      // state — it needs a place that outlives the card. See Notices/pushNotice.
      if (result.routeError) store.set((s) => pushNotice(s, t('interaction.routeError', { reason: String(result.routeError) })));
      return true;
    }
    catch (e) { if (!(e instanceof ApiError && e.status === 409)) setError((e as Error).message); return false; }
    finally { setBusy(false); }
  }

  /** Spec §3.5: answer first, then switch the mode; a failed switch is a notice and never undoes the
   *  answer. A settings change already in flight for this session (e.g. from the header selects)
   *  would make applySettings a silent no-op, so check first and tell the user instead of dropping
   *  the switch quietly (final review Minor 2). */
  async function approvePlan(mode: PermissionMode) {
    if (!(await send({ kind: 'permission', decision: 'allow' })) || !i.sessionId) return;
    if (isSettingsBusy(i.sessionId)) {
      store.set((s) => pushNotice(s, t('interaction.modeBusy')));
      return;
    }
    await applySettings(i.sessionId, { permissionMode: mode });
  }

  const who = i.agentRef && i.agentRef !== 'main' ? 'Subagent' : 'Claude';
  const p = i.payload;
  const oneShot = quick && p.kind === 'question' && p.questions.length === 1 && !p.questions[0].multiSelect;

  // Permission cards get their primaryArg folded into the headline so two Bash requests (e.g. one
  // "pnpm test", one "rm -rf") stay distinguishable without expanding — otherwise the collapsed
  // list reads as identical rows and forces a click just to identify which is which.
  const permArg = p.kind === 'permission' && p.toolName !== 'ExitPlanMode' ? primaryArg(p.toolName, p.input) : '';
  const headline =
    p.kind === 'gate' ? p.text
    : p.kind === 'permission' && p.toolName === 'ExitPlanMode' ? t('interaction.planTitle')
    : p.kind === 'permission' ? `${t('notify.permission', { tool: p.toolName })}${permArg ? `: ${permArg}` : ''}`
    : p.kind === 'spawn' ? t('notify.spawn', { title: p.title })
    : p.kind === 'spawn_batch' ? t('notify.spawnBatch', { n: p.rows.length })
    : p.questions.map((q) => q.question).join(' · ');

  return (
    <article className={`card ${i.kind} ${collapsed ? 'is-collapsed' : ''}`} data-testid="inbox-card">
      <button
        type="button"
        className="card-header"
        data-testid="card-toggle"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((c) => !c)}
      >
        {p.kind === 'gate' ? (
          // A gate has no session: say which project + slice it is for, or "approve" is ambiguous
          // across projects and gets routed to the wrong agents (I6).
          <div className="card-meta">
            <b>{projects[i.projectId]?.name ?? i.projectId}</b>
            <small>
              <span className="chip" data-testid="gate-slice">{slice?.localId ?? i.sliceId?.slice(i.sliceId.indexOf(':') + 1) ?? '—'}</span>
              {' · AI-DLC gate · '}{new Date(i.createdAt).toLocaleTimeString('vi-VN')}
            </small>
          </div>
        ) : (
          <div className="card-meta">
            <b>{session?.title ?? 'Session'}</b>
            <small>{session ? projects[session.projectId]?.name : ''} · {who} · {new Date(i.createdAt).toLocaleTimeString('vi-VN')}</small>
          </div>
        )}
        {collapsed && <p className="card-q card-q-head">{headline}</p>}
        <svg className="card-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points={collapsed ? '9 6 15 12 9 18' : '6 9 12 15 18 9'} />
        </svg>
      </button>

      {!collapsed && p.kind === 'permission' && p.toolName === 'ExitPlanMode' && (
        <>
          <p className="card-q">{t('interaction.planTitle')}</p>
          <div className="plan-body" data-testid="plan-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (props) => <a {...props} target="_blank" rel="noopener noreferrer" /> }}>{planText(p.input)}</ReactMarkdown>
          </div>
          <textarea data-testid="plan-note" aria-label={t('interaction.planNoteAria')} placeholder={t('interaction.planNotePh')} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="card-actions">
            <button type="button" className="btn primary" data-testid="plan-approve-edits" disabled={busy || settingsBusy} onClick={() => void approvePlan('acceptEdits')}>{t('interaction.approveEdits')}</button>
            <button type="button" className="btn" data-testid="plan-approve-manual" disabled={busy || settingsBusy} onClick={() => void approvePlan('default')}>{t('interaction.approveManual')}</button>
            <button type="button" className="btn" data-testid="plan-keep-planning" disabled={busy || settingsBusy} onClick={() => void send({ kind: 'permission', decision: 'deny', message: note.trim() || KEEP_PLANNING })}>{t('interaction.keepPlanning')}</button>
          </div>
        </>
      )}

      {!collapsed && p.kind === 'permission' && p.toolName !== 'ExitPlanMode' && (
        <>
          <p className="card-q">{t('interaction.permAsk')} <b>{p.toolName}</b></p>
          <code className="card-arg">{primaryArg(p.toolName, p.input) || p.toolName}</code>
          <button type="button" className="link" onClick={() => setDetails(!details)}>{details ? t('interaction.hideDetails') : t('interaction.showDetails')}</button>
          {details && <pre className="card-json">{JSON.stringify(p.input, null, 2)}</pre>}
          <input data-testid="deny-reason" aria-label={t('interaction.denyReasonAria')} placeholder={t('interaction.denyReasonPh')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="card-actions">
            <button type="button" className="btn primary" data-testid="allow" disabled={busy} onClick={() => send({ kind: 'permission', decision: 'allow' })}>{t('interaction.allow')}</button>
            <button type="button" className="btn" data-testid="allow-always" disabled={busy} onClick={() => send({ kind: 'permission', decision: 'allow_always' })}>{t('interaction.allowAlways')}</button>
            <button type="button" className="btn" data-testid="deny" disabled={busy} onClick={() => send({ kind: 'permission', decision: 'deny', message: reason || undefined })}>{t('interaction.deny')}</button>
          </div>
        </>
      )}

      {!collapsed && p.kind === 'question' && (
        <>
          {p.questions.map((q) => {
            const sel = picked[q.question] ?? [];
            const toggle = (label: string) => setPicked((cur) => ({ ...cur, [q.question]: q.multiSelect ? (sel.includes(label) ? sel.filter((l) => l !== label) : [...sel, label]) : [label] }));
            return (
              <div key={q.question} className="card-question">
                {q.header && <span className="chip">{q.header}</span>}
                <p className="card-q">{q.question}</p>
                <div className="opts" role={q.multiSelect ? 'group' : 'radiogroup'}>
                  {q.options.map((o) => (
                    <button type="button" key={o.label} data-testid="option" role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={sel.includes(o.label)}
                      className={`opt ${sel.includes(o.label) ? 'on' : ''}`}
                      disabled={busy}
                      onClick={() => (oneShot && !(other[q.question] ?? '').trim() ? void send({ kind: 'question', answers: { [q.question]: o.label } }) : toggle(o.label))}>
                      <b>{o.label}</b>{o.description && <small>{o.description}</small>}
                    </button>
                  ))}
                </div>
                <input data-testid="other-answer" aria-label={t('interaction.otherAria')} placeholder={t('interaction.otherPh')} value={other[q.question] ?? ''}
                  onChange={(e) => setOther((cur) => ({ ...cur, [q.question]: e.target.value }))} />
              </div>
            );
          })}
          <div className="card-actions">
            <button type="button" className="btn primary" data-testid="submit-answer"
              disabled={busy || !p.questions.every((q) => (picked[q.question]?.length ?? 0) > 0 || (other[q.question] ?? '').trim())}
              onClick={() => send({ kind: 'question', answers: Object.fromEntries(p.questions.map((q) => [q.question, (other[q.question] ?? '').trim() || (picked[q.question] ?? []).join(', ')])) })}>
              {t('interaction.submit')}
            </button>
          </div>
        </>
      )}

      {!collapsed && p.kind === 'gate' && (
        <>
          <p className="card-q">{p.text}</p>
          {/* A browser page can't open a local file; show the path so it can be copied. */}
          <code className="card-arg" data-testid="gate-source" title={t('interaction.sourceTitle')}>{p.source}</code>
          <textarea data-testid="gate-note" aria-label={t('interaction.noteOpt')} placeholder={t('interaction.noteOpt')} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="card-actions">{p.options.map((o) => <button type="button" key={o} className="btn" disabled={busy} onClick={() => send({ kind: 'gate', choice: o, note: note.trim() || undefined })}>{o}</button>)}</div>
        </>
      )}

      {!collapsed && p.kind === 'spawn' && (
        <>
          <p className="card-q" data-testid="spawn-project">{p.projectName}</p>
          <p data-testid="spawn-title"><b>{p.title}</b></p>
          <SpawnPromptField testId="spawn-prompt" value={spawnPrompt ?? p.prompt} onChange={setSpawnPrompt} />
          <SpawnModeSelect testId="spawn-mode" original={p.permissionMode} value={spawnMode ?? p.permissionMode} onChange={setSpawnMode} />
          <div className="card-actions">
            <button type="button" className="btn primary" data-testid="spawn-create" disabled={busy || (spawnPrompt ?? p.prompt).trim() === ''}
              onClick={() => send({
                kind: 'spawn', decision: 'create',
                ...(spawnPrompt !== null && spawnPrompt !== p.prompt ? { prompt: spawnPrompt } : {}),
                ...(spawnMode !== null && spawnMode !== p.permissionMode ? { permissionMode: spawnMode } : {}),
              })}>{t('spawn.createRun')}</button>
            <button type="button" className="btn" data-testid="spawn-deny" disabled={busy} onClick={() => send({ kind: 'spawn', decision: 'deny' })}>{t('interaction.deny')}</button>
          </div>
        </>
      )}

      {!collapsed && p.kind === 'spawn_batch' && <SpawnBatchCard rows={p.rows} busy={busy} onSend={(a) => void send(a)} />}

      {error && <p className="error">{error}</p>}
      {!collapsed && !inChat && i.sessionId && <button type="button" className="link" data-testid="open-session" onClick={() => onOpenSession(i.sessionId!)}>{t('interaction.openSession')}</button>}
    </article>
  );
}
