import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectVersion, resolveAdapter } from '../../src/adapters/registry.ts';

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'af-registry-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('detectVersion', () => {
  it('returns v1 when project-hub/.aidlc exists', async () => {
    mkdirSync(join(tmp, 'project-hub', '.aidlc'), { recursive: true });
    expect(await detectVersion(tmp)).toBe('v1');
  });

  it('returns v0.8 when aidlc-docs/aidlc-state.md exists', async () => {
    mkdirSync(join(tmp, 'aidlc-docs'), { recursive: true });
    writeFileSync(join(tmp, 'aidlc-docs', 'aidlc-state.md'), '# state');
    expect(await detectVersion(tmp)).toBe('v0.8');
  });

  it('returns none for a bare directory', async () => {
    expect(await detectVersion(tmp)).toBe('none');
  });

  it('prefers v1 over v0.8 when both markers exist', async () => {
    mkdirSync(join(tmp, 'project-hub', '.aidlc'), { recursive: true });
    mkdirSync(join(tmp, 'aidlc-docs'), { recursive: true });
    writeFileSync(join(tmp, 'aidlc-docs', 'aidlc-state.md'), '# state');
    expect(await detectVersion(tmp)).toBe('v1');
  });
});

describe('resolveAdapter', () => {
  it('returns v0.8 adapter', () => {
    expect(resolveAdapter('v0.8').version).toBe('v0.8');
  });

  it('v1 adapter parses an empty temp root as just the project slice', async () => {
    const a = resolveAdapter('v1');
    mkdirSync(join(tmp, 'project-hub', '.aidlc'), { recursive: true });
    const r = await a.parseProject(tmp, 'proj-1');
    expect(r.slices[0].localId).toBe('~project');
  });
});
