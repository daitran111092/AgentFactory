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

function gateInteraction(over: Partial<Interaction> = {}): Interaction {
  return {
    id: 'i1', projectId: 'p', sessionId: null, sliceId: 'p:SLICE-main', agentRef: null,
    kind: 'gate',
    payload: { kind: 'gate', text: 'Proceed to construction?', options: ['approve', 'reject'], source: 'x' },
    status: 'pending', answer: null, createdAt: 'x', answeredAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Api.answer).mockResolvedValue({ ...gateInteraction(), status: 'answered', sessionId: 's1' });
});

afterEach(() => {
  cleanup();
  store.set(() => initialState);
});

// Inbox cards default to collapsed (show only project/slice/question); tests that touch options,
// notes, or actions need to expand first. Kept as a helper so intent is explicit at each call site.
function expand(index = 0) {
  fireEvent.click(screen.getAllByTestId('card-toggle')[index]);
}

describe('InteractionCard (gate)', () => {
  it('renders a note textarea above the option buttons', () => {
    render(<InteractionCard interaction={gateInteraction()} onOpenSession={() => {}} />);
    expand();
    expect(screen.getByTestId('gate-note')).toBeInTheDocument();
    expect(screen.getByText('approve')).toBeInTheDocument();
    expect(screen.getByText('reject')).toBeInTheDocument();
  });

  it('collapses by default, showing only project/slice/question — no options or note', () => {
    render(<InteractionCard interaction={gateInteraction()} onOpenSession={() => {}} />);
    expect(screen.getByText('Proceed to construction?')).toBeInTheDocument();
    expect(screen.queryByTestId('gate-note')).toBeNull();
    expect(screen.queryByText('approve')).toBeNull();
    expect(screen.queryByText('reject')).toBeNull();
    expect(screen.getByTestId('card-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  it('sends the choice with the trimmed note when one was typed', async () => {
    render(<InteractionCard interaction={gateInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.change(screen.getByTestId('gate-note'), { target: { value: '  thiếu test  ' } });
    fireEvent.click(screen.getByText('reject'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'gate', choice: 'reject', note: 'thiếu test' }));
  });

  it('omits note when the textarea is left empty', async () => {
    render(<InteractionCard interaction={gateInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByText('approve'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'gate', choice: 'approve', note: undefined }));
  });

  it('omits note when the textarea is only whitespace', async () => {
    render(<InteractionCard interaction={gateInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.change(screen.getByTestId('gate-note'), { target: { value: '   ' } });
    fireEvent.click(screen.getByText('approve'));
    await waitFor(() => expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'gate', choice: 'approve', note: undefined }));
  });

  it('pushes a Vietnamese-prefixed global notice when the response carries routeError', async () => {
    vi.mocked(Api.answer).mockResolvedValue({ ...gateInteraction(), status: 'answered', routeError: 'Session not found' });
    render(<><InteractionCard interaction={gateInteraction()} onOpenSession={() => {}} /><Notices /></>);
    expand();
    fireEvent.click(screen.getByText('approve'));
    await waitFor(() => expect(screen.getByTestId('notice')).toBeInTheDocument());
    expect(screen.getByText('Could not send to the session: Session not found')).toBeInTheDocument();
  });
});

describe('routeError notice survives the card being removed', () => {
  it('the notice stays visible after an interaction.resolved event removes the inbox card', async () => {
    const gate = gateInteraction();
    store.set((s) => ({ ...s, interactions: { [gate.id]: gate } }));
    vi.mocked(Api.answer).mockResolvedValue({ ...gate, status: 'answered', routeError: 'Session not found' });

    render(<><Pending /><Notices /></>);
    expect(screen.getByTestId('inbox-card')).toBeInTheDocument();

    expand();
    fireEvent.click(screen.getByText('approve'));
    await waitFor(() => expect(screen.getByTestId('notice')).toBeInTheDocument());

    // Simulate the daemon's interaction.resolved event, which the real flow can deliver
    // before (or independently of) the routing-failure response above — the reducer removes
    // the interaction, and the host stops rendering its card. Wrapped in act() since this is an
    // out-of-band store mutation, not one driven by a fireEvent.
    act(() => {
      store.set((s) => reduce(s, {
        t: 'interaction.resolved',
        interaction: { ...gate, status: 'answered', answer: { kind: 'gate', choice: 'approve' } },
        seq: 1, at: 'now',
      }));
    });

    expect(screen.queryByTestId('inbox-card')).toBeNull();
    expect(screen.getByTestId('notice')).toBeInTheDocument();
    expect(screen.getByText('Could not send to the session: Session not found')).toBeInTheDocument();
  });

  it('dismissing the notice removes it', async () => {
    const gate = gateInteraction();
    store.set((s) => ({ ...s, interactions: { [gate.id]: gate } }));
    vi.mocked(Api.answer).mockResolvedValue({ ...gate, status: 'answered', routeError: 'boom' });

    render(<><Pending /><Notices /></>);
    expand();
    fireEvent.click(screen.getByText('approve'));
    await waitFor(() => expect(screen.getByTestId('notice')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('Dismiss notice'));
    expect(screen.queryByTestId('notice')).toBeNull();
  });
});

describe('InteractionCard (gate) — I6 context', () => {
  it('shows the project name, slice localId and the source path as text', () => {
    store.set((s) => ({
      ...s,
      projects: { p: { id: 'p', root: '/r/web-portal', name: 'web-portal', aidlc: 'v0.8', visible: true, createdAt: '' } },
      slices: {
        byId: { 'p:SLICE-main': {
          id: 'p:SLICE-main', localId: 'SLICE-main', projectId: 'p', title: 'SLICE-main', lifecycle: 'unknown', lifecycleRaw: '',
          currentStage: 'S14c', nextHumanGate: null, components: [], branch: null, source: '/r/web-portal/aidlc-docs/aidlc-state.md', hasPendingGate: true,
        } },
        byProject: { p: ['p:SLICE-main'] },
      },
    }));
    render(<InteractionCard interaction={gateInteraction({ payload: { kind: 'gate', text: 'Go?', options: ['approve', 'reject'], source: '/r/web-portal/aidlc-docs/aidlc-state.md#current-position' } })} onOpenSession={() => {}} />);
    const card = screen.getByTestId('inbox-card');
    expect(card).toHaveTextContent('web-portal');
    expect(screen.getByTestId('gate-slice')).toHaveTextContent('SLICE-main');
    // source path lives inside the collapsed body — expand to reveal it.
    expand();
    expect(screen.getByTestId('gate-source')).toHaveTextContent('/r/web-portal/aidlc-docs/aidlc-state.md#current-position');
    expect(card).not.toHaveTextContent(/^Session/);
  });

  it('falls back to the localId from sliceId when the slice is not in the store', () => {
    render(<InteractionCard interaction={gateInteraction({ sliceId: 'p:SLICE-X' })} onOpenSession={() => {}} />);
    expect(screen.getByTestId('gate-slice')).toHaveTextContent('SLICE-X');
  });
});

function planInteraction(over: Partial<Interaction> = {}): Interaction {
  return {
    id: 'i-plan', projectId: 'p', sessionId: 's1', sliceId: null, agentRef: 'main', kind: 'permission',
    payload: { kind: 'permission', toolName: 'ExitPlanMode', input: { plan: '## Kế hoạch\n\n1. Đọc `risk.ts`\n2. Sửa hàm tính điểm' }, toolUseId: 't-plan' },
    status: 'pending', answer: null, createdAt: '2026-09-28T10:00:00Z', answeredAt: null, ...over,
  };
}
const planSession: SessionDTO = {
  id: 's1', projectId: 'p', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'waiting', title: 'Plan it',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'plan', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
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
    expect(screen.getByTestId('plan-approve-edits')).toHaveTextContent('Approve, auto-edit files');
    expect(screen.getByTestId('plan-approve-manual')).toHaveTextContent('Approve, ask each step');
    expect(screen.getByTestId('plan-keep-planning')).toHaveTextContent('Not yet, keep planning');
    expect(screen.queryByTestId('allow')).toBeNull();
    expect(screen.queryByTestId('allow-always')).toBeNull();
  });

  it('"Approve, auto-edit files" answers allow, then switches the session to acceptEdits', async () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-edits'));
    await waitFor(() => expect(Api.updateSettings).toHaveBeenCalledWith('s1', { permissionMode: 'acceptEdits' }));
    expect(Api.answer).toHaveBeenCalledWith('i-plan', { kind: 'permission', decision: 'allow' });
    expect(vi.mocked(Api.answer).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(Api.updateSettings).mock.invocationCallOrder[0]);
    await waitFor(() => expect(store.get().sessions.s1.permissionMode).toBe('acceptEdits'));
  });

  it('"Approve, ask each step" answers allow, then switches the session to default', async () => {
    render(<InteractionCard interaction={planInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByTestId('plan-approve-manual'));
    await waitFor(() => expect(Api.updateSettings).toHaveBeenCalledWith('s1', { permissionMode: 'default' }));
    expect(Api.answer).toHaveBeenCalledWith('i-plan', { kind: 'permission', decision: 'allow' });
  });

  it('"Not yet, keep planning" denies with the note and leaves the mode alone', async () => {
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
    await waitFor(() => expect(screen.getByTestId('notice')).toHaveTextContent("Couldn't change the mode: claude did not apply the change: timeout"));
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
    await waitFor(() => expect(screen.getByTestId('notice')).toHaveTextContent(/Couldn't change the mode/));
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
    expect(screen.getByTestId('plan-body')).toHaveTextContent('Claude did not send any plan content.');
  });
});

describe('InteractionCard (spawn)', () => {
  const spawnInteraction = (): Interaction => gateInteraction({
    kind: 'spawn' as Interaction['kind'],
    payload: { kind: 'spawn', projectId: 'p2', projectName: 'Proj Two', title: 'Fix login', prompt: 'do the thing', permissionMode: 'acceptEdits' },
  } as Partial<Interaction>);

  it('renders project, title, prompt and mode default', () => {
    render(<InteractionCard interaction={spawnInteraction()} onOpenSession={() => {}} />);
    expand();
    expect(screen.getByTestId('spawn-project')).toHaveTextContent('Proj Two');
    expect(screen.getByTestId('spawn-title')).toHaveTextContent('Fix login');
    expect(screen.getByTestId('spawn-prompt')).toHaveTextContent('do the thing');
    expect(screen.getByTestId('spawn-mode')).toHaveValue('acceptEdits');
  });

  it('Create & run with no edits sends only the decision', () => {
    render(<InteractionCard interaction={spawnInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByRole('button', { name: 'Create & run' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn', decision: 'create' });
  });

  it('sends the edited prompt and changed mode', () => {
    render(<InteractionCard interaction={spawnInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    fireEvent.change(screen.getByTestId('spawn-prompt-edit'), { target: { value: 'new prompt' } });
    fireEvent.change(screen.getByTestId('spawn-mode'), { target: { value: 'plan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create & run' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn', decision: 'create', prompt: 'new prompt', permissionMode: 'plan' });
  });

  it('Deny sends deny', () => {
    render(<InteractionCard interaction={spawnInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn', decision: 'deny' });
  });

  it('disables Create & run when the edited prompt is blank', () => {
    render(<InteractionCard interaction={spawnInteraction()} onOpenSession={() => {}} />);
    expand();
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    fireEvent.change(screen.getByTestId('spawn-prompt-edit'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Create & run' })).toBeDisabled();
  });

  it('keeps an unknown payload mode as an option', () => {
    const base = spawnInteraction();
    render(<InteractionCard interaction={{ ...base, payload: { ...(base.payload as object), permissionMode: 'weird' } } as Interaction} onOpenSession={() => {}} />);
    expand();
    expect(screen.getByTestId('spawn-mode')).toHaveValue('weird');
  });
});

describe('InteractionCard (spawn_batch)', () => {
  const row = (n: number, over: object = {}) => ({ projectId: 'p2', projectName: `Proj ${n}`, title: `Task ${n}`, prompt: `prompt ${n}`, items: [`a${n}`, `b${n}`], vendor: 'claude', permissionMode: 'default', ...over });
  const batch = (rows = [row(0), row(1), row(2)]): Interaction => gateInteraction({
    kind: 'spawn_batch' as Interaction['kind'], payload: { kind: 'spawn_batch', rows },
  } as Partial<Interaction>);
  const mount = (i = batch()) => { render(<InteractionCard interaction={i} onOpenSession={() => {}} />); expand(); };

  it('renders the header and N rows', () => {
    mount();
    expect(screen.getAllByTestId('batch-row')).toHaveLength(3);
    expect(screen.getByTestId('batch-title')).toHaveTextContent('Split into 3 sessions');
    expect(screen.getAllByTestId('batch-row')[1]).toHaveTextContent('Task 1');
    expect(screen.getAllByTestId('batch-row')[1]).toHaveTextContent('Proj 1');
    expect(screen.getByRole('button', { name: 'Create & run (3)' })).toBeEnabled();
  });

  it('hides the items toggle when a row has no items', () => {
    mount(batch([row(0, { items: [] }), row(1)]));
    const rs = screen.getAllByTestId('batch-row');
    expect(rs[0].querySelector('[data-testid="batch-items-toggle"]')).toBeNull();
    expect(rs[1].querySelector('[data-testid="batch-items-toggle"]')).not.toBeNull();
  });

  it('shows the item list on expand', () => {
    mount();
    const r = screen.getAllByTestId('batch-row')[0];
    expect(r).not.toHaveTextContent('a0');
    fireEvent.click(r.querySelector('[data-testid="batch-items-toggle"]')!);
    expect(r).toHaveTextContent('a0');
    expect(r).toHaveTextContent('b0');
  });

  it('unchanged create sends rows: []', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Create & run (3)' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn_batch', decision: 'create', rows: [] });
  });

  it('unchecking a row updates the count and sends include:false', () => {
    mount();
    fireEvent.click(screen.getAllByTestId('batch-include')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Create & run (2)' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn_batch', decision: 'create', rows: [{ index: 1, include: false }] });
  });

  it('edited prompt and mode are carried for that row only', () => {
    mount();
    const r = screen.getAllByTestId('batch-row')[0];
    fireEvent.click(r.querySelector('[data-testid="batch-prompt-toggle"]')!);
    fireEvent.change(screen.getByTestId('batch-prompt-edit'), { target: { value: 'new' } });
    fireEvent.change(r.querySelector('[data-testid="batch-mode"]')!, { target: { value: 'plan' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create & run (3)' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: true, prompt: 'new', permissionMode: 'plan' }] });
  });

  it('disabled when every row is unchecked', () => {
    mount();
    screen.getAllByTestId('batch-include').forEach((c) => fireEvent.click(c));
    expect(screen.getByRole('button', { name: 'Create & run (0)' })).toBeDisabled();
  });

  it('disabled when a checked row has a blank prompt, but not if that row is unchecked', () => {
    mount();
    const r = screen.getAllByTestId('batch-row')[0];
    fireEvent.click(r.querySelector('[data-testid="batch-prompt-toggle"]')!);
    fireEvent.change(screen.getByTestId('batch-prompt-edit'), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Create & run (3)' })).toBeDisabled();
    fireEvent.click(screen.getAllByTestId('batch-include')[0]);
    expect(screen.getByRole('button', { name: 'Create & run (2)' })).toBeEnabled();
  });

  it('clamps the prompt and keeps an unknown mode', () => {
    mount(batch([row(0, { permissionMode: 'weird' })]));
    expect(screen.getByTestId('batch-prompt')).toHaveStyle({ overflow: 'hidden' });
    expect(screen.getByTestId('batch-mode')).toHaveValue('weird');
  });

  it('has no vendor selector', () => {
    mount();
    expect(screen.queryByLabelText(/vendor/i)).toBeNull();
  });

  it('Deny sends deny with no rows', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(Api.answer).toHaveBeenCalledWith('i1', { kind: 'spawn_batch', decision: 'deny', rows: [] });
  });
});
