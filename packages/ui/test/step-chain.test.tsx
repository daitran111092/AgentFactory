// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { buildWorkTree } from '../src/line/work-tree.ts';
import { StepChain, pickChainRoot } from '../src/components/StepChain.tsx';

afterEach(cleanup);
const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: id, parentId: null, rootId: id, station, state, since: null, ...over });
const L = (units: LineUnit[], over: Partial<SessionLineDTO> = {}): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '', ...over });
// A: planned branch, task 1 implementing. B: a later bounded job, already delivered. C: done idea… latest moving = A.
const line = L([
  U('bl:aaa', 'task', 'implement', 'done', { title: 'Alpha' }),
  U('plan:p', 'plan', 'planned', 'waiting', { parentId: 'bl:aaa', rootId: 'bl:aaa' }),
  U('task:p#1', 'task', 'implement', 'active', { parentId: 'plan:p', rootId: 'bl:aaa' }),
  U('task:p#2', 'task', 'queued', 'waiting', { parentId: 'plan:p', rootId: 'bl:aaa' }),
  U('bl:bbb', 'rocket', 'delivered', 'done', { title: 'Beta', outcome: 'done' }),
]);

describe('pickChainRoot', () => {
  const tree = buildWorkTree(line);
  it('3D focus first, then the selected branch, then the latest moving branch', () => {
    expect(pickChainRoot(tree, 'bl:bbb', 'bl:aaa')?.unit.id).toBe('bl:bbb');
    expect(pickChainRoot(tree, null, 'bl:bbb')?.unit.id).toBe('bl:bbb');
    expect(pickChainRoot(tree, null, null)?.unit.id).toBe('bl:aaa');
    expect(pickChainRoot(tree, 'gone', null)?.unit.id).toBe('bl:aaa');
  });
  it('nothing moving ⇒ the latest branch; empty tree ⇒ null', () => {
    expect(pickChainRoot(buildWorkTree(L([U('bl:x', 'rocket', 'delivered', 'done', { outcome: 'done' })])), null, null)?.unit.id).toBe('bl:x');
    expect(pickChainRoot([], null, null)).toBeNull();
  });
});

describe('StepChain', () => {
  it('draws the branch steps with their status; Splitter done, Implement current', () => {
    render(<StepChain line={line} focused={null} selectedRoot={null} onSelect={() => {}} />);
    expect(screen.getByTestId('wf-chain-plan')).toHaveClass('done');
    expect(screen.getByTestId('wf-chain-split')).toHaveClass('done');
    expect(screen.getByTestId('wf-chain-implement')).toHaveClass('current');
    expect(screen.getByTestId('wf-chain-delivered')).toHaveClass('todo');
    expect(screen.getByTestId('wf-chain-plan').textContent).toContain('✔');
  });
  it('👋 step is marked wait with the asking sentence', () => {
    const w = L([U('idea:1', 'idea', 'brainstorm', 'active')], { awaiting: { unitId: 'idea:1', station: 'brainstorm', text: 'Duyệt thiết kế?' } } as Partial<SessionLineDTO>);
    render(<StepChain line={w} focused={null} selectedRoot={null} onSelect={() => {}} />);
    expect(screen.getByTestId('wf-chain-brainstorm')).toHaveClass('wait');
    expect(screen.getByTestId('wf-chain-brainstorm').title).toContain('Duyệt thiết kế?');
  });
  it('a click selects the followed branch', () => {
    const onSelect = vi.fn();
    render(<StepChain line={line} focused="bl:bbb" selectedRoot={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId('wf-chain'));
    expect(onSelect).toHaveBeenCalledWith('bl:bbb');
  });
  it('no units ⇒ nothing drawn', () => {
    render(<StepChain line={L([])} focused={null} selectedRoot={null} onSelect={() => {}} />);
    expect(screen.queryByTestId('wf-chain')).toBeNull();
  });
});
