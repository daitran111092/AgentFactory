// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import type { LineUnit, SessionDTO, SessionLineDTO } from '@af/shared';
import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState } from '../src/state/reduce.ts';
import { installCanvasStubs } from './helpers/canvas.ts';
import { WorkflowView } from '../src/components/WorkflowView.tsx';
import { hitTest } from '../src/line/hit.ts';
import { SessionRow } from '../src/components/SessionRow.tsx';

vi.mock('../src/line/hit.ts', async (orig) => {
  const actual = await orig<typeof import('../src/line/hit.ts')>();
  return { ...actual, hitTest: vi.fn(actual.hitTest) };
});

afterEach(cleanup);

const session = (id: string): SessionDTO => ({
  id, projectId: 'p', sliceId: null, cwd: '/r', claudeSessionId: null, runner: 'cli', state: 'running', title: `title ${id}`,
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: '2026-09-30T09:00:00Z', updatedAt: '2026-09-30T09:00:00Z',
});
const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: id, parentId: null, rootId: 'idea:1', station, state, since: null, ...over });
const line = (over: Partial<SessionLineDTO> = {}): SessionLineDTO => ({
  sessionId: 's1', mode: 'superpowers',
  units: [
    U('idea:1', 'idea', 'brainstorm', 'done', { title: 'Git branch chip' }),
    U('spec:/r/docs/specs/a.md', 'spec', 'spec', 'done', { parentId: 'idea:1', title: 'A spec', path: '/r/docs/specs/a.md' }),
    U('plan:/r/docs/plans/a.md', 'plan', 'planned', 'done', { parentId: 'spec:/r/docs/specs/a.md', title: 'A plan', total: 2, doneCount: 1 }),
    U('task:/r/docs/plans/a.md#1', 'task', 'assemble', 'done', { parentId: 'plan:/r/docs/plans/a.md', title: 'One', lines: ['complete (commits a..b)'] }),
    U('task:/r/docs/plans/a.md#2', 'task', 'implement', 'active', { parentId: 'plan:/r/docs/plans/a.md', title: 'Two', lines: ['dispatched implementer'] }),
  ],
  workers: [{ ref: 'sub:x', role: 'Explore', description: 'Explore sidebar', station: 'brainstorm' }],
  asks: [], recent: ['Task 2: dispatched implementer'], warning: null, updatedAt: '2026-09-30T10:00:00Z', ...over,
});

beforeEach(() => {
  installCanvasStubs();
  store.set(() => ({ ...initialState, hydrated: true, sessions: { s1: session('s1') }, lines: { s1: line() } }));
});

describe('WorkflowView (session line)', () => {
  it('Worktree starts collapsed; no ledger, no unit chips (spec #4, #5)', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    const toggle = screen.getByTestId('wf-tree-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-label', 'Hiện Worktree');
    expect(screen.queryByTestId('wf-tree')).toBeNull();
    expect(screen.queryByTestId('wf-ledger')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Các đơn vị' })).toBeNull();
  });

  it('HUD; unit panel shows lineage and navigates it', () => {
    const onOpenChat = vi.fn();
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={onOpenChat} />);
    expect(screen.getByTestId('wf-summary').textContent).toBe('1 ý tưởng · 0 rocket · 2 đang chạy');
    expect(screen.getByTestId('wf-mode').textContent).toBe('superpowers');
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    fireEvent.click(screen.getByTestId('wf-tree-expand-idea:1'));
    fireEvent.click(screen.getByTestId('wf-tree-task:/r/docs/plans/a.md#2'));
    const panel = screen.getByTestId('wf-unit-panel');
    expect(panel.textContent).toContain('Two');
    expect(panel.textContent).toContain('dispatched implementer');
    expect(screen.getByTestId('wf-lineage-idea:1').textContent).toContain('Git branch chip');
    fireEvent.click(screen.getByTestId('wf-lineage-spec:/r/docs/specs/a.md'));
    expect(screen.getByTestId('wf-unit-panel').textContent).toContain('/r/docs/specs/a.md');
    fireEvent.click(screen.getByText('Mở chat'));
    expect(onOpenChat).toHaveBeenCalledWith('s1');
  });

  it('no line in the store → fetches it once and renders the summary', async () => {
    store.set((s) => ({ ...s, lines: {} }));
    const spy = vi.spyOn(Api, 'sessionLine').mockResolvedValue(line());
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    expect(await screen.findByTestId('wf-summary')).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('s1');
    spy.mockRestore();
  });

  it('no line yet → wf-missing; back works', () => {
    vi.spyOn(Api, 'sessionLine').mockRejectedValue(new Error('404'));
    store.set((s) => ({ ...s, lines: {} }));
    const onBack = vi.fn();
    render(<WorkflowView sessionId="s1" onBack={onBack} onOpenChat={() => {}} />);
    expect(screen.getByTestId('wf-missing')).toBeTruthy();
    fireEvent.click(screen.getByTestId('wf-back'));
    expect(onBack).toHaveBeenCalled();
  });
});

describe('WorkflowView · work tree', () => {
  it('lists roots; expanding shows steps with ✔; clicking a child task selects it; toggle hides the tree', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    const tree = screen.getByTestId('wf-tree');
    expect(tree.textContent).toContain('Git branch chip');
    expect(screen.queryByTestId('wf-step-idea:1-brainstorm')).toBeNull();
    fireEvent.click(screen.getByTestId('wf-tree-expand-idea:1'));
    expect(screen.getByTestId('wf-step-idea:1-brainstorm').textContent).toContain('✔');
    expect(screen.getByTestId('wf-step-idea:1-spec').className).toContain('done');
    expect(screen.getByTestId('wf-step-idea:1-implement').className).toContain('current');
    expect(screen.getByTestId('wf-step-idea:1-final').className).toContain('todo');
    fireEvent.click(screen.getByTestId('wf-tree-task:/r/docs/plans/a.md#2'));
    expect(screen.getByTestId('wf-unit-panel').textContent).toContain('Two');
    expect(screen.getByTestId('wf-step-task:/r/docs/plans/a.md#2-implement').className).toContain('current');
    expect(screen.getByTestId('workflow-view').className).toContain('tree-open');
    expect(screen.getByTestId('wf-tree-toggle')).toHaveAttribute('aria-label', 'Ẩn Worktree');
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.queryByTestId('wf-tree')).toBeNull();
    expect(screen.getByTestId('workflow-view').className).not.toContain('tree-open');
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.getByTestId('wf-tree')).toBeTruthy();
  });

  it('clicking a root row selects it; copies note on a backlog unit', () => {
    store.set((s) => ({ ...s, lines: { s1: line({ units: [
      U('bl:abc123', 'task', 'implement', 'active', { rootId: 'bl:abc123', title: 'TASK-107 search', copies: [{ section: 'inbox', text: 'TASK-107 old' }] }),
    ] }) } }));
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.getByTestId('wf-tree-copies-bl:abc123').textContent).toContain('bản cũ còn ở 📥 Inbox');
    fireEvent.click(screen.getByTestId('wf-tree-bl:abc123'));
    expect(screen.getByTestId('wf-unit-panel').textContent).toContain('TASK-107 search');
    expect(screen.getByTestId('wf-step-bl:abc123-implement').className).toContain('current');
  });
});

describe('WorkflowView · work tree (fix round 1)', () => {
  it('a branch the user collapsed stays collapsed across a line update', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    fireEvent.click(screen.getByTestId('wf-tree-idea:1'));
    expect(screen.getByTestId('wf-step-idea:1-brainstorm')).toBeTruthy();
    fireEvent.click(screen.getByTestId('wf-tree-expand-idea:1'));
    expect(screen.queryByTestId('wf-step-idea:1-brainstorm')).toBeNull();
    act(() => store.set((s) => ({ ...s, lines: { s1: line({ updatedAt: '2026-09-30T10:01:00Z' }) } })));
    expect(screen.queryByTestId('wf-step-idea:1-brainstorm')).toBeNull();
  });

  it('selecting a plan (not a root, not a task) opens its root; chevron and toggle are labelled', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    vi.mocked(hitTest).mockReturnValueOnce({ nodeId: 'box:assemble-plan:/r/docs/plans/a.md', part: 'body', x: 0, y: 0, w: 1, h: 1 });
    const cv = screen.getByTestId('wf-canvas');
    fireEvent.pointerDown(cv, { button: 0, isPrimary: true, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(cv, { button: 0, isPrimary: true, clientX: 10, clientY: 10 });
    expect(screen.getByTestId('wf-step-idea:1-plan').textContent).toContain('xong');
    expect(screen.getByTestId('wf-tree-expand-idea:1').getAttribute('aria-label')).toContain('Git branch chip');
    expect(screen.getByTestId('wf-tree-toggle').getAttribute('aria-controls')).toBe('wf-tree');
  });
});

describe('WorkflowView · work tree (fix round 2)', () => {
  const orig = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  afterEach(() => {
    if (orig) Object.defineProperty(Element.prototype, 'scrollIntoView', orig);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
  it('selecting a task of a collapsed branch on the canvas scrolls to its row once the branch opens', () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push((this as HTMLElement).dataset.testid ?? ''); };
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.queryByTestId('wf-tree-task:/r/docs/plans/a.md#2')).toBeNull();
    vi.mocked(hitTest).mockReturnValueOnce({ nodeId: 'unit:task:/r/docs/plans/a.md#2', part: 'body', x: 0, y: 0, w: 1, h: 1 });
    const cv = screen.getByTestId('wf-canvas');
    fireEvent.pointerDown(cv, { button: 0, isPrimary: true, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(cv, { button: 0, isPrimary: true, clientX: 10, clientY: 10 });
    expect(screen.getByTestId('wf-tree-task:/r/docs/plans/a.md#2')).toBeTruthy();
    expect(scrolled).toContain('wf-tree-task:/r/docs/plans/a.md#2');
  });
});

describe('SessionRow line chip', () => {
  it('superpowers lines only; text from lineChip; display only (no link to the hidden Workflow screen)', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<SessionRow session={session('s1')} selected={false} asking={false} onOpen={onOpen} line={line({ mode: 'chat' })} />);
    expect(screen.queryByTestId('wf-chip-s1')).toBeNull();
    rerender(<SessionRow session={session('s1')} selected={false} asking={false} onOpen={onOpen} line={line()} />);
    const chip = screen.getByTestId('wf-chip-s1');
    expect(chip.textContent).toBe('⚙ 1/2');
    expect(chip.className).toContain('run');
    expect(chip.getAttribute('role')).toBeNull();
    fireEvent.click(chip);
    expect(onOpen).toHaveBeenCalledTimes(1);   // not a link: the click falls through to the row
  });
});

describe('awaiting your approval (👋)', () => {
  const awaiting = { station: 'brainstorm' as const, unitId: 'idea:1', since: '2026-09-30T10:00:00Z', text: 'Bạn thấy thiết kế này ổn chưa?' };
  const waiting = () => line({ units: [U('idea:1', 'idea', 'brainstorm', 'waiting', { title: 'File attach' })], workers: [], recent: [], awaiting });
  it('HUD 👋 button opens the chat; the tree row and step say "chờ duyệt"', () => {
    store.set((s) => ({ ...s, lines: { s1: waiting() } }));
    const onOpenChat = vi.fn();
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={onOpenChat} />);
    const btn = screen.getByTestId('wf-wait');
    expect(btn.textContent).toBe('👋 chờ duyệt');
    expect(btn.getAttribute('title')).toBe(awaiting.text);
    expect(btn.querySelector('span.wave')?.textContent).toBe('👋');
    fireEvent.click(btn);
    expect(onOpenChat).toHaveBeenCalledWith('s1');
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.getByTestId('wf-tree-idea:1').textContent).toContain('👋 chờ duyệt');
    expect(screen.getByTestId('wf-tree-idea:1').querySelector('span.wave')).toBeTruthy();
    fireEvent.click(screen.getByTestId('wf-tree-expand-idea:1'));
    const step = screen.getByTestId('wf-step-idea:1-brainstorm');
    expect(step.textContent).toContain('👋');
    expect(step.querySelector('span.wave')?.textContent).toBe('👋');
    expect(step.textContent).toContain('chờ duyệt');
    expect(step.getAttribute('title')).toBe(awaiting.text);
  });
  it('no awaiting ⇒ no 👋 button', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    expect(screen.queryByTestId('wf-wait')).toBeNull();
  });
  it('sidebar chip shows "duyệt" (no second hand); the purple review dot stays', () => {
    const s = { ...session('s1'), state: 'idle' as const, needsReview: true };
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} line={waiting()} />);
    const chip = screen.getByTestId('wf-chip-s1');
    expect(chip.textContent).toBe('duyệt');
    expect(chip.className).toContain('wait');
    expect(chip.getAttribute('title')).toBe(awaiting.text);
    expect(document.querySelector('.dot.review')).toBeTruthy();
    expect(chip.querySelector('span.wave')).toBeNull();
    expect(screen.getAllByText('👋')).toHaveLength(1);
  });
  it('session row: a waving 👋 by the title (any mode), titled with the asking sentence', () => {
    const s = { ...session('s1'), state: 'idle' as const, needsReview: true };
    const chat = { ...waiting(), mode: 'chat' as const };
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} line={chat} />);
    const hand = screen.getByTestId('session-wave');
    expect(hand.textContent).toBe('👋');
    expect(hand.className).toContain('wave');
    expect(hand.getAttribute('aria-label')).toBe('Chờ bạn duyệt');
    expect(hand.getAttribute('title')).toBe(awaiting.text);
    expect(hand.closest('.flag')?.previousElementSibling?.className).toContain('side-title');
    expect(document.querySelector('.dot.review')).toBeTruthy();
    expect(screen.queryByTestId('wf-chip-s1')).toBeNull();     // chat mode: no workflow chip, the hand says it
  });
  it('session row: no 👋 without awaiting (or without a line)', () => {
    const s = { ...session('s1'), state: 'idle' as const };
    const { unmount } = render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} line={{ ...waiting(), awaiting: undefined }} />);
    expect(screen.queryByTestId('session-wave')).toBeNull();
    unmount();
    render(<SessionRow session={s} selected={false} asking={false} onOpen={() => {}} />);
    expect(screen.queryByTestId('session-wave')).toBeNull();
  });
});

describe('WorkflowView: Worktree column clears delivered work', () => {
  const shipped = [
    U('bl:done1', 'rocket', 'delivered', 'done', { rootId: 'bl:done1', title: 'Shipped thing' }),
  ];
  beforeEach(() => {
    localStorage.clear();
    store.set((s) => ({ ...s, lines: { s1: line({ units: [...line().units, ...shipped] }) } }));
  });

  it('the column is named Worktree', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    expect(screen.getByTestId('wf-tree-toggle').getAttribute('aria-label')).toBe('Hiện Worktree');
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.getByLabelText('Worktree').textContent).toContain('Worktree');
    expect(screen.getByTestId('wf-tree-toggle').getAttribute('aria-label')).toBe('Ẩn Worktree');
  });

  it('clear hides delivered roots from the tree and the HUD; open work stays; survives a remount', () => {
    const { unmount } = render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.getByTestId('wf-summary').textContent).toBe('1 ý tưởng · 1 rocket · 2 đang chạy');
    const btn = screen.getByTestId('wf-tree-clear');
    expect(btn.textContent).toContain('1');
    fireEvent.click(btn);
    expect(screen.queryByTestId('wf-tree-bl:done1')).toBeNull();
    expect(screen.getByTestId('wf-tree-idea:1')).toBeTruthy();
    expect(screen.getByTestId('wf-summary').textContent).toBe('1 ý tưởng · 0 rocket · 2 đang chạy');
    expect(screen.getByTestId('wf-tree-clear')).toBeDisabled();
    unmount();
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    expect(screen.queryByTestId('wf-tree-bl:done1')).toBeNull();
  });

  it('the sidebar shows no chip for delivered rockets, cleared or not', () => {
    const done = line({ units: [U('idea:1', 'idea', 'brainstorm', 'done'), U('rocket:a', 'rocket', 'delivered', 'done', { parentId: 'idea:1' })] });
    const { rerender } = render(<SessionRow session={session('s1')} selected={false} asking={false} onOpen={() => {}} line={done} />);
    expect(screen.queryByTestId('wf-chip-s1')).toBeNull();
    rerender(<SessionRow session={session('s1')} selected={false} asking={false} onOpen={() => {}} line={done} cleared={['idea:1']} />);
    expect(screen.queryByTestId('wf-chip-s1')).toBeNull();
  });

  it('clearing in the Workflow records the ids in the store for the sidebar', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    fireEvent.click(screen.getByTestId('wf-tree-clear'));
    expect(store.get().lineCleared.s1).toEqual(['bl:done1']);
  });

  it('a selected unit that gets cleared closes its panel', () => {
    render(<WorkflowView sessionId="s1" onBack={() => {}} onOpenChat={() => {}} />);
    fireEvent.click(screen.getByTestId('wf-tree-toggle'));
    fireEvent.click(screen.getByTestId('wf-tree-bl:done1'));
    expect(screen.getByTestId('wf-unit-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId('wf-tree-clear'));
    expect(screen.queryByTestId('wf-unit-panel')).toBeNull();
  });
});
