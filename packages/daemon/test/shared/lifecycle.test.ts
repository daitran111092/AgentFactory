import { describe, it, expect } from 'vitest';
import { LIFECYCLE_STEPS, lifecycleBandOf, hubLabelOf, HUB_ZONE, UNZONED, PROJECT_SLICE, type ProjectDTO } from '@af/shared';

const p = (over: Partial<ProjectDTO> = {}): ProjectDTO => ({ id: 'P', root: '/p', name: 'ALPHA-Hub', aidlc: 'v1', visible: true, createdAt: '', ...over });

describe('lifecycle bands (spec §2.2)', () => {
  it('maps every stage to its continuous-lifecycle band', () => {
    expect(['S1', 'S4', 'S8'].map((c) => lifecycleBandOf(c as any))).toEqual(['discovery', 'discovery', 'discovery']);
    expect(lifecycleBandOf('S9')).toBe('ready');
    expect(['S10', 'S10b', 'S13', 'S14a', 'S14c', 'S15'].map((c) => lifecycleBandOf(c as any))).toEqual(Array(6).fill('in-progress'));
    expect([lifecycleBandOf('S16'), lifecycleBandOf('S17')]).toEqual(['verify', 'verify']);
  });
  it('lists the five continuous steps in order', () => {
    expect(LIFECYCLE_STEPS).toEqual(['discovery', 'ready', 'in-progress', 'verify', 'done']);
  });
  it('hub label prefers the user name, then the Hub ID, then the folder name', () => {
    expect(hubLabelOf(p({ hubName: 'ALPHA', hubIdHint: 'X' }))).toBe('ALPHA');
    expect(hubLabelOf(p({ hubName: null, hubIdHint: 'ALPHA' }))).toBe('ALPHA');
    expect(hubLabelOf(p())).toBe('ALPHA-Hub');
  });
  it('exposes the reserved keys', () => {
    expect([HUB_ZONE, UNZONED, PROJECT_SLICE]).toEqual(['~hub', '~unzoned', '~project']);
  });
});
