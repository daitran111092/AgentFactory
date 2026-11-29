// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SessionList } from '../src/components/SessionList.tsx';
import { Banner } from '../src/components/Banner.tsx';
import { TopBar } from '../src/components/TopBar.tsx';

afterEach(cleanup);
const s = (id: string, extra: any = {}) => ({ id, title: id, state: 'idle', cwd: '/x/proj', archivedAt: null, updatedAt: '2026-11-29T07:00:00Z', ...extra }) as any;

describe('SessionList', () => {
  it('lists sessions and fires onOpen', () => {
    const onOpen = vi.fn();
    render(<SessionList sessions={[s('s1', { title: 'Build X', state: 'waiting' })]} onOpen={onOpen} />);
    fireEvent.click(screen.getByText('Build X'));
    expect(onOpen).toHaveBeenCalledWith('s1');
  });
  it('hides archived sessions', () => {
    render(<SessionList sessions={[s('live'), s('old', { archivedAt: '2026-11-28T00:00:00Z' })]} onOpen={vi.fn()} />);
    expect(screen.getByText('live')).toBeInTheDocument();
    expect(screen.queryByText('old')).toBeNull();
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
    const titles = screen.getAllByRole('button').map((b) => b.querySelector('.s-title')?.textContent);
    expect(titles).toEqual(['asks', 'run', 'recent', 'older']);
  });
  it('shows the state chip, project and pending-answer badge', () => {
    render(<SessionList sessions={[s('a', { state: 'running', cwd: '/Users/d/agent-factory' })]} interactions={[{ id: 'i', sessionId: 'a' }, { id: 'j', sessionId: 'a' }] as any} onOpen={vi.fn()} />);
    expect(screen.getByText('Chạy')).toBeInTheDocument();
    expect(screen.getByText('agent-factory')).toBeInTheDocument();
    expect(screen.getByText('? 2')).toBeInTheDocument();
  });
  it('says so when there is nothing to show', () => {
    render(<SessionList sessions={[]} onOpen={vi.fn()} />);
    expect(screen.getByText(/chưa có session/i)).toBeInTheDocument();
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
    expect(order()).toEqual(['agent-factory', 'root', 'Alpha', 'a1', 'Zeta', 'z1']);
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
  it('unknown project goes under Khác', () => {
    render(<SessionList sessions={[s('x', { projectId: 'nope' })]} projects={projects} onOpen={vi.fn()} />);
    expect(order()).toEqual(['Khác', 'x']);
  });
  it('shows Đang đồng bộ… until synced', () => {
    const { rerender } = render(<SessionList sessions={[s('x')]} synced={false} onOpen={vi.fn()} />);
    expect(screen.getByText('Đang đồng bộ…')).toBeInTheDocument();
    rerender(<SessionList sessions={[s('x')]} synced onOpen={vi.fn()} />);
    expect(screen.queryByText('Đang đồng bộ…')).toBeNull();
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
