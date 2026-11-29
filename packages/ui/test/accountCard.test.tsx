// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import type { AccountDTO } from '@af/shared';
import { AccountCard } from '../src/components/AccountCard.tsx';
import { fmtCountdown } from '../src/components/usageLevel.ts';
import { Api } from '../src/api.ts';

vi.mock('../src/api.ts', async (orig) => {
  const actual = await orig<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, patchAppSettings: vi.fn().mockResolvedValue({}), refreshUsage: vi.fn().mockResolvedValue(undefined) } };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const NOW = new Date(2026, 8, 29, 10, 0).getTime();
const acc = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({ id, label: `${id}@x`, email: `${id}@x`, plan: 'pro', isDefault: id === 'default',
  loggedIn: true, loginPending: false, sortOrder: 0, fiveHour: { used: 0.07, resetsAt: new Date(2026, 8, 29, 15, 0).toISOString() },
  week: { used: 0.01, resetsAt: new Date(2026, 9, 2, 10, 0).toISOString() }, usageAt: new Date(NOW - 60_000).toISOString(), limitedUntil: null, loginError: null, ...over });
const accounts = { default: acc('default'), b: acc('b', { week: { used: 0.5, resetsAt: new Date(NOW).toISOString() } }), c: acc('c', { loggedIn: false }) };
const settings = { activeAccountId: 'default', autoSwitch: true };

describe('<AccountCard>', () => {
  it('shows the active account, its windows and a glow class for the week', () => {
    render(<AccountCard accounts={accounts} settings={settings} onManage={() => {}} now={NOW} />);
    const card = screen.getByTestId('account-card');
    expect(card).toHaveClass('glow-ok');
    expect(card).toHaveTextContent('default@x');
    expect(card).toHaveTextContent('5hRemain 93% · reset 15:00 (5h 0m)');
    expect(card).toHaveTextContent('TuầnRemain 99% · reset T6 10:00 (3d 0h)');
  });

  it('drops the countdown once the reset time has passed', () => {
    const past = { default: acc('default', { fiveHour: { used: 0.5, resetsAt: new Date(NOW - 60_000).toISOString() } }) };
    render(<AccountCard accounts={past} settings={settings} onManage={() => {}} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveTextContent(/5hRemain 50% · reset 09:59Tuần/);
  });

  it('glow follows the weekly window, not the 5h one', () => {
    const lowFive = { default: acc('default', { fiveHour: { used: 0.95, resetsAt: new Date(NOW).toISOString() } }) };
    render(<AccountCard accounts={lowFive} settings={settings} onManage={() => {}} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveClass('glow-ok');
  });

  it('puts the full account name in a tooltip so a truncated email stays readable', () => {
    const long = { default: acc('default', { label: 'a.very.long.address.for.testing@example.com' }) };
    render(<AccountCard accounts={long} settings={settings} onManage={() => {}} now={NOW} />);
    expect(screen.getByTestId('account-card').querySelector('.account-head .account-name')).toHaveAttribute('title', 'a.very.long.address.for.testing@example.com');
  });

  it('glows warn/danger and shows the limited line', () => {
    const { rerender } = render(<AccountCard accounts={accounts} settings={{ ...settings, activeAccountId: 'b' }} onManage={() => {}} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveClass('glow-warn');
    const limited = { ...accounts, b: { ...accounts.b, limitedUntil: new Date(2026, 8, 29, 12, 30).toISOString() } };
    rerender(<AccountCard accounts={limited} settings={{ ...settings, activeAccountId: 'b' }} onManage={() => {}} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveClass('glow-danger');
    expect(screen.getByTestId('account-card')).toHaveTextContent('Hết limit · reset 12:30');
  });

  it('shows a no-data hint and grey glow when usage is unknown', () => {
    render(<AccountCard accounts={{ default: acc('default', { fiveHour: null, week: null, usageAt: null }) }} settings={settings} onManage={() => {}} now={NOW} />);
    expect(screen.getByTestId('account-card')).toHaveClass('glow-unknown');
    expect(screen.getByTestId('account-card')).toHaveTextContent('Chưa có dữ liệu usage');
  });

  it('dropdown lists only logged-in accounts, selects one, toggles auto-switch, opens manage', () => {
    const onManage = vi.fn();
    render(<AccountCard accounts={accounts} settings={settings} onManage={onManage} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /default@x/ }));
    const menu = screen.getByRole('listbox');
    const options = within(menu).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('default@x'), expect.stringContaining('b@x')]);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(options[1]);
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ activeAccountId: 'b' });
    fireEvent.click(screen.getByRole('button', { name: /default@x/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Tự chuyển account khi hết limit/ }));
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ autoSwitch: false });
    fireEvent.click(screen.getByRole('button', { name: /Quản lý account/ }));
    expect(onManage).toHaveBeenCalled();
  });

  it('refresh button probes the active account', () => {
    render(<AccountCard accounts={accounts} settings={settings} onManage={() => {}} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /Cập nhật usage/ }));
    expect(Api.refreshUsage).toHaveBeenCalledWith('default');
  });

  it('closes the menu on Escape and returns focus to the toggle', () => {
    render(<AccountCard accounts={accounts} settings={settings} onManage={() => {}} now={NOW} />);
    const toggle = screen.getByRole('button', { name: /default@x/ });
    fireEvent.click(toggle);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it('roving focus: opening focuses the active option, ArrowDown moves focus, Enter selects it', () => {
    render(<AccountCard accounts={accounts} settings={settings} onManage={() => {}} now={NOW} />);
    const toggle = screen.getByRole('button', { name: /default@x/ });
    fireEvent.click(toggle);
    const menu = screen.getByRole('listbox');
    const options = within(menu).getAllByRole('option');
    expect(options[0]).toHaveFocus();
    expect(options[0]).toHaveAttribute('tabindex', '0');
    expect(options[1]).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(options[1]).toHaveFocus();
    expect(options[1]).toHaveAttribute('tabindex', '0');
    expect(options[0]).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(options[1], { key: 'Enter' });
    expect(Api.patchAppSettings).toHaveBeenCalledWith({ activeAccountId: 'b' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it('outside mousedown closes the menu and leaves focus where the user clicked', () => {
    render(
      <div>
        <AccountCard accounts={accounts} settings={settings} onManage={() => {}} now={NOW} />
        <button type="button">outside</button>
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: /default@x/ }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    const outside = screen.getByRole('button', { name: 'outside' });
    outside.focus();
    fireEvent.mouseDown(outside);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(outside).toHaveFocus();
  });

  it('renders nothing before the snapshot arrives', () => {
    const { container } = render(<AccountCard accounts={{}} settings={null} onManage={() => {}} />);
    expect(container).toBeEmptyDOMElement();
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
});
