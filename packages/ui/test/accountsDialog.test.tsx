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

const acc = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({ id, label: `${id}@x`, email: `${id}@x`, plan: 'pro', isDefault: id === 'default',
  loggedIn: true, loginPending: false, sortOrder: 0, fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null, ...over });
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
    expect(within(items[0]).getByText('Đã đăng nhập')).toBeInTheDocument();
    expect(within(items[0]).getByText('Đang dùng')).toBeInTheDocument();
    expect(within(items[2]).getByText('Chưa đăng nhập')).toBeInTheDocument();
    expect(within(items[3]).getByText('Đang chờ đăng nhập…')).toBeInTheDocument();
  });

  it('+ Thêm account creates then starts login', async () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    fireEvent.click(screen.getByRole('button', { name: '+ Thêm account' }));
    await waitFor(() => expect(Api.loginAccount).toHaveBeenCalledWith('n'));
    expect(Api.createAccount).toHaveBeenCalled();
  });

  it('per-row actions: login, logout, delete, move', () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    fireEvent.click(within(screen.getAllByRole('listitem')[2]).getByRole('button', { name: 'Đăng nhập' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('c');
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Đăng xuất' }));
    expect(Api.logoutAccount).toHaveBeenCalledWith('b');
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Lên' }));
    expect(Api.patchAccount).toHaveBeenCalledWith('b', { move: 'up' });
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Xoá' }));
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Xác nhận xoá' }));
    expect(Api.deleteAccount).toHaveBeenCalledWith('b');
  });

  it('logging out the default account needs a second confirm (it also logs out the terminal claude)', () => {
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="b" />);
    fireEvent.click(within(row('default@x')).getByRole('button', { name: 'Đăng xuất' }));
    expect(Api.logoutAccount).not.toHaveBeenCalled();
    fireEvent.click(within(row('default@x')).getByRole('button', { name: 'Xác nhận đăng xuất (cả Claude CLI trên máy)' }));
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
    expect(within(row('default@x')).queryByRole('button', { name: 'Xoá' })).toBeNull();
    expect(within(row('b@x')).queryByRole('button', { name: 'Xoá' })).toBeNull();
  });

  it('shows the server error for a refused delete', async () => {
    vi.mocked(Api.deleteAccount).mockRejectedValueOnce(new ApiError(409, 'Có session đang chạy bằng account này'));
    render(<AccountsDialog open onClose={() => {}} accounts={accounts} activeAccountId="default" />);
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Xoá' }));
    fireEvent.click(within(row('b@x')).getByRole('button', { name: 'Xác nhận xoá' }));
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
