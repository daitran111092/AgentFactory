import { describe, it, expect, beforeEach } from 'vitest';
import type { AppEvent } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { ReportService } from '../../src/workflow/report.ts';
import { tmpDir } from '../helpers.ts';

let repo: Repo, bus: EventBus, svc: ReportService, published: AppEvent[];
beforeEach(() => {
  repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); published = [];
  bus.subscribe((e) => published.push(e));
  const cwd = tmpDir('af-rep-');
  repo.insertSession({ id: 's', projectId: repo.upsertProject(cwd).id, sliceId: null, cwd, claudeSessionId: null, runner: 'cli', state: 'running', title: 't',
    tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false, accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false, createdAt: 'x', updatedAt: 'x' });
  svc = new ReportService({ repo, bus, isFile: (p) => p.startsWith('/ok/') });
});

describe('ReportService', () => {
  it('a valid report is published once and answered with the status', () => {
    expect(svc.handle('s', 'step', { step: 'brainstorm', title: 'WEB-328', new: true })).toEqual({ ok: true, text: 'W1 "WEB-328" · brainstorm' });
    expect(svc.handle('s', 'step', { step: 'spec', spec: '/ok/intent.md' })).toEqual({ ok: true, text: 'W1 "WEB-328" · spec' });
    expect(published.filter((e) => e.t === 'line.reported')).toHaveLength(2);
    expect(repo.reportsForSession('s').map((e) => (e.t === 'line.reported' ? e.tool : ''))).toEqual(['step', 'step']);
  });

  it('a rejected report publishes nothing and says why plus where the work stands', () => {
    svc.handle('s', 'step', { step: 'plan', title: 'A', new: true });
    const r = svc.handle('s', 'step', { step: 'spec', spec: '/no/intent.md' });
    expect(r.ok).toBe(false);
    expect(r.text).toBe('Rejected: work W1 is at plan; going back to spec? for a new piece of work use new:true. Now: W1 "A" · plan');
    expect(svc.handle('s', 'step', { step: 'build', spec: '/no/intent.md' }).text).toMatch(/existing \.md file/);
    expect(published.filter((e) => e.t === 'line.reported')).toHaveLength(1);
  });

  it('unknown session → 404', () => {
    expect(() => svc.handle('nope', 'step', { step: 'brainstorm', title: 'A', new: true })).toThrow(expect.objectContaining({ status: 404 }));
  });
});
