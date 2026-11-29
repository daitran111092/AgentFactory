// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import type { TreeNode } from '../src/line/work-tree.ts';

// A tree whose child row is not drawn (the root shows no Implement step to list it under) until `drawn` flips.
let drawn = false;
vi.mock('../src/line/work-tree.ts', () => ({
  buildWorkTree: (line: SessionLineDTO): TreeNode[] => {
    const [root, kid] = line.units;
    const node = (u: LineUnit, impl: boolean): TreeNode => ({ unit: u, color: '#000', current: 'chờ', children: [],
      steps: [{ station: 'split', label: 'Splitter', status: 'done' }, ...(impl ? [{ station: 'implement' as const, label: 'Implement', status: 'current' as const }] : [])] });
    return [{ ...node(root, drawn), children: [node(kid, false)] }];
  },
}));
const { WorkTreePanel } = await import('../src/components/WorkTreePanel.tsx');

afterEach(cleanup);
const U = (id: string, over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind: 'task', title: id, parentId: null, rootId: 'bl:r', station: 'implement', state: 'active', since: null, ...over });
const L = (updatedAt: string): SessionLineDTO =>
  ({ sessionId: 's1', mode: 'superpowers', units: [U('bl:r'), U('task:idea:1', { parentId: 'bl:r' })], workers: [], asks: [], recent: [], warning: null, updatedAt });

describe('WorkTreePanel scroll target', () => {
  const orig = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  afterEach(() => {
    if (orig) Object.defineProperty(Element.prototype, 'scrollIntoView', orig);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
  it('is dropped when the selected unit has no row after the reveal — no surprise scroll on a later update', () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push((this as HTMLElement).dataset.testid ?? ''); };
    const { rerender } = render(<WorkTreePanel line={L('1')} selected="task:idea:1" onSelect={() => {}} />);
    expect(scrolled).toEqual([]);
    drawn = true;
    rerender(<WorkTreePanel line={L('2')} selected="task:idea:1" onSelect={() => {}} />);
    expect(scrolled).toEqual([]);
  });
});
