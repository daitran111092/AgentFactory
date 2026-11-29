import type { ReactElement } from 'react';
import type { SessionDTO } from '@af/shared';
import type { Collapse } from '../../sidebar/useCollapse.ts';

export interface NodeCtx extends Collapse {
  renderSession(s: SessionDTO): ReactElement;
  onNewSession(projectId: string): void;
  onHide(projectId: string): void;
}
