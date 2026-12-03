import { t } from '@af/shared';
import { createContext, useContext, useState } from 'react';
import type { ChatItem } from '../state/reduce.ts';
import { toolFilePath } from '../files/openRequest.ts';
import { primaryArg } from './format.ts';
import { OpenFileIcon } from './icons.tsx';

/** Opens a path a tool card points at in the files panel; absent (History) = no open button. */
export const OpenFileContext = createContext<((path: string) => void) | null>(null);

export function ToolCard({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const openFile = useContext(OpenFileContext);
  const file = openFile ? toolFilePath(item.input) : null;
  const status = !item.result ? 'running' : item.result.ok ? 'ok' : 'fail';
  const fileLabel = file ? t('tool.openFile', { name: file.slice(file.lastIndexOf('/') + 1) }) : '';
  return (
    <div className={`tool ${status}`} data-testid="tool-card">
      <div className="tool-headrow">
        <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="tool-status" aria-label={status === 'running' ? t('tool.running') : status === 'ok' ? t('tool.ok') : t('tool.error')}>{status === 'running' ? '•' : status === 'ok' ? '✓' : '✗'}</span>
          <b>{item.name}</b>
          <code>{primaryArg(item.name, item.input)}</code>
        </button>
        {file && openFile && (
          <button type="button" className="ghost-icon tool-open" data-testid="tool-open-file" aria-label={fileLabel} data-tip={fileLabel}
            onClick={() => openFile(file)}><OpenFileIcon /></button>
        )}
      </div>
      {open && (
        <div className="tool-body">
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
          {item.result && <pre className="tool-result">{item.result.summary || t('tool.noOutput')}</pre>}
        </div>
      )}
    </div>
  );
}
