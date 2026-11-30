// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { ProjectDTO, SessionDTO } from '@af/shared';
import { NewSession } from '../src/components/NewSession.tsx';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { NEW_SESSION_SETTINGS_KEY } from '../src/state/settings.ts';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, suggestions: vi.fn(), addProject: vi.fn(), createSession: vi.fn() } };
});

const proj = (over: Partial<ProjectDTO>): ProjectDTO => ({ id: 'x', root: '/x', name: 'x', aidlc: 'none', visible: true, createdAt: '', ...over });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(Api.suggestions).mockResolvedValue(['/Users/me/hidden-proj', '/Users/me/other']);
  store.set(() => ({
    ...initialState,
    projects: {
      V: proj({ id: 'V', root: '/Users/me/visible-proj', name: 'visible-proj' }),
      H: proj({ id: 'H', root: '/Users/me/hidden-proj', name: 'hidden-proj', visible: false }),
    },
  }));
});

afterEach(() => { cleanup(); store.set(() => initialState); });

const options = () => [...(document.querySelector('[data-testid="project-root"]') as HTMLInputElement).list!.querySelectorAll('option')].map((o) => o.value);

describe('NewSession — M7 hidden projects', () => {
  it('does not list hidden projects (neither from the store nor from history suggestions)', async () => {
    render(<NewSession onCreated={() => {}} />);
    await waitFor(() => expect(options()).toContain('/Users/me/other'));
    expect(options()).toContain('/Users/me/visible-proj');
    expect(options()).not.toContain('/Users/me/hidden-proj');
    expect(screen.getByTestId('project-root')).toHaveValue('/Users/me/visible-proj');
  });

  it('makes un-hiding explicit when the typed folder is a hidden project', async () => {
    render(<NewSession onCreated={() => {}} />);
    expect(screen.queryByTestId('unhide-note')).toBeNull();
    fireEvent.change(screen.getByTestId('project-root'), { target: { value: '/Users/me/hidden-proj' } });
    expect(screen.getByTestId('unhide-note')).toHaveTextContent('hidden-proj');
  });
});

describe('NewSession — permission mode + effort', () => {
  const values = (id: string) => [...(screen.getByTestId(id) as HTMLSelectElement).options].map((o) => o.value);

  it('offers exactly the four app modes and the effort levels', () => {
    render(<NewSession onCreated={() => {}} />);
    expect(values('new-mode-select')).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
    expect(values('new-effort-select')).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(screen.getByTestId('new-mode-select')).toHaveValue('default');
    expect(screen.getByTestId('new-effort-select')).toHaveValue('');
  });

  it('explains "Auto" with a title hint on the option (final review Minor 5)', () => {
    render(<NewSession onCreated={() => {}} />);
    const opts = [...(screen.getByTestId('new-mode-select') as HTMLSelectElement).options];
    expect(opts.find((o) => o.value === 'auto')!.title).toBe("Claude decides what to allow using the CLI's classifier; still asks when risky.");
  });

  it('sends the chosen mode and effort and remembers them for the next new session', async () => {
    vi.mocked(Api.addProject).mockResolvedValue(proj({ id: 'V', root: '/Users/me/visible-proj', name: 'visible-proj' }));
    vi.mocked(Api.createSession).mockResolvedValue({ id: 'new-1' } as SessionDTO);
    const onCreated = vi.fn();
    render(<NewSession onCreated={onCreated} />);
    fireEvent.change(screen.getByTestId('new-mode-select'), { target: { value: 'plan' } });
    fireEvent.change(screen.getByTestId('new-effort-select'), { target: { value: 'high' } });
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'lên kế hoạch refactor' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('new-1'));
    expect(Api.createSession).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'V', permissionMode: 'plan', effort: 'high' }));
    cleanup();
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByTestId('new-mode-select')).toHaveValue('plan');
    expect(screen.getByTestId('new-effort-select')).toHaveValue('high');
  });

  it('offers Default + the Claude models; sends the pick and remembers it', async () => {
    vi.mocked(Api.addProject).mockResolvedValue(proj({ id: 'V', root: '/Users/me/visible-proj', name: 'visible-proj' }));
    vi.mocked(Api.createSession).mockResolvedValue({ id: 'new-2' } as SessionDTO);
    const onCreated = vi.fn();
    render(<NewSession onCreated={onCreated} />);
    expect(values('new-model-select')).toEqual(['', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(screen.getByTestId('new-model-select')).toHaveValue('');
    fireEvent.change(screen.getByTestId('new-model-select'), { target: { value: 'claude-sonnet-5-5' } });
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('new-2'));
    expect(Api.createSession).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-sonnet-5-5' }));
    cleanup();
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByTestId('new-model-select')).toHaveValue('claude-sonnet-5-5');
  });

  it('falls back to defaults when the stored choice is corrupt or not an app mode', () => {
    localStorage.setItem(NEW_SESSION_SETTINGS_KEY, JSON.stringify({ permissionMode: 'bypassPermissions', effort: 'ultra' }));
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByTestId('new-mode-select')).toHaveValue('default');
    expect(screen.getByTestId('new-effort-select')).toHaveValue('');
    cleanup();
    localStorage.setItem(NEW_SESSION_SETTINGS_KEY, '{not json');
    render(<NewSession onCreated={() => {}} />);
    expect(screen.getByTestId('new-mode-select')).toHaveValue('default');
  });
});
