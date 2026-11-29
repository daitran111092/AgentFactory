import { t, type Interaction, type InteractionAnswer } from '@af/shared';
/** `disabled`: the list still comes from the phone cache, so the card may already be answered on the Mac. */
export function InteractionCard({ interaction, onAnswer, disabled = false }: { interaction: Interaction; onAnswer: (a: InteractionAnswer) => void; disabled?: boolean }) {
  const p = interaction.payload;
  const answer = (a: InteractionAnswer) => { if (!disabled) onAnswer(a); };
  const syncing = disabled ? <span className="k syncing">{t('relay.syncing')}</span> : null;
  if (p.kind === 'permission') return (
    <div className="card perm cut">
      <span className="k">{t('relay.permRequest')}</span>{syncing}
      <div className="q-text">Allow <strong>{p.toolName}</strong>?</div>
      <div className="row">
        <button className="yes cut" disabled={disabled} onClick={() => answer({ kind: 'permission', decision: 'allow' })}>Yes</button>
        <button className="no cut" disabled={disabled} onClick={() => answer({ kind: 'permission', decision: 'deny' })}>No</button>
      </div>
    </div>
  );
  if (p.kind === 'question') {
    const q = p.questions[0];
    if (!q) return null;
    // Keyed by question text, like the desktop card: AskUserQuestion looks answers up by question.
    const key = q.question;
    return (
      <div className="card q cut">
        <span className="k">{q.header || t('relay.question')}</span>{syncing}
        <div className="q-text">{q.question}</div>
        <div className="opts">
          {q.options.map((o) => (
            <button key={o.label} className="cut" disabled={disabled} onClick={() => answer({ kind: 'question', answers: { [key]: o.label } })}>
              <span>{o.label}</span>{o.description && <small>{o.description}</small>}
            </button>
          ))}
        </div>
      </div>
    );
  }
  // Spawn approval needs the full UI (edit prompt/mode): the phone only says so.
  if (p.kind === 'spawn') return <div className="card spawn cut">{t('relay.approveSpawn', { title: p.title })}</div>;
  if (p.kind === 'spawn_batch') return <div className="card spawn cut">{t('relay.approveSplit', { n: p.rows.length })}</div>;
  return (
    <div className="card gate cut">
      <span className="k">Gate</span>{syncing}
      <div className="q-text">{p.text}</div>
      <div className="opts">{p.options.map((o) => <button key={o} className="cut" disabled={disabled} onClick={() => answer({ kind: 'gate', choice: o })}>{o}</button>)}</div>
    </div>
  );
}
