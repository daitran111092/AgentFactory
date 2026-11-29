// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SessionList } from '../src/components/SessionList.tsx';
import { Banner } from '../src/components/Banner.tsx';
import { TopBar } from '../src/components/TopBar.tsx';

afterEach(() => { cleanup(); localStorage.clear(); });
const s = (id: string, extra: any = {}) => ({ id, title: id, state: 'idle', cwd: '/x/proj', archivedAt: null, updatedAt: '2026-11-29T07:00:00Z', ...extra }) as any;

describe('SessionList', () => {
  it('lists sessions and fires onOpen', () => {
    const onOpen = vi.fn();
    render(<SessionList sessions={[s('s1', { title: 'Build X', state: 'waiting' })]} onOpen={onOpen} />);
    fireEvent.click(screen.getByText('Build X'));
    expect(onOpen).toHaveBeenCalledWith('s1');
  });
  it('keeps archived sessions out of the live list and the count', () => {
    render(<SessionList sessions={[s('live'), s('old', { archivedAt: '2026-11-28T00:00:00Z' })]} onOpen={vi.fn()} />);
    expect(screen.getByText('live')).toBeInTheDocument();
    expect(screen.queryByText('old')).toBeNull();
    expect(document.querySelector('.list-head span')).toHaveTextContent('1');
  });
  it('puts sessions waiting on an answer first, then running, then most recent', () => {
    const sessions = [
      s('recent', { updatedAt: '2026-11-29T08:00:00Z' }),
      s('run', { state: 'running', updatedAt: '2026-11-29T06:00:00Z' }),
      s('asks', { updatedAt: '2026-11-29T05:00:00Z' }),
      s('older', { updatedAt: '2026-11-29T04:00:00Z' }),
    ];
    const interactions = [{ id: 'i1', sessionId: 'asks' }] as any;
    render(<SessionList sessions={sessions} interactions={interactions} onOpen={vi.fn()} />);
    const titles = [...document.querySelectorAll('.s-title')].map((e) => e.textContent);
    expect(titles).toEqual(['asks', 'run', 'recent', 'older']);
  });
  it('shows the state chip, project and pending-answer badge', () => {
    render(<SessionList sessions={[s('a', { state: 'running', cwd: '/Users/d/agent-factory' })]} interactions={[{ id: 'i', sessionId: 'a' }, { id: 'j', sessionId: 'a' }] as any} onOpen={vi.fn()} />);
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('agent-factory')).toBeInTheDocument();
    expect(screen.getByText('? 2')).toBeInTheDocument();
  });
  it('says so when there is nothing to show', () => {
    render(<SessionList sessions={[]} onOpen={vi.fn()} />);
    expect(screen.getByText(/no open sessions/i)).toBeInTheDocument();
  });
});

describe('SessionList sections', () => {
  const order = () => [...document.querySelectorAll('.p-head .p-name, .g-head, .s-title')].map((e) => e.textContent);
  const projects = [{ id: 'af', name: 'agent-factory' }, { id: 'web', name: 'web-portal' }];
  const groups = [{ id: 'gz', projectId: 'af', name: 'Zeta', createdAt: '' }, { id: 'ga', projectId: 'af', name: 'Alpha', createdAt: '' }];
  it('groups sessions under project headers, ungrouped first then groups by name', () => {
    const sessions = [
      s('z1', { projectId: 'af', groupId: 'gz', updatedAt: '2026-11-29T09:00:00Z' }),
      s('a1', { projectId: 'af', groupId: 'ga' }),
      s('root', { projectId: 'af', groupId: null }),
    ];
    render(<SessionList sessions={sessions} projects={projects} groups={groups} onOpen={vi.fn()} />);
    expect(order()).toEqual(['agent-factory', 'root', 'Alpha', 'a1', 'Zeta', 'z1', 'web-portal']); // projects without sessions follow (for +)
  });
  it('orders projects by pending answer, then active, then latest', () => {
    const sessions = [
      s('o1', { projectId: 'web', updatedAt: '2026-11-29T09:00:00Z' }),
      s('f1', { projectId: 'af', updatedAt: '2026-11-29T01:00:00Z' }),
    ];
    const { unmount } = render(<SessionList sessions={sessions} projects={projects} onOpen={vi.fn()} />);
    expect(order()).toEqual(['web-portal', 'o1', 'agent-factory', 'f1']);
    unmount();
    render(<SessionList sessions={sessions} projects={projects} interactions={[{ id: 'i', sessionId: 'f1' }] as any} onOpen={vi.fn()} />);
    expect(order()).toEqual(['agent-factory', 'f1', 'web-portal', 'o1']);
  });
  it('unknown project goes under Other', () => {
    render(<SessionList sessions={[s('x', { projectId: 'nope' })]} projects={projects} onOpen={vi.fn()} />);
    expect(order()).toEqual(['Other', 'x', 'agent-factory', 'web-portal']);
  });
  it('Other stays last among idle projects', () => {
    render(<SessionList sessions={[s('old', { projectId: 'nope', archivedAt: '2026-11-28T00:00:00Z' })]} projects={projects} onOpen={vi.fn()} />);
    const names = [...document.querySelectorAll('.p-name')].map((e) => e.textContent);
    expect(names.at(-1)).toBe('Other');
  });
  it('shows Syncing… until synced', () => {
    const { rerender } = render(<SessionList sessions={[s('x')]} synced={false} onOpen={vi.fn()} />);
    expect(screen.getByText('Syncing…')).toBeInTheDocument();
    rerender(<SessionList sessions={[s('x')]} synced onOpen={vi.fn()} />);
    expect(screen.queryByText('Syncing…')).toBeNull();
  });
});

describe('SessionList collapse, groups, Archived, new', () => {
  const projects = [{ id: 'af', name: 'agent-factory' }, { id: 'web', name: 'web-portal' }];
  const titles = () => [...document.querySelectorAll('.s-title')].map((e) => e.textContent);
  const head = (name: string) => screen.getAllByTestId('p-toggle').find((b) => b.textContent?.includes(name))!;

  it('tapping a project header collapses and expands it; the choice survives a remount', () => {
    const sessions = [s('a1', { projectId: 'af' }), s('o1', { projectId: 'web' })];
    const { unmount } = render(<SessionList sessions={sessions} projects={projects} onOpen={vi.fn()} />);
    fireEvent.click(head('agent-factory'));
    expect(titles()).toEqual(['o1']);
    expect(head('agent-factory')).toHaveAttribute('aria-expanded', 'false');
    unmount();
    render(<SessionList sessions={sessions} projects={projects} onOpen={vi.fn()} />);
    expect(titles()).toEqual(['o1']);
    fireEvent.click(head('agent-factory'));
    expect(titles().sort()).toEqual(['a1', 'o1']);
  });

  it('shows empty groups and collapses a group', () => {
    const groups = [{ id: 'g1', projectId: 'af', name: 'Sprint', createdAt: '' }, { id: 'g2', projectId: 'af', name: 'Empty', createdAt: '' }];
    render(<SessionList sessions={[s('in', { projectId: 'af', groupId: 'g1' })]} projects={projects} groups={groups} onOpen={vi.fn()} />);
    expect([...document.querySelectorAll('.g-head')].map((e) => e.textContent)).toEqual(['Empty', 'Sprint']);
    fireEvent.click(screen.getAllByTestId('g-toggle').find((b) => b.textContent?.includes('Sprint'))!);
    expect(titles()).toEqual([]);
  });

  it('archived sessions sit under a collapsed Archived (N) and open from there', () => {
    const onOpen = vi.fn();
    const sessions = [s('live', { projectId: 'af' }), s('old', { projectId: 'af', archivedAt: '2026-11-28T00:00:00Z' })];
    render(<SessionList sessions={sessions} projects={projects} onOpen={onOpen} />);
    const arch = screen.getByTestId('p-archived');
    expect(arch).toHaveTextContent('Archived (1)');
    expect(titles()).toEqual(['live']);
    fireEvent.click(arch);
    expect(titles()).toEqual(['live', 'old']);
    fireEvent.click(screen.getByText('old'));
    expect(onOpen).toHaveBeenCalledWith('old');
  });

  it('a project with only archived sessions (or none) is still listed, after the live ones', () => {
    const sessions = [s('o1', { projectId: 'web' }), s('old', { projectId: 'af', archivedAt: '2026-11-28T00:00:00Z' })];
    render(<SessionList sessions={sessions} projects={[...projects, { id: 'z', name: 'zeta' }]} onOpen={vi.fn()} />);
    expect([...document.querySelectorAll('.p-name')].map((e) => e.textContent)).toEqual(['web-portal', 'agent-factory', 'zeta']);
  });

  it('+ on a project asks for a new session there', () => {
    const onNew = vi.fn();
    render(<SessionList sessions={[s('a1', { projectId: 'af' })]} projects={projects} onOpen={vi.fn()} onNew={onNew} />);
    fireEvent.click(screen.getAllByTestId('p-new')[0]!);
    expect(onNew).toHaveBeenCalledWith('af');
  });
});

describe('Banner / TopBar', () => {
  it('shows an offline banner when the bridge is down', () => {
    render(<Banner bridgeOnline={false} />);
    expect(screen.getByText(/offline/i)).toBeInTheDocument();
  });
  it('renders nothing when online', () => {
    const { container } = render(<Banner bridgeOnline={true} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('top bar pill: online / offline / link lost', () => {
    const { rerender } = render(<TopBar bridgeOnline connected />);
    expect(screen.getByRole('status')).toHaveTextContent('Mac online');
    rerender(<TopBar bridgeOnline={false} connected />);
    expect(screen.getByRole('status')).toHaveTextContent('Mac offline');
    rerender(<TopBar bridgeOnline connected={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('Link lost');
  });
});
