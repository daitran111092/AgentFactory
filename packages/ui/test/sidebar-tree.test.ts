import { describe, it, expect } from 'vitest';
import type { Interaction, ProjectDTO, SessionDTO, Slice } from '@af/shared';
import { buildSidebarTree, projectActive, startOfDay, type TreeSource } from '../src/sidebar/tree.ts';

const NOW = Date.parse('2026-09-30T12:00:00Z');
const project = (id: string, over: Partial<ProjectDTO> = {}): ProjectDTO =>
  ({ id, root: `/${id}`, name: id, aidlc: 'v0.8', visible: true, createdAt: '', ...over });
const session = (id: string, over: Partial<SessionDTO> = {}): SessionDTO => ({
  id, projectId: 'P', sliceId: null, cwd: '/p', claudeSessionId: null, runner: 'cli', state: 'idle', title: id,
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: '2026-09-30T11:00:00Z', updatedAt: '2026-09-30T11:00:00Z', ...over,
});
const ask = (over: Partial<Interaction>): Interaction => ({
  id: 'i1', projectId: 'P', sessionId: null, sliceId: null, agentRef: null,
  kind: 'question', payload: { kind: 'question', text: 'ok?', options: ['yes'] },
  status: 'pending', answer: null, createdAt: 'x', answeredAt: null, ...over,
} as Interaction);
function src(over: Partial<TreeSource> = {}): TreeSource {
  return { projects: {}, sessions: {}, interactions: {}, ...over };
}
const ids = (l: SessionDTO[]) => l.map((s) => s.id);

describe('buildSidebarTree · flat projects', () => {
  it('lists every visible project alphabetically; hubs and members are plain projects', () => {
    const tree = buildSidebarTree(src({ projects: {
      H: project('H', { name: 'zeta-folder', aidlc: 'v1', hubName: 'ALPHA' }),
      A: project('A', { name: 'agent-factory' }),
      O: project('O', { name: 'Web Portal', memberOf: { hubId: 'H', mount: 'web-portal' } }),
      X: project('X', { name: 'hidden', visible: false }),
    } }), NOW);
    expect(tree.map((t) => [t.key, t.label])).toEqual([['project:A', 'agent-factory'], ['project:O', 'Web Portal'], ['project:H', 'zeta-folder']]);
  });

  it('aidlc project with slices is still one item; every session (even with a sliceId) lands in sessions', () => {
    const s = { id: 'P:A', localId: 'A', projectId: 'P', title: 'A' } as unknown as Slice;
    const tree = buildSidebarTree({
      projects: { P: project('P', { aidlc: 'v1' }) },
      sessions: {
        a: session('a', { sliceId: 'P:A' }),
        b: session('b', { sliceId: 'P:GONE' }),
        c: session('c'),
        d: session('d', { sliceId: 'P:A', state: 'suspended', updatedAt: '2026-09-28T00:00:00Z', archivedAt: '2026-09-29T00:00:00Z' }),
      },
      interactions: {},
      slices: { byId: { 'P:A': s }, byProject: { P: ['P:A'] } },
      zones: {},
    } as TreeSource, NOW);
    expect(tree).toHaveLength(1);
    expect(ids(tree[0]!.sessions.direct).sort()).toEqual(['a', 'b', 'c']);
    expect(ids(tree[0]!.sessions.archived)).toEqual(['d']);
  });
});

describe('buildSidebarTree · sessions', () => {
  it('ranks running > finished (not Mark Done) > Mark Done; favorite then newest inside a tier; archived → Archived', () => {
    const P = project('P');
    const lines = { wave: { awaiting: { station: 'plan', since: '2026-09-30T11:30:00Z', text: 'ok?' } } } as unknown as NonNullable<TreeSource['lines']>;
    const tree = buildSidebarTree(src({
      projects: { P },
      lines,
      interactions: { i1: ask({ sessionId: 'asking' }) },
      agents: { a1: { sessionId: 'bg', ref: 'sub-1', status: 'running' } },
      sessions: {
        idle: session('idle'), idleNew: session('idleNew', { updatedAt: '2026-09-30T11:30:00Z' }),
        err: session('err', { state: 'error' }), run: session('run', { state: 'running' }),
        asking: session('asking'), wait: session('wait', { state: 'waiting' }),
        bg: session('bg'),
        fav: session('fav', { favorite: true }),
        review: session('review', { needsReview: true }),
        wave: session('wave'),
        old: session('old', { state: 'suspended', updatedAt: '2026-09-01T00:00:00Z', archivedAt: '2026-09-02T00:00:00Z' }),
        recentSusp: session('recentSusp', { state: 'suspended' }),
      },
    }), NOW);
    const g = tree[0]!.sessions;
    expect(ids(g.direct)).toEqual(['asking', 'wait', 'run', 'bg', 'err', 'review', 'wave', 'fav', 'idleNew', 'idle', 'recentSusp']);
    expect(ids(g.archived)).toEqual(['old']);
  });

  it('puts sessions in their groups; archived ones leave the group but keep groupId; unknown groups fall back to the root', () => {
    const P = project('P');
    const G = { id: 'G', projectId: 'P', name: 'Margin', createdAt: 'x' };
    const tree = buildSidebarTree(src({
      projects: { P },
      groups: { P: [G] },
      sessions: {
        a: session('a', { groupId: 'G' }), b: session('b', { groupId: 'G', state: 'running' }),
        c: session('c'), lost: session('lost', { groupId: 'GONE' }),
        arch: session('arch', { groupId: 'G', archivedAt: '2026-09-30T00:00:00Z' }),
      },
    }), NOW);
    const g = tree[0]!.sessions;
    expect(g.groups.map((x) => [x.key, ids(x.sessions), x.running])).toEqual([['group:G', ['b', 'a'], true]]);
    expect(ids(g.direct)).toEqual(['c', 'lost']);
    expect(ids(g.archived)).toEqual(['arch']);
    expect(g.archived[0]!.groupId).toBe('G');
  });
});

describe('buildSidebarTree · running / attention / lastActivity', () => {
  const P = project('P');
  const get = (over: Partial<TreeSource>) => buildSidebarTree(src({ projects: { P, Q: project('Q') }, ...over }), NOW).find((t) => t.project.id === 'P')!;

  it('idle project: not running, no attention, lastActivity = newest updatedAt', () => {
    const t = get({ sessions: { a: session('a'), b: session('b', { updatedAt: '2026-09-30T11:45:00Z' }) } });
    expect([t.running, t.attention, t.lastActivity]).toEqual([false, false, '2026-09-30T11:45:00Z']);
  });
  it('no sessions → lastActivity null', () => {
    expect(get({}).lastActivity).toBeNull();
  });
  it('running session lights running only', () => {
    const t = get({ sessions: { a: session('a', { state: 'running' }) } });
    expect([t.running, t.attention]).toEqual([true, false]);
  });
  it('waiting state or an open question lights attention; another project stays clear', () => {
    expect(get({ sessions: { a: session('a', { state: 'waiting' }) } }).attention).toBe(true);
    const t = get({ sessions: { a: session('a') }, interactions: { i1: ask({ sessionId: 'a' }) } });
    expect(t.attention).toBe(true);
    const q = buildSidebarTree(src({ projects: { P, Q: project('Q') }, sessions: { a: session('a', { state: 'waiting' }) } }), NOW).find((x) => x.project.id === 'Q')!;
    expect([q.running, q.attention, q.lastActivity]).toEqual([false, false, null]);
  });
  it('a background subagent keeps running after main went idle', () => {
    const t = get({ sessions: { a: session('a') }, agents: { g1: { sessionId: 'a', ref: 'g1', status: 'running' } } });
    expect(t.running).toBe(true);
    expect(get({ sessions: { a: session('a') }, agents: { g1: { sessionId: 'a', ref: 'main', status: 'running' } } }).running).toBe(false);
  });
});

describe('project groups: Hoạt động / Không hoạt động', () => {
  const SOD = startOfDay(NOW);
  const iso = (t: number) => new Date(t).toISOString();
  const M = 60_000, D = 86_400_000;
  const mk = (over: Partial<TreeSource> = {}) => buildSidebarTree(src({
    projects: { A: project('A', { name: 'A' }), B: project('B', { name: 'B' }), C: project('C', { name: 'C' }), D: project('D', { name: 'D' }), E: project('E', { name: 'E' }), F: project('F', { name: 'F' }) },
    sessions: {
      a: session('a', { projectId: 'A', updatedAt: iso(SOD - M) }),           // yesterday 23:59
      b: session('b', { projectId: 'B', state: 'running', updatedAt: iso(SOD - 3 * D) }),
      c: session('c', { projectId: 'C', updatedAt: iso(SOD + M) }),           // today 00:01
      d: session('d', { projectId: 'D', state: 'waiting', updatedAt: iso(SOD - 2 * D) }),
      f: session('f', { projectId: 'F', updatedAt: iso(SOD - 5 * D) }),
    },
    ...over,
  }), NOW);
  const active = (tree: ReturnType<typeof mk>) => Object.fromEntries(tree.map((i) => [i.project.id, projectActive(i, NOW)]));

  it('active = running, waiting on you, or activity since local midnight; each group alphabetical', () => {
    expect(mk().map((t) => t.project.id)).toEqual(['B', 'C', 'D', 'A', 'E', 'F']);
    expect(active(mk())).toEqual({ A: false, B: true, C: true, D: true, E: false, F: false });
  });
  it('startOfDay is local midnight of the same day', () => {
    const d = new Date(startOfDay(NOW));
    expect([d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()]).toEqual([0, 0, 0, 0]);
    expect(NOW - startOfDay(NOW)).toBeLessThan(D);
  });
  it('moved to Không hoạt động: stays there until newer activity; a running session keeps it active', () => {
    const moved = (inactiveAt: string, sess: Partial<SessionDTO>) => projectActive(buildSidebarTree(src({
      projects: { P: project('P', { inactiveAt }) }, sessions: { s: session('s', { projectId: 'P', ...sess }) },
    }), NOW)[0]!, NOW);
    expect(moved(iso(SOD + 2 * M), { updatedAt: iso(SOD + M) })).toBe(false);
    expect(moved(iso(SOD + 2 * M), { updatedAt: iso(SOD + 3 * M) })).toBe(true);
    expect(moved(iso(SOD + 2 * M), { updatedAt: iso(SOD + M), state: 'waiting' })).toBe(false);
    expect(moved(iso(SOD + 2 * M), { updatedAt: iso(SOD + M), state: 'running' })).toBe(true);
  });
  it('two running projects keep their order when their updatedAt order flips', () => {
    const order = (x: string, y: string) => buildSidebarTree(src({
      projects: { X: project('X', { name: 'X' }), Y: project('Y', { name: 'Y' }) },
      sessions: { x: session('x', { projectId: 'X', state: 'running', updatedAt: x }), y: session('y', { projectId: 'Y', state: 'running', updatedAt: y }) },
    }), NOW).map((t) => t.project.id);
    expect(order(iso(SOD + M), iso(SOD + 2 * M))).toEqual(['X', 'Y']);
    expect(order(iso(SOD + 2 * M), iso(SOD + M))).toEqual(['X', 'Y']);
  });
  it('session order inside a project is unchanged', () => {
    const t = buildSidebarTree(src({ projects: { P: project('P') }, sessions: { x: session('x'), y: session('y', { favorite: true }) } }), NOW);
    expect(ids(t[0]!.sessions.direct)).toEqual(['y', 'x']);
  });
});

describe('buildSidebarTree · awaiting the user (👋)', () => {
  it('a session whose line awaits the user puts its project in tier 0', () => {
    const lines = { s1: { awaiting: { station: 'plan', since: '2026-09-30T11:30:00Z', text: 'ok?' } } } as unknown as NonNullable<TreeSource['lines']>;
    const tree = buildSidebarTree(src({
      projects: { P: project('P'), Q: project('Q') },
      sessions: { s1: session('s1', { projectId: 'P', updatedAt: '2020-01-01T00:00:00Z' }) },
      lines,
    }), NOW);
    expect(tree[0]!.project.id).toBe('P');
    expect(tree[0]!.attention).toBe(true);
    expect(projectActive(tree[0]!, NOW)).toBe(true);
    expect(buildSidebarTree(src({ projects: { P: project('P') }, sessions: { s1: session('s1', { projectId: 'P', updatedAt: '2020-01-01T00:00:00Z' }) } }), NOW)[0]!.attention).toBe(false);
  });
  it('👋 sets awaiting, not asking; a question or waiting state sets asking', () => {
    const lines = { s1: { awaiting: { station: 'plan', since: '2026-09-30T11:30:00Z', text: 'ok?' } } } as unknown as NonNullable<TreeSource['lines']>;
    const wave = buildSidebarTree(src({ projects: { P: project('P') }, sessions: { s1: session('s1', { projectId: 'P' }) }, lines }), NOW)[0]!;
    expect([wave.asking, wave.awaiting, wave.attention]).toEqual([false, true, true]);
    const waiting = buildSidebarTree(src({ projects: { P: project('P') }, sessions: { s1: session('s1', { projectId: 'P', state: 'waiting' }) } }), NOW)[0]!;
    expect([waiting.asking, waiting.awaiting]).toEqual([true, false]);
  });
  it('a 👋 left on an archived session no longer flags its project', () => {
    const lines = { s1: { awaiting: { station: 'plan', since: '2026-09-20T11:30:00Z', text: 'ok?' } } } as unknown as NonNullable<TreeSource['lines']>;
    const t = buildSidebarTree(src({
      projects: { P: project('P') },
      sessions: { s1: session('s1', { projectId: 'P', state: 'suspended', updatedAt: '2026-09-20T11:30:00Z', archivedAt: '2026-09-21T11:30:00Z' }) },
      lines,
    }), NOW)[0]!;
    expect([t.asking, t.awaiting, t.attention]).toEqual([false, false, false]);
  });
});
