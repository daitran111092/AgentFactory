// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { AccountDTO, ProjectDTO, SessionDTO } from '@af/shared';
import { Sidebar } from '../src/components/Sidebar.tsx';
import { initialState, type UiState } from '../src/state/reduce.ts';
import { Api } from '../src/api.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, patchProject: vi.fn().mockResolvedValue({}) } };
});

const account = (id: string, sortOrder: number): AccountDTO => ({
  id, vendor: 'claude', label: `acc-${id}`, email: null, plan: null, isDefault: sortOrder === 0, loggedIn: true, loginPending: false, sortOrder,
  fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false,
});
const session: SessionDTO = {
  id: 's1', projectId: 'P', sliceId: null, cwd: '/P', claudeSessionId: null, runner: 'cli',
  state: 'idle', title: 'a session', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: 'x', updatedAt: new Date().toISOString(),
};
const state = (over: Partial<ProjectDTO> = {}): UiState => ({
  ...initialState,
  projects: { P: { id: 'P', root: '/work/P', name: 'P', aidlc: 'none', visible: true, createdAt: '', ...over } },
  sessions: { s1: session },
  accounts: { B: account('B', 1), A: account('A', 0) },
});
const header = () => document.querySelector<HTMLElement>('.project-header')!;

beforeEach(() => { localStorage.clear(); vi.mocked(Api.patchProject).mockClear(); });
afterEach(cleanup);

describe('Sidebar · project default account', () => {
  it('hover shows the root and the default account', () => {
    render(<Sidebar state={state({ accountId: 'B' })} dispatch={() => {}} />);
    expect(header()).toHaveAttribute('title', '/work/P\nAccount: acc-B');
  });

  it('no default: hover says it follows the global account', () => {
    render(<Sidebar state={state()} dispatch={() => {}} />);
    expect(header().title).toContain('Account: mặc định chung');
  });

  it('right-click: "Theo account mặc định" then "Đổi account ▸", whose hover submenu lists accounts by vendor', () => {
    const st = state({ accountId: 'A' });
    st.accounts = { ...st.accounts, X: { ...account('X', 2), vendor: 'codex' } };
    render(<Sidebar state={st} dispatch={() => {}} />);
    fireEvent.contextMenu(header());
    const menu = screen.getByTestId('project-menu');
    expect(menu.parentElement).toBe(document.body);                    // portalled: never under the chat pane
    const rows = Array.from(menu.querySelectorAll(':scope > button, :scope > .side-sub > button')).map((b) => b.textContent);
    expect(rows.slice(0, 2)).toEqual(['Theo account mặc định', 'Đổi account · acc-A▸']);
    expect(screen.queryByTestId('menu-accounts')).toBeNull();
    fireEvent.mouseEnter(screen.getByTestId('menu-accounts-trigger').parentElement!);
    const items = screen.getAllByTestId('menu-account');
    expect(items.map((b) => b.querySelector('.acct-row-name')!.textContent)).toEqual(['✓ acc-A', 'acc-B', 'acc-X']);
    expect(screen.getByTestId('menu-accounts')).toHaveTextContent(/Claude.*Codex/);
    expect(items[0]).toBeDisabled();
    expect(items[2]).toBeEnabled();                                     // Codex accounts can be a project default now
    fireEvent.click(items[2]!);
    expect(Api.patchProject).toHaveBeenCalledWith('P', { accountId: 'X' });
    fireEvent.contextMenu(header());
    fireEvent.mouseEnter(screen.getByTestId('menu-accounts-trigger').parentElement!);
    fireEvent.click(screen.getAllByTestId('menu-account')[1]!);
    expect(Api.patchProject).toHaveBeenCalledWith('P', { accountId: 'B' });
    expect(screen.queryByTestId('project-menu')).toBeNull();
  });

  it('a Codex session row carries the Codex mark; a Claude one none', () => {
    const st = state();
    st.sessions = { s1: session, s2: { ...session, id: 's2', vendor: 'codex', title: 'codex one' } };
    render(<Sidebar state={st} dispatch={() => {}} />);
    if (header().getAttribute('aria-expanded') === 'false') fireEvent.click(header());
    const rows = Array.from(document.querySelectorAll('[data-testid="session-item"]'));
    expect(rows.length).toBe(2);
    expect(rows.filter((r) => r.querySelector('[data-testid="vendor-codex"]')).length).toBe(1);
    expect(document.querySelectorAll('[data-testid="vendor-claude"]').length).toBe(0);
  });

  it('"Theo account mặc định" clears the default (and is ticked when there is none)', () => {
    render(<Sidebar state={state({ accountId: 'A' })} dispatch={() => {}} />);
    fireEvent.contextMenu(header());
    fireEvent.click(screen.getByTestId('menu-account-follow'));
    expect(Api.patchProject).toHaveBeenCalledWith('P', { accountId: null });
    cleanup();
    render(<Sidebar state={state()} dispatch={() => {}} />);
    fireEvent.contextMenu(header());
    expect(screen.getByTestId('menu-account-follow')).toHaveTextContent('✓ Theo account mặc định');
    expect(screen.getByTestId('menu-account-follow')).toBeDisabled();
  });

  it('the submenu also opens on click, and closes shortly after the pointer leaves', async () => {
    render(<Sidebar state={state()} dispatch={() => {}} />);
    fireEvent.contextMenu(header());
    fireEvent.click(screen.getByTestId('menu-accounts-trigger'));
    expect(screen.getByTestId('menu-accounts')).toBeInTheDocument();
    fireEvent.mouseLeave(screen.getByTestId('menu-accounts-trigger').parentElement!);
    expect(screen.getByTestId('menu-accounts')).toBeInTheDocument();    // grace period to reach the submenu
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByTestId('menu-accounts')).toBeNull();
  });
});
