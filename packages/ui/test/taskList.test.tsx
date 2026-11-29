// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { LineUnit, SessionLineDTO, LineStation } from '@af/shared';
import { taskRows, fmtElapsed } from '../src/components/taskList.ts';
import { TaskList, tasksLabel } from '../src/components/TaskList.tsx';
import { RightColumn } from '../src/components/RightColumn.tsx';

afterEach(cleanup);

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
    expect(screen.getByText('Chưa có task')).toBeInTheDocument();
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
    expect(screen.getByText('Chưa có task')).toBeInTheDocument();
  });
});
