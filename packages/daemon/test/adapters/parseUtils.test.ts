import { describe, it, expect } from 'vitest';
import { stripMarkdown, firstToken, parseKeyValueList, parseCurrentPositionTable } from '../../src/adapters/parseUtils.ts';

describe('stripMarkdown', () => {
  it('removes bold, links, strikethrough', () => {
    expect(stripMarkdown('**bold** [text](url) ~~s~~')).toBe('bold text s');
  });
  it('leaves plain text alone', () => {
    expect(stripMarkdown('plain in-progress')).toBe('plain in-progress');
  });
});

describe('firstToken', () => {
  it('grabs first whitespace-separated token', () => {
    expect(firstToken('  in-progress and more  ')).toBe('in-progress');
  });
  it('handles slashes and commas', () => {
    expect(firstToken('construction / S14a')).toBe('construction');
  });
});

describe('parseKeyValueList', () => {
  it('reads - **Key:** value lines (with markdown noise)', () => {
    const md = `
- **ID:** SLICE-main
- **Lifecycle state:** [in-progress](url)
- **Affected components:** daemon, ui
`;
    const m = parseKeyValueList(md);
    expect(m['ID']).toBe('SLICE-main');
    expect(m['Lifecycle state']).toBe('in-progress');
    expect(m['Affected components']).toBe('daemon, ui');
  });

  it('handles empty fields without capturing next section heading', () => {
    const md = `
- **ID:** SLICE-main
- **Lifecycle state:** in-progress
- **Next human gate:**

## Ghi chú
- Some note
`;
    const m = parseKeyValueList(md);
    expect(m['ID']).toBe('SLICE-main');
    expect(m['Lifecycle state']).toBe('in-progress');
    expect(m['Next human gate']).toBe(''); // empty, not "Ghi chú"
  });
});

describe('parseCurrentPositionTable', () => {
  it('parses a well-formed table row', () => {
    const md = `
## Current position

| Phase        | Current Stage | Status | Awaiting  |
|--------------|---------------|--------|-----------|
| construction | S14a          | active | some text |
`;
    expect(parseCurrentPositionTable(md)).toEqual({
      phase: 'construction', stage: 'S14a', status: 'active', awaiting: 'some text',
    });
  });
  it('returns partial info from a prose position', () => {
    const md = `## Current position\nCurrently in inception, wrapping up S6.`;
    const out = parseCurrentPositionTable(md);
    expect(out).toEqual({}); // adapter falls back elsewhere
  });
});

describe('C1: real v0.8 layouts', () => {
  it('stripMarkdown removes backticks', () => {
    expect(stripMarkdown('`awaiting-approval` (x)')).toBe('awaiting-approval (x)');
  });

  it('parseCurrentPositionTable reads a vertical 2-column key/value table', () => {
    const md = `
## Current position

| | |
|---|---|
| **Phase** | **Construction** (Inception done) |
| **Current Stage** | **ALL DONE (14c PASS)** → **Stage 15** next |
| **Status** | \`awaiting-approval\` (gate) |
| **Awaiting** | User gate: Request Changes / Continue |
`;
    expect(parseCurrentPositionTable(md)).toEqual({
      phase: 'Construction (Inception done)',
      stage: 'ALL DONE (14c PASS) → Stage 15 next',
      status: 'awaiting-approval (gate)',
      awaiting: 'User gate: Request Changes / Continue',
    });
  });

  it('parseCurrentPositionTable reads "- Key: value" lines under a "## Current Stage" heading', () => {
    const md = `## Project\n- Phase: Open\n\n## Current Stage\n- Phase: CONSTRUCTION\n- Stage: UNIT-01 — Stages 10–14c\n- Status: execution\n`;
    expect(parseCurrentPositionTable(md)).toEqual({
      phase: 'CONSTRUCTION', stage: 'UNIT-01 — Stages 10–14c', status: 'execution',
    });
  });

  it('parseKeyValueList also accepts top-level **Key:** value and plain "- Key: value" lines', () => {
    const md = `**Phase:** Phase 0 → Construction\n**Branch:** \`main\` — merged\n- Status: execution\n`;
    const m = parseKeyValueList(md);
    expect(m['Phase']).toBe('Phase 0 → Construction');
    expect(m['Branch']).toBe('main — merged');
    expect(m['Status']).toBe('execution');
  });
});
