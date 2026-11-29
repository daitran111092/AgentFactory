// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { ProjectDTO, SessionDTO } from '@af/shared';
import { Sidebar } from '../src/components/Sidebar.tsx';
import { initialState, type UiState } from '../src/state/reduce.ts';
import { Api } from '../src/api.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, patchProject: vi.fn().mockResolvedValue({}) } };
});

const project = (id: string, over: Partial<ProjectDTO> = {}): ProjectDTO => ({ id, root: `/${id}`, name: id, aidlc: 'none', visible: true, createdAt: '', ...over });
const session = (over: Partial<SessionDTO> = {}): SessionDTO => ({
  id: 's1', projectId: 'P', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli',
  state: 'idle', title: 'a session', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: 'x', updatedAt: new Date().toISOString(), ...over,
});
const state = (sessions: SessionDTO[], projects: ProjectDTO[] = [project('Today'), project('Old')]): UiState => ({
  ...initialState,
  projects: Object.fromEntries(projects.map((p) => [p.id, p])),
  sessions: Object.fromEntries(sessions.map((s) => [s.id, s])),
});
const header = (name: string) => screen.getAllByRole('button').find((b) => b.classList.contains('project-header') && b.textContent?.includes(name))!;

beforeEach(() => { localStorage.clear(); vi.mocked(Api.patchProject).mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Sidebar · Hoạt động / Không hoạt động', () => {
  it('splits projects under the two headers', () => {
    render(<Sidebar state={state([session({ id: 't', projectId: 'Today' }), session({ id: 'o', projectId: 'Old', updatedAt: '2020-01-01T00:00:00Z' })])} dispatch={() => {}} />);
    const text = document.querySelector('.side-tree')!.textContent!;
    expect(text.indexOf('Hoạt động')).toBeLessThan(text.indexOf('Today'));
    expect(text.indexOf('Today')).toBeLessThan(text.indexOf('Không hoạt động'));
    expect(text.indexOf('Không hoạt động')).toBeLessThan(text.indexOf('Old'));
  });

  it('right-click moves an idle project to Không hoạt động', () => {
    render(<Sidebar state={state([session({ id: 't', projectId: 'Today' })])} dispatch={() => {}} />);
    fireEvent.contextMenu(header('Today'));
    fireEvent.click(screen.getByTestId('menu-inactive'));
    expect(Api.patchProject).toHaveBeenCalledWith('Today', { inactive: true });
  });

  it('the move is disabled while a session runs', () => {
    render(<Sidebar state={state([session({ id: 't', projectId: 'Today', state: 'running' })])} dispatch={() => {}} />);
    fireEvent.contextMenu(header('Today'));
    expect(screen.getByTestId('menu-inactive')).toBeDisabled();
  });

  it('a moved project offers the way back; Ẩn project confirms then hides', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', () => true);
    render(<Sidebar state={state([session({ id: 'o', projectId: 'Old', updatedAt: '2020-01-01T00:00:00Z' })], [project('Old', { inactiveAt: new Date().toISOString() })])} dispatch={dispatch} />);
    fireEvent.contextMenu(header('Old'));
    fireEvent.click(screen.getByTestId('menu-active'));
    expect(Api.patchProject).toHaveBeenCalledWith('Old', { inactive: false });
    fireEvent.contextMenu(header('Old'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn project' }));
    expect(dispatch).toHaveBeenCalledWith({ type: 'hideProject', id: 'Old' });
  });
});
