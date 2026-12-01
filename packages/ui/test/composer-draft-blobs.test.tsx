// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';

const blobs = vi.hoisted(() => ({ resolvers: [] as ((v: unknown) => void)[], saved: [] as unknown[] }));
vi.mock('../src/state/draftStore.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/state/draftStore.ts')>();
  return {
    ...actual,
    loadBlobs: vi.fn(() => new Promise((r) => { blobs.resolvers.push(r); })),
    saveBlobs: vi.fn((id: string, b: unknown) => { blobs.saved.push([id, b]); }),
  };
});

import { Composer } from '../src/components/Composer.tsx';
import { clearDraftsForTest, saveDraft } from '../src/state/draft.ts';
import { loadBlobs, resetBlobsForTest } from '../src/state/draftStore.ts';

beforeEach(() => { localStorage.clear(); clearDraftsForTest(); resetBlobsForTest(); blobs.resolvers.length = 0; blobs.saved.length = 0; vi.clearAllMocks(); });
afterEach(cleanup);

describe('draft images / paste blocks after a reload (#7)', () => {
  const image = { mediaType: 'image/png', dataBase64: 'AAA', preview: 'data:image/png;base64,AAA' };

  it('restores them from disk on the first mount', async () => {
    localStorage.setItem('af.drafts', JSON.stringify({ A: 'text with image' }));
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    await act(async () => { blobs.resolvers[0]({ images: [image], pastes: {} }); });
    expect(screen.getByAltText('Pasted image 1')).toBeInTheDocument();
  });

  it('switching away before the read finished never writes an empty record over it', async () => {
    localStorage.setItem('af.drafts', JSON.stringify({ A: 'text with image' }));
    const first = render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    first.unmount(); // read still pending
    saveDraft('A', { text: 'text with image', images: [] }); // memory now has the draft, as after a visit
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(loadBlobs).toHaveBeenCalledTimes(2); // read again, not trusted from memory
    expect(blobs.saved).toEqual([]);
    await act(async () => { blobs.resolvers[1]({ images: [image], pastes: {} }); });
    expect(screen.getByAltText('Pasted image 1')).toBeInTheDocument();
  });
});
