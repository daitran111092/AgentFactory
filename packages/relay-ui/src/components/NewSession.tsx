import { t } from '@af/shared';
import { useState } from 'react';

/** First message of a new session in one project; the Mac creates it with its default settings. */
export function NewSession({ projectName, onSend, onCancel, pending = false, error, offline = false }: {
  projectName: string; onSend: (text: string) => void; onCancel: () => void; pending?: boolean; error?: string;
  /** Phone not linked to the relay: a send would be dropped, so it is refused. */ offline?: boolean;
}) {
  const [text, setText] = useState('');
  return (
    <div className="new-session">
      <div className="ns-head"><h1>{t('session.new')}</h1><span className="p-name">{projectName}</span></div>
      <textarea className="cut" value={text} rows={6} onChange={(e) => setText(e.target.value)} placeholder={t('relay.promptPh')} autoFocus />
      {(offline || error) && <div className="ns-err" role="alert">{offline ? t('relay.offlineWait') : error}</div>}
      <div className="ns-actions">
        <button className="ns-cancel" onClick={onCancel}>{t('project.cancel')}</button>
        <button className="ns-send" disabled={offline || pending || !text.trim()} onClick={() => onSend(text)}>{t('composer.send')}</button>
      </div>
    </div>
  );
}
