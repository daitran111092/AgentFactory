import { useState } from 'react';
import type { ChatItem } from '../state/reduce.ts';
import { primaryArg } from './format.ts';

export function ToolCard({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const status = !item.result ? 'running' : item.result.ok ? 'ok' : 'fail';
  return (
    <div className={`tool ${status}`} data-testid="tool-card">
      <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tool-status" aria-label={status === 'running' ? 'Đang chạy' : status === 'ok' ? 'Xong' : 'Lỗi'}>{status === 'running' ? '•' : status === 'ok' ? '✓' : '✗'}</span>
        <b>{item.name}</b>
        <code>{primaryArg(item.name, item.input)}</code>
      </button>
      {open && (
        <div className="tool-body">
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
          {item.result && <pre className="tool-result">{item.result.summary || '(không có output)'}</pre>}
        </div>
      )}
    </div>
  );
}
