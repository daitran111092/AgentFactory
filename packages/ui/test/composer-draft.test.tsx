// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Composer } from '../src/components/Composer.tsx';
import { clearDraftsForTest, loadDraft } from '../src/state/draft.ts';

beforeEach(() => { localStorage.clear(); clearDraftsForTest(); });
afterEach(() => cleanup());

const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;

describe('Composer · draft survives switching sessions', () => {
  it('keeps the typed text when the composer unmounts and remounts for the same session', () => {
    const { unmount } = render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'half-written prompt' } });
    unmount();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(box().value).toBe('half-written prompt');
  });

  it('keeps drafts per session', () => {
    const a = render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'for A' } });
    a.unmount();
    const b = render(<Composer sessionId="B" onSubmit={vi.fn()} />);
    expect(box().value).toBe('');
    fireEvent.change(box(), { target: { value: 'for B' } });
    b.unmount();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(box().value).toBe('for A');
  });

  it('survives a page reload (text persisted to localStorage)', () => {
    const { unmount } = render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'after reload' } });
    unmount();
    clearDraftsForTest(); // fresh module after reload; localStorage kept
    expect(loadDraft('A').text).toBe('after reload');
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(box().value).toBe('after reload');
  });

  it('clears the draft after a successful send', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<Composer sessionId="A" onSubmit={onSubmit} />);
    fireEvent.change(box(), { target: { value: 'send me' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    await waitFor(() => expect(box().value).toBe(''));
    unmount();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(box().value).toBe('');
    expect(localStorage.getItem('af.drafts')).not.toContain('send me');
  });

  it('keeps the draft when sending fails', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('boom'));
    const { unmount } = render(<Composer sessionId="A" onSubmit={onSubmit} />);
    fireEvent.change(box(), { target: { value: 'retry me' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('boom')).toBeInTheDocument());
    unmount();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(box().value).toBe('retry me');
  });

  it('a composer without sessionId keeps no draft', () => {
    const { unmount } = render(<Composer onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'new session text' } });
    unmount();
    render(<Composer onSubmit={vi.fn()} />);
    expect(box().value).toBe('');
  });

  it('ignores a broken localStorage value', () => {
    localStorage.setItem('af.drafts', '{nope');
    clearDraftsForTest();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect(box().value).toBe('');
  });

  it('restores the caret / selection where it was when you come back', () => {
    const { unmount } = render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'line one\nline two' } });
    box().setSelectionRange(4, 8);
    fireEvent.select(box());
    unmount();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect([box().selectionStart, box().selectionEnd]).toEqual([4, 8]);
  });

  it('puts the caret at the end when only the text was kept (after a reload)', () => {
    const { unmount } = render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    fireEvent.change(box(), { target: { value: 'reloaded text' } });
    box().setSelectionRange(0, 0);
    fireEvent.select(box());
    unmount();
    clearDraftsForTest();
    render(<Composer sessionId="A" onSubmit={vi.fn()} />);
    expect([box().selectionStart, box().selectionEnd]).toEqual([13, 13]);
  });
});
