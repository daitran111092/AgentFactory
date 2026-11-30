// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { AppEvent, LineUnit, SessionLineDTO, LineStation } from '@af/shared';
import { taskRows, fmtElapsed, splitClosed } from '../src/components/taskList.ts';
import { store } from '../src/state/store.ts';
import { applySnapshot, initialState, reduce } from '../src/state/reduce.ts';
import { session } from './helpers/world.ts';
import { TaskList, tasksLabel } from '../src/components/TaskList.tsx';
import { RightColumn } from '../src/components/RightColumn.tsx';

afterEach(() => { cleanup(); store.set(() => initialState); });

const NOW = Date.parse('2026-11-24T10:00:00Z');
const unit = (id: string, station: LineStation, over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind: 'task', title: `Task ${id}`, station, state: 'waiting', since: null, ...over }) as LineUnit;
const line = (units: LineUnit[]): SessionLineDTO =>
  ({ sessionId: 's', mode: 'superpowers', units, workers: [], asks: [], recent: [], warning: null, updatedAt: '' });

describe('taskRows', () => {
  it('undefined line gives no rows', () => { expect(taskRows(undefined)).toEqual([]); });
  it('maps stations to badges, skips non-task units', () => {
    const rows = taskRows(line([
      unit('1', 'review', { state: 'active', since: 'x' }),
      unit('2', 'queued'),
      unit('3', 'implement', { state: 'done' }),
      unit('4', 'delivered'),
      unit('5', 'fix', { fixRounds: 2 }),
      { ...unit('9', 'implement'), kind: 'plan' } as LineUnit,
    ]));
    expect(rows.map((r) => r.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(rows.map((r) => r.badge)).toEqual(['REVIEW', 'QUEUE', 'DONE', 'DONE', 'FIX']);
    expect(rows[0]).toMatchObject({ active: true, since: 'x' });
    expect(rows[4]!.fixRounds).toBe(2);
  });
});

describe('fmtElapsed', () => {
  it('compact style', () => {
    expect(fmtElapsed(30_000)).toBe('(<1m)');
    expect(fmtElapsed(4 * 60_000)).toBe('(4m)');
    expect(fmtElapsed(65 * 60_000)).toBe('(1h 05m)');
  });
});

describe('<TaskList>', () => {
  it('empty state', () => {
    render(<TaskList line={undefined} now={NOW} />);
    expect(screen.getByText('No tasks')).toBeInTheDocument();
  });
  it('progress title, active task, elapsed, FIX rounds', () => {
    const since = new Date(NOW - 4 * 60_000).toISOString();
    const l = line([
      unit('1', 'finish', { state: 'done' }), unit('2', 'delivered'),
      unit('3', 'review', { state: 'active', since }), unit('4', 'fix', { fixRounds: 2 }), unit('5', 'queued'),
    ]);
    render(<TaskList line={l} now={NOW} />);
    expect(tasksLabel(l)).toBe('Tasks 2/5');
    expect(tasksLabel(undefined)).toBe('Tasks');
    const active = screen.getByText('Task 3').closest('li')!;
    expect(active).toHaveAttribute('aria-current', 'step');
    expect(active).toHaveTextContent('(4m)');
    expect(screen.getByText('FIX ×2')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').filter((li) => li.getAttribute('aria-current') === 'step')).toHaveLength(1);
  });
});

describe('<RightColumn>', () => {
  it('shows tasks empty state without a session', () => {
    render(<RightColumn accounts={{}} settings={null} lines={{}} sessionId={null} onManage={() => {}} />);
    expect(screen.getByText('No tasks')).toBeInTheDocument();
  });
});

describe('splitClosed', () => {
  it('closed = in the set AND DONE, both in input order; unknown ids ignored', () => {
    const rows = taskRows(line([unit('1', 'implement', { state: 'done' }), unit('2', 'implement'), unit('3', 'delivered'), unit('4', 'assemble', { state: 'done' })]));
    const { open, closed } = splitClosed(rows, new Set(['4', '1', '2', 'gone']));
    expect(open.map((r) => r.id)).toEqual(['2', '3']);
    expect(closed.map((r) => r.id)).toEqual(['1', '4']);
  });
});

describe('reduce · closedTasks', () => {
  it('hydrates from the snapshot, applies closed-tasks.updated and drops with the session', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [session('s')], interactions: [], lastSeq: 1,
      closedTasks: [{ sessionId: 's', unitId: 'a', closedAt: '' }, { sessionId: 's', unitId: 'b', closedAt: '' }] });
    expect(s.closedTasks.s).toEqual(['a', 'b']);
    s = reduce(s, { t: 'closed-tasks.updated', sessionId: 's', unitIds: [], seq: 2, at: '' } as AppEvent);
    expect(s.closedTasks.s).toBeUndefined();
    s = reduce(s, { t: 'closed-tasks.updated', sessionId: 's', unitIds: ['a'], seq: 3, at: '' } as AppEvent);
    s = reduce(s, { t: 'session.removed', sessionId: 's', projectId: 'P', seq: 4, at: '' } as AppEvent);
    expect(s.closedTasks.s).toBeUndefined();
  });
});

describe('<TaskList> closing', () => {
  const l = () => line([unit('1', 'implement', { state: 'done' }), unit('2', 'queued'), unit('3', 'delivered')]);
  it('collapsed Closed group, close one, close done, reopen', () => {
    const onClose = vi.fn(); const onReopen = vi.fn();
    render(<TaskList line={l()} now={NOW} closedIds={['3']} onClose={onClose} onReopen={onReopen} />);
    expect(screen.getByText('Task 1')).toBeInTheDocument();
    expect(screen.getByText('Task 2')).toBeInTheDocument();
    expect(screen.queryByText('Task 3')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Closed (1)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const row1 = screen.getByText('Task 1').closest('li')!;
    fireEvent.click(within(row1).getByRole('button', { name: 'Close task' }));
    expect(onClose).toHaveBeenLastCalledWith(['1']);
    expect(within(screen.getByText('Task 2').closest('li')!).queryByRole('button', { name: 'Close task' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close done' }));
    expect(onClose).toHaveBeenLastCalledWith(['1']);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(within(screen.getByText('Task 3').closest('li')!).getByRole('button', { name: 'Reopen task' }));
    expect(onReopen).toHaveBeenCalledWith('3');
  });
  it('no Close done when every DONE task is closed; all closed message', () => {
    render(<TaskList line={line([unit('1', 'delivered'), unit('3', 'delivered')])} now={NOW} closedIds={['1', '3']} onClose={() => {}} onReopen={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Close done' })).toBeNull();
    expect(screen.getByText('All tasks closed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Closed (2)' })).toBeInTheDocument();
  });
});

describe('<RightColumn> closed tasks', () => {
  it('per-session closed set; the group collapses again on switch', () => {
    const lines = { a: { ...l2(), sessionId: 'a' }, b: { ...l2(), sessionId: 'b' } };
    store.set((s) => ({ ...s, closedTasks: { a: ['1'], b: ['1', '3'] } }));
    const { rerender } = render(<RightColumn accounts={{}} settings={null} lines={lines} sessionId="a" onManage={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Closed (1)' }));
    expect(screen.getByRole('button', { name: 'Closed (1)' })).toHaveAttribute('aria-expanded', 'true');
    rerender(<RightColumn accounts={{}} settings={null} lines={lines} sessionId="b" onManage={() => {}} />);
    expect(screen.getByRole('button', { name: 'Closed (2)' })).toHaveAttribute('aria-expanded', 'false');
  });
});
function l2() { return line([unit('1', 'delivered'), unit('2', 'queued'), unit('3', 'delivered')]); }

describe('task × / ↺ keyboard reach', () => {
  it('hidden by opacity, not visibility (visibility:hidden buttons are skipped by Tab, so :focus-within never shows them)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8');
    const rule = /\.task-x \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(rule).not.toMatch(/visibility/);
    expect(rule).toMatch(/opacity: 0/);
  });
});
