import { describe, it, expect } from 'vitest';
import { buildBridgeSync } from '../../src/bridge/sync.ts';

describe('buildBridgeSync', () => {
  it('sends live sessions, every project and every group (so new sessions find their section)', () => {
    const repo = {
      listSessions: () => [{ id: 'a', projectId: 'p1', archivedAt: null }, { id: 'b', projectId: 'p1', archivedAt: '2026-11-01' }],
      listProjects: () => [{ id: 'p1', name: 'One', root: '/secret/path' }, { id: 'p2', name: 'Two', root: '/x' }],
      listGroups: () => [{ id: 'g', projectId: 'p2', name: 'G', createdAt: '' }],
    } as any;
    const broker = { pending: () => [{ id: 'i', sessionId: 'a', payload: { kind: 'permission', toolName: 'Bash', input: { command: 'rm' }, toolUseId: 't' } }] } as any;
    const s = buildBridgeSync(repo, broker);
    expect(s.sessions.map((x) => x.id)).toEqual(['a']);
    expect(s.projects).toEqual([{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }]);
    expect(s.groups.map((g) => g.id)).toEqual(['g']);
    expect((s.interactions[0]!.payload as any).input).toEqual({});
  });
});
