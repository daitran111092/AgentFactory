// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { ProjectDTO, SessionDTO, SessionGroupDTO } from '@af/shared';
import { Sidebar } from '../src/components/Sidebar.tsx';
import { SESSION_DRAG } from '../src/components/SessionRow.tsx';
import { applySnapshot, initialState, reduce, type UiState } from '../src/state/reduce.ts';
import { Api } from '../src/api.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return {
    ...actual,
    Api: {
      ...actual.Api,
      patchSession: vi.fn().mockResolvedValue({}),
      createGroup: vi.fn().mockResolvedValue({ id: 'NEW', projectId: 'P', name: 'New', createdAt: 'x' }),
      renameGroup: vi.fn().mockResolvedValue({}),
      deleteGroup: vi.fn().mockResolvedValue(undefined),
    },
  };
});

const project = (over: Partial<ProjectDTO> = {}): ProjectDTO => ({ id: 'P', root: '/p', name: 'Proj', aidlc: 'none', visible: true, createdAt: '', ...over });
const session = (over: Partial<SessionDTO> = {}): SessionDTO => ({
  id: 's1', projectId: 'P', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli',
  state: 'idle', title: 'a session', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: 'x', updatedAt: 'x', ...over,
});
const G: SessionGroupDTO = { id: 'G', projectId: 'P', name: 'Margin', createdAt: 'x' };

function state(): UiState {
  return {
    ...initialState,
    projects: { P: project() },
    groups: { P: [G] },
    sessions: {
      a: session({ id: 'a', title: 'in group', groupId: 'G' }),
      b: session({ id: 'b', title: 'loose' }),
      c: session({ id: 'c', title: 'filed away', groupId: 'G', archivedAt: '2026-11-27T00:00:00Z' }),
    },
  };
}

beforeEach(() => { localStorage.clear(); vi.mocked(Api.patchSession).mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function openProject() {
  const h = screen.getByRole('button', { name: /Proj/ });
  if (h.getAttribute('aria-expanded') === 'false') fireEvent.click(h);
}

describe('Sidebar · groups', () => {
  it('shows groups with their sessions, loose sessions, and Archived with the group tag', () => {
    render(<Sidebar state={state()} dispatch={() => {}} />);
    openProject();
    const group = screen.getByTestId('sidebar-group');
    fireEvent.click(within(group).getByRole('button', { name: /Margin/ }));
    expect(within(group).getByText('in group')).toBeInTheDocument();
    expect(screen.getByText('loose')).toBeInTheDocument();
    expect(screen.queryByText('filed away')).toBeNull();
    fireEvent.click(screen.getByTestId('archived-toggle'));
    const row = screen.getByText('filed away').closest('[data-testid="session-item"]') as HTMLElement;
    expect(within(row).getByTestId('session-group-tag')).toHaveTextContent('Margin');
  });

  it('session menu moves to a group, archives and unarchives', () => {
    render(<Sidebar state={state()} dispatch={() => {}} />);
    openProject();
    fireEvent.contextMenu(screen.getByText('loose'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Margin' }));
    expect(Api.patchSession).toHaveBeenLastCalledWith('b', { groupId: 'G' });
    fireEvent.contextMenu(screen.getByText('loose'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(Api.patchSession).toHaveBeenLastCalledWith('b', { archived: true });
    expect(screen.queryByTestId('session-menu')).toBeNull();

    fireEvent.click(screen.getByTestId('archived-toggle'));
    fireEvent.contextMenu(screen.getByText('filed away'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unarchive' }));
    expect(Api.patchSession).toHaveBeenLastCalledWith('c', { archived: false });
  });

  it('"+ Group mới…" creates the group then moves the session into it', async () => {
    vi.stubGlobal('prompt', vi.fn(() => 'New'));
    render(<Sidebar state={state()} dispatch={() => {}} />);
    openProject();
    fireEvent.contextMenu(screen.getByText('loose'));
    fireEvent.click(screen.getByRole('menuitem', { name: '+ New group…' }));
    expect(Api.createGroup).toHaveBeenCalledWith('P', 'New');
    await waitFor(() => expect(Api.patchSession).toHaveBeenLastCalledWith('b', { groupId: 'NEW' }));
  });

  it('group header menu renames and deletes', () => {
    vi.stubGlobal('prompt', vi.fn(() => 'Bugs'));
    vi.stubGlobal('confirm', vi.fn(() => true));
    render(<Sidebar state={state()} dispatch={() => {}} />);
    openProject();
    const head = within(screen.getByTestId('sidebar-group')).getByRole('button', { name: /Margin/ });
    fireEvent.contextMenu(head);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    expect(Api.renameGroup).toHaveBeenCalledWith('G', 'Bugs');
    fireEvent.contextMenu(head);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete group' }));
    expect(Api.deleteGroup).toHaveBeenCalledWith('G');
  });

  it('dropping a row on a group header files it there; on the project header takes it out', () => {
    render(<Sidebar state={state()} dispatch={() => {}} />);
    openProject();
    const dt = (id: string) => ({ dataTransfer: { types: [SESSION_DRAG], getData: () => id, dropEffect: '' } });
    const head = within(screen.getByTestId('sidebar-group')).getByRole('button', { name: /Margin/ });
    fireEvent.dragOver(head, dt('b'));
    fireEvent.drop(head, dt('b'));
    expect(Api.patchSession).toHaveBeenLastCalledWith('b', { groupId: 'G' });
    fireEvent.drop(screen.getByRole('button', { name: /Proj/ }), dt('a'));
    expect(Api.patchSession).toHaveBeenLastCalledWith('a', { groupId: null });
    fireEvent.drop(head, dt('c')); // archived row dropped back on its group: unarchive
    expect(Api.patchSession).toHaveBeenLastCalledWith('c', { groupId: 'G', archived: false });
  });
});

describe('reduce · groups', () => {
  it('snapshot and groups.updated keep groups per project', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], groups: [G], lastSeq: 0 });
    expect(s.groups).toEqual({ P: [G] });
    s = reduce(s, { t: 'groups.updated', projectId: 'P', groups: [], seq: 1, at: 'x' });
    expect(s.groups).toEqual({});
  });
});
