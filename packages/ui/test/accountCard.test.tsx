// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { RELOGIN_CONFIRM_HINT, type AccountDTO } from '@af/shared';
import { AccountCard, AccountDock } from '../src/components/AccountCard.tsx';
import { RightColumn } from '../src/components/RightColumn.tsx';
import { fmtCountdown } from '../src/components/usageLevel.ts';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { session, uiState } from './helpers/world.ts';

vi.mock('../src/api.ts', async (orig) => {
  const actual = await orig<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, patchAppSettings: vi.fn().mockResolvedValue({}), loginAccount: vi.fn().mockResolvedValue(undefined), refreshUsage: vi.fn().mockResolvedValue(undefined), createAccount: vi.fn().mockResolvedValue({ id: 'new1' }), patchAccount: vi.fn().mockResolvedValue({}) } };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const NOW = new Date(2026, 8, 29, 10, 0).getTime();
const acc = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({ id, vendor: 'claude', label: `${id}@x`, email: `${id}@x`, plan: 'pro', isDefault: id === 'default',
  loggedIn: true, loginPending: false, sortOrder: 0, fiveHour: { used: 0.07, resetsAt: new Date(2026, 8, 29, 15, 0).toISOString() },
  week: { used: 0.01, resetsAt: new Date(2026, 9, 2, 10, 0).toISOString() }, usageAt: new Date(NOW - 60_000).toISOString(), limitedUntil: null, loginError: null, authExpired: false, ...over });
const accounts = { default: acc('default'), b: acc('b', { week: { used: 0.5, resetsAt: new Date(NOW).toISOString() } }), c: acc('c', { loggedIn: false }) };
const settings = { activeAccountId: 'default', autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' as const };

const resetLines = (ring: HTMLElement) => Array.from(ring.querySelectorAll('.ring-reset > span')).map((e) => e.textContent);

describe('<AccountCard>', () => {
  it('marks each card with its vendor; Codex cards come last under "Codex"; the active Codex one has ACTIVE, the others Switch', () => {
    const all = { ...accounts, cx: acc('cx', { vendor: 'codex', sortOrder: -5 }) };
    render(<AccountCard accounts={all} settings={settings} now={NOW} />);
    const card = screen.getByTestId('account-card');
    expect(within(card).getByTestId('vendor-claude')).toHaveAttribute('title', 'Claude');
    const cards = document.querySelectorAll('.acct');
    const cx = cards[cards.length - 1] as HTMLElement;
    expect(cx).toHaveClass('vendor-codex');
    expect(within(cx).getByTestId('vendor-codex')).toHaveAttribute('title', 'Codex');
    expect(screen.getByTestId('codex-group')).toHaveTextContent('Codex');
    expect(within(cx).getByRole('button', { name: /Switch|Chuyển/ })).toBeInTheDocument();
    expect(within(cx).queryByText('ACTIVE')).toBeNull();
  });

  it('Switch on a Codex card sets activeCodexAccountId; the active Codex card is first in its group with ACTIVE', () => {
    const all = { ...accounts, cx: acc('cx', { vendor: 'codex', sortOrder: -5 }), cy: acc('cy', { vendor: 'codex', sortOrder: -9 }) };
    render(<AccountCard accounts={all} settings={{ ...settings, activeCodexAccountId: 'cx' }} now={NOW} />);
    const cards = Array.from(document.querySelectorAll<HTMLElement>('.acct.vendor-codex'));
    expect(cards[0]).toHaveTextContent('cx@x');
    expect(within(cards[0]!).getByText('ACTIVE')).toBeInTheDocument();
    expect(within(cards[0]!).queryByRole('button', { name: /Switch|Chuyển/ })).toBeNull();
    fireEvent.click(within(cards[1]!).getByRole('button', { name: /Switch|Chuyển/ }));
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ activeCodexAccountId: 'cy' });
    expect(screen.getAllByTestId('account-card')).toHaveLength(1);       // the Codex active card has its own testid
    expect(screen.getAllByTestId('codex-account-card')).toHaveLength(1);
  });

  it('shows the active account and its windows, reset on two lines', () => {
    render(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    const card = screen.getByTestId('account-card');
    expect(card).toHaveClass('acct', 'active');
    expect(card).toHaveTextContent('default@x');
    const r5 = within(card).getByTestId('ring-5h'), rw = within(card).getByTestId('ring-Week');
    expect(r5).toHaveTextContent('93%');
    expect(resetLines(r5)).toEqual(['reset 15:00', '(5h 00m)']);
    expect(rw).toHaveTextContent('99%');
    expect(resetLines(rw)).toEqual(['reset T6 10:00', '(3d 0h)']);
  });

  it('keeps the second reset line (blank) once the reset time has passed', () => {
    const past = { default: acc('default', { fiveHour: { used: 0.5, resetsAt: new Date(NOW - 60_000).toISOString() } }) };
    render(<AccountCard accounts={past} settings={settings} now={NOW} />);
    expect(screen.getByTestId('ring-5h')).toHaveTextContent(/^50%5hreset 09:59$/);
    expect(resetLines(screen.getByTestId('ring-5h'))).toEqual(['reset 09:59', '\u00a0']);
  });

  it('active and other accounts share one card style, without a battery icon', () => {
    const { container } = render(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    expect(screen.getByTestId('acct-other')).toHaveClass('acct');
    expect(container.querySelector('.battery')).toBeNull();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('puts the full account name in a tooltip so a truncated email stays readable', () => {
    const long = { default: acc('default', { label: 'alice@example.com', email: 'alice@example.com' }) };
    render(<AccountCard accounts={long} settings={settings} now={NOW} />);
    expect(screen.getByTestId('account-card').querySelector('.ah .account-name')).toHaveAttribute('title', 'alice@example.com');
  });

  it('a limited active account shows LIMITED and the reopen line', () => {
    const limited = { ...accounts, b: { ...accounts.b, limitedUntil: new Date(2026, 8, 29, 12, 30).toISOString() } };
    render(<AccountCard accounts={limited} settings={{ ...settings, activeAccountId: 'b' }} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveTextContent('LIMITED');
    expect(screen.getByTestId('account-card')).toHaveTextContent('Limit hit · resets 12:30 (2h 30m)');
  });

  it('shows a no-data hint when usage is unknown', () => {
    render(<AccountCard accounts={{ default: acc('default', { fiveHour: null, week: null, usageAt: null }) }} settings={settings} now={NOW} />);
    expect(resetLines(screen.getByTestId('ring-5h'))).toEqual(['no', 'data']);
  });

  it('lists only logged-in others; Switch selects one', () => {
    render(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    const others = screen.getAllByTestId('acct-other');
    expect(others.map((o) => o.querySelector('.account-name')!.textContent)).toEqual(['b@x']);
    fireEvent.click(within(others[0]!).getByRole('button', { name: 'Switch' }));
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ activeAccountId: 'b' });
  });

  it('refresh button probes the active account', () => {
    render(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /Refresh usage/ }));
    expect(Api.refreshUsage).toHaveBeenCalledWith('default');
  });

  it('marks an expired active account; shows pending and loginError on its card', () => {
    const exp = (o = {}) => ({ ...accounts, default: acc('default', { authExpired: true, ...o }) });
    const r = render(<AccountCard accounts={exp()} settings={settings} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveClass('expired');
    expect(screen.getByTestId('account-card')).toHaveAttribute('data-expired', 'true');
    expect(screen.queryByTestId('account-card-pending')).toBeNull();
    r.rerender(<AccountCard accounts={exp({ loginPending: true })} settings={settings} now={NOW} />);
    expect(screen.getByTestId('account-card-pending')).toHaveTextContent('Waiting…');
    r.rerender(<AccountCard accounts={exp({ loginError: 'boom' })} settings={settings} now={NOW} />);
    expect(screen.getByTestId('account-card-login-error')).toHaveTextContent('boom');
  });

  it('an expired other account has no Switch button', () => {
    render(<AccountCard accounts={{ ...accounts, b: acc('b', { authExpired: true }) }} settings={settings} now={NOW} />);
    const other = screen.getByTestId('acct-other');
    expect(other).toHaveTextContent('EXPIRED');
    expect(within(other).queryByRole('button', { name: 'Switch' })).toBeNull();
  });

  it('the expired active account offers a Đăng nhập lại link (hidden while pending)', () => {
    const exp = (o = {}) => ({ ...accounts, default: acc('default', { authExpired: true, ...o }) });
    const r = render(<AccountCard accounts={exp()} settings={settings} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('default');
    r.rerender(<AccountCard accounts={exp({ loginPending: true })} settings={settings} now={NOW} />);
    expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull();
    r.rerender(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    expect(screen.queryByRole('button', { name: 'Log in again' })).toBeNull();
  });

  it('an expired account awaiting a confirming turn can be switched to', () => {
    const b = acc('b', { authExpired: true, loginError: RELOGIN_CONFIRM_HINT });
    render(<AccountCard accounts={{ ...accounts, b }} settings={settings} now={NOW} />);
    fireEvent.click(within(screen.getByTestId('acct-other')).getByRole('button', { name: 'Switch' }));
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ activeAccountId: 'b' });
  });

  it('shows the OpenCode account in its own group, always ACTIVE, with no quota rings or logout', () => {
    const all = { ...accounts, oc: acc('oc', { vendor: 'opencode', fiveHour: null, week: null }) };
    render(<AccountCard accounts={all} settings={settings} now={NOW} />);
    expect(screen.getByTestId('opencode-group')).toHaveTextContent('OpenCode');
    const card = screen.getByTestId('opencode-account-card');
    expect(card).toHaveClass('vendor-opencode');
    expect(within(card).getByTestId('vendor-opencode')).toHaveAttribute('title', 'OpenCode');
    expect(within(card).getByText('ACTIVE')).toBeInTheDocument();
    expect(within(card).queryByTestId('ring-5h')).toBeNull();
    expect(within(card).queryByRole('button', { name: /Refresh usage/ })).toBeNull();
  });

  it('renders nothing before the snapshot arrives', () => {
    const { container } = render(<AccountCard accounts={{}} settings={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('<RightColumn> accounts dock', () => {
  it('tasks come first; the dock shows one 5h ring per logged-in account, active first', () => {
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId={null} onManage={() => {}} />);
    const col = screen.getByTestId('right-col');
    expect(col.firstElementChild).toHaveAttribute('role', 'tablist');
    expect(screen.getByTestId('rc-tab-tasks')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    const rings = within(screen.getByTestId('account-dock')).getAllByRole('img');
    expect(rings.map((r) => r.getAttribute('aria-label'))).toEqual(['default@x 5h 93% left', 'b@x 5h 93% left']);
    expect(rings[0]).toHaveClass('active');
    expect(screen.queryByTestId('accounts-pop')).toBeNull();
    expect(screen.queryByTestId('account-card')).toBeNull();
  });

  it('hover opens the full panel, leaving closes it; focus opens it too', () => {
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId={null} onManage={() => {}} />);
    const dock = screen.getByTestId('account-dock').closest('.rc-accounts')!;
    fireEvent.mouseEnter(dock);
    expect(screen.getByTestId('account-card')).toBeInTheDocument();
    fireEvent.mouseLeave(dock);
    expect(screen.queryByTestId('accounts-pop')).toBeNull();
    fireEvent.focus(screen.getByLabelText('Accounts'));
    expect(screen.getByTestId('accounts-pop')).toBeInTheDocument();
  });

  it('+ picks a vendor, creates the account and starts its login; ⚙ opens manage; the toggle flips auto-switch', async () => {
    const onManage = vi.fn();
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId={null} onManage={onManage} />);
    fireEvent.mouseEnter(screen.getByTestId('account-dock').closest('.rc-accounts')!);
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Codex' }));
    await waitFor(() => expect(Api.loginAccount).toHaveBeenCalledWith('new1'));
    expect(Api.createAccount).toHaveBeenCalledWith('codex');
    expect(screen.queryByRole('menu', { name: 'Add account' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Manage accounts' }));
    expect(onManage).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-switch account when limit is hit/ }));
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ autoSwitch: false });
  });
});

describe('fmtCountdown', () => {
  const at = (ms: number) => new Date(NOW + ms).toISOString();
  const H = 3_600_000, M = 60_000;
  it('shows days + hours from one day out', () => {
    expect(fmtCountdown(at(24 * H), NOW)).toBe('(1d 0h)');
    expect(fmtCountdown(at(2 * 24 * H + 5 * H + 59 * M), NOW)).toBe('(2d 5h)');
  });
  it('shows hours + minutes under a day', () => {
    expect(fmtCountdown(at(24 * H - M), NOW)).toBe('(23h 59m)');
    expect(fmtCountdown(at(4 * H + 7 * M + 30_000), NOW)).toBe('(4h 7m)');
    expect(fmtCountdown(at(30_000), NOW)).toBe('(0h 0m)');
  });
  it('is empty at or after the reset', () => {
    expect(fmtCountdown(at(0), NOW)).toBe('');
    expect(fmtCountdown(at(-H), NOW)).toBe('');
  });

  it('ring arc length equals percent remaining; reset time in "15:40 (2h 09m)" form', () => {
    const a = { default: acc('default', { fiveHour: { used: 0.38, resetsAt: new Date(2026, 8, 29, 12, 9).toISOString() } }) };
    render(<AccountCard accounts={a} settings={settings} now={NOW} />);
    const ring5 = screen.getByTestId('ring-5h');
    expect(ring5).toHaveTextContent('62%');
    expect(resetLines(ring5)).toEqual(['reset 12:09', '(2h 09m)']);
    const [arc, total] = ring5.querySelector('.ring-fg')!.getAttribute('stroke-dasharray')!.split(' ').map(Number);
    expect(arc! / total!).toBeCloseTo(0.62, 2);
  });

  it('shows ACTIVE on the active account and a Switch button on the others', () => {
    render(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveTextContent('ACTIVE');
    const other = screen.getByTestId('acct-other');
    expect(other).toHaveTextContent('b@x');
    expect(other).not.toHaveTextContent('ACTIVE');
    fireEvent.click(within(other).getByRole('button', { name: /Switch|Chuyển sang/ }));
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ activeAccountId: 'b' });
  });

  it('a limited other account shows LIMITED with its reopen time and no rings', () => {
    const l = { ...accounts, b: { ...accounts.b, limitedUntil: new Date(2026, 8, 29, 12, 29).toISOString() } };
    render(<AccountCard accounts={l} settings={settings} now={NOW} />);
    const other = screen.getByTestId('acct-other');
    expect(other).toHaveTextContent('LIMITED');
    expect(other).toHaveTextContent('resets 12:29 (2h 29m)');
    expect(within(other).queryByTestId('ring-5h')).toBeNull();
  });

  it('an expired active account still offers re-login next to the rings', () => {
    render(<AccountCard accounts={{ default: acc('default', { authExpired: true }) }} settings={settings} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
    expect(Api.loginAccount).toHaveBeenCalledWith('default');
  });
});

describe('<AccountDock>', () => {
  it('one ring per account with its vendor badge; Codex rings after Claude, behind a divider', () => {
    const all = { ...accounts, cx: acc('cx', { vendor: 'codex', sortOrder: -5 }) };
    render(<AccountDock accounts={all} settings={settings} now={NOW} />);
    const items = Array.from(screen.getByTestId('account-dock').querySelectorAll('.adock-item'));
    expect(items.map((i) => i.querySelector('.vendor-mark')!.getAttribute('title'))).toEqual(['Claude', 'Claude', 'Codex']);
    expect(items[2]).toHaveClass('first-codex');
    expect(items[2].querySelector('title')!.textContent).toMatch(/^Codex · cx@x/);
  });

  it('OpenCode rings follow Codex behind their own divider', () => {
    const all = { ...accounts, cx: acc('cx', { vendor: 'codex', sortOrder: -5 }), oc: acc('oc', { vendor: 'opencode', sortOrder: 9 }) };
    render(<AccountDock accounts={all} settings={settings} now={NOW} />);
    const items = Array.from(screen.getByTestId('account-dock').querySelectorAll('.adock-item'));
    expect(items.map((i) => i.querySelector('.vendor-mark')!.getAttribute('title'))).toEqual(['Claude', 'Claude', 'Codex', 'OpenCode']);
    expect(items[3]).toHaveClass('first-opencode');
  });
});

describe('<AccountDock> current account', () => {
  it('boxes the current account name and marks its ring; no box without a current account', () => {
    render(<AccountDock accounts={accounts} settings={settings} now={NOW} currentId="b" />);
    expect(screen.getByTestId('dock-current')).toHaveTextContent('b@x');
    const items = Array.from(screen.getByTestId('account-dock').querySelectorAll('.adock-item'));
    expect(items.map((i) => i.hasAttribute('data-current'))).toEqual([false, true]);
    expect(screen.getByTestId('dock-caret')).toBeInTheDocument();
    cleanup();
    render(<AccountDock accounts={accounts} settings={settings} now={NOW} />);
    expect(screen.queryByTestId('dock-current')).toBeNull();
  });

  it('RightColumn uses the open session\'s account, else the active one', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1', { accountId: 'b' }), session('s2', { accountId: null })] }), accounts, settings }));
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId="s1" onManage={() => {}} />);
    expect(screen.getByTestId('dock-current')).toHaveTextContent('b@x');
    cleanup();
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId="s2" onManage={() => {}} />);
    expect(screen.getByTestId('dock-current')).toHaveTextContent('default@x');
    cleanup();
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId={null} onManage={() => {}} />);
    expect(screen.queryByTestId('dock-current')).toBeNull();
    store.set(() => initialState);
  });
});

describe('<AccountCard> rename', () => {
  it('✎ opens an input; Enter saves the trimmed name, Esc cancels, unchanged saves nothing', () => {
    render(<AccountCard accounts={accounts} settings={settings} now={NOW} />);
    const card = screen.getByTestId('account-card');
    fireEvent.click(within(card).getByTestId('account-rename'));
    const input = within(card).getByTestId('account-rename-input');
    expect(input).toHaveValue('default@x');
    fireEvent.change(input, { target: { value: '  Công ty  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(Api.patchAccount).toHaveBeenCalledWith('default', { label: 'Công ty' });
    fireEvent.doubleClick(within(card).getByText('default@x'));
    fireEvent.change(within(card).getByTestId('account-rename-input'), { target: { value: 'X' } });
    fireEvent.keyDown(within(card).getByTestId('account-rename-input'), { key: 'Escape' });
    fireEvent.click(within(card).getByTestId('account-rename'));
    fireEvent.blur(within(card).getByTestId('account-rename-input'));
    expect(Api.patchAccount).toHaveBeenCalledTimes(1);
    expect(within(card).queryByTestId('account-rename-input')).toBeNull();
  });
});

describe('<RightColumn> dock account switcher', () => {
  it('the dock box is the session\'s account chip; opening its menu hides the hover panel', () => {
    store.set(() => ({ ...uiState({ sessions: [session('s1', { accountId: 'b', state: 'idle' })] }), accounts, settings }));
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId="s1" onManage={() => {}} />);
    const box = screen.getByTestId('dock-current');
    const chip = within(box).getByTestId('account-chip-button');
    expect(chip).toHaveTextContent('b@x');
    fireEvent.mouseEnter(box.closest('.rc-accounts')!);
    expect(screen.getByTestId('accounts-pop')).toBeInTheDocument();
    fireEvent.click(chip);
    expect(screen.getByRole('listbox', { name: 'Account for session' })).toBeInTheDocument();
    expect(screen.queryByTestId('accounts-pop')).toBeNull();
    store.set(() => initialState);
  });

  it('the hover panel stays open while the pointer is inside, even when focus is lost (rename)', () => {
    render(<RightColumn accounts={accounts} settings={settings} lines={{}} sessionId={null} onManage={() => {}} />);
    const corner = screen.getByTestId('account-dock').closest('.rc-accounts')!;
    fireEvent.mouseEnter(corner);
    fireEvent.click(within(screen.getByTestId('account-card')).getByTestId('account-rename'));
    const input = screen.getByTestId('account-rename-input');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input, { relatedTarget: null });
    expect(screen.getByTestId('accounts-pop')).toBeInTheDocument();
    fireEvent.mouseLeave(corner);
    expect(screen.queryByTestId('accounts-pop')).toBeNull();
  });
});
