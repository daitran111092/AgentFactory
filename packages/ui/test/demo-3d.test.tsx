// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { Demo3D } from '../src/components/Demo3D.tsx';
import { DEMO_STEPS } from '../src/three/demo-script.ts';

vi.mock('../src/components/Workflow3D.tsx', () => ({
  default: ({ line, speed, hero }: { line: { units: unknown[] }; speed: number; hero?: string }) => <div data-testid="w3d-mock" data-units={line.units.length} data-speed={speed} data-hero={hero} />,
}));
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); window.history.replaceState(null, '', '/'); });

describe('Demo3D (?demo=3d)', () => {
  it('plays the script clock; pause stops it and freezes the queue (speed 0)', async () => {
    vi.useFakeTimers();
    await act(async () => { render(<Demo3D />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(screen.getByText(/Demo 3D · 0:0[67]/)).toBeTruthy();
    expect(Number(screen.getByTestId('w3d-mock').getAttribute('data-units'))).toBe(2);   // idea + spec
    fireEvent.click(screen.getByTestId('demo3d-play'));
    expect(screen.getByTestId('w3d-mock').getAttribute('data-speed')).toBe('0');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByText(/Demo 3D · 0:0[67]/)).toBeTruthy();
  });
  it('a step jumps just before it; speed and stage count are toggles', async () => {
    await act(async () => { render(<Demo3D />); });
    const steps = screen.getAllByTestId('demo3d-step');
    expect(steps).toHaveLength(DEMO_STEPS.length);
    fireEvent.click(steps.at(-1)!);
    expect(screen.getByText(/Demo 3D · 1:26/)).toBeTruthy();                  // 87 − 0.5
    fireEvent.click(screen.getByTestId('demo3d-speed-4'));
    expect(screen.getByTestId('demo3d-speed-4').getAttribute('aria-pressed')).toBe('true');
    expect((await screen.findByTestId('w3d-mock')).getAttribute('data-speed')).toBe('4');
    fireEvent.click(screen.getByTestId('demo3d-stages-3'));
    expect(screen.getByTestId('demo3d-stages-3').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(/Demo 3D · 0:00 \/ 2:30/)).toBeTruthy();           // 90 + 2 × 30
  });
  it('hero: &hero=gundam in the URL, else the remembered choice', async () => {
    localStorage.setItem('af.workflow.hero', 'gundam');
    await act(async () => { render(<Demo3D />); });
    expect(screen.getByTestId('w3d-mock').getAttribute('data-hero')).toBe('gundam');
    cleanup(); localStorage.clear();
    await act(async () => { render(<Demo3D />); });
    expect(screen.getByTestId('w3d-mock').getAttribute('data-hero')).toBe('rocket');
    cleanup(); window.history.replaceState(null, '', '/?demo=3d&hero=gundam');
    await act(async () => { render(<Demo3D />); });
    expect(screen.getByTestId('w3d-mock').getAttribute('data-hero')).toBe('gundam');
    cleanup(); localStorage.setItem('af.workflow.hero', 'gundam'); window.history.replaceState(null, '', '/?demo=3d&hero=garbage');
    await act(async () => { render(<Demo3D />); });
    expect(screen.getByTestId('w3d-mock').getAttribute('data-hero')).toBe('gundam');   // unknown URL hero falls back to the stored one
  });
});
