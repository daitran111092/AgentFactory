// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AppEventBody, HistoryEntry, ProjectDTO, SessionDTO } from '@af/shared';
import { HistoryPane, fmtWhen } from '../src/components/HistoryPane.tsx';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { NEW_SESSION_SETTINGS_KEY } from '../src/state/settings.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, history: vi.fn(), transcript: vi.fn(), addProject: vi.fn(), createSession: vi.fn() } };
});

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const entry = (over: Partial<HistoryEntry>): HistoryEntry =>
  ({ claudeSessionId: 'c1', projectRoot: '/w/alpha', title: 'Refactor risk', lastAt: ago(3600_000), turns: 4, file: '/x.jsonl', ...over });
const project = (over: Partial<ProjectDTO>): ProjectDTO => ({ id: 'P', root: '/w/alpha', name: 'Alpha', aidlc: 'none', visible: true, createdAt: '', ...over });
const session = (over: Partial<SessionDTO> = {}): SessionDTO => ({
  id: 's1', projectId: 'P', sliceId: null, cwd: '/w/alpha', claudeSessionId: null, runner: 'cli',
  state: 'idle', title: 'a session', tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: 'x', updatedAt: new Date().toISOString(), ...over,
});
const bodies: AppEventBody[] = [
  { t: 'message.user', sessionId: 'history:c1', text: 'Refactor the risk service', imageCount: 0 },
  { t: 'message.assistant', sessionId: 'history:c1', agentRef: 'main', text: 'Refactored RiskService.' },
] as AppEventBody[];

const list = [
  entry({}),
  entry({ claudeSessionId: 'c2', projectRoot: '/w/beta', title: 'Fix login bug', lastAt: ago(2 * 86400_000), turns: 2 }),
  entry({ claudeSessionId: 'c3', projectRoot: '/w/alpha', title: 'Live one', lastAt: ago(30_000), turns: 1 }),
];

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(Api.history).mockResolvedValue(list);
  vi.mocked(Api.transcript).mockResolvedValue(bodies);
  vi.mocked(Api.addProject).mockResolvedValue(project({}));
  vi.mocked(Api.createSession).mockResolvedValue(session({ id: 'new' }));
  store.set(() => ({ ...initialState, projects: { P: project({}) } }));
});
afterEach(() => { cleanup(); store.set(() => initialState); });

const items = () => screen.getAllByTestId('history-item');
const pick = async (title: string) => {
  await waitFor(() => expect(items().length).toBeGreaterThan(0));
  fireEvent.click(items().find((b) => b.textContent?.includes(title))!);
  await screen.findByText('Refactored RiskService.');
};

describe('HistoryPane list', () => {
  it('lists conversations with folder name (project name when registered), age and message count', async () => {
    render(<HistoryPane onOpened={() => {}} />);
    await waitFor(() => expect(items()).toHaveLength(3));
    expect(items()[0]).toHaveTextContent('Refactor risk');
    expect(items()[0]).toHaveTextContent('Alpha');
    expect(items()[0]).toHaveTextContent('4 messages');
    expect(items()[1]).toHaveTextContent('beta');
    expect(items()[1]).toHaveTextContent('2d ago');
    expect(items()[1]).toHaveTextContent('2 messages');
    expect(items()[2]).toHaveTextContent(/1 message$/);
  });

  it('filters by text and by folder', async () => {
    render(<HistoryPane onOpened={() => {}} />);
    await waitFor(() => expect(items()).toHaveLength(3));
    fireEvent.change(screen.getByTestId('history-search'), { target: { value: 'login' } });
    expect(items()).toHaveLength(1);
    fireEvent.change(screen.getByTestId('history-search'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('history-folder'), { target: { value: '/w/alpha' } });
    expect(items().map((b) => b.textContent)).toEqual([expect.stringContaining('Refactor risk'), expect.stringContaining('Live one')]);
    fireEvent.change(screen.getByTestId('history-search'), { target: { value: 'nope' } });
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
  });

  it('shows the load error and an empty state', async () => {
    vi.mocked(Api.history).mockRejectedValueOnce(new Error('boom'));
    render(<HistoryPane onOpened={() => {}} />);
    expect(await screen.findByText('Could not load history: boom')).toBeInTheDocument();
    vi.mocked(Api.history).mockResolvedValueOnce([]);
    fireEvent.click(screen.getByTestId('history-refresh'));
    expect(await screen.findByText('No Claude Code conversations found.')).toBeInTheDocument();
  });
});

describe('HistoryPane preview + continue', () => {
  it('previews the transcript and resumes the same conversation with --resume', async () => {
    localStorage.setItem(NEW_SESSION_SETTINGS_KEY, JSON.stringify({ permissionMode: 'plan', effort: 'high' }));
    const onOpened = vi.fn();
    render(<HistoryPane onOpened={onOpened} />);
    await pick('Refactor risk');
    expect(Api.transcript).toHaveBeenCalledWith('c1');
    expect(screen.getByTestId('history-preview-title')).toHaveTextContent('Refactor risk');
    expect(screen.queryByTestId('history-maybe-live')).toBeNull();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'keep going' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(onOpened).toHaveBeenCalledWith('new'));
    expect(Api.addProject).toHaveBeenCalledWith('/w/alpha');
    expect(Api.createSession).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'P', text: 'keep going', resumeId: 'c1', title: 'Refactor risk', vendor: 'claude', permissionMode: 'plan', effort: 'high',
    }));
    expect(vi.mocked(Api.createSession).mock.calls[0][0]).not.toHaveProperty('continueFrom');
  });

  it('"New with context" starts a fresh conversation from the transcript tail', async () => {
    const onOpened = vi.fn();
    render(<HistoryPane onOpened={onOpened} />);
    await pick('Refactor risk');
    fireEvent.click(screen.getByTestId('history-how-copy'));
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'again' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(onOpened).toHaveBeenCalledWith('new'));
    const req = vi.mocked(Api.createSession).mock.calls[0][0];
    expect(req).toMatchObject({ continueFrom: 'c1' });
    expect(req).not.toHaveProperty('resumeId');
  });

  it('warns that a conversation written moments ago may still run in a terminal', async () => {
    render(<HistoryPane onOpened={() => {}} />);
    await pick('Live one');
    expect(screen.getByTestId('history-maybe-live')).toHaveTextContent('may still be running in a terminal');
    fireEvent.click(screen.getByTestId('history-how-copy'));
    expect(screen.queryByTestId('history-maybe-live')).toBeNull();
  });

  it('a conversation already running as an app session is opened, not resumed again', async () => {
    store.set((s) => ({ ...s, sessions: { s9: session({ id: 's9', claudeSessionId: 'c1' }) } }));
    const onOpened = vi.fn();
    render(<HistoryPane onOpened={onOpened} />);
    await waitFor(() => expect(items()).toHaveLength(3));
    expect(within(items()[0]).getByText('In app')).toBeInTheDocument();
    await pick('Refactor risk');
    expect(screen.queryByTestId('composer-input')).toBeNull();
    fireEvent.click(screen.getByTestId('history-open-session'));
    expect(onOpened).toHaveBeenCalledWith('s9');
  });

  it('shows a transcript read error', async () => {
    vi.mocked(Api.transcript).mockRejectedValueOnce(new Error('History not found'));
    render(<HistoryPane onOpened={() => {}} />);
    await waitFor(() => expect(items().length).toBe(3));
    fireEvent.click(items()[1]);
    expect(await screen.findByText('Could not read the conversation: History not found')).toBeInTheDocument();
  });
});

describe('fmtWhen', () => {
  it('uses minutes/hours today, days within a week, then a date', () => {
    expect(fmtWhen(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe('5m ago');
    expect(fmtWhen(new Date(NOW - 3 * 86400_000).toISOString(), NOW)).toBe('3d ago');
    expect(fmtWhen(new Date(NOW - 30 * 86400_000).toISOString(), NOW)).toBe(new Date(NOW - 30 * 86400_000).toLocaleDateString());
  });
});
