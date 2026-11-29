// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../src/api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.ts')>();
  return { ...actual, Api: { ...actual.Api, setFollowing: vi.fn(() => Promise.resolve({})) } };
});

import { Api } from '../src/api.ts';
import { store } from '../src/state/store.ts';
import { initialState, groupItems, itemsFromBodies } from '../src/state/reduce.ts';
import { ChildrenStrip } from '../src/components/ChildrenStrip.tsx';
import { Transcript } from '../src/components/Transcript.tsx';
import { session, uiState, project, agent } from './helpers/world.ts';

const kids = (n: number, over: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => session(`c${i}`, { parentId: 'p', following: true, familyColor: 'sky', title: `child ${i}`, ...over }));
const seed = (list: ReturnType<typeof session>[]) =>
  store.set(() => uiState({ projects: [project()], sessions: [session('p'), ...list, session('other', { parentId: 'zzz' })] }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => { cleanup(); store.set(() => initialState); });

describe('ChildrenStrip', () => {
  it('renders nothing without children', () => {
    seed([]);
    const { container } = render(<ChildrenStrip sessionId="p" onOpen={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders one chip per child with title and project name; click opens it', () => {
    seed(kids(2));
    const onOpen = vi.fn();
    render(<ChildrenStrip sessionId="p" onOpen={onOpen} />);
    expect(screen.getAllByTestId('child-chip')).toHaveLength(2);
    expect(screen.getByText('Session con')).toBeInTheDocument();
    expect(screen.getAllByText('Playground')).toHaveLength(2);
    fireEvent.click(screen.getByText('child 1'));
    expect(onOpen).toHaveBeenCalledWith('c1');
  });

  it('x unfollows (following false) without opening', () => {
    seed(kids(1));
    const onOpen = vi.fn();
    render(<ChildrenStrip sessionId="p" onOpen={onOpen} />);
    fireEvent.click(screen.getByTitle('Bỏ theo dõi'));
    expect(Api.setFollowing).toHaveBeenCalledWith('c0', false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('dimmed chip follows again via the refresh button', () => {
    seed(kids(1, { following: false }));
    render(<ChildrenStrip sessionId="p" onOpen={() => {}} />);
    expect(screen.getByTestId('child-chip')).toHaveClass('dim');
    expect(screen.queryByTitle('Bỏ theo dõi')).toBeNull();
    fireEvent.click(screen.getByTitle('Theo dõi lại'));
    expect(Api.setFollowing).toHaveBeenCalledWith('c0', true);
  });

  it('shows 4 chips and +N, expanding on click', () => {
    seed(kids(6));
    render(<ChildrenStrip sessionId="p" onOpen={() => {}} />);
    expect(screen.getAllByTestId('child-chip')).toHaveLength(4);
    fireEvent.click(screen.getByText('+2'));
    expect(screen.getAllByTestId('child-chip')).toHaveLength(6);
  });
});

describe('ChildrenStrip extras', () => {
  it('shows running dot when a subagent of the idle child runs', () => {
    store.set(() => uiState({ projects: [project()], sessions: [session('p'), ...kids(1, { state: 'idle' })], agents: [agent('c0', 'sub:t1', { status: 'running' })] }));
    render(<ChildrenStrip sessionId="p" onOpen={() => {}} />);
    expect(screen.getByLabelText('Subagent đang chạy')).toHaveClass('running');
  });

  it('Enter on the focused x button does not open the chip', () => {
    seed(kids(1));
    const onOpen = vi.fn();
    render(<ChildrenStrip sessionId="p" onOpen={onOpen} />);
    fireEvent.keyDown(screen.getByTitle('Bỏ theo dõi'), { key: 'Enter' });
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('ChildrenStrip without an open handler', () => {
  it('renders chips without the click/keyboard affordance', () => {
    seed(kids(1));
    render(<ChildrenStrip sessionId="p" />);
    const chip = screen.getByTestId('child-chip');
    expect(chip).not.toHaveAttribute('role');
    expect(chip).not.toHaveAttribute('tabindex');
    expect(chip).toHaveClass('static');
    fireEvent.click(chip); // no throw, nothing to open
    fireEvent.click(screen.getByTitle('Bỏ theo dõi'));
    expect(Api.setFollowing).toHaveBeenCalledWith('c0', false);
  });
});

describe('ChildrenStrip dot styles', () => {
  it('new/suspended/done dots are grey in chips as in sidebar rows', () => {
    const css = readFileSync(join(import.meta.dirname, '../src/styles-row.css'), 'utf8');
    for (const st of ['new', 'suspended', 'done']) {
      const rule = css.split('}').find((r) => r.includes(`.child-chip .dot.${st}`));
      expect(rule, st).toMatch(/background: var\(--muted\)/);
    }
  });
});

describe('Transcript system notices', () => {
  it('renders [Agent Factory] user messages as msg-system with full text', () => {
    const nodes = groupItems(itemsFromBodies([
      { t: 'message.user', sessionId: 's', text: '[Agent Factory] Session con xong', imageCount: 0 },
      { t: 'message.user', sessionId: 's', text: 'hello', imageCount: 0 },
    ]));
    const { container } = render(<Transcript nodes={nodes} expandedIds={new Set()} setExpandedIds={() => {}} />);
    const sys = container.querySelector('.msg-system');
    expect(sys).toHaveTextContent('[Agent Factory] Session con xong');
    expect(container.querySelectorAll('.msg.user')).toHaveLength(1);
  });
});
