import { ChatView } from './ChatView.tsx';
import { WorkflowView } from './WorkflowView.tsx';

/** The stage fills the area; the same session's compact chat floats over its left third (spec #6). */
export function WorkflowScreen({ sessionId, onBack, onOpenChat }: { sessionId: string; onBack(): void; onOpenChat(id: string): void }) {
  return (
    <div className="wf-split" data-testid="wf-split">
      <WorkflowView sessionId={sessionId} onBack={onBack} onOpenChat={onOpenChat} chat={<ChatView sessionId={sessionId} compact />} />
    </div>
  );
}
