// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { ProjectDTO } from '@af/shared';
import { AddProjectDialog } from '../src/components/AddProjectDialog.tsx';
import { Api, ApiError } from '../src/api.ts';

// `Api` is a single exported object (methods live on it, not as standalone named exports), so
// the mock replaces just its methods and keeps everything else (ApiError included) real.
vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, pickFolder: vi.fn(), addProject: vi.fn(), patchProject: vi.fn() } };
});

const project = (over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id: 'P', root: '/Users/x/proj-1', name: 'proj-1', aidlc: 'v0.8', visible: true, createdAt: '', ...over });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Api.pickFolder).mockResolvedValue({ root: '/Users/x/proj-1' });
  vi.mocked(Api.addProject).mockResolvedValue(project());
  vi.mocked(Api.patchProject).mockImplementation(async (_id, patch) => project({ name: patch.name }));
});

afterEach(() => cleanup());

describe('AddProjectDialog', () => {
  it('opens Finder on open, then pre-fills the name with the folder name', async () => {
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    expect(Api.pickFolder).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByLabelText('Tên:')).toHaveValue('proj-1'));
    expect(screen.getByText('/Users/x/proj-1')).toBeInTheDocument();
  });

  it('closes without adding when Finder is cancelled', async () => {
    vi.mocked(Api.pickFolder).mockResolvedValue({ root: null });
    const onClose = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={() => {}} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(Api.addProject).not.toHaveBeenCalled();
  });

  it('adds with the default name without renaming', async () => {
    const onAdded = vi.fn();
    const onClose = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={onAdded} />);
    await waitFor(() => screen.getByLabelText('Tên:'));
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(Api.addProject).toHaveBeenCalledWith('/Users/x/proj-1');
    expect(Api.patchProject).not.toHaveBeenCalled();
    expect(onAdded).toHaveBeenCalledWith(project());
  });

  it('renames the project when the user edits the name', async () => {
    const onAdded = vi.fn();
    render(<AddProjectDialog open onClose={() => {}} onAdded={onAdded} />);
    await waitFor(() => screen.getByLabelText('Tên:'));
    fireEvent.change(screen.getByLabelText('Tên:'), { target: { value: '  My Project ' } });
    fireEvent.submit(screen.getByLabelText('Tên:').closest('form')!);
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(project({ name: 'My Project' })));
    expect(Api.patchProject).toHaveBeenCalledWith('P', { name: 'My Project' });
  });

  it('shows an error when the folder is rejected and stays open', async () => {
    vi.mocked(Api.addProject).mockRejectedValue(new ApiError(400, 'bad'));
    const onClose = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={() => {}} />);
    await waitFor(() => screen.getByLabelText('Tên:'));
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Thư mục không hợp lệ.'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows an error when Finder cannot be opened', async () => {
    vi.mocked(Api.pickFolder).mockRejectedValue(new ApiError(500, 'x'));
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Không mở được Finder.'));
  });

  it('Esc closes the dialog', async () => {
    const onClose = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={() => {}} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
