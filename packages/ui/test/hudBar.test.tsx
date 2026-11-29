// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { AccountDTO } from '@af/shared';
import { HudBar } from '../src/components/HudBar.tsx';
import { session } from './helpers/world.ts';

afterEach(cleanup);
const acc = (over: Partial<AccountDTO> = {}): AccountDTO => ({ id: 'a', vendor: 'claude', label: 'a', email: null, plan: 'pro', isDefault: true, loggedIn: true, loginPending: false, sortOrder: 0,
  fiveHour: { used: 0.37, resetsAt: new Date(Date.now() + 3600_000).toISOString() }, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false, ...over });

describe('HudBar', () => {
  it('shows ctx %, tokens, cost, 5h % and model', () => {
    const s = { ...session('s1'), ctxUsed: 84_000, ctxWindow: 200_000, tokensIn: 12_300, tokensOut: 4_100, costUsd: 1.23, model: 'opus-4' };
    render(<HudBar session={s} account={acc()} />);
    const hud = screen.getByTestId('hud-bar');
    expect(hud).toHaveTextContent('CTX 42%');
    expect(hud).toHaveTextContent('in 12.3k / out 4.1k');
    expect(hud).toHaveTextContent('$1.23');
    expect(hud).toHaveTextContent('5h 37%');
    expect(hud).toHaveTextContent('opus-4');
  });
  it('hides missing fields and never shows NaN', () => {
    render(<HudBar session={{ ...session('s1'), ctxUsed: null, ctxWindow: null, tokensIn: 0, tokensOut: 0, costUsd: NaN }} account={null} />);
    const hud = screen.getByTestId('hud-bar');
    expect(hud).not.toHaveTextContent('NaN');
    expect(hud).not.toHaveTextContent('CTX');
    expect(hud).not.toHaveTextContent('5h');
    expect(hud).not.toHaveTextContent('$');
  });
  it('hides 5h when the account has no usage', () => {
    render(<HudBar session={session('s1')} account={acc({ fiveHour: null })} />);
    expect(screen.getByTestId('hud-bar')).not.toHaveTextContent('5h');
  });
  it('colours CTX by level', () => {
    const { rerender } = render(<HudBar session={{ ...session('s1'), ctxUsed: 150_000, ctxWindow: 200_000 }} account={null} />);
    expect(screen.getByTestId('hud-ctx')).toHaveClass('warn');
    rerender(<HudBar session={{ ...session('s1'), ctxUsed: 180_000, ctxWindow: 200_000 }} account={null} />);
    expect(screen.getByTestId('hud-ctx')).toHaveClass('bad');
  });
  it('hides CTX when the window is unknown', () => {
    render(<HudBar session={{ ...session('s1'), ctxUsed: 62_000, ctxWindow: null }} account={null} />);
    expect(screen.queryByTestId('hud-ctx')).toBeNull();
  });
});
