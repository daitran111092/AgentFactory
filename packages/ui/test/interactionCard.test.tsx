// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import type { Interaction, SessionDTO } from '@af/shared';
import { InteractionCard } from '../src/components/InteractionCard.tsx';
import { Notices } from '../src/components/Notices.tsx';
import { Api, ApiError } from '../src/api.ts';
import { store, useStore } from '../src/state/store.ts';
import { initialState, reduce } from '../src/state/reduce.ts';
import { applySettings } from '../src/state/settings.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, answer: vi.fn(), updateSettings: vi.fn() } };
});

/** Minimal host: renders a card per pending interaction, as the chat's pending block does. */
function Pending() {
  const interactions = useStore((s) => s.interactions);
  return <>{Object.values(interactions).map((i) => <InteractionCard key={i.id} interaction={i} onOpenSession={() => {}} />)}</>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Api.answer).mockResolvedValue({} as Interaction);
});

afterEach(() => {
  cleanup();
  store.set(() => initialState);
});

// Inbox cards default to collapsed (show only project/question); tests that touch options,
// notes, or actions need to expand first. Kept as a helper so intent is explicit at each call site.
function expand(index = 0) {
  fireEvent.click(screen.getAllByTestId('card-toggle')[index]);
}

function planInteraction(over: Partial<Interaction> = {}): Interaction {
  return {
    id: 'i-plan', projectId: 'p', sessionId: 's1', agentRef: 'main', kind: 'permission',
    payload: { kind: 'permission', toolName: 'ExitPlanMode', input: { plan: '## Kế hoạch\n\n1. Đọc `risk.ts`\n2. Sửa hàm tính điểm' }, toolUseId: 't-plan' },
    status: 'pending', answer: null, createdAt: '2026-09-28T10:00:00Z', answeredAt: null, ...over,
  };
}
const planSession: SessionDTO = {
  id: 's1', projectId: 'p', cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'waiting', title: 'Plan it',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'plan', effort: null, favorite: false, needsReview: false,
  accountId: null,
  createdAt: '2026-09-28T10:00:00.000Z', updatedAt: '2026-09-28T10:00:00.000Z',
};

describe('InteractionCard (ExitPlanMode) — plan approval', () => {
  beforeEach(() => {
    store.set((s) => ({ ...s, sessions: { s1: planSession } }));
    vi.mocked(Api.answer).mockResolvedValue({ ...planInteraction(), status: 'answered' });
    vi.mocked(Api.updateSettings).mockImplementation(async (_id, patch) => ({
      session: { ...planSession, ...patch, updatedAt: '2026-09-28T10:00:05.000Z' } as SessionDTO, appliesOnRestart: false,
    }));
  });

  it('renders the plan as markdown with three choices instead of the generic permission buttons', () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    expect(screen.getByTestId('plan-body').querySelector('h2')).toHaveTextContent('Kế hoạch');
    expect(screen.getByTestId('plan-body').querySelector('ol')).toBeInTheDocument();
    expect(screen.getByTestId('plan-approve-edits')).toHaveTextContent('Duyệt, tự sửa file');
    expect(screen.getByTestId('plan-approve-manual')).toHaveTextContent('Duyệt, hỏi từng bước');
    expect(screen.getByTestId('plan-keep-planning')).toHaveTextContent('Chưa, tiếp tục lập kế hoạch');
    expect(screen.queryByTestId('allow')).toBeNull();
    expect(screen.queryByTestId('allow-always')).toBeNull();
  });

  it('"Duyệt, tự sửa file" answers allow, then switches the session to acceptEdits', async () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-edits'));
    await waitFor(() => expect(Api.updateSettings).toHaveBeenCalledWith('s1', { permissionMode: 'acceptEdits' }));
    expect(Api.answer).toHaveBeenCalledWith('i-plan', { kind: 'permission', decision: 'allow' });
    expect(vi.mocked(Api.answer).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(Api.updateSettings).mock.invocationCallOrder[0]);
    await waitFor(() => expect(store.get().sessions.s1.permissionMode).toBe('acceptEdits'));
  });

  it('"Duyệt, hỏi từng bước" answers allow, then switches the session to default', async () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-manual'));
    await waitFor(() => expect(Api.updateSettings).toHaveBeenCalledWith('s1', { permissionMode: 'default' }));
    expect(Api.answer).toHaveBeenCalledWith('i-plan', { kind: 'permission', decision: 'allow' });
  });

  it('"Chưa, tiếp tục lập kế hoạch" denies with the note and leaves the mode alone', async () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.change(screen.getByTestId('plan-note'), { target: { value: '  thêm bước viết test  ' } });
    fireEvent.click(screen.getByTestId('plan-keep-planning'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalledWith('i-plan', { kind: 'permission', decision: 'deny', message: 'thêm bước viết test' }));
    expect(Api.updateSettings).not.toHaveBeenCalled();
  });

  it('without a note the denial still tells Claude to keep planning', async () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-keep-planning'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalledWith('i-plan', { kind: 'permission', decision: 'deny', message: 'Not approved yet: keep planning and present a revised plan.' }));
  });

  it('a failed mode switch after approval shows a notice and does not undo the answer', async () => {
    vi.mocked(Api.updateSettings).mockRejectedValue(new ApiError(502, 'claude did not apply the change: timeout'));
    render(<><InteractionCard interaction={planInteraction()} onOpenSession={() => {}} /><Notices /></>);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-edits'));
    await waitFor(() => expect(screen.getByTestId('notice')).toHaveTextContent('Không đổi được chế độ: claude did not apply the change: timeout'));
    expect(Api.answer).toHaveBeenCalledTimes(1);
  });

  it('pushes a Vietnamese notice instead of a second PATCH when a settings change starts while the answer is in flight (final review Minor 2)', async () => {
    let resolveAnswer!: (v: Awaited<ReturnType<typeof Api.answer>>) => void;
    vi.mocked(Api.answer).mockImplementation(() => new Promise((resolve) => { resolveAnswer = resolve; }));
    let resolveSettings!: (v: { session: SessionDTO; appliesOnRestart: boolean }) => void;
    vi.mocked(Api.updateSettings).mockImplementation(() => new Promise((resolve) => { resolveSettings = resolve; }));

    render(<><InteractionCard interaction={planInteraction()} onOpenSession={() => {}} /><Notices /></>);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-edits'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalled());

    // An unrelated settings change (e.g. the chat header's effort select) starts for this same
    // session while the plan answer is still in flight — exactly the race Minor 2 describes.
    const inFlight = applySettings('s1', { effort: 'high' });
    expect(Api.updateSettings).toHaveBeenCalledTimes(1);

    resolveAnswer({ ...planInteraction(), status: 'answered' });
    await waitFor(() => expect(screen.getByTestId('notice')).toHaveTextContent(/Không đổi được chế độ/));
    // approvePlan saw the in-flight change and did not fire its own PATCH.
    expect(Api.updateSettings).toHaveBeenCalledTimes(1);

    resolveSettings({ session: { ...planSession, effort: 'high' }, appliesOnRestart: false });
    await inFlight;
  });

  it('an answer that fails (409: answered elsewhere) does not switch the mode', async () => {
    vi.mocked(Api.answer).mockRejectedValue(new ApiError(409, 'Already answered'));
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-edits'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(Api.updateSettings).not.toHaveBeenCalled();
  });

  it('the three choices stay disabled while the mode-switch PATCH is in flight (carried from Task 4 review)', async () => {
    let resolveSettings!: (v: { session: SessionDTO; appliesOnRestart: boolean }) => void;
    vi.mocked(Api.updateSettings).mockImplementation(() => new Promise((resolve) => { resolveSettings = resolve; }));
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-edits'));
    // The answer resolves (clearing the card's own local `busy`) well before the settings PATCH does.
    await waitFor(() => expect(Api.answer).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('plan-approve-edits')).toBeDisabled());
    expect(screen.getByTestId('plan-approve-manual')).toBeDisabled();
    expect(screen.getByTestId('plan-keep-planning')).toBeDisabled();
    resolveSettings({ session: { ...planSession, permissionMode: 'acceptEdits' }, appliesOnRestart: false });
    await waitFor(() => expect(screen.getByTestId('plan-approve-edits')).not.toBeDisabled());
    expect(screen.getByTestId('plan-approve-manual')).not.toBeDisabled();
    expect(screen.getByTestId('plan-keep-planning')).not.toBeDisabled();
  });

  it('an empty plan still renders a placeholder', () => {
    render(<InteractionCard interaction={planInteraction({ payload: { kind: 'permission', toolName: 'ExitPlanMode', input: {}, toolUseId: null } })} onOpenSession={() => {}} />);
    expand();
    expect(screen.getByTestId('plan-body')).toHaveTextContent('Claude không gửi nội dung kế hoạch.');
  });
});
