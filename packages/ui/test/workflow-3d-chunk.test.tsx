// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { WorkflowView } from '../src/components/WorkflowView.tsx';

vi.mock('../src/components/Workflow3D.tsx', () => { throw new Error('chunk 404'); });

beforeEach(() => {
  installCanvasStubs(); localStorage.setItem('af.workflow.skin', '3d');
  store.set(() => ({ ...initialState, hydrated: true, lines: { s1: { sessionId: 's1', mode: 'superpowers', units: [], workers: [], asks: [], recent: [], warning: null, updatedAt: '' } } }));
});

describe('lazy 3D chunk failure', () => {
  it('falls back to 2D with a message instead of blanking the view', async () => {
    await act(async () => { render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />); });
    expect(screen.getByTestId('w3d-fallback').textContent).toMatch(/Không mở được 3D/);
    expect(screen.getByTestId('workflow-view')).toBeTruthy();
  });
});
