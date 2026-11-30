// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AccountDTO, ProjectDTO, SessionDTO, Vendor } from '@af/shared';
import { NewSession } from '../src/components/NewSession.tsx';
import { COMPOSER_PLACEHOLDER } from '../src/components/Composer.tsx';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, suggestions: vi.fn(), addProject: vi.fn(), createSession: vi.fn(), models: vi.fn() } };
});

const acc = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({ id, vendor: 'claude', label: `${id}@x`, email: null, plan: null, isDefault: false,
  loggedIn: true, loginPending: false, sortOrder: 0, fiveHour: null, week: null, usageAt: null, limitedUntil: null, loginError: null, authExpired: false, ...over });
const proj: ProjectDTO = { id: 'P', root: '/work/P', name: 'P', aidlc: 'none', visible: true, createdAt: '' };
const seed = (accounts: Record<string, AccountDTO>, defaultVendor: Vendor = 'claude') => store.set(() => ({
  ...initialState, projects: { P: proj }, accounts,
  settings: { activeAccountId: 'c', activeCodexAccountId: 'x', defaultVendor, autoSwitch: true },
}));
const both = { c: acc('c'), x: acc('x', { vendor: 'codex' }) };
const placeholder = () => (screen.getByTestId('composer-input') as HTMLTextAreaElement).placeholder;

beforeEach(() => {
  localStorage.clear(); vi.clearAllMocks();
  vi.mocked(Api.suggestions).mockResolvedValue([]);
  vi.mocked(Api.addProject).mockResolvedValue(proj);
  vi.mocked(Api.createSession).mockResolvedValue({ id: 's9' } as SessionDTO);
  vi.mocked(Api.models).mockResolvedValue([]);
});
afterEach(() => { cleanup(); store.set(() => initialState); });

describe('NewSession · vendor toggle', () => {
  it('is hidden without a logged-in Codex account, and the session is created on Claude explicitly (I3)', async () => {
    seed({ c: acc('c'), x: acc('x', { vendor: 'codex', loggedIn: false }) }, 'codex'); // a remembered Codex default
    render(<NewSession onCreated={() => {}} />);
    expect(screen.queryByRole('radio', { name: 'Codex' })).toBeNull();
    expect(screen.getByTestId('new-mode-select')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(Api.createSession).toHaveBeenCalled());
    expect(vi.mocked(Api.createSession).mock.calls[0]![0]).toMatchObject({ vendor: 'claude' });
  });

  it.each([
    ['limited', { limitedUntil: '2999-01-01T00:00:00.000Z' }],
    ['auth-expired', { authExpired: true }],
  ])('is hidden when the only logged-in Codex account is %s (M8)', (_n, over) => {
    seed({ c: acc('c'), x: acc('x', { vendor: 'codex', ...over }) }, 'codex');
    render(<NewSession onCreated={() => {}} />);
    expect(screen.queryByRole('radio', { name: 'Codex' })).toBeNull();
    expect(placeholder()).toBe(COMPOSER_PLACEHOLDER.claude);
  });

  it('shows when a limit has already reset (M8)', () => {
    seed({ c: acc('c'), x: acc('x', { vendor: 'codex', limitedUntil: '2000-01-01T00:00:00.000Z' }) });
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Codex' })).toBeInTheDocument();
  });

  it('shows Claude/Codex radios defaulting to settings.defaultVendor', () => {
    seed(both, 'codex');
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Claude' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Codex' })).toBeChecked();
    expect(screen.queryByTestId('new-mode-select')).toBeNull();
  });

  it('picking Codex hides mode/effort, swaps the placeholder and creates a Codex session without them', async () => {
    seed(both);
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Claude' })).toBeChecked();
    expect(screen.getByTestId('new-mode-select')).toBeInTheDocument();
    expect(placeholder()).toBe(COMPOSER_PLACEHOLDER.claude);
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    expect(screen.queryByTestId('new-mode-select')).toBeNull();
    expect(screen.queryByTestId('new-effort-select')).toBeNull();
    expect(placeholder()).toBe('Type a request for Codex… (Enter to send, Shift+Enter for a new line)');
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(Api.createSession).toHaveBeenCalled());
    const req = vi.mocked(Api.createSession).mock.calls[0]![0];
    expect(req).toMatchObject({ projectId: 'P', text: 'hi', vendor: 'codex' });
    expect(req).not.toHaveProperty('permissionMode');
    expect(req).not.toHaveProperty('effort');
  });

  it('Codex offers its CLI model list; the typed model is sent and remembered per vendor', async () => {
    vi.mocked(Api.models).mockResolvedValue([{ id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' }]);
    seed(both);
    render(<NewSession onCreated={() => {}} />);
    fireEvent.change(screen.getByTestId('new-model-select'), { target: { value: 'claude-haiku-5-5' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Codex' }));
    await waitFor(() => expect(Api.models).toHaveBeenCalledWith('codex'));
    const input = screen.getByTestId('new-model-input') as HTMLInputElement;
    expect(input.value).toBe('');
    await waitFor(() => expect(document.getElementById(input.getAttribute('list')!)!.querySelector('option[value="gpt-5.3-codex"]')).not.toBeNull());
    fireEvent.change(input, { target: { value: 'gpt-5.3-codex' } });
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(Api.createSession).toHaveBeenCalled());
    expect(vi.mocked(Api.createSession).mock.calls[0]![0]).toMatchObject({ vendor: 'codex', model: 'gpt-5.3-codex' });
    fireEvent.click(screen.getByRole('radio', { name: 'Claude' }));
    expect(screen.getByTestId('new-model-select')).toHaveValue('claude-haiku-5-5');
  });

  it('Claude explicitly chosen sends vendor claude with mode and effort', async () => {
    seed(both);
    render(<NewSession onCreated={() => {}} />);
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(Api.createSession).toHaveBeenCalled());
    expect(vi.mocked(Api.createSession).mock.calls[0]![0]).toMatchObject({ vendor: 'claude', permissionMode: 'default' });
  });

  it('offers OpenCode when its account is usable, keeps mode/effort, and creates with vendor opencode', async () => {
    seed({ c: acc('c'), o: acc('o', { vendor: 'opencode' }) }, 'opencode');
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByRole('radio', { name: 'OpenCode' })).toBeChecked();
    expect(screen.getByTestId('new-mode-select')).toBeInTheDocument();
    expect(placeholder()).toBe(COMPOSER_PLACEHOLDER.opencode);
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(Api.createSession).toHaveBeenCalled());
    expect(vi.mocked(Api.createSession).mock.calls[0]![0]).toMatchObject({ vendor: 'opencode', permissionMode: 'default' });
  });

  it('hides OpenCode when it has no usable account and falls back to Claude', () => {
    seed({ c: acc('c'), o: acc('o', { vendor: 'opencode', authExpired: true }) }, 'opencode');
    render(<NewSession onCreated={() => {}} />);
    expect(screen.queryByRole('radio', { name: 'OpenCode' })).toBeNull();
    expect(screen.queryByTestId('vendor-toggle')).toBeNull();
    expect(placeholder()).toBe(COMPOSER_PLACEHOLDER.claude);
  });
});
