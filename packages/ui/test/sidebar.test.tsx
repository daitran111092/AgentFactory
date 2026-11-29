// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react';
import type { ProjectDTO, SessionDTO } from '@af/shared';
import { Sidebar } from '../src/components/Sidebar.tsx';
import { SessionRow } from '../src/components/SessionRow.tsx';
import { initialState, type UiState } from '../src/state/reduce.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return {
    ...actual,
    Api: {
      ...actual.Api,
      patchSession: vi.fn().mockResolvedValue({}),
    },
  };
});

function project(over: Partial<ProjectDTO> = {}): ProjectDTO {
  return { id: 'P', root: '/p', name: 'my-app', visible: true, createdAt: '', ...over };
}

function session(over: Partial<SessionDTO> = {}): SessionDTO {
  return {
    id: 's1', projectId: 'P', cwd: '/p', claudeSessionId: null, runner: 'cli',
    state: 'idle', title: 'a session', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
    accountId: null,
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

  it('empty tree hint points at the Folder button', () => {
    render(<Sidebar state={state({})} dispatch={() => {}} />);
    expect(screen.getByText(/Chưa có session\. Bấm '\+ Thư mục'/)).toBeInTheDocument();
  });

  it('a project with no sessions shows "+ Session" and toggles closed', () => {
    render(<Sidebar state={state({ projects: { P: project() } })} dispatch={() => {}} />);
    const header = screen.getByRole('button', { name: /my-app/ });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('+ Session')).toBeInTheDocument();
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('+ Session')).toBeNull();
  });

  it('does not render a project with visible=false', () => {
    const s = state({ projects: { P: project({ visible: false }) } });
    render(<Sidebar state={s} dispatch={() => {}} />);
    expect(screen.queryByText('my-app')).toBeNull();
  });

  it('right-click on a project confirms and dispatches hideProject', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', vi.fn(() => true));
    const s = state({ projects: { P: project() } });
    render(<Sidebar state={s} dispatch={dispatch} />);
    fireEvent.contextMenu(screen.getByText('my-app'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'hideProject', id: 'P' });
  });

  it('right-click on a project does nothing when the confirm dialog is declined', () => {
    const dispatch = vi.fn();
    vi.stubGlobal('confirm', vi.fn(() => false));
    const s = state({ projects: { P: project() } });
    render(<Sidebar state={s} dispatch={dispatch} />);
    fireEvent.contextMenu(screen.getByText('my-app'));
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
    openTop('my-app');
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
    openTop('my-app');
    fireEvent.contextMenu(screen.getByText('kill me'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'deleteSession', id: 's1' });
  });

  it('renders the account card in the footer and forwards "manage accounts"', () => {
    const onManage = vi.fn();
    const s: UiState = { ...initialState,
      accounts: { default: { id: 'default', label: 'me@x', email: 'me@x', plan: 'pro', isDefault: true, loggedIn: true, loginPending: false,
        sortOrder: 0, fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null } },
      settings: { activeAccountId: 'default', autoSwitch: true } };
    render(<Sidebar state={s} dispatch={() => {}} onManageAccounts={onManage} />);
    fireEvent.click(screen.getByRole('button', { name: /me@x/ }));
    fireEvent.click(screen.getByRole('button', { name: /Quản lý account/ }));
    expect(onManage).toHaveBeenCalled();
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
    openTop('my-app');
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
    // bypassPermissions → 🚀
    expect(icon('raw')?.textContent).toBe('🚀');
    expect(icon('raw')?.getAttribute('title')).toBe('tự động');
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

  it('session row renders .mode-icon with correct char and title for bypassPermissions', () => {
    const s = state({
      projects: { P: project() },
      sessions: {
        s1: session({ id: 's1', title: 'bypass-session', permissionMode: 'bypassPermissions' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('my-app');
    const row = screen.getByText('bypass-session').closest('[data-testid="session-item"]') as HTMLElement;
    const modeIconEl = row.querySelector('.mode-icon');
    expect(modeIconEl).not.toBeNull();
    expect(modeIconEl?.textContent).toBe('🚀');
    expect(modeIconEl?.getAttribute('title')).toBe('tự động');
  });

  it('session with no permissionMode (default) renders no .mode-icon', () => {
    const s = state({
      projects: { P: project() },
      sessions: {
        s1: session({ id: 's1', title: 'default-session', permissionMode: 'default' }),
      },
    });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('my-app');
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

describe('Sidebar · session row state class', () => {
  it('an error-state row has st-error and not the global .error class', () => {
    const s = state({ projects: { P: project() }, sessions: { s1: session({ id: 's1', title: 'broken', state: 'error' }) } });
    render(<Sidebar state={s} dispatch={() => {}} />);
    openTop('my-app');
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
      old: session({ id: 'old', title: 'ancient', state: 'suspended', updatedAt: '2020-01-01T00:00:00Z' }),
    },
  });

  it('opens every ancestor of the current session and scrolls it into view', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<Sidebar state={s()} dispatch={() => {}} current="a" />);
    expect(screen.getByText('in slice')).toBeInTheDocument();
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });

  it('opens "Cũ hơn" when the current session is an old one', () => {
    render(<Sidebar state={s()} dispatch={() => {}} current="old" />);
    expect(screen.getByText('ancient')).toBeInTheDocument();
  });

  it('does not reopen a node the user closes while the same session stays current', () => {
    const { rerender } = render(<Sidebar state={s()} dispatch={() => {}} current="a" />);
    fireEvent.click(screen.getByRole('button', { name: /my-app/ }));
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
    render(<Sidebar state={state({ projects: { P: project() } })} dispatch={() => {}} />);
    const header = screen.getByRole('button', { name: /my-app/ });
    const chev = header.querySelector('svg.chev');
    expect(chev).toHaveClass('open');
    expect(header.textContent).not.toMatch(/[▸▾]/);
    fireEvent.click(header);
    expect(header.querySelector('svg.chev')).not.toHaveClass('open');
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
    openTop('my-app');
    const row = screen.getAllByTestId('session-item')[0]!;
    expect(row.querySelector('i.dot')?.className).toContain('running');
  });
});
