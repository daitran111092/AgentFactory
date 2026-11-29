import { t } from '@af/shared';
import { useState } from 'react';
export function Composer({ onSend, disabled = false }: { onSend: (text: string) => void; disabled?: boolean }) {
  const [text, setText] = useState('');
  const submit = () => { if (!disabled && text.trim()) { onSend(text); setText(''); } };
  const rows = Math.min(5, Math.max(1, text.split('\n').length));
  return (
    <div className="composer cut">
      <textarea value={text} rows={rows} onChange={(e) => setText(e.target.value)} placeholder={t('relay.promptPh')} disabled={disabled} />
      <button onClick={submit} disabled={disabled || !text.trim()}>Send</button>
    </div>
  );
}
