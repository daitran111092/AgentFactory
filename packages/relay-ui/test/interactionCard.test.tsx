// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { InteractionCard } from '../src/components/InteractionCard.tsx';

const base = { id: 'i1', sessionId: 's1', status: 'pending', answer: null, createdAt: '', answeredAt: null } as any;

afterEach(cleanup);

describe('InteractionCard', () => {
  it('permission: Yes produces allow, No produces deny — shows only toolName', () => {
    const onAnswer = vi.fn();
    render(<InteractionCard interaction={{ ...base, kind: 'permission', payload: { kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf /SECRET' }, toolUseId: null } }} onAnswer={onAnswer} />);
    expect(screen.getByText(/Bash/)).toBeInTheDocument();
    expect(screen.queryByText(/SECRET/)).toBeNull();
    fireEvent.click(screen.getByText(/^Yes$/));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'permission', decision: 'allow' });
    fireEvent.click(screen.getByText(/^No$/));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'permission', decision: 'deny' });
  });
  it('question: answer is keyed by the question text (what AskUserQuestion reads), not the header', () => {
    const onAnswer = vi.fn();
    render(<InteractionCard interaction={{ ...base, kind: 'question', payload: { kind: 'question', input: {}, toolUseId: null, questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }] }] } }} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByText('A'));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'question', answers: { 'Which?': 'A' } });
  });
  it('gate: picking an option produces a gate choice', () => {
    const onAnswer = vi.fn();
    render(<InteractionCard interaction={{ ...base, kind: 'gate', payload: { kind: 'gate', text: 'Go?', options: ['ok', 'stop'] } }} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByText('stop'));
    expect(onAnswer).toHaveBeenCalledWith({ kind: 'gate', choice: 'stop' });
  });
  it('spawn: one compact line, no buttons (approve on the computer)', () => {
    const { container } = render(<InteractionCard interaction={{ ...base, kind: 'spawn', payload: { kind: 'spawn', projectId: 'p', projectName: 'kdrive', title: 'Fix KDrive', prompt: 'x', permissionMode: 'default' } }} onAnswer={vi.fn()} />);
    expect(screen.getByText('Approve on desktop: create session Fix KDrive')).toBeInTheDocument();
    expect(container.querySelector('button')).toBeNull();
  });

  it('spawn_batch: read-only line, no buttons', () => {
    const row = { projectId: 'p', projectName: 'k', title: 't', prompt: 'x', items: [], vendor: 'claude', permissionMode: 'default' };
    const { container } = render(<InteractionCard interaction={{ ...base, kind: 'spawn_batch', payload: { kind: 'spawn_batch', rows: [row, row, row] } }} onAnswer={vi.fn()} />);
    expect(screen.getByText('Approve on desktop: split into 3 sessions')).toBeInTheDocument();
    expect(container.querySelector('button')).toBeNull();
  });

  describe('disabled until synced', () => {
    const perm = { ...base, kind: 'permission', payload: { kind: 'permission', toolName: 'Bash', input: {}, toolUseId: null } };
    const q = { ...base, kind: 'question', payload: { kind: 'question', input: {}, toolUseId: null, questions: [{ question: 'Which?', options: [{ label: 'A' }] }] } };
    const gate = { ...base, kind: 'gate', payload: { kind: 'gate', text: 'Go?', options: ['ok'] } };
    it.each([['permission', perm], ['question', q], ['gate', gate]])('%s: buttons disabled, no answer sent, syncing label shown', (_k, inter) => {
      const onAnswer = vi.fn();
      const { container } = render(<InteractionCard interaction={inter as any} onAnswer={onAnswer} disabled />);
      const buttons = [...container.querySelectorAll('button')];
      expect(buttons.length).toBeGreaterThan(0);
      for (const b of buttons) { expect(b).toBeDisabled(); fireEvent.click(b); }
      expect(onAnswer).not.toHaveBeenCalled();
      expect(screen.getByText('Syncing…')).toBeInTheDocument();
    });
  });
});
