import { describe, it, expect } from 'vitest';
import type { AppEvent, SessionDTO } from '@af/shared';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { ArchiveSweeper, businessMs, isArchiveDue } from '../../src/sessions/archive.ts';

const H = 3_600_000;
// Local-time dates: 2026-11-27 is a Friday, 2026-11-30 a Monday.
const at = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).getTime();

describe('businessMs', () => {
  it('counts weekday time only', () => {
    expect(businessMs(at(2026, 11, 25, 10), at(2026, 11, 26, 10))).toBe(24 * H); // Wed → Thu
    expect(businessMs(at(2026, 11, 27, 18), at(2026, 11, 30, 18))).toBe(24 * H); // Fri 18h → Mon 18h
    expect(businessMs(at(2026, 11, 28, 9), at(2026, 11, 29, 20))).toBe(0); // all weekend
    expect(businessMs(at(2026, 11, 26, 10), at(2026, 11, 26, 9))).toBe(0);
  });
});

const sess = (over: Partial<SessionDTO> = {}): SessionDTO => ({
  id: 's1', projectId: 'p1', sliceId: null, cwd: '/tmp', claudeSessionId: null, runner: 'cli', state: 'suspended', title: 't',
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null, parentId: null, following: false, familyColor: null, inReview: false,
  createdAt: new Date(at(2026, 11, 27, 18)).toISOString(), updatedAt: new Date(at(2026, 11, 27, 18)).toISOString(), ...over,
});

describe('isArchiveDue', () => {
  const mon17 = at(2026, 11, 30, 17), mon19 = at(2026, 11, 30, 19);
  it('waits a full business day, skipping the weekend', () => {
    expect(isArchiveDue(sess(), false, mon17)).toBe(false);
    expect(isArchiveDue(sess(), false, mon19)).toBe(true);
  });
  it('never archives favorites, busy or already archived sessions', () => {
    expect(isArchiveDue(sess({ favorite: true }), false, mon19)).toBe(false);
    expect(isArchiveDue(sess(), true, mon19)).toBe(false);
    expect(isArchiveDue(sess({ archivedAt: 'x' }), false, mon19)).toBe(false);
  });
});

describe('ArchiveSweeper', () => {
  it('archives due sessions without touching updatedAt and publishes them', () => {
    const repo = new Repo(openDb(':memory:'));
    const bus = new EventBus(repo);
    const p = repo.upsertProject('/tmp/af-archive');
    const old = sess({ projectId: p.id });
    repo.insertSession(old);
    repo.insertSession(sess({ id: 's2', projectId: p.id }));
    const seen: AppEvent[] = [];
    bus.subscribe((e) => seen.push(e));
    const sweeper = new ArchiveSweeper({ repo, bus, isBusy: (id) => id === 's2', now: () => at(2026, 12, 1, 9) });
    expect(sweeper.sweep()).toEqual(['s1']);
    expect(repo.getSession('s1')).toMatchObject({ updatedAt: old.updatedAt, archivedAt: new Date(at(2026, 12, 1, 9)).toISOString() });
    expect(repo.getSession('s2')!.archivedAt).toBeNull();
    expect(seen.filter((e) => e.t === 'session.updated')).toHaveLength(1);
    expect(sweeper.sweep()).toEqual([]);
  });
});
