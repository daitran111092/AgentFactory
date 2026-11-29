import { describe, it, expect } from 'vitest';
import type { AppEvent } from '@af/shared';
import { applySnapshot, initialState, reduce } from '../src/state/reduce.ts';

const at = '2026-09-30T10:00:00Z';
const jira = [{ name: 'jira', status: 'connected' }];

describe('MCP status in the UI store', () => {
  it('snapshot, session.mcp update/clear, session.removed — never queued as a chat item', () => {
    let s = applySnapshot(initialState, { projects: [], sessions: [], interactions: [], mcp: { s1: jira }, lastSeq: 1 });
    expect(s.mcp).toEqual({ s1: jira });
    s = reduce(s, { t: 'session.mcp', sessionId: 's2', servers: [{ name: 'docs', status: 'failed' }], seq: 2, at } as AppEvent);
    expect(Object.keys(s.mcp).sort()).toEqual(['s1', 's2']);
    s = reduce(s, { t: 'session.mcp', sessionId: 's2', servers: [], seq: 3, at } as AppEvent);
    expect(s.mcp).toEqual({ s1: jira });
    s = reduce(s, { t: 'session.removed', sessionId: 's1', projectId: 'p', seq: 4, at } as AppEvent);
    expect(s.mcp).toEqual({});
    expect(s.pending).toEqual({});
  });

  it('a snapshot without mcp resets it', () => {
    const s = applySnapshot({ ...initialState, mcp: { s1: jira } }, { projects: [], sessions: [], interactions: [], lastSeq: 1 });
    expect(s.mcp).toEqual({});
  });

  it('a snapshot resets mcpLogins (a running state must not survive a daemon restart)', () => {
    const s = applySnapshot({ ...initialState, mcpLogins: { 'https://x/mcp': { state: 'running' } } }, { projects: [], sessions: [], interactions: [], lastSeq: 1 });
    expect(s.mcpLogins).toEqual({});
  });

  it('mcp.login events land in mcpLogins by url', () => {
    let s = reduce(initialState, { t: 'mcp.login', url: 'https://x/mcp', state: 'running', seq: 1, at } as AppEvent);
    expect(s.mcpLogins).toEqual({ 'https://x/mcp': { state: 'running' } });
    s = reduce(s, { t: 'mcp.login', url: 'https://x/mcp', state: 'failed', error: 'hết thời gian', seq: 2, at } as AppEvent);
    expect(s.mcpLogins['https://x/mcp']).toEqual({ state: 'failed', error: 'hết thời gian' });
  });
});
