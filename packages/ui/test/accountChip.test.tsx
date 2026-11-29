// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { RELOGIN_CONFIRM_HINT, type AccountDTO, type AppEvent, type SessionDTO } from '@af/shared';

vi.mock('../src/api.ts', async (orig) => {
  const actual = await orig<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, setSessionAccount: vi.fn() } };
});

import { Api, ApiError } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState, withItems, fallbackNoticeText } from '../src/state/reduce.ts';
import { AccountChip } from '../src/components/AccountChip.tsx';
import { agent, session } from './helpers/world.ts';
import { agentKey } from '@af/shared';

const NOW = new Date(2026, 10, 17, 10, 0).getTime();
const acc = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({ id, vendor: 'claude', label: `${id}@x`, email: `${id}@x`, plan: 'pro', isDefault: id === 'default',
  loggedIn: true, loginPending: false, sortOrder: id === 'default' ? 0 : id.charCodeAt(0), fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false, ...over });
const accounts = {
  default: acc('default'), b: acc('b'),
  c: acc('c', { limitedUntil: new Date(2026, 10, 17, 12, 30).toISOString() }),
  d: acc('d', { loggedIn: false }),
};
const seed = () => store.set(() => ({ ...initialState, accounts, settings: { activeAccountId: 'default', autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' as const } }));
const chip = () => screen.getByTestId('account-chip-button') as HTMLButtonElement;
const ev = (seq: number, body: object) => ({ ...body, seq, at: 'x' }) as AppEvent;

beforeEach(() => { seed(); vi.mocked(Api.setSessionAccount).mockResolvedValue({} as SessionDTO); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('<AccountChip>', () => {
  it('on a Codex session: Codex accounts are selectable, Claude ones disabled "other vendor"', () => {
    store.set((st) => ({ ...st, accounts: { ...accounts, x: acc('x', { vendor: 'codex' }), y: acc('y', { vendor: 'codex' }) } }));
    render(<AccountChip session={session('s1', { vendor: 'codex', accountId: 'x' })} now={NOW} />);
    fireEvent.click(chip());
    const opt = (t: string) => screen.getAllByRole('option').find((o) => o.textContent?.includes(t))!;
    expect(screen.getByText('Codex')).toHaveClass('account-group');
    expect(opt('y@x')).toBeEnabled();
    expect(opt('b@x')).toBeDisabled();
    expect(opt('b@x')).toHaveTextContent('other vendor');
    fireEvent.click(opt('b@x'));
    expect(Api.setSessionAccount).not.toHaveBeenCalled();
    fireEvent.click(opt('y@x'));
    expect(Api.setSessionAccount).toHaveBeenCalledWith('s1', 'y');
  });

  it('on a Claude session: Claude accounts selectable, Codex ones disabled "other vendor"', () => {
    store.set((st) => ({ ...st, accounts: { ...accounts, x: acc('x', { vendor: 'codex' }) } }));
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    fireEvent.click(chip());
    const cx = screen.getAllByRole('option').find((o) => o.textContent?.includes('x@x'))!;
    expect(cx).toBeDisabled();
    expect(cx).toHaveTextContent('other vendor');
    expect(cx.querySelector('[data-testid="vendor-codex"]')).not.toBeNull();
    fireEvent.click(cx);
    expect(Api.setSessionAccount).not.toHaveBeenCalled();
    expect(screen.getAllByRole('option').find((o) => o.textContent?.includes('b@x'))).toBeEnabled();
  });

  it("shows the session's account label with its battery", () => {
    render(<AccountChip session={session('s1', { accountId: 'b' })} now={NOW} />);
    expect(chip()).toHaveTextContent('👤 b@x');
    expect(chip()).not.toHaveClass('unset');
    expect(screen.getByTestId('account-chip').querySelector('[data-testid="battery"]')).toBeInTheDocument();
  });

  it('a session that never launched shows the default account, greyed', () => {
    render(<AccountChip session={session('s1', { accountId: null })} now={NOW} />);
    expect(chip()).toHaveTextContent('👤 default@x');
    expect(chip()).toHaveClass('unset');
  });

  it('menu lists logged-in accounts; limited ones are disabled with their reset time', () => {
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    fireEvent.click(chip());
    const opts = screen.getAllByRole('option');
    expect(opts.map((o) => o.textContent)).toEqual([expect.stringContaining('default@x'), expect.stringContaining('b@x'), expect.stringContaining('c@x')]);
    expect(opts[2]).toBeDisabled();
    expect(opts[2]).toHaveTextContent('reset 12:30');
    expect(opts[1]).not.toBeDisabled();
  });

  it('selecting an account calls Api.setSessionAccount', async () => {
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole('option', { name: /b@x/ }));
    expect(Api.setSessionAccount).toHaveBeenCalledWith('s1', 'b');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  });

  it.each(['running', 'waiting'] as const)('is disabled with a tooltip while %s', (state) => {
    render(<AccountChip session={session('s1', { accountId: 'b', state })} now={NOW} />);
    expect(chip()).toBeDisabled();
    expect(chip()).toHaveAttribute('title', 'Running — switch account later');
  });

  it.each([
    ['a running subagent', { status: 'running' as const, updatedAt: new Date(NOW - 10 * 60_000).toISOString() }],
    ['a subagent that handed back 60 s ago', { status: 'finished' as const, updatedAt: new Date(NOW - 60_000).toISOString() }],
  ])('is disabled with the same tooltip while the idle session has background work (%s)', (_, over) => {
    const a = agent('s1', 'sub:t1', over);
    store.set((s) => ({ ...s, agents: { [agentKey('s1', 'sub:t1')]: a } }));
    render(<AccountChip session={session('s1', { accountId: 'b', state: 'idle' })} now={NOW} />);
    expect(chip()).toBeDisabled();
    expect(chip()).toHaveAttribute('title', 'Running — switch account later');
  });

  it('stays enabled when the subagent finished over 120 s ago, or belongs to another session, or is main', () => {
    const old = new Date(NOW - 3 * 60_000).toISOString();
    store.set((s) => ({ ...s, agents: {
      [agentKey('s1', 'sub:t1')]: agent('s1', 'sub:t1', { status: 'finished', updatedAt: old }),
      [agentKey('s2', 'sub:t2')]: agent('s2', 'sub:t2', { status: 'running', updatedAt: old }),
      [agentKey('s1', 'main')]: agent('s1', 'main', { status: 'running', updatedAt: old }),
    } }));
    render(<AccountChip session={session('s1', { accountId: 'b', state: 'idle' })} now={NOW} />);
    expect(chip()).not.toBeDisabled();
  });

  it("shows the daemon's 409 inline when the switch is refused", async () => {
    vi.mocked(Api.setSessionAccount).mockRejectedValue(new ApiError(409, 'Running — switch account later'));
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole('option', { name: /b@x/ }));
    // A short marker with the message as its tooltip: a long inline text would crowd the chat header.
    expect(await screen.findByTestId('account-chip-error')).toHaveAttribute('title', 'Running — switch account later');
  });

  it("session's own expired account: red chip, menu has Đăng nhập lại on top that calls loginAccount", () => {
    store.set((s) => ({ ...s, accounts: { ...accounts, b: acc('b', { authExpired: true }) } }));
    vi.spyOn(Api, 'loginAccount').mockResolvedValue(undefined as never);
    render(<AccountChip session={session('s1', { accountId: 'b' })} now={NOW} />);
    expect(chip()).toHaveClass('expired');
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('b');
  });

  it('another expired account is disabled as a switch target but has an inline Đăng nhập lại', () => {
    store.set((s) => ({ ...s, accounts: { ...accounts, b: acc('b', { authExpired: true }) } }));
    vi.spyOn(Api, 'loginAccount').mockResolvedValue(undefined as never);
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    expect(chip()).not.toHaveClass('expired');
    fireEvent.click(chip());
    expect(screen.getByRole('option', { name: /b@x/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('b');
  });

  it('an expired account awaiting a confirming turn is a selectable switch target', () => {
    store.set((s) => ({ ...s, accounts: { ...accounts, b: acc('b', { authExpired: true, loginError: RELOGIN_CONFIRM_HINT }) } }));
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    fireEvent.click(chip());
    const opt = screen.getByRole('option', { name: /b@x/ });
    expect(opt).toBeEnabled();
    fireEvent.click(opt);
    expect(Api.setSessionAccount).toHaveBeenCalledWith('s1', 'b');
  });

  it('busy session with an expired own account: toggle stays open, Đăng nhập lại clickable, switch options disabled', () => {
    store.set((s) => ({ ...s, accounts: { ...accounts, default: acc('default', { authExpired: true }) } }));
    vi.spyOn(Api, 'loginAccount').mockResolvedValue(undefined as never);
    render(<AccountChip session={session('s1', { accountId: 'default', state: 'running' })} now={NOW} />);
    expect(chip()).not.toBeDisabled();
    fireEvent.click(chip());
    expect(screen.getByRole('option', { name: /b@x/ })).toBeDisabled();
    expect(screen.getByRole('option', { name: /b@x/ })).toHaveAttribute('title', 'Running — switch account later');
    fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('default');
  });

  it('loginPending shows Waiting… and hides Đăng nhập lại; loginError shows on the chip', () => {
    store.set((s) => ({ ...s, accounts: { ...accounts, b: acc('b', { authExpired: true, loginPending: true }) } }));
    render(<AccountChip session={session('s1', { accountId: 'b' })} now={NOW} />);
    expect(screen.getByTestId('account-chip-pending')).toHaveTextContent('Waiting…');
    fireEvent.click(chip());
    expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull();
    cleanup();
    store.set((s) => ({ ...s, accounts: { ...accounts, b: acc('b', { authExpired: true, loginError: 'timeout' }) } }));
    render(<AccountChip session={session('s1', { accountId: 'b' })} now={NOW} />);
    expect(screen.getByTestId('account-chip-login-error')).toHaveAttribute('title', 'timeout');
  });

  it('an expired account with loggedIn=false is still listed with Đăng nhập lại', () => {
    store.set((s) => ({ ...s, accounts: { ...accounts, d: acc('d', { loggedIn: false, authExpired: true }) } }));
    render(<AccountChip session={session('s1', { accountId: 'default' })} now={NOW} />);
    fireEvent.click(chip());
    expect(screen.getByRole('option', { name: /d@x/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Log in again' })).toBeInTheDocument();
  });
});

describe('account.fallback notice', () => {
  it('limited / logged-out copy', () => {
    expect(fallbackNoticeText({ fromLabel: 'A', toLabel: 'B', reason: 'limited' })).toBe('⚠ Account A hit its limit — running on B');
    expect(fallbackNoticeText({ fromLabel: 'A', toLabel: 'B', reason: 'logged-out' })).toBe('⚠ Account A is logged out — running on B');
  });
  it('becomes a notice chat item', () => {
    const s = withItems(initialState, 's1', [ev(7, { t: 'account.fallback', sessionId: 's1', fromLabel: 'A', toLabel: 'B', reason: 'limited' })]);
    expect(s.items.s1).toEqual([{ kind: 'notice', seq: 7, text: '⚠ Account A hit its limit — running on B' }]);
  });
});

describe('chat header layout', () => {
  // Narrow panes: the controls wrap to a second row instead of being clipped; the chip error never forces width.
  it('.chat-head wraps and the chip error is not a nowrap inline text', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8');
    const rule = (sel: string) => css.match(new RegExp(`^${sel.replace(/[.-]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';
    expect(rule('.chat-head')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.account-chip-error')).not.toMatch(/nowrap/);
  });
});
