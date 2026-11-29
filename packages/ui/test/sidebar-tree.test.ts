import { describe, it, expect } from 'vitest';
import { askingSessions, buildSidebarTree } from '../src/sidebar/tree.ts';
import { agent, project, question, session, uiState } from './helpers/world.ts';

const NOW = Date.parse('2026-10-02T12:00:00Z');
const tree = (parts: Parameters<typeof uiState>[0]) => buildSidebarTree(uiState(parts), NOW);

describe('buildSidebarTree', () => {
  it('lists visible projects by name, with no nesting between them', () => {
    const t = tree({ projects: [project({ id: 'B', name: 'beta' }), project({ id: 'A', name: 'alpha' }), project({ id: 'H', name: 'hidden', visible: false })] });
    expect(t.map((p) => [p.key, p.project.name])).toEqual([['project:A', 'alpha'], ['project:B', 'beta']]);
  });

  it('puts each session right under its project', () => {
    const t = tree({ projects: [project({ id: 'A', name: 'a' }), project({ id: 'B', name: 'b' })], sessions: [session('1', { projectId: 'A' }), session('2', { projectId: 'B' })] });
    expect(t.map((p) => p.sessions.direct.map((s) => s.id))).toEqual([['1'], ['2']]);
  });

  it('ranks favorites, then urgency, then recency', () => {
    const t = tree({
      sessions: [
        session('idle', { updatedAt: '2026-10-02T11:00:00Z' }),
        session('recent', { updatedAt: '2026-10-02T11:30:00Z' }),
        session('run', { state: 'running', updatedAt: '2026-10-01T11:00:00Z' }),
        session('asks', { updatedAt: '2026-10-01T10:00:00Z' }),
        session('fav', { favorite: true, updatedAt: '2026-09-01T10:00:00Z' }),
      ],
      interactions: [question('q', 'asks')],
    });
    expect(t[0]!.sessions.direct.map((s) => s.id)).toEqual(['fav', 'asks', 'run', 'recent', 'idle']);
  });

  it('moves sessions suspended for over a day to older', () => {
    const t = tree({ sessions: [session('old', { state: 'suspended', updatedAt: '2026-09-30T12:00:00Z' }), session('new', { state: 'suspended', updatedAt: '2026-10-02T01:00:00Z' })] });
    expect(t[0]!.sessions.direct.map((s) => s.id)).toEqual(['new']);
    expect(t[0]!.sessions.older.map((s) => s.id)).toEqual(['old']);
  });

  it('is running while a session runs or a background subagent works', () => {
    expect(tree({ sessions: [session('1', { state: 'running' })] })[0]!.running).toBe(true);
    expect(tree({ sessions: [session('1')] })[0]!.running).toBe(false);
    expect(tree({ sessions: [session('1')], agents: [agent('1', 'sub:x')] })[0]!.running).toBe(true);
  });
});

describe('askingSessions', () => {
  it('collects the sessions of pending interactions', () => {
    expect(askingSessions(uiState({ interactions: [question('q', 's1')] }))).toEqual(new Set(['s1']));
  });
});
