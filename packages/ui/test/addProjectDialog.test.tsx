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
  return { ...actual, Api: { ...actual.Api, getSuggested: vi.fn(), addProject: vi.fn() } };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Api.getSuggested).mockResolvedValue([
    { root: '/Users/x/proj-1', name: 'proj-1', exists: true },
    { root: '/Users/x/proj-2', name: 'proj-2', exists: true },
  ]);
  vi.mocked(Api.addProject).mockResolvedValue({ id: 'P', root: '/Users/x/proj-1', name: 'proj-1', visible: true, createdAt: '' });
});

afterEach(() => cleanup());

describe('AddProjectDialog', () => {
  it('lists suggested projects', async () => {
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    await waitFor(() => expect(screen.getByText('proj-1')).toBeInTheDocument());
  });

  it('adds selected suggested project and closes', async () => {
    const onAdded = vi.fn();
    const onClose = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={onAdded} />);
    await waitFor(() => screen.getByText('proj-1'));
    fireEvent.click(screen.getByLabelText('proj-1'));
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(Api.addProject).toHaveBeenCalledWith('/Users/x/proj-1'));
    expect(onAdded).toHaveBeenCalledWith({ id: 'P', root: '/Users/x/proj-1', name: 'proj-1', visible: true, createdAt: '' });
    expect(onClose).toHaveBeenCalled();
  });

  it('accepts a custom absolute path', async () => {
    vi.mocked(Api.addProject).mockResolvedValue({ id: 'P2', root: '/tmp/xyz', name: 'xyz', visible: true, createdAt: '' });
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/đường dẫn tuyệt đối/i), { target: { value: '/tmp/xyz' } });
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(Api.addProject).toHaveBeenCalledWith('/tmp/xyz'));
  });

  it('does not call addProject and closes without changes when Huỷ is clicked', async () => {
    const onClose = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={() => {}} />);
    await waitFor(() => screen.getByText('proj-1'));
    fireEvent.click(screen.getByText('Huỷ'));
    expect(onClose).toHaveBeenCalled();
    expect(Api.addProject).not.toHaveBeenCalled();
  });

  it('disables suggestions whose folder no longer exists', async () => {
    vi.mocked(Api.getSuggested).mockResolvedValue([
      { root: '/Users/x/gone', name: 'gone', exists: false },
    ]);
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    await waitFor(() => screen.getByText('gone'));
    expect(screen.getByLabelText('gone')).toBeDisabled();
    expect(screen.getByText(/không tồn tại/i)).toBeInTheDocument();
  });

  it('shows an inline Vietnamese error on 400 and keeps the dialog open', async () => {
    vi.mocked(Api.addProject).mockRejectedValue(new ApiError(400, 'root must be an existing absolute folder'));
    const onClose = vi.fn();
    const onAdded = vi.fn();
    render(<AddProjectDialog open onClose={onClose} onAdded={onAdded} />);
    fireEvent.change(screen.getByPlaceholderText(/đường dẫn tuyệt đối/i), { target: { value: 'relative/path' } });
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('alert').textContent).toMatch(/[ĐđÀ-ỹ]/); // Vietnamese diacritics present
    expect(onClose).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('requires at least one pick or a custom path', async () => {
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    fireEvent.click(screen.getByText('Thêm'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(Api.addProject).not.toHaveBeenCalled();
  });

  it('mentions that suggestions come from folders Claude Code has run in', async () => {
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    expect(screen.getByText(/claude code/i)).toBeInTheDocument();
  });

  it('renders nothing when closed', () => {
    const { container } = render(<AddProjectDialog open={false} onClose={() => {}} onAdded={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('pressing Enter in the custom-path input submits the form', async () => {
    vi.mocked(Api.addProject).mockResolvedValue({ id: 'P3', root: '/tmp/enter', name: 'enter', visible: true, createdAt: '' });
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    const input = screen.getByPlaceholderText(/đường dẫn tuyệt đối/i);
    fireEvent.change(input, { target: { value: '/tmp/enter' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', charCode: 13 });
    await waitFor(() => expect(Api.addProject).toHaveBeenCalledWith('/tmp/enter'));
  });

  it('dedupes a suggested pick that matches the typed custom path (only one POST)', async () => {
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    await waitFor(() => screen.getByText('proj-1'));
    fireEvent.click(screen.getByLabelText('proj-1'));
    fireEvent.change(screen.getByPlaceholderText(/đường dẫn tuyệt đối/i), { target: { value: '/Users/x/proj-1' } });
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(Api.addProject).toHaveBeenCalledTimes(1));
    expect(Api.addProject).toHaveBeenCalledWith('/Users/x/proj-1');
  });

  it('on partial failure, drops already-added roots so a retry does not re-POST them', async () => {
    vi.mocked(Api.addProject)
      .mockResolvedValueOnce({ id: 'P', root: '/Users/x/proj-1', name: 'proj-1', visible: true, createdAt: '' })
      .mockRejectedValueOnce(new ApiError(400, 'root must be an existing absolute folder'));
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    await waitFor(() => screen.getByText('proj-1'));
    fireEvent.click(screen.getByLabelText('proj-1'));
    fireEvent.click(screen.getByLabelText('proj-2'));
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(Api.addProject).toHaveBeenCalledTimes(2);
    // proj-1 already succeeded — unchecked so it isn't resent; proj-2 failed — stays checked to retry.
    expect(screen.getByLabelText('proj-1')).not.toBeChecked();
    expect(screen.getByLabelText('proj-2')).toBeChecked();

    vi.mocked(Api.addProject).mockResolvedValueOnce({ id: 'P2', root: '/Users/x/proj-2', name: 'proj-2', visible: true, createdAt: '' });
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(Api.addProject).toHaveBeenCalledTimes(3));
    expect(Api.addProject).toHaveBeenLastCalledWith('/Users/x/proj-2');
  });

  it('dims the suggestion rows while a submit is in flight', async () => {
    let resolveAdd!: (p: ProjectDTO) => void;
    vi.mocked(Api.addProject).mockImplementation(() => new Promise((resolve) => { resolveAdd = resolve; }));
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    await waitFor(() => screen.getByText('proj-1'));
    fireEvent.click(screen.getByLabelText('proj-1'));
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(screen.getByLabelText('proj-2').closest('label')).toHaveClass('disabled'));
    resolveAdd({ id: 'P', root: '/Users/x/proj-1', name: 'proj-1', visible: true, createdAt: '' });
    await waitFor(() => expect(screen.getByLabelText('proj-2').closest('label')).not.toHaveClass('disabled'));
  });
});

describe('AddProjectDialog — I5 hidden projects', () => {
  it('marks a hidden suggested project and re-adds (un-hides) it when picked', async () => {
    vi.mocked(Api.getSuggested).mockResolvedValue([
      { root: '/Users/x/hidden-one', name: 'hidden-one', exists: true, hidden: true },
    ]);
    vi.mocked(Api.addProject).mockResolvedValue({ id: 'H', root: '/Users/x/hidden-one', name: 'hidden-one', visible: true, createdAt: '' });
    const onAdded = vi.fn();
    render(<AddProjectDialog open onClose={() => {}} onAdded={onAdded} />);
    await waitFor(() => screen.getByText('hidden-one'));
    expect(screen.getByTestId('suggested-hidden')).toHaveTextContent(/đang ẩn/i);
    const box = screen.getByLabelText('hidden-one');
    expect(box).not.toBeDisabled();
    fireEvent.click(box);
    fireEvent.click(screen.getByText('Thêm'));
    await waitFor(() => expect(Api.addProject).toHaveBeenCalledWith('/Users/x/hidden-one'));
    expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ id: 'H', visible: true }));
  });

  it('in the desktop app, "Chọn thư mục…" fills the path from the native picker; a browser has no such button', async () => {
    const { unmount } = render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    expect(screen.queryByTestId('pick-folder')).toBeNull();
    unmount();
    window.afDesktop = { pickFolder: async () => '/Users/x/picked' };
    render(<AddProjectDialog open onClose={() => {}} onAdded={() => {}} />);
    fireEvent.click(screen.getByTestId('pick-folder'));
    await waitFor(() => expect(screen.getByLabelText('Hoặc nhập đường dẫn khác:')).toHaveValue('/Users/x/picked'));
    delete window.afDesktop;
  });
});
