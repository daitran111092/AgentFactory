// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { LineUnit, SessionLineDTO } from '@af/shared';
import { Api, ApiError } from '../src/api.ts';
import { LineUnitPanel } from '../src/components/LineUnitPanel.tsx';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const U = (id: string, kind: LineUnit['kind'], station: LineUnit['station'], state: LineUnit['state'], over: Partial<LineUnit> = {}): LineUnit =>
  ({ id, kind, title: id, parentId: null, rootId: id, station, state, since: null, ...over });
const line: SessionLineDTO = {
  sessionId: 's1', mode: 'chat', workers: [], asks: [], recent: [], warning: null, updatedAt: '',
  units: [
    U('bl:/r/.backlogs/ui.md#old', 'rocket', 'delivered', 'done', { outcome: 'done', path: '/r/.backlogs/ui.md' }),
    U('rocket:/r/p.md', 'rocket', 'final', 'waiting'),
    U('idea:1', 'idea', 'brainstorm', 'done'),
  ],
};
const panel = (id: string, onClose = vi.fn()) =>
  render(<LineUnitPanel line={line} id={id} onSelect={() => {}} onClose={onClose} onOpenChat={() => {}} />);

describe('LineUnitPanel · PRs (spec ci-status §5)', () => {
  const withPrs = (prs: NonNullable<LineUnit['prs']>): SessionLineDTO =>
    ({ ...line, units: [U('rocket:idea:1', 'rocket', 'delivered', 'done', { outcome: 'merged', prs })] });
  const P = (n: number, ci: NonNullable<LineUnit['prs']>[number]['ci'], over = {}) => ({ repo: 'acme/x', number: n, url: `https://github.com/acme/x/pull/${n}`,
    base: 'release/staging', ci, since: null, finishedAt: null, buildUrl: null, desc: null, ...over });
  const show = (l: SessionLineDTO) => render(<LineUnitPanel line={l} id="rocket:idea:1" onSelect={() => {}} onClose={() => {}} onOpenChat={() => {}} />);

  it('one row per PR: link, state, duration, build link, failure text', () => {
    show(withPrs([
      P(63, 'open'),
      P(64, 'success', { since: '2026-10-01T08:10:30Z', finishedAt: '2026-10-01T08:15:11Z', buildUrl: 'http://jenkins/job/x/79/display/redirect' }),
      P(65, 'failure', { since: '2026-10-01T08:10:00Z', finishedAt: '2026-10-01T08:12:10Z', desc: 'This commit has test failures', buildUrl: 'http://jenkins/job/x/80/' }),
    ]));
    expect(screen.getByTestId('wf-pr-63')).toHaveTextContent('PR #63 ↗ ○ awaiting merge into release/staging');
    expect(screen.getByTestId('wf-pr-64')).toHaveTextContent('PR #64 ↗ ✓ CI (4m 41s) #79 ↗');
    expect(screen.getByTestId('wf-pr-65')).toHaveTextContent('✗ CI (2m 10s) "This commit has test failures" #80 ↗');
    expect(screen.getByTestId('wf-pr-link-64')).toHaveAttribute('href', 'https://github.com/acme/x/pull/64');
    expect(screen.getByTestId('wf-pr-link-64')).toHaveAttribute('target', '_blank');
    expect(screen.getByTestId('wf-pr-build-64')).toHaveAttribute('href', 'http://jenkins/job/x/79/display/redirect');
    expect(screen.queryByTestId('wf-pr-build-63')).toBeNull();
  });
  it('no prs → no list', () => {
    show(withPrs([]));
    expect(screen.queryByTestId('wf-prs')).toBeNull();
  });
});

describe('LineUnitPanel · Confirm', () => {
  it('only delivered rockets get a Confirm button', () => {
    panel('rocket:/r/p.md');
    expect(screen.queryByTestId('wf-confirm')).toBeNull();
    cleanup();
    panel('idea:1');
    expect(screen.queryByTestId('wf-confirm')).toBeNull();
    cleanup();
    panel('bl:/r/.backlogs/ui.md#old');
    expect(screen.getByTestId('wf-confirm')).toBeInTheDocument();
  });

  it('calls the API and closes the panel on success', async () => {
    const spy = vi.spyOn(Api, 'confirmUnit').mockResolvedValue(line);
    const onClose = vi.fn();
    panel('bl:/r/.backlogs/ui.md#old', onClose);
    fireEvent.click(screen.getByTestId('wf-confirm'));
    expect(spy).toHaveBeenCalledWith('s1', 'bl:/r/.backlogs/ui.md#old');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows the error text on failure and stays open', async () => {
    vi.spyOn(Api, 'confirmUnit').mockRejectedValue(new ApiError(409, 'Item is no longer in the backlog’s Done section'));
    const onClose = vi.fn();
    panel('bl:/r/.backlogs/ui.md#old', onClose);
    fireEvent.click(screen.getByTestId('wf-confirm'));
    expect(await screen.findByText('Item is no longer in the backlog’s Done section')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
