import { describe, it, expect } from 'vitest';
import { buildBridgeSync } from '../../src/bridge/sync.ts';

describe('buildBridgeSync', () => {
  it('sends live and archived sessions, every project and every group (so new sessions find their section)', () => {
    const repo = {
      listSessions: () => [{ id: 'a', projectId: 'p1', archivedAt: null }, { id: 'b', projectId: 'p1', archivedAt: '2026-11-01' }],
      listProjects: () => [{ id: 'p1', name: 'One', root: '/secret/path' }, { id: 'p2', name: 'Two', root: '/x' }],
      listGroups: () => [{ id: 'g', projectId: 'p2', name: 'G', createdAt: '' }],
    } as any;
    const broker = { pending: () => [{ id: 'i', sessionId: 'a', payload: { kind: 'permission', toolName: 'Bash', input: { command: 'rm' }, toolUseId: 't' } }] } as any;
    const s = buildBridgeSync(repo, broker);
    expect(s.sessions.map((x) => x.id)).toEqual(['a', 'b']); // archived too: the phone lists them under Archived
    expect(s.projects).toEqual([{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }]);
    expect(s.groups.map((g) => g.id)).toEqual(['g']);
    expect((s.interactions[0]!.payload as any).input).toEqual({});
  });
  it('caps archived sessions to the newest 20 per project', () => {
    const arch = Array.from({ length: 25 }, (_, i) => ({ id: `a${i}`, projectId: 'p1', archivedAt: 'x', updatedAt: `2026-11-${String(i + 1).padStart(2, '0')}` }));
    const repo = { listSessions: () => [{ id: 'live', projectId: 'p1', archivedAt: null }, ...arch, { id: 'q', projectId: 'p2', archivedAt: 'x', updatedAt: '2026-01-01' }],
      listProjects: () => [], listGroups: () => [] } as any;
    const ids = buildBridgeSync(repo, { pending: () => [] } as any).sessions.map((x) => x.id);
    expect(ids).toContain('live');
    expect(ids).toContain('q');
    expect(ids.filter((id) => id.startsWith('a'))).toHaveLength(20);
    expect(ids).not.toContain('a0'); // oldest dropped
  });
});
