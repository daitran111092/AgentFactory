// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { SessionDTO, SessionSettingsPatch } from '@af/shared';

vi.mock('../src/state/connection.ts', () => ({ connect: () => () => {}, loadSession: () => Promise.resolve() }));
vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, updateSettings: vi.fn(), send: vi.fn() } };
});

import { Api, ApiError } from '../src/api.ts';
import { store, useStore } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { SessionControls } from '../src/components/SessionControls.tsx';
import { ChatView } from '../src/components/ChatView.tsx';
import { Notices } from '../src/components/Notices.tsx';
import { session, uiState } from './helpers/world.ts';

const T0 = '2026-09-28T10:00:00.000Z';
let n = 0;
/** Mimics the daemon: the stored session with the patch applied and a newer updatedAt. */
const accept = async (id: string, patch: SessionSettingsPatch) => ({
  session: { ...store.get().sessions[id], ...patch, updatedAt: new Date(Date.parse(T0) + ++n * 1000).toISOString() } as SessionDTO,
  appliesOnRestart: false,
});
/** A promise this test controls the settling of — to hold a PATCH "in flight" on demand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
const seed = (over: Partial<SessionDTO> = {}) => store.set(() => uiState({ sessions: [session('s1', { updatedAt: T0, ...over })] }));
function Live() { const s = useStore((st) => st.sessions.s1); return <SessionControls session={s} />; }
const select = (id: string) => screen.getByTestId(id) as HTMLSelectElement;

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn(); // jsdom: ChatView autoscroll
});
afterEach(() => { cleanup(); store.set(() => initialState); });

describe('SessionControls', () => {
  it('shows the session mode and effort', () => {
    seed({ permissionMode: 'plan', effort: 'high' });
    render(<Live />);
    expect(select('mode-select')).toHaveValue('plan');
    expect(select('effort-select')).toHaveValue('high');
    expect([...select('mode-select').options].map((o) => o.textContent)).toEqual(['Thủ công', 'Tự sửa file', 'Lập kế hoạch', 'Tự động']);
    expect([...select('effort-select').options].map((o) => o.textContent)).toEqual(['Mặc định', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('changing the mode PATCHes and keeps the new value', async () => {
    seed();
    vi.mocked(Api.updateSettings).mockImplementation(accept);
    render(<Live />);
    fireEvent.change(select('mode-select'), { target: { value: 'acceptEdits' } });
    await waitFor(() => expect(store.get().sessions.s1.permissionMode).toBe('acceptEdits'));
    expect(Api.updateSettings).toHaveBeenCalledWith('s1', { permissionMode: 'acceptEdits' });
    expect(select('mode-select')).toHaveValue('acceptEdits');
  });

  it('a failed change pushes a notice and the select falls back to the stored value', async () => {
    seed();
    vi.mocked(Api.updateSettings).mockRejectedValue(new ApiError(502, 'claude did not apply the change: timeout'));
    render(<><Live /><Notices /></>);
    fireEvent.change(select('mode-select'), { target: { value: 'plan' } });
    await waitFor(() => expect(screen.getByTestId('notice')).toHaveTextContent('Không đổi được chế độ: claude did not apply the change: timeout'));
    expect(select('mode-select')).toHaveValue('default');
    expect(select('mode-select')).not.toBeDisabled();
  });

  it('effort "Mặc định" sends null; appliesOnRestart is explained in a notice', async () => {
    seed({ effort: 'high' });
    vi.mocked(Api.updateSettings).mockImplementation(async (id, patch) => ({ ...(await accept(id, patch)), appliesOnRestart: true }));
    render(<><Live /><Notices /></>);
    fireEvent.change(select('effort-select'), { target: { value: '' } });
    await waitFor(() => expect(screen.getByTestId('notice')).toHaveTextContent('Effort "Mặc định" sẽ áp dụng từ lần khởi động sau của session.'));
    expect(Api.updateSettings).toHaveBeenCalledWith('s1', { effort: null });
    expect(select('effort-select')).toHaveValue('');
  });

  it('explains each mode with a title hint, including "Tự động" (final review Minor 5)', () => {
    seed();
    render(<Live />);
    const opts = [...select('mode-select').options];
    expect(opts.find((o) => o.value === 'auto')!.title).toBe('Claude tự quyết cho phép theo bộ phân loại của CLI; vẫn hỏi khi rủi ro.');
    expect(opts.find((o) => o.value === 'default')!.title).not.toBe('');
    expect(opts.find((o) => o.value === 'acceptEdits')!.title).not.toBe('');
    expect(opts.find((o) => o.value === 'plan')!.title).not.toBe('');
  });

  it('an unknown CLI mode is shown raw and cannot be picked back (Review Focus 1)', () => {
    seed({ permissionMode: 'bypassPermissions' });
    render(<Live />);
    expect(select('mode-select')).toHaveValue('bypassPermissions');
    const raw = [...select('mode-select').options].find((o) => o.value === 'bypassPermissions')!;
    expect(raw).toHaveTextContent('bypassPermissions');
    expect(raw.disabled).toBe(true);
    expect([...select('mode-select').options].filter((o) => !o.disabled).map((o) => o.value)).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
  });
});

describe('ChatView · Shift+Tab', () => {
  it('cycles Thủ công → Tự sửa file → Lập kế hoạch → Tự động → Thủ công without touching the text', async () => {
    seed();
    vi.mocked(Api.updateSettings).mockImplementation(accept);
    render(<ChatView sessionId="s1" />);
    expect(screen.getByTestId('session-controls')).toBeInTheDocument();
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'abc' } });
    for (const mode of ['acceptEdits', 'plan', 'auto', 'default']) {
      expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(false); // default prevented
      await waitFor(() => expect(select('mode-select')).toHaveValue(mode));
    }
    expect(input).toHaveValue('abc');
    expect(vi.mocked(Api.updateSettings).mock.calls.map(([, p]) => p.permissionMode)).toEqual(['acceptEdits', 'plan', 'auto', 'default']);
  });

  it('plain Tab is left alone (M3 rule)', () => {
    seed();
    render(<ChatView sessionId="s1" />);
    expect(fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Tab' })).toBe(true);
    expect(Api.updateSettings).not.toHaveBeenCalled();
  });
});

describe('SessionControls · shared in-flight guard (fix round 1)', () => {
  it('a select change while a Shift+Tab cycle is in flight is ignored: select stays disabled, no second PATCH', async () => {
    seed();
    const d = deferred<Awaited<ReturnType<typeof accept>>>();
    vi.mocked(Api.updateSettings).mockReturnValueOnce(d.promise);
    render(<ChatView sessionId="s1" />);
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Tab', shiftKey: true }); // starts the cycle
    expect(select('mode-select')).toBeDisabled();
    fireEvent.change(select('mode-select'), { target: { value: 'plan' } }); // ignored: a change is already in flight
    expect(Api.updateSettings).toHaveBeenCalledTimes(1);
    d.resolve(await accept('s1', { permissionMode: 'acceptEdits' }));
    await waitFor(() => expect(select('mode-select')).not.toBeDisabled());
    expect(select('mode-select')).toHaveValue('acceptEdits'); // the cycle's own change, not the ignored 'plan'
  });

  it('Shift+Tab while a select change is in flight is ignored: no second PATCH', async () => {
    seed();
    const d = deferred<Awaited<ReturnType<typeof accept>>>();
    vi.mocked(Api.updateSettings).mockReturnValueOnce(d.promise);
    render(<ChatView sessionId="s1" />);
    fireEvent.change(select('mode-select'), { target: { value: 'acceptEdits' } }); // starts the change
    expect(select('mode-select')).toBeDisabled();
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Tab', shiftKey: true }); // ignored: a change is already in flight
    expect(Api.updateSettings).toHaveBeenCalledTimes(1);
    d.resolve(await accept('s1', { permissionMode: 'acceptEdits' }));
    await waitFor(() => expect(select('mode-select')).not.toBeDisabled());
    expect(select('mode-select')).toHaveValue('acceptEdits');
  });
});
