import { describe, it, expect } from 'vitest';
import { EFFORT_LEVELS, PERMISSION_MODES, isEffortLevel, isPermissionMode, nextPermissionMode } from '@af/shared';

describe('session controls constants', () => {
  it('offers exactly the four app modes and five effort levels', () => {
    expect(PERMISSION_MODES).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
    expect(EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('isPermissionMode never accepts bypassPermissions, dontAsk or junk', () => {
    for (const m of PERMISSION_MODES) expect(isPermissionMode(m)).toBe(true);
    for (const v of ['bypassPermissions', 'dontAsk', 'Default', '', null, undefined, 1, {}]) expect(isPermissionMode(v)).toBe(false);
  });

  it('isEffortLevel accepts only the five levels', () => {
    for (const l of EFFORT_LEVELS) expect(isEffortLevel(l)).toBe(true);
    for (const v of ['HIGH', 'none', '', null, 3]) expect(isEffortLevel(v)).toBe(false);
  });

  it('nextPermissionMode cycles like the CLI and restarts an unknown mode at default', () => {
    expect(nextPermissionMode('default')).toBe('acceptEdits');
    expect(nextPermissionMode('acceptEdits')).toBe('plan');
    expect(nextPermissionMode('plan')).toBe('auto');
    expect(nextPermissionMode('auto')).toBe('default');
    expect(nextPermissionMode('bypassPermissions')).toBe('default');
  });
});
