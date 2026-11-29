// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { AccountDTO } from '@af/shared';
import { AccountsDialog } from '../src/components/AccountsDialog.tsx';
import { Api, ApiError } from '../src/api.ts';

vi.mock('../src/api.ts', async (orig) => {
  const actual = await orig<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api,
    createAccount: vi.fn().mockResolvedValue({ id: 'n' }), loginAccount: vi.fn().mockResolvedValue(undefined),
    logoutAccount: vi.fn().mockResolvedValue({}), patchAccount: vi.fn().mockResolvedValue({}), deleteAccount: vi.fn().mockResolvedValue(undefined) } };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const acc = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({ id, vendor: 'claude', label: `${id}@x`, email: `${id}@x`, plan: 'pro', isDefault: id === 'default',
  loggedIn: true, loginPending: false, sortOrder: 0, fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false, ...over });
const accounts = {
  default: acc('default', { sortOrder: 0 }),
  b: acc('b', { sortOrder: 1 }),
  c: acc('c', { sortOrder: 2, loggedIn: false, label: 'Account mới', email: null }),
  d: acc('d', { sortOrder: 3, loggedIn: false, loginPending: true, label: 'Account mới', email: null }),
};
const row = (name: string) => screen.getByText(name).closest('li')! as HTMLElement;

describe('<AccountsDialog>', () => {
  it('lists accounts in order with their status', () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[0]).getByText('Logged in')).toBeInTheDocument();
    expect(within(items[0]).getByText('In use')).toBeInTheDocument();
    expect(within(items[2]).getByText('Not logged in')).toBeInTheDocument();
    expect(within(items[3]).getByText('Waiting for login…')).toBeInTheDocument();
  });

  it('expired account shows Hết hạn and a Đăng nhập lại button; logged-in one has a secondary one; pending hides both', () => {
    const accs = { default: acc('default', { sortOrder: 0 }), e: acc('e', { sortOrder: 1, authExpired: true }), p: acc('p', { sortOrder: 2, authExpired: true, loginPending: true }) };
    render(<AccountsDialog open onClose={() => {}} accounts={accs} activeAccountId="default" />);
    const items = screen.getAllByRole('listitem');
    expect(within(items[1]).getByText('Expired')).toBeInTheDocument();
    fireEvent.click(within(items[1]).getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('e');
    fireEvent.click(within(items[0]).getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('default');
    expect(within(items[2]).queryByRole('button', { name: 'Log in again' })).toBeNull();
    expect(within(items[2]).getByText('Waiting for login…')).toBeInTheDocument();
  });

  it('+ Claude / + Codex create an account of that vendor, then start login', async () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    fireEvent.click(screen.getByRole('button', { name: '+ Codex' }));
    await waitFor(() => expect(Api.loginAccount).toHaveBeenCalledWith('n'));
    expect(Api.createAccount).toHaveBeenCalledWith('codex');
    fireEvent.click(screen.getByRole('button', { name: '+ Claude' }));
    await waitFor(() => expect(Api.createAccount).toHaveBeenCalledWith('claude'));
  });

  it('lists Codex after Claude with a vendor mark; ↑/↓ stop at the vendor boundary', () => {
    const all = { ...accounts, cx: acc('cx', { vendor: 'codex', sortOrder: -1 }) };
    render(<AccountsDialog open onClose={() => {}} accounts={all} activeAccountId="default" />);
    const rows = screen.getAllByRole('listitem');
    expect(rows.at(-1)!.querySelector('[data-testid="vendor-codex"]')).not.toBeNull();
    expect(rows[0].querySelector('[data-testid="vendor-claude"]')).not.toBeNull();
    const up = rows.at(-1)!.querySelector('button[aria-label="Up"]') as HTMLButtonElement;
    const down = rows.at(-2)!.querySelector('button[aria-label="Down"]') as HTMLButtonElement;
    expect(up.disabled).toBe(true);
    expect(down.disabled).toBe(true);
  });

  it('per-row actions: login, logout, delete, move', () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    fireEvent.click(within(screen.getAllByRole('listitem')[2]).getByRole('button', { name: 'Log in' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('c');
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Log out' }));
    expect(Api.logoutAccount).toHaveBeenCalledWith('b');
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Up' }));
    expect(Api.patchAccount).toHaveBeenCalledWith('b', { move: 'up' });
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Confirm delete' }));
    expect(Api.deleteAccount).toHaveBeenCalledWith('b');
  });

  it('logging out the default account needs a second confirm (it also logs out the terminal claude)', () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="b" />);
    fireEvent.click(within(row('default@x')).getByRole('button', { name: 'Log out' }));
    expect(Api.logoutAccount).not.toHaveBeenCalled();
    fireEvent.click(within(row('default@x')).getByRole('button', { name: 'Confirm logout (also the Claude CLI on this machine)' }));
    expect(Api.logoutAccount).toHaveBeenCalledWith('default');
    expect(Api.logoutAccount).toHaveBeenCalledTimes(1);
  });

  it('shows a timed-out login under its account row', () => {
    const withErr = { ...accounts, c: acc('c', { sortOrder: 2, loggedIn: false, label: 'Account mới', email: null, loginError: 'Đăng nhập chưa hoàn tất' }) };
    render(<AccountsDialog open onClose={() => {}} accounts={withErr} activeAccountId="default" />);
    const items = screen.getAllByRole('listitem');
    expect(within(items[2]).getByText('Đăng nhập chưa hoàn tất')).toHaveClass('error');
    expect(within(items[1]).queryByText('Đăng nhập chưa hoàn tất')).toBeNull();
  });

  it('never offers delete for the default or the active account', () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="b" />);
    expect(within(row('default@x')).queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(within(row('b@x')).queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('shows the server error for a refused delete', async () => {
    vi.mocked(Api.deleteAccount).mockRejectedValueOnce(new ApiError(409, 'Có session đang chạy bằng account này'));
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Có session đang chạy bằng account này');
  });

  it('renders nothing when closed and closes on Escape', () => {
    const onClose = vi.fn();
    const { rerender, container } = render(<AccountsDialog open={false} onClose={onClose} accounts={accounts} activeAccountId="default" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<AccountsDialog open onClose={onClose} accounts={accounts} activeAccountId="default" />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
