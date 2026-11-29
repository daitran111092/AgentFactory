import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveBacklogItem, ConfirmError } from '../../src/workflow/confirm.ts';
import { BACKLOG_PATH } from '../../src/workflow/line-sources.ts';
import { tmpDir } from '../helpers.ts';

let root: string, dir: string, file: string;
const SRC = [
  '# Backlog: ui',
  '',
  '## 📥 Inbox',
  '- Old thing',
  '',
  '## ✅ Done',
  '- ✅ First done → commit abc1234',
  '  - detail line',
  '\tanother detail',
  '- ✅ Old thing _(user xác nhận)_',
  '- ✅ Third',
  '',
  '<!-- trailer -->',
  '',
].join('\n');

beforeEach(() => {
  root = tmpDir('af-confirm-');
  dir = join(root, 'af', '.backlogs');
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'ui.md');
  writeFileSync(file, SRC);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const archive = () => join(dir, 'archive', 'ui.md');

describe('archiveBacklogItem', () => {
  it('moves one Done item with its indented lines; the rest stays byte-identical', () => {
    archiveBacklogItem(file, 'first done', root);
    expect(readFileSync(file, 'utf8')).toBe(SRC.replace('- ✅ First done → commit abc1234\n  - detail line\n\tanother detail\n', ''));
    expect(readFileSync(archive(), 'utf8')).toBe('# Archive: ui\n\n## ✅ Done\n- ✅ First done → commit abc1234\n  - detail line\n\tanother detail\n');
  });

  it('only touches the Done copy of a key that also sits in another section (unit id #done suffix)', () => {
    archiveBacklogItem(file, 'old thing#done', root);
    expect(readFileSync(file, 'utf8')).toBe(SRC.replace('- ✅ Old thing _(user xác nhận)_\n', ''));
    archiveBacklogItem(file, 'third', root);
    expect(readFileSync(file, 'utf8')).toBe(SRC.replace('- ✅ Old thing _(user xác nhận)_\n', '').replace('- ✅ Third\n', ''));
  });

  it('finds the Done line by marker first (key only as fallback)', () => {
    const md = '## 📥 Inbox\n- Same name <!-- af:cccccc -->\n\n## ✅ Done\n- ✅ Same name <!-- af:bbbbbb -->\n- ✅ Renamed later <!-- af:aaaaaa -->\n  detail\n';
    writeFileSync(file, md);
    archiveBacklogItem(file, 'same name', root, 'aaaaaa');
    expect(readFileSync(file, 'utf8')).toBe('## 📥 Inbox\n- Same name <!-- af:cccccc -->\n\n## ✅ Done\n- ✅ Same name <!-- af:bbbbbb -->\n');
    expect(readFileSync(archive(), 'utf8')).toBe('# Archive: ui\n\n## ✅ Done\n- ✅ Renamed later <!-- af:aaaaaa -->\n  detail\n');
    archiveBacklogItem(file, 'same name', root, 'zzzzzz');   // marker gone ⇒ key
    expect(readFileSync(file, 'utf8')).toBe('## 📥 Inbox\n- Same name <!-- af:cccccc -->\n\n## ✅ Done\n');
  });

  it('with a marker: other lines carrying it (stale copies) leave the source with their indented lines, archived under the Done item', () => {
    writeFileSync(file, '# B\n\n## 📥 Inbox\n- Copy <!-- af:aaaaaa -->\n  note\n- Keep\n\n## 🔥 Now\n- Copy again <!-- af:aaaaaa -->\n\n## ✅ Done\n- ✅ Copy <!-- af:aaaaaa -->\n- ✅ Other\n');
    archiveBacklogItem(file, 'copy', root, 'aaaaaa');
    expect(readFileSync(file, 'utf8')).toBe('# B\n\n## 📥 Inbox\n- Keep\n\n## 🔥 Now\n\n## ✅ Done\n- ✅ Other\n');
    expect(readFileSync(archive(), 'utf8'))
      .toBe('# Archive: ui\n\n## ✅ Done\n- ✅ Copy <!-- af:aaaaaa -->\n  - (old copy) Copy\n    note\n  - (old copy) Copy again\n');
  });

  it('appends under the Done heading of an existing archive', () => {
    mkdirSync(join(dir, 'archive'));
    writeFileSync(archive(), '# Archive: ui\n\n## ✅ Done\n- ✅ Ancient\n\n## Notes\nkeep me\n');
    archiveBacklogItem(file, 'third', root);
    expect(readFileSync(archive(), 'utf8')).toBe('# Archive: ui\n\n## ✅ Done\n- ✅ Ancient\n- ✅ Third\n\n## Notes\nkeep me\n');
  });

  it('adds a Done heading to an archive that has none', () => {
    mkdirSync(join(dir, 'archive'));
    writeFileSync(archive(), '# Archive: ui\n');
    archiveBacklogItem(file, 'third', root);
    expect(readFileSync(archive(), 'utf8')).toBe('# Archive: ui\n\n## ✅ Done\n- ✅ Third\n');
  });

  it('missing item (or not in Done) ⇒ 409 and nothing written', () => {
    for (const key of ['nope', 'old thing#2']) {
      expect(() => archiveBacklogItem(file, key, root)).toThrow(ConfirmError);
    }
    try { archiveBacklogItem(file, 'nope', root); } catch (e) { expect((e as ConfirmError).status).toBe(409); }
    expect(readFileSync(file, 'utf8')).toBe(SRC);
    expect(existsSync(join(dir, 'archive'))).toBe(false);
  });

  it('refuses paths outside cwd or not .backlogs/<x>.md', () => {
    const other = tmpDir('af-other-');
    mkdirSync(join(other, '.backlogs'));
    writeFileSync(join(other, '.backlogs', 'ui.md'), SRC);
    const notes = join(root, 'notes.md');
    writeFileSync(notes, SRC);
    for (const p of [join(other, '.backlogs', 'ui.md'), notes, join(dir, 'archive', 'ui.md'), join(root, 'af', '.backlogs', '..', '..', 'notes.md')]) {
      expect(() => archiveBacklogItem(p, 'third', root)).toThrow(ConfirmError);
    }
    expect(readFileSync(join(other, '.backlogs', 'ui.md'), 'utf8')).toBe(SRC);
    expect(readFileSync(notes, 'utf8')).toBe(SRC);
    rmSync(other, { recursive: true, force: true });
  });

  it('an item spans blank lines while the next non-blank line is indented; trailing blanks before the next item stay', () => {
    writeFileSync(file, '## ✅ Done\n- ✅ A\n- ✅ B\n  detail1\n\n  detail2 after blank\n- ✅ C');
    archiveBacklogItem(file, 'b', root);
    expect(readFileSync(file, 'utf8')).toBe('## ✅ Done\n- ✅ A\n- ✅ C');
    expect(readFileSync(archive(), 'utf8')).toBe('# Archive: ui\n\n## ✅ Done\n- ✅ B\n  detail1\n\n  detail2 after blank\n');
    writeFileSync(file, '## ✅ Done\n- ✅ D\n  d1\n\n## Notes\nx\n');
    archiveBacklogItem(file, 'd', root);
    expect(readFileSync(file, 'utf8')).toBe('## ✅ Done\n\n## Notes\nx\n');
  });

  it('refuses a .backlogs (or its archive) that is a symlink leaving cwd; nothing written', () => {
    const other = tmpDir('af-outside-');
    writeFileSync(join(other, 'ui.md'), SRC);
    const linked = join(root, 'linked');
    mkdirSync(linked);
    symlinkSync(other, join(linked, '.backlogs'));
    expect(() => archiveBacklogItem(join(linked, '.backlogs', 'ui.md'), 'third', root)).toThrow(ConfirmError);
    expect(readFileSync(join(other, 'ui.md'), 'utf8')).toBe(SRC);
    expect(existsSync(join(other, 'archive'))).toBe(false);
    const arch = tmpDir('af-outside-arch-');
    symlinkSync(arch, join(dir, 'archive'));
    expect(() => archiveBacklogItem(file, 'third', root)).toThrow(ConfirmError);
    expect(readFileSync(file, 'utf8')).toBe(SRC);
    expect(existsSync(join(arch, 'ui.md'))).toBe(false);
    rmSync(other, { recursive: true, force: true });
    rmSync(arch, { recursive: true, force: true });
  });

  it('archive files are never read as backlogs', () => {
    expect(BACKLOG_PATH.test('/r/af/.backlogs/ui.md')).toBe(true);
    expect(BACKLOG_PATH.test('/r/af/.backlogs/archive/ui.md')).toBe(false);
  });
});
