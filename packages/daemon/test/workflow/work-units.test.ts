import { describe, it, expect } from 'vitest';
import { parseBacklog } from '../../src/workflow/line-sources.ts';
import { insertMarkers, matchBacklogItems, similarity, tokensOf } from '../../src/workflow/work-units.ts';

const ORIGINAL_NOW = [
  '- [ ] TASK-107 · search item mới → `fix/task-107-search-new-item`',
  '- [ ] TASK-132 · backend Move chỉ nhận đích folder → `fix/task-132-move-target-folder`',
  '- [ ] TASK-134 · Quick note từ nav → `feat/task-134-quick-note`',
  '- [ ] TASK-137 (138/139/140/148) · Resource planning — CHỈ spec + plan, chờ duyệt → `docs/task-137-resource-planning-spec`',
  '- [ ] TASK-133 · Doc lưu HTML + đính kèm thật → `feat/task-133-doc-html-attachments` (mig 0085)',
  '- [ ] TASK-230 · Bell notification thật cho @mention → `feat/task-230-mention-notifications` (mig 0086)',
];
const counter = () => { let n = 0; return () => `id${String(++n).padStart(4, '0')}`; };
describe('tokensOf / similarity', () => {
  it('keeps words >= 3 chars, item codes, drops punctuation', () => {
    const t = tokensOf('**TASK-107 · FB-006 item mới tạo không hiện khi search** — bounded');
    for (const w of ['task-107', 'fb-006', 'item', 'mới', 'search']) expect(t.has(w)).toBe(true);
    for (const w of ['**', '·', '—', 'pmt']) expect(t.has(w)).toBe(false);
  });
  it('keeps backtick branch/path whole', () => {
    expect(tokensOf('x `fix/task-107-search-new-item` y').has('fix/task-107-search-new-item')).toBe(true);
  });
  it('short Now text matches its long Inbox original; one shared token is 0', () => {
    expect(similarity('TASK-107 · search item mới → `fix/task-107-search-new-item`', '**TASK-107 · FB-006 item mới tạo không hiện khi search** — bounded…')).toBeGreaterThanOrEqual(0.5);
    expect(similarity('search item mới', 'search folder cũ')).toBe(0);
  });
});

describe('insertMarkers', () => {
  const md = '## Now\n- one two three four\n  detail line\n- five six seven <!-- af:zzz111 -->\n\n## Inbox\n- eight nine ten\r\n';
  it('appends only to first lines without marker, other bytes intact', () => {
    const items = parseBacklog(md);
    const { assign } = matchBacklogItems(items, [], counter());
    const out = insertMarkers(md, assign, items)!;
    const a = md.split('\n'), b = out.split('\n');
    expect(b).toHaveLength(a.length);
    const changed = b.map((l, i) => (l === a[i] ? null : i)).filter((i) => i !== null);
    expect(changed).toEqual([1, 6]);
    expect(b[1]).toBe(`${a[1]} <!-- af:id0001 -->`);
    expect(b[6]).toBe('- eight nine ten <!-- af:id0002 -->\r');
  });
  it('null when every item has a marker', () => {
    const m = '## Now\n- a bc <!-- af:abc123 -->\n';
    const items = parseBacklog(m);
    expect(insertMarkers(m, matchBacklogItems(items, [], counter()).assign, items)).toBeNull();
  });
});
