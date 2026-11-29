import type { Interaction, InteractionAnswer } from '@af/shared';
export function InteractionCard({ interaction, onAnswer }: { interaction: Interaction; onAnswer: (a: InteractionAnswer) => void }) {
  const p = interaction.payload;
  if (p.kind === 'permission') return (
    <div className="card perm cut">
      <span className="k">Xin quyền</span>
      <div className="q-text">Allow <strong>{p.toolName}</strong>?</div>
      <div className="row">
        <button className="yes cut" onClick={() => onAnswer({ kind: 'permission', decision: 'allow' })}>Yes</button>
        <button className="no cut" onClick={() => onAnswer({ kind: 'permission', decision: 'deny' })}>No</button>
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
        <span className="k">{q.header || 'Câu hỏi'}</span>
        <div className="q-text">{q.question}</div>
        <div className="opts">
          {q.options.map((o) => (
            <button key={o.label} className="cut" onClick={() => onAnswer({ kind: 'question', answers: { [key]: o.label } })}>
              <span>{o.label}</span>{o.description && <small>{o.description}</small>}
            </button>
          ))}
        </div>
      </div>
    );
  }
  // Spawn approval needs the full UI (edit prompt/mode): the phone only says so.
  if (p.kind === 'spawn') return <div className="card spawn cut">Duyệt trên máy tính: tạo session {p.title}</div>;
  if (p.kind === 'spawn_batch') return <div className="card spawn cut">Duyệt trên máy tính: chia {p.rows.length} session</div>;
  return (
    <div className="card gate cut">
      <span className="k">Gate</span>
      <div className="q-text">{p.text}</div>
      <div className="opts">{p.options.map((o) => <button key={o} className="cut" onClick={() => onAnswer({ kind: 'gate', choice: o })}>{o}</button>)}</div>
    </div>
  );
}
