// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react';
import type { ProjectDTO, Slice, SessionDTO, Interaction } from '@af/shared';
import { Sidebar } from '../src/components/Sidebar.tsx';
import { SessionRow } from '../src/components/SessionRow.tsx';
import { FAMILY_COLORS } from '../src/familyColors.ts';
import { initialState, type UiState } from '../src/state/reduce.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return {
    ...actual,
    Api: {
      ...actual.Api,
      patchSession: vi.fn().mockResolvedValue({}),
      dismissSession: vi.fn().mockResolvedValue(undefined),
    },
  };
});

function project(over: Partial<ProjectDTO> = {}): ProjectDTO {
  return { id: 'P', root: '/p', name: 'Playground', aidlc: 'v0.8', visible: true, createdAt: '', ...over };
}

function slice(id: string, projectId: string, over: Partial<Slice> = {}): Slice {
  return {
    id, localId: id.split(':')[1] ?? id, projectId, title: id.split(':')[1] ?? id,
    lifecycle: 'in-progress', lifecycleRaw: 'in-progress', currentStage: 'S3', nextHumanGate: null,
    components: [], branch: null, source: '', hasPendingGate: false, ...over,
  };
}

function session(over: Partial<SessionDTO> = {}): SessionDTO {
  return {
    id: 's1', projectId: 'P', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli',
    state: 'idle', title: 'a session', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
    accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
    createdAt: 'x', updatedAt: 'x', ...over,
  };
}

function state(over: Partial<UiState> = {}): UiState {
  return { ...initialState, ...over };
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function openTop(name: RegExp | string) {
  const h = screen.getByRole('button', { name: typeof name === 'string' ? new RegExp(name) : name });
  if (h.getAttribute('aria-expanded') === 'false') fireEvent.click(h);
}

describe('Sidebar tree', () => {
  it('has the Folder button (opens Add project) but no History button', () => {
    const onAddProject = vi.fn();
    render(<Sidebar state={state({})} dispatch={() => {}} onAddProject={onAddProject} />);
    fireEvent.click(screen.getByTestId('add-project'));
    expect(onAddProject).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('history-open')).toBeNull();
  });

  it('the skin crest sits outside the scrolling list, so it stays put while the list scrolls', async () => {
    const { applyTheme } = await import('../src/themes/index.ts');
    act(() => applyTheme('spidey'));
    const { container } = render(<div className="sidebar-wrap"><Sidebar state={state({})} dispatch={() => {}} /></div>);
    const badge = container.querySelector('.theme-badge');
    expect(badge).not.toBeNull();
    expect(badge!.closest('nav.sidebar')).toBeNull();
    expect(badge!.parentElement).toBe(container.querySelector('.sidebar-wrap'));
    act(() => applyTheme('shapez'));
  });

  it('empty tree hint points at the Folder button', () => {
    render(<Sidebar state={state({})} dispatch={() => {}} />);
    expect(screen.getByText(/Chưa có session\. Bấm '\+ Thư mục'/)).toBeInTheDocument();
  });

  it('renders projects; an aidlc project with slices shows no Zone/SLICE chrome', () => {
    const s = state({
      projects: { P: project({ aidlc: 'v1' }) },
      slices: {
        byId: { 'P:SLICE-M2': slice('P:SLICE-M2', 'P', { title: 'SLICE-M2', hasPendingGate: true }) },
        byProject: { P: ['P:SLICE-M2'] },
      },
      sessions: { s1: session({ id: 's1', title: 'in slice', sliceId: 'P:SLICE-M2' }) },
    });
    const { container } = render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    expect(screen.getByText('in slice')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/SLICE|Zone|v1/);
    expect(screen.queryByTestId('sidebar-slice')).toBeNull();
    expect(screen.queryByTestId('sidebar-hub')).toBeNull();
    expect(screen.queryByTestId('sidebar-zone')).toBeNull();
  });

  it('a project with no sessions or slices still toggles open to show "+ Session"', () => {
    render(<Sidebar state={state({ projects: { P: project() } })} dispatch={() => {}} />);
    const header = screen.getByRole('button', { name: /Playground/ });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('+ Session')).toBeNull();
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('+ Session')).toBeInTheDocument();
  });

  it('does not render a project with visible=false', () => {
    const s = state({ projects: { P: project({ visible: false }) } });
    render(<Sidebar state={s} dispatch={() => {}} />);
    expect(screen.queryByText('Playground')).toBeNull();
  });

  it('sessions with or without sliceId are all listed directly under the project; "+ Session" has no slice', () => {
    const dispatch = vi.fn();
    const s = state({
      projects: { P: project() },
      sessions: {
        unassigned: session({ id: 'unassigned', title: 'root session', sliceId: null }),
        nested: session({ id: 'nested', title: 'slice session', sliceId: 'P:A' }),
      },
    });
    render(<Sidebar state={s} dispatch={dispatch} />);
    openTop('Playground');
    expect(screen.getByText('root session')).toBeInTheDocument();
    expect(screen.getByText('slice session')).toBeInTheDocument();
    fireEvent.click(screen.getByText('+ Session'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'newSession', projectId: 'P' });
  });

  it('right-click on a project → Ẩn project confirms and dispatches hideProject', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', vi.fn(() => true));
    const s = state({ projects: { P: project() } });
    render(<Sidebar state={s} dispatch={dispatch} />);
    fireEvent.contextMenu(screen.getByText('Playground'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn project' }));
    expect(dispatch).toHaveBeenCalledWith({ type: 'hideProject', id: 'P' });
  });

  it('right-click on a project does nothing when the confirm dialog is declined', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', vi.fn(() => false));
    const s = state({ projects: { P: project() } });
    render(<Sidebar state={s} dispatch={dispatch} />);
    fireEvent.contextMenu(screen.getByText('Playground'));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('sorts favorite sessions above non-favorite (even suspended vs idle)', () => {
    // Freeze time so the isOld("Cũ hơn") bucket is deterministic — every session below is fresh.
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-29T12:00:00Z'));
    const s = state({
      projects: { P: project() },
      sessions: {
        a: session({ id: 'a', title: 'idle plain',    state: 'idle',      favorite: false, needsReview: false, updatedAt: '2026-09-29T11:00:00Z' }),
        b: session({ id: 'b', title: 'starred older', state: 'suspended', favorite: true,  updatedAt: '2026-09-29T10:00:00Z' }),
        c: session({ id: 'c', title: 'starred fresh', state: 'suspended', favorite: true,  updatedAt: '2026-09-29T11:30:00Z' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    const rows = screen.getAllByTestId('session-item');
    const titles = rows.map((r) => within(r).getByText(/starred|idle/).textContent);
    vi.useRealTimers();
    // Both stars come first, then the non-favorite. Within the stars, most-recently-updated first.
    expect(titles).toEqual(['starred fresh', 'starred older', 'idle plain']);
  });

  it('right-click on a session confirms and dispatches deleteSession', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', vi.fn(() => true));
    const s = state({
      projects: { P: project() },
      sessions: { s1: session({ id: 's1', title: 'kill me' }) },
    });
    render(<Sidebar state={s} dispatch={dispatch} />);
    openTop('Playground');
    fireEvent.contextMenu(screen.getByText('kill me'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Xoá session' }));
    expect(dispatch).toHaveBeenCalledWith({ type: 'deleteSession', id: 's1' });
  });

  it('no longer renders the account card (moved to the right column)', () => {
    render(<Sidebar state={{ ...initialState, hydrated: true }} dispatch={() => {}} />);
    expect(screen.queryByTestId('account-card')).toBeNull();
  });
});

describe('Sidebar · git branch', () => {
  it('shows the project branch in its header, full name on hover', () => {
    render(<Sidebar state={state({ projects: { P: project({ branch: 'feat/git-branch' }) } })} dispatch={() => {}} />);
    const chip = screen.getByTestId('project-branch');
    expect(chip).toHaveTextContent('feat/git-branch');
    expect(chip).toHaveAttribute('title', 'Nhánh Git: feat/git-branch');
  });

  it('shows no branch chip for a non-git project or before the daemon has read it', () => {
    render(<Sidebar state={state({ projects: { P: project({ branch: null }), Q: project({ id: 'Q', name: 'Other' }) } })} dispatch={() => {}} />);
    expect(screen.queryByTestId('project-branch')).toBeNull();
  });
});

describe('Sidebar — final-review fixes', () => {
  it('I4: a session bound to a slice that no longer exists still shows under its project', () => {
    const s = state({
      projects: { P: project() },
      sessions: { s1: session({ id: 's1', sliceId: 'P:SLICE-GONE', title: 'orphan session' }) },
      slices: { byId: { 'P:A': slice('P:A', 'P', { title: 'A' }) }, byProject: { P: ['P:A'] } },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    expect(screen.getByText('orphan session')).toBeInTheDocument();
  });

  it('I4: also when the project has no slices at all', () => {
    const s = state({
      projects: { P: project() },
      sessions: { s1: session({ id: 's1', sliceId: 'P:SLICE-GONE', title: 'orphan session' }) },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    expect(screen.getByText('orphan session')).toBeInTheDocument();
  });

  it('a collapsed project header shows ❓ when one of its sessions waits on you; others stay clear', () => {
    const s = state({
      projects: { P: project(), Q: project({ id: 'Q', name: 'Other', root: '/q' }) },
      sessions: { s1: session({ id: 's1', state: 'waiting' }) },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    const header = screen.getByText('Playground').closest('.project-header')!;
    expect(header.querySelector('[data-testid="project-attention"]')).not.toBeNull();
    const other = screen.getByText('Other').closest('.project-header')!;
    expect(other.querySelector('[data-testid="project-attention"]')).toBeNull();
  });

  it('❓ also follows an open question of a session', () => {
    const ask = {
      id: 'i1', projectId: 'P', sessionId: 's1', sliceId: null, agentRef: null,
      kind: 'question', payload: { kind: 'question', text: 'ok?', options: ['yes'] },
      status: 'pending', answer: null, createdAt: 'x', answeredAt: null,
    } as unknown as Interaction;
    const s = state({ projects: { P: project() }, sessions: { s1: session({ id: 's1' }) }, interactions: { i1: ask } });
    render(<Sidebar state={s} dispatch={() => {}} />);
    expect(screen.getByText('Playground').closest('.project-header')!.querySelector('[data-testid="project-attention"]')).not.toBeNull();
  });

  it('a session only awaiting your reply (👋) shows 👋 on the project, not ❓', () => {
    const lines = { s1: { awaiting: { station: 'plan', since: 'x', text: 'ok?' } } } as unknown as UiState['lines'];
    const s = state({ projects: { P: project() }, sessions: { s1: session({ id: 's1' }) }, lines });
    render(<Sidebar state={s} dispatch={() => {}} />);
    const header = screen.getByText('Playground').closest('.project-header')!;
    expect(header.querySelector('[data-testid="project-attention"]')).toBeNull();
    expect(header.querySelector('[data-testid="project-wave"]')).not.toBeNull();
  });

  it('project ❓ is the round "?" badge; its Clear all dismisses every flagged session of the project only', async () => {
    const api = await import('../src/api.ts');
    const dismiss = api.Api.dismissSession as ReturnType<typeof vi.fn>;
    dismiss.mockClear();
    const ask = {
      id: 'i1', projectId: 'P', sessionId: 's1', sliceId: null, agentRef: null,
      kind: 'question', payload: { kind: 'question', text: 'ok?', options: ['yes'] },
      status: 'pending', answer: null, createdAt: 'x', answeredAt: null,
    } as unknown as Interaction;
    const lines = { s2: { awaiting: { station: 'plan', since: 'x', text: 'ok?' } } } as unknown as UiState['lines'];
    const s = state({
      projects: { P: project() },
      sessions: { s1: session({ id: 's1' }), s2: session({ id: 's2', title: 'two' }), s3: session({ id: 's3', title: 'three' }) },
      interactions: { i1: ask }, lines,
    });
    const onDispatch = vi.fn();
    render(<Sidebar state={s} dispatch={onDispatch} />);
    const header = screen.getByText('Playground').closest('.project-header')!;
    const badge = header.querySelector('[data-testid="project-attention"]')!;
    expect(badge.textContent).toBe('?');
    expect(badge.className).toContain('ask');
    fireEvent.click(header.querySelector('[data-testid="project-attention-clear"]')!);
    expect(dismiss.mock.calls.map((c) => c[0]).sort()).toEqual(['s1', 's2']);
    expect(onDispatch).not.toHaveBeenCalled(); // clearing doesn't toggle the project
  });

  it('session Clear dismisses only that session and does not open it', async () => {
    const api = await import('../src/api.ts');
    const dismiss = api.Api.dismissSession as ReturnType<typeof vi.fn>;
    dismiss.mockClear();
    const lines = { s1: { awaiting: { station: 'plan', since: 'x', text: 'ok?' } } } as unknown as UiState['lines'];
    const onOpen = vi.fn();
    render(<SessionRow session={session({ id: 's1' })} selected={false} asking={false} onOpen={onOpen} line={lines.s1} />);
    fireEvent.click(screen.getByTestId('session-wave-clear'));
    expect(dismiss).toHaveBeenCalledWith('s1');
    expect(onOpen).not.toHaveBeenCalled();
    cleanup();
    render(<SessionRow session={session({ id: 's2' })} selected={false} asking onOpen={onOpen} />);
    fireEvent.click(screen.getByTestId('session-ask-clear'));
    expect(dismiss).toHaveBeenLastCalledWith('s2');
  });
});

describe('Sidebar · permission mode icon', () => {
  it('shows icon for known modes; no icon for default or unknown/unset CLI mode', () => {
    const s = state({
      projects: { P: project() },
      sessions: {
        a: session({ id: 'a', title: 'manual', permissionMode: 'default' }),
        b: session({ id: 'b', title: 'edits', permissionMode: 'acceptEdits' }),
        c: session({ id: 'c', title: 'planning', permissionMode: 'plan' }),
        d: session({ id: 'd', title: 'autopilot', permissionMode: 'auto' }),
        e: session({ id: 'e', title: 'raw', permissionMode: 'bypassPermissions' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    const icon = (title: string) =>
      within(screen.getByText(title).closest('[data-testid="session-item"]') as HTMLElement).queryByTestId('session-mode');
    // default → no icon
    expect(icon('manual')).toBeNull();
    // acceptEdits → ✎
    expect(icon('edits')?.textContent).toBe('✎');
    expect(icon('edits')?.getAttribute('title')).toBe('tự sửa file');
    // plan → 📋
    expect(icon('planning')?.textContent).toBe('📋');
    expect(icon('planning')?.getAttribute('title')).toBe('kế hoạch');
    // auto is not mapped → no icon
    expect(icon('autopilot')).toBeNull();
    // bypassPermissions → no icon
    expect(icon('raw')).toBeNull();
  });

  it('session row does NOT render STATE_LABEL text', () => {
    const s = state({
      projects: { P: project() },
      sessions: {
        s1: session({ id: 's1', title: 'my-session', state: 'running' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    const row = screen.getByText('my-session').closest('[data-testid="session-item"]') as HTMLElement;
    // STATE_LABEL for 'running' is 'Đang chạy' — must NOT appear in the row
    expect(within(row).queryByText('Đang chạy')).toBeNull();
    // State should be conveyed only via aria-label on the dot
    const dot = row.querySelector('.dot');
    expect(dot?.getAttribute('aria-label')).toBe('Đang chạy');
  });

  it('bypassPermissions session renders no .mode-icon', () => {
    const s = state({
      projects: { P: project() },
      sessions: {
        s1: session({ id: 's1', title: 'bypass-session', permissionMode: 'bypassPermissions' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    const row = screen.getByText('bypass-session').closest('[data-testid="session-item"]') as HTMLElement;
    expect(row.querySelector('.mode-icon')).toBeNull();
  });

  it('session with no permissionMode (default) renders no .mode-icon', () => {
    const s = state({
      projects: { P: project() },
      sessions: {
        s1: session({ id: 's1', title: 'default-session', permissionMode: 'default' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    const row = screen.getByText('default-session').closest('[data-testid="session-item"]') as HTMLElement;
    expect(row.querySelector('.mode-icon')).toBeNull();
  });
});

describe('SessionRow · rename UX', () => {
  let patchSession: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const api = await import('../src/api.ts');
    patchSession = api.Api.patchSession as ReturnType<typeof vi.fn>;
    patchSession.mockClear();
    patchSession.mockResolvedValue({});
  });

  it('double-click on .side-title enters edit mode with input containing current title', () => {
    const s = session({ id: 's1', title: 'my session' });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} />);
    const title = screen.getByText('my session');
    fireEvent.dblClick(title);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input).toBeInTheDocument();
    expect(input.value).toBe('my session');
  });

  it('pressing Enter commits the new title and calls Api.patchSession', async () => {
    const s = session({ id: 's1', title: 'old title' });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} />);
    fireEvent.dblClick(screen.getByText('old title'));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'new title' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(patchSession).toHaveBeenCalledWith('s1', { title: 'new title' });
  });

  it('pressing Escape cancels edit and does not call Api.patchSession', () => {
    const s = session({ id: 's1', title: 'original' });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} />);
    fireEvent.dblClick(screen.getByText('original'));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'changed' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(patchSession).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('original')).toBeInTheDocument();
  });
});

describe('SessionRow · favorite star', () => {
  let patchSession: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    const api = await import('../src/api.ts');
    patchSession = api.Api.patchSession as ReturnType<typeof vi.fn>;
    patchSession.mockClear();
    patchSession.mockResolvedValue({});
  });

  it('renders ☆ for a non-favorite and ★ for a favorite', () => {
    const nope = session({ id: 'a', title: 'nope', favorite: false });
    const { rerender } = render(<SessionRow session={nope} selected={false} asking={false} onOpen={() => {}} />);
    const btn = screen.getByTestId('session-fav');
    expect(btn.textContent).toBe('☆');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    rerender(<SessionRow session={session({ id: 'a', title: 'nope', favorite: true })} selected={false} asking={false} onOpen={() => {}} />);
    expect(screen.getByTestId('session-fav').textContent).toBe('★');
    expect(screen.getByTestId('session-fav').getAttribute('aria-pressed')).toBe('true');
  });

  it('click toggles: shows optimistic star and calls Api.patchSession with favorite=true', async () => {
    const s = session({ id: 's1', title: 't', favorite: false });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByTestId('session-fav')); });
    expect(patchSession).toHaveBeenCalledWith('s1', { favorite: true });
    expect(screen.getByTestId('session-fav').textContent).toBe('★');
  });

  it('click does NOT open the session (stops propagation)', () => {
    const s = session({ id: 's1', title: 't', favorite: false });
    const onOpen = vi.fn();
    render(<SessionRow session={s} selected={false} asking={false} onOpen={onOpen} />);
    fireEvent.click(screen.getByTestId('session-fav'));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('rolls back optimistic state when the request fails', async () => {
    patchSession.mockRejectedValueOnce(new Error('boom'));
    const s = session({ id: 's1', title: 't', favorite: false });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByTestId('session-fav')); });
    expect(screen.getByTestId('session-fav').textContent).toBe('☆');
  });
});

describe('SessionRow · right-click delete', () => {
  it('right-click confirms then calls onDelete', () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const onDelete = vi.fn();
    const s = session({ id: 's1', title: 'goodbye' });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} onDelete={onDelete} />);
    fireEvent.contextMenu(screen.getByText('goodbye'));
    expect(onDelete).toHaveBeenCalledWith('s1');
  });

  it('right-click does nothing when confirm is declined', () => {
    vi.stubGlobal('confirm', vi.fn(() => false));
    const onDelete = vi.fn();
    const s = session({ id: 's1', title: 'goodbye' });
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} onDelete={onDelete} />);
    fireEvent.contextMenu(screen.getByText('goodbye'));
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe('Sidebar · hubs and members are plain projects', () => {
  const hub = () => project({ id: 'H', root: '/h', name: 'ALPHA-Hub', aidlc: 'v1', hubName: 'ALPHA' });
  it('mixes hub, member and plain projects at level 1 sorted by name, with no aidlc badge', () => {
    const s = state({ projects: {
      H: hub(), P: project({ name: 'agent-factory' }),
      O: project({ id: 'O', root: '/web', name: 'Web Portal', memberOf: { hubId: 'H', mount: 'web-portal' } }),
    } });
    const { container } = render(<Sidebar state={s} dispatch={() => {}} />);
    expect(screen.getAllByTestId('sidebar-project').map((t) => t.querySelector('.name')!.textContent)).toEqual(['agent-factory', 'ALPHA-Hub', 'Web Portal']);
    expect(container.textContent).not.toMatch(/v0\.8|v1/);
  });

  it('open state survives a remount (localStorage)', () => {
    const s = state({ projects: { P: project() } });
    const { unmount } = render(<Sidebar state={s} dispatch={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Playground/ }));
    unmount();
    render(<Sidebar state={s} dispatch={() => {}} />);
    expect(screen.getByRole('button', { name: /Playground/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('a member project has its own sessions, branch, hide and "+ Session"', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', () => true);
    const s = state({
      projects: { H: hub(), O: project({ id: 'O', root: '/web', name: 'Web Portal', branch: 'release/staging', memberOf: { hubId: 'H', mount: 'web-portal' } }) },
      sessions: { s1: session({ id: 's1', projectId: 'O', title: 'web work' }) },
    });
    render(<Sidebar state={s} dispatch={dispatch} />);
    const el = screen.getAllByTestId('sidebar-project')[1]!; // ALPHA-Hub < Web Portal
    expect(within(el).getByTestId('project-branch')).toHaveTextContent('release/staging');
    fireEvent.click(within(el).getByRole('button', { name: /Web Portal/ }));
    expect(within(el).getByTestId('session-item')).toHaveTextContent('web work');
    fireEvent.click(within(el).getByText('+ Session'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'newSession', projectId: 'O' });
    fireEvent.contextMenu(within(el).getByRole('button', { name: /Web Portal/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ẩn project' }));
    expect(dispatch).toHaveBeenCalledWith({ type: 'hideProject', id: 'O' });
  });
});

describe('Sidebar · session row state class', () => {
  it('an error-state row has st-error and not the global .error class', () => {
    const s = state({ projects: { P: project() }, sessions: { s1: session({ id: 's1', title: 'broken', state: 'error' }) } });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    const row = screen.getByTestId('session-item');
    expect(row).toHaveClass('st-error');
    expect(row).not.toHaveClass('error');
  });
});

describe('Sidebar · reveal current session', () => {
  const origScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  afterEach(() => {
    if (origScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', origScroll);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
  const s = () => state({
    projects: { P: project() },
    sessions: {
      a: session({ id: 'a', title: 'in slice' }),
      old: session({ id: 'old', title: 'ancient', state: 'suspended', updatedAt: '2020-01-01T00:00:00Z', archivedAt: '2020-01-02T00:00:00Z' }),
    },
  });

  it('opens every ancestor of the current session and scrolls it into view', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<Sidebar state={s()} dispatch={() => {}} current="a" />);
    expect(screen.getByText('in slice')).toBeInTheDocument();
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });

  it('opens Archived when the current session is archived', () => {
    render(<Sidebar state={s()} dispatch={() => {}} current="old" />);
    expect(screen.getByText('ancient')).toBeInTheDocument();
  });

  it('does not reopen a node the user closes while the same session stays current', () => {
    const { rerender } = render(<Sidebar state={s()} dispatch={() => {}} current="a" />);
    fireEvent.click(screen.getByRole('button', { name: /Playground/ }));
    expect(screen.queryByText('in slice')).toBeNull();
    rerender(<Sidebar state={{ ...s(), sessions: { ...s().sessions, a: session({ id: 'a', title: 'in slice', tokensIn: 5 }) } }} dispatch={() => {}} current="a" />);
    expect(screen.queryByText('in slice')).toBeNull();
  });

  it('works when scrollIntoView is missing (jsdom default)', () => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    expect(() => render(<Sidebar state={s()} dispatch={() => {}} current="a" />)).not.toThrow();
  });
});

describe('Sidebar · chevron', () => {
  it('every expandable header uses an SVG chevron that rotates when open', () => {
    const s = state({ projects: { P: project() } });
    render(<Sidebar state={s} dispatch={() => {}} />);
    const header = screen.getByRole('button', { name: /Playground/ });
    const chev = header.querySelector('svg.chev');
    expect(chev).not.toBeNull();
    expect(chev).not.toHaveClass('open');
    expect(header.textContent).not.toMatch(/[▸▾]/);
    fireEvent.click(header);
    expect(header.querySelector('svg.chev')).toHaveClass('open');
  });
});

describe('SessionRow dot with background subagents', () => {
  afterEach(cleanup);
  const dot = (c: HTMLElement) => c.querySelector('i.dot')!;
  it('main idle + a subagent running ⇒ blue running dot, not purple', () => {
    const { container } = render(<SessionRow session={session({ id: 's', state: 'idle', needsReview: true })} selected={false} asking={false} onOpen={() => {}} background />);
    expect(dot(container).className).toContain('running');
    expect(dot(container).className).not.toContain('review');
  });
  it('subagents done ⇒ purple again', () => {
    const { container } = render(<SessionRow session={session({ id: 's', state: 'idle', needsReview: true })} selected={false} asking={false} onOpen={() => {}} />);
    expect(dot(container).className).toContain('review');
  });
  it('Sidebar passes running subagents of the session', () => {
    const s = state({ projects: { P: project() }, sessions: { s: session({ id: 's', projectId: 'P', state: 'idle', needsReview: true }) },
      agents: { 's|sub:x': { sessionId: 's', ref: 'sub:x', parentRef: 'main', kind: 'general-purpose', description: 'x', status: 'running', lastTool: null, files: [], updatedAt: '2026-10-01T00:00:00Z' } } as UiState['agents'] });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('Playground');
    const row = screen.getAllByTestId('session-item')[0]!;
    expect(row.querySelector('i.dot')?.className).toContain('running');
  });
});

describe('Sidebar · inactive header', () => {
  const recent = new Date().toISOString();
  it('renders "Hoạt động" first, "Không hoạt động" before the first inactive project, only when there is one', () => {
    const s = state({
      projects: { P: project(), Q: project({ id: 'Q', name: 'Old', root: '/q' }) },
      sessions: { s1: session({ id: 's1', updatedAt: recent }) },
    });
    const { container, rerender } = render(<Sidebar state={s} dispatch={() => {}} />);
    const names = [...container.querySelectorAll('.side-tree > *')].map((e) => e.textContent);
    expect(names[0]).toBe('Hoạt động');
    expect(names[1]).toContain('Playground');
    expect(names[2]).toBe('Không hoạt động');
    expect(names[3]).toContain('Old');
    rerender(<Sidebar state={state({ projects: { P: project() }, sessions: { s1: session({ id: 's1', updatedAt: recent }) } })} dispatch={() => {}} />);
    expect(screen.queryByText('Không hoạt động')).toBeNull();
  });
});

describe('Sidebar · time tick', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('a project drops to "Không hoạt động" as time passes, with no other change', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T12:00:00Z'));
    const s = state({
      projects: { P: project() },
      sessions: { s1: session({ id: 's1', updatedAt: '2026-10-01T11:00:00Z' }) },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    expect(screen.queryByText('Không hoạt động')).toBeNull();
    act(() => { vi.advanceTimersByTime(25 * 3_600_000); });
    expect(screen.getByText('Không hoạt động')).toBeInTheDocument();
  });
});

describe('SessionRow family color + child marker', () => {
  afterEach(cleanup);
  const row = (over: Partial<SessionDTO>, background = false) =>
    render(<SessionRow session={session(over)} selected={false} asking={false} onOpen={() => {}} background={background} />).container;
  const dotColor = (c: HTMLElement) => (c.querySelector('i.dot') as HTMLElement).style.getPropertyValue('--dot-color');
  it('sets --dot-color on running and review dots', () => {
    expect(dotColor(row({ state: 'running', familyColor: 'violet' }))).toBe(FAMILY_COLORS.violet);
    cleanup();
    expect(dotColor(row({ state: 'idle', needsReview: true, familyColor: 'blue' }))).toBe(FAMILY_COLORS.blue);
  });
  it('sets --dot-color for a background-running subagent dot', () => {
    expect(dotColor(row({ state: 'idle', familyColor: 'indigo' }, true))).toBe(FAMILY_COLORS.indigo);
  });
  it('does not set it for waiting/error/done or without a family', () => {
    for (const state of ['waiting', 'error', 'done'] as const) {
      expect(dotColor(row({ state, familyColor: 'sky' }))).toBe('');
      cleanup();
    }
    expect(dotColor(row({ state: 'running', familyColor: null }))).toBe('');
  });
  it('FAMILY_COLORS covers all 7 palette keys', () => {
    expect(Object.keys(FAMILY_COLORS).sort()).toEqual(['blue', 'fuchsia', 'indigo', 'pink', 'purple', 'sky', 'violet']);
  });
  it('child rows render ↳ before the title; roots do not', () => {
    expect(row({ parentId: 'p', title: 'kid' }).querySelector('.side-title')!.textContent).toBe('↳ kid');
    cleanup();
    expect(row({ title: 'root' }).querySelector('.side-title')!.textContent).toBe('root');
  });
});
