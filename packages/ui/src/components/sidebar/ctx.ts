import type { ReactElement } from 'react';
import type { AccountDTO, SessionDTO, SessionGroupDTO } from '@af/shared';
import type { Collapse } from '../../sidebar/useCollapse.ts';

export interface NodeCtx extends Collapse {
  /** `tag`: group name shown on the row (Archived). */
  renderSession(s: SessionDTO, tag?: string): ReactElement;
  onNewSession(projectId: string): void;
  onHide(projectId: string): void;
  /** Right-click: move the project to "Không hoạt động" (true) or undo that (false). */
  onSetInactive(projectId: string, inactive: boolean): void;
  /** Accounts in sidebar order, for the project's default-account menu. */
  accounts: AccountDTO[];
  /** Right-click: the project's default account (null = follow the global active account). */
  onSetAccount(projectId: string, accountId: string | null): void;
  /** Clear all: drop the "?" / 👋 of these sessions. */
  onDismiss(sessionIds: string[]): void;
  onNewGroup(projectId: string): void;
  onRenameGroup(group: SessionGroupDTO): void;
  onDeleteGroup(group: SessionGroupDTO): void;
  /** A row dropped on a group header (groupId) or the project header (null); ignored across projects. */
  onDropSession(sessionId: string, projectId: string, groupId: string | null): void;
}
