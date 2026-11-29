import { describe, it, expect } from 'vitest';
import type { AccountDTO, AppEvent } from '@af/shared';
import { applySnapshot, initialState, reduce, withItems, switchNoticeText } from '../src/state/reduce.ts';

const acc = (over: Partial<AccountDTO> = {}): AccountDTO => ({ id: 'default', vendor: 'claude', label: 'Mặc định', email: 'a@x', plan: 'pro', isDefault: true,
  loggedIn: true, loginPending: false, sortOrder: 0, fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false, ...over });
const ev = (seq: number, body: object) => ({ ...body, seq, at: 'x' }) as AppEvent;

describe('accounts in the UI state', () => {
  it('hydrates accounts and settings from the snapshot', () => {
    const s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], lastSeq: 3, accounts: [acc()], settings: { activeAccountId: 'default', autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' as const } });
    expect(s.accounts.default.email).toBe('a@x');
    expect(s.settings).toEqual({ activeAccountId: 'default', autoSwitch: true, activeCodexAccountId: null, defaultVendor: 'claude' as const });
  });
  it('applies account.updated / account.removed / settings.updated', () => {
    let s = reduce(initialState, ev(1, { t: 'account.updated', account: acc({ id: 'b', label: 'B' }) }));
    expect(s.accounts.b.label).toBe('B');
    s = reduce(s, ev(2, { t: 'settings.updated', settings: { activeAccountId: 'b', autoSwitch: false, activeCodexAccountId: null, defaultVendor: 'claude' as const } }));
    expect(s.settings).toEqual({ activeAccountId: 'b', autoSwitch: false, activeCodexAccountId: null, defaultVendor: 'claude' as const });
    s = reduce(s, ev(3, { t: 'account.removed', accountId: 'b' }));
    expect(s.accounts.b).toBeUndefined();
  });
  it('turns account.switched into a notice chat item', () => {
    const s = withItems(initialState, 's1', [ev(5, { t: 'account.switched', sessionId: 's1', fromLabel: 'A', toLabel: 'B', window: 'five_hour' })]);
    expect(s.items.s1).toEqual([{ kind: 'notice', seq: 5, text: 'Đã chuyển sang B vì A hết limit 5h' }]);
  });
  it('turns account.expired into a notice chat item', () => {
    const s = withItems(initialState, 's1', [ev(6, { t: 'account.expired', sessionId: 's1', accountId: 'a', label: 'A' })]);
    expect(s.items.s1).toEqual([{ kind: 'notice', seq: 6, text: '⚠ Account A hết hạn đăng nhập — bấm Đăng nhập lại' }]);
  });
  it('words the notice per window', () => {
    expect(switchNoticeText({ fromLabel: 'A', toLabel: 'B', window: 'seven_day' })).toBe('Đã chuyển sang B vì A hết limit tuần');
    expect(switchNoticeText({ fromLabel: 'A', toLabel: 'B', window: null })).toBe('Đã chuyển sang B vì A hết limit');
  });
});
