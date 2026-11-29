// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { WorkflowView } from '../src/components/WorkflowView.tsx';
import { HEROES } from '../src/three/heroes.ts';

// The stub world fails to load the Gundam (as a missing gundam.glb would), the rocket loads.
vi.mock('../src/components/Workflow3D.tsx', async () => {
  const { useEffect } = await import('react');
  return { default: (p: { hero?: string; onFallback(r: string): void }) => {
    useEffect(() => { if (p.hero === 'gundam' && sessionStorage.getItem('fail-gundam')) p.onFallback('gundam.glb 404'); }, [p]);
    return <div data-testid="w3d-stub">{p.hero}</div>;
  } };
});

beforeEach(() => {
  installCanvasStubs(); localStorage.clear(); sessionStorage.clear();
  store.set(() => ({ ...initialState, hydrated: true, lines: { s1: { sessionId: 's1', mode: 'superpowers', units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: '' } } }));
});

afterEach(cleanup);

describe('hero toggle (spec decision 1)', () => {
  it('hidden in 2D; in 3D switches Rocket ⇄ Gundam and remembers it', async () => {
    await act(async () => { render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />); });
    expect(screen.queryByTestId('wf-hero-gundam')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByTestId('wf-skin-3d')); });
    expect((await screen.findByTestId('w3d-stub')).textContent).toBe('rocket');
    expect(screen.getByTestId('wf-hero-rocket').getAttribute('aria-pressed')).toBe('true');
    await act(async () => { fireEvent.click(screen.getByTestId('wf-hero-gundam')); });
    expect((await screen.findByTestId('w3d-stub')).textContent).toBe('gundam');
    expect(localStorage.getItem('af.workflow.hero')).toBe('gundam');
  });
  it('buttons follow HEROES order (title = label, text = icon); 🦅 picks Destiny and remembers it (spec §5)', async () => {
    localStorage.setItem('af.workflow.skin', '3d');
    await act(async () => { render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />); });
    const btns = [...document.querySelectorAll<HTMLButtonElement>('[data-testid^="wf-hero-"]')];
    expect(btns.map((b) => b.dataset.testid)).toEqual(['wf-hero-rocket', 'wf-hero-gundam', 'wf-hero-destiny']);
    expect(btns.map((b) => [b.title, b.textContent])).toEqual(HEROES.map((h) => [h.label, h.icon]));
    expect(btns.map((b) => b.textContent)).toEqual(['🚀', '🤖', '🦅']);
    await act(async () => { fireEvent.click(screen.getByTestId('wf-hero-destiny')); });
    expect((await screen.findByTestId('w3d-stub')).textContent).toBe('destiny');
    expect(localStorage.getItem('af.workflow.hero')).toBe('destiny');
    expect(screen.getByTestId('wf-hero-destiny').getAttribute('aria-pressed')).toBe('true');
  });
  it('a failed Gundam load (2D fallback) still shows the toggle, so 🚀 brings the 3D rocket back', async () => {
    sessionStorage.setItem('fail-gundam', '1'); localStorage.setItem('af.workflow.skin', '3d'); localStorage.setItem('af.workflow.hero', 'gundam');
    await act(async () => { render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />); });
    expect(await screen.findByTestId('w3d-fallback')).toBeTruthy(); expect(screen.queryByTestId('w3d-stub')).toBeNull();
    expect(screen.getByTestId('wf-hero-gundam').getAttribute('aria-pressed')).toBe('true');
    await act(async () => { fireEvent.click(screen.getByTestId('wf-hero-rocket')); });
    expect((await screen.findByTestId('w3d-stub')).textContent).toBe('rocket');
    expect(screen.queryByTestId('w3d-fallback')).toBeNull();
  });
});
