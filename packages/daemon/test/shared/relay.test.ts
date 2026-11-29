import { describe, it, expect } from 'vitest';
import { redactForRelay, redactInteraction, RELAY_EVENT_TYPES } from '@af/shared';
import type { AppEvent, Interaction } from '@af/shared';

const at = '2026-10-03T00:00:00.000Z';
const ev = (body: any, seq = 1): AppEvent => ({ ...body, seq, at });

describe('redactForRelay', () => {
  it('passes allowed events unchanged', () => {
    const e = ev({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hi' });
    expect(redactForRelay(e)).toEqual(e);
  });
  it('drops tool-call detail and other non-allowed events', () => {
    expect(redactForRelay(ev({ t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 't', name: 'Bash', input: { command: 'rm -rf /' } }))).toBeNull();
    expect(redactForRelay(ev({ t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: ['/secret'] }))).toBeNull();
  });
  it('deny-by-default: an unknown future event type is dropped', () => {
    expect(redactForRelay(ev({ t: 'totally.new', sessionId: 's1' } as any))).toBeNull();
    expect(RELAY_EVENT_TYPES.has('tool.called' as any)).toBe(false);
  });
  it('redacts permission interaction: input {} and toolUseId null', () => {
    const inter: Interaction = {
      id: 'i1', projectId: 'p1', sessionId: 's1', sliceId: null, agentRef: null, kind: 'permission', status: 'pending', answer: null,
      createdAt: at, answeredAt: null,
      payload: { kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf /' }, toolUseId: 'tu1' },
    };
    const out = redactForRelay(ev({ t: 'interaction.raised', interaction: inter })) as AppEvent & { interaction: Interaction };
    expect(out.interaction.payload).toEqual({ kind: 'permission', toolName: 'Bash', input: {}, toolUseId: null });
  });
  it('redacts question interaction input/toolUseId but keeps questions', () => {
    const questions = [{ question: 'Which?', options: [{ label: 'A' }] }];
    const q: Interaction = {
      id: 'i2', projectId: 'p1', sessionId: 's1', sliceId: null, agentRef: null, kind: 'question', status: 'pending', answer: null, createdAt: at, answeredAt: null,
      payload: { kind: 'question', questions, input: { secret: 'x' }, toolUseId: 'tu2' },
    };
    const out = redactInteraction(q);
    expect(out.payload).toEqual({ kind: 'question', questions, input: {}, toolUseId: null });
  });
  it('strips prompts from spawn_batch and spawn, keeping titles and row count', () => {
    const row = { projectId: 'p1', projectName: 'P', title: 'T1', prompt: 'SECRET', items: ['a'], vendor: 'claude' as const, permissionMode: 'default' };
    const b: Interaction = {
      id: 'i4', projectId: 'p1', sessionId: 's1', sliceId: null, agentRef: null, kind: 'spawn_batch', status: 'answered', createdAt: at, answeredAt: at,
      answer: { kind: 'spawn_batch', decision: 'create', rows: [{ index: 0, include: true, prompt: 'EDITED' }, { index: 1, include: false }] },
      payload: { kind: 'spawn_batch', rows: [row, { ...row, title: 'T2' }] },
    };
    const out = redactInteraction(b);
    expect(JSON.stringify(out)).not.toMatch(/SECRET|EDITED/);
    expect((out.payload as any).rows.map((r: any) => r.title)).toEqual(['T1', 'T2']);
    const s: Interaction = {
      id: 'i5', projectId: 'p1', sessionId: 's1', sliceId: null, agentRef: null, kind: 'spawn', status: 'pending', answer: null, createdAt: at, answeredAt: null,
      payload: { kind: 'spawn', projectId: 'p1', projectName: 'P', title: 'T', prompt: 'SECRET', permissionMode: 'default' },
    };
    const so = redactInteraction(s);
    expect(JSON.stringify(so)).not.toContain('SECRET');
    expect((so.payload as any).title).toBe('T');
  });
  it('leaves gate interactions intact', () => {
    const g: Interaction = {
      id: 'i3', projectId: 'p1', sessionId: 's1', sliceId: null, agentRef: null, kind: 'gate', status: 'pending', answer: null, createdAt: at, answeredAt: null,
      payload: { kind: 'gate', text: 'ok?', options: ['yes'], source: 'sdd' },
    };
    expect(redactInteraction(g)).toEqual(g);
  });
});

describe('relay allowlist', () => {
  it('lets groups.updated through (phone shows new groups)', async () => {
    const { RELAY_EVENT_TYPES } = await import('@af/shared');
    expect(RELAY_EVENT_TYPES.has('groups.updated')).toBe(true);
  });
});
