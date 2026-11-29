import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { v08Adapter } from '../../src/adapters/v08.ts';

const FIXTURE = join(process.cwd(), 'test/fixtures/adapters/v08');

async function parse(name: string) {
  return v08Adapter.parseProject(join(FIXTURE, name), 'PROJ');
}

describe('v08 adapter — canonical', () => {
  it('parses one main slice with lifecycle + stage + components', async () => {
    const r = await parse('canonical');
    expect(r.slices).toHaveLength(1);
    const s = r.slices[0];
    expect(s.id).toBe('PROJ:SLICE-main');
    expect(s.localId).toBe('SLICE-main');
    expect(s.currentStage).toBe('S14a');
    expect(s.lifecycle).toBe('in-progress');
    expect(s.components).toEqual(['daemon', 'ui']);
    expect(r.gates).toHaveLength(0); // no awaiting-*, no next-gate value
  });
});

describe('v08 adapter — degraded inputs', () => {
  it('accepts prose status: unknown lifecycle, no throw, source recorded', async () => {
    const r = await parse('prose-status');
    expect(r.slices).toHaveLength(1);
    expect(r.slices[0].lifecycle).toBe('unknown');
    expect(r.slices[0].source).toContain('aidlc-state.md');
  });

  it('weird lifecycle → unknown, raw text preserved, awaiting-approval → gate', async () => {
    const r = await parse('weird-lifecycle');
    const s = r.slices[0];
    expect(s.lifecycle).toBe('unknown');
    expect(s.lifecycleRaw).toBe('cooked');
    expect(r.gates).toHaveLength(1);
    expect(r.gates[0].text).toContain('affinity clustering');
  });

  it('blank awaiting yields no gate', async () => {
    const r = await parse('blank-awaiting');
    expect(r.gates).toHaveLength(0);
  });

  it('empty state file yields zero slices without error', async () => {
    // Use blank-awaiting but pass a nonexistent dir → no state file at all
    const r = await v08Adapter.parseProject('/definitely/nowhere', 'PROJ');
    expect(r.slices).toEqual([]);
    expect(r.units).toEqual([]);
    expect(r.gates).toEqual([]);
  });

  it('markdown noise (bold/links/strike) is stripped for parsing, raw kept', async () => {
    const r = await parse('markdown-noise');
    const s = r.slices[0];
    expect(s.currentStage).toBe('S14b');
    expect(s.lifecycle).toBe('in-progress');
    expect(s.components).toEqual(['daemon', 'ui']);
    expect(s.nextHumanGate).toBe('review deploy plan');
    expect(r.gates.length).toBeGreaterThanOrEqual(1); // status=active + next gate → gate
  });

  it('surfaces Units without stage as unknown', async () => {
    const r = await parse('unit-no-stage');
    // Slice is the auto-main since no ID line
    expect(r.slices).toHaveLength(1);
    const unit = r.units.find((u) => u.title === 'UNIT-orphan');
    expect(unit).toBeTruthy();
    expect(unit!.stage).toBeNull();
    expect(unit!.status).toBe('unknown');
  });
});

// R2 (M3 controller ruling, carried from M2 final review): the Status/Awaiting fallback must
// only read from the "Current position" section (via sectionPos), never a file-wide kv['Status']
// bullet — an unrelated "- Status: …" bullet elsewhere in the file must not raise a gate.
describe('v08 adapter — Status/Awaiting scoped to Current position section', () => {
  it('an unrelated "- Status: awaiting review" bullet outside Current position raises no gate', async () => {
    const r = await parse('status-elsewhere');
    expect(r.slices).toHaveLength(1);
    expect(r.slices[0].currentStage).toBe('S5');
    expect(r.gates).toHaveLength(0);
  });
});

describe('v08 adapter — M1 unreadable state file', () => {
  it('logs the path and returns an unknown main slice (source kept) instead of silently dropping it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'af-v08-'));
    mkdirSync(join(root, 'aidlc-docs', 'aidlc-state.md'), { recursive: true }); // EISDIR on read
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r = await v08Adapter.parseProject(root, 'PROJ');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(join(root, 'aidlc-docs', 'aidlc-state.md')), expect.anything());
      expect(r.slices).toHaveLength(1);
      expect(r.slices[0]).toMatchObject({ id: 'PROJ:SLICE-main', lifecycle: 'unknown', currentStage: null });
      expect(r.slices[0].source).toContain('aidlc-state.md');
      expect(r.gates).toEqual([]);
    } finally { warn.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });
});
