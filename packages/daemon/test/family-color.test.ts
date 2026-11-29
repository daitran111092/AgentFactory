import { describe, it, expect } from 'vitest';
import type { SessionDTO, SessionState } from '@af/shared';
import { FAMILY_PALETTE, pickFamilyColor } from '../src/sessions/family-color.ts';

let n = 0;
const s = (familyColor: string | null, state: SessionState = 'idle', parentId: string | null = null, id = `s${++n}`): SessionDTO => ({
  id, projectId: 'p', sliceId: null, cwd: '/x', claudeSessionId: null, runner: 'cli', state, title: id,
  tokensIn: 0, tokensOut: 0, costUsd: 0, lastError: null, permissionMode: 'default', effort: null, favorite: false, needsReview: false,
  accountId: null, vendor: 'claude', accountPinned: false, ctxUsed: null, ctxWindow: null, groupId: null, archivedAt: null,
  parentId, following: parentId !== null, familyColor, inReview: false, createdAt: 'x', updatedAt: 'x',
});

describe('pickFamilyColor', () => {
  it('has the 7 palette keys in order', () => {
    expect(FAMILY_PALETTE).toEqual(['sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink']);
  });

  it('starts with the first palette color and skips colors in use (tie → palette order)', () => {
    expect(pickFamilyColor([])).toBe('sky');
    expect(pickFamilyColor([s(null), s('sky')])).toBe('blue');
    expect(pickFamilyColor([s('blue'), s('sky')])).toBe('indigo');
  });

  it('picks the least-used color once every color has a family', () => {
    const all = FAMILY_PALETTE.map((c) => s(c));
    expect(pickFamilyColor([...all, s('sky'), s('indigo')])).toBe('blue');
  });

  it('counts a family once however many members it has', () => {
    const root = s('sky', 'idle', null, 'root');
    const kids = [s('sky', 'running', 'root', 'k1'), s('sky', 'idle', 'k1', 'k2')];
    const others = FAMILY_PALETTE.slice(1).map((c) => s(c));
    // sky: 1 family (3 members) ties with the rest → palette order
    expect(pickFamilyColor([root, ...kids, ...others])).toBe('sky');
  });

  it('ignores a family whose members are all done', () => {
    const dead = [s('sky', 'done', null, 'd'), s('sky', 'done', 'd')];
    expect(pickFamilyColor(dead)).toBe('sky');
    const alive = [s('sky', 'done', null, 'a'), s('sky', 'idle', 'a')];
    expect(pickFamilyColor(alive)).toBe('blue');
  });
});
