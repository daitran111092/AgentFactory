import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listDir } from '../src/fs/list.ts';
import { readFileView } from '../src/fs/read.ts';
import { writeFile } from '../src/fs/write.ts';
import { tmpDir } from './helpers.ts';

const GITIGNORE = 'node_modules/\ndist/\n.claude/settings.local.json';
const mk = (): string => realpathSync(tmpDir());
const gitInit = (d: string): void => { execFileSync('git', ['init', '-q'], { cwd: d }); };
const byName = (r: Awaited<ReturnType<typeof listDir>>) => Object.fromEntries(r.entries.map((e) => [e.name, e]));

describe('listDir', () => {
  it('marks git-ignored entries and .git', async () => {
    const root = mk();
    gitInit(root);
    writeFileSync(join(root, '.gitignore'), GITIGNORE);
    for (const d of ['node_modules', 'dist', 'src', '.claude']) mkdirSync(join(root, d));
    writeFileSync(join(root, '.claude', 'settings.local.json'), '{}');
    writeFileSync(join(root, '.claude', 'settings.json'), '{}');
    const e = byName(await listDir(root, ''));
    expect(e['node_modules']!.ignored).toBe(true);
    expect(e['dist']!.ignored).toBe(true);
    expect(e['.git']!.ignored).toBe(true);
    expect(e['src']!.ignored).toBe(false);
    const c = byName(await listDir(root, '.claude'));
    expect(c['settings.local.json']!.ignored).toBe(true);
    expect(c['settings.json']!.ignored).toBe(false);
  });
  it('non-git root with nested repo: only the repo applies its ignores', async () => {
    const root = mk();
    const app = join(root, 'app');
    mkdirSync(join(app, 'node_modules'), { recursive: true });
    gitInit(app);
    writeFileSync(join(app, '.gitignore'), GITIGNORE);
    mkdirSync(join(root, 'node_modules'));
    const top = await listDir(root, '');
    expect(top.entries.every((x) => !x.ignored)).toBe(true);
    expect(byName(await listDir(root, 'app'))['node_modules']!.ignored).toBe(true);
  });
  it('sorts dirs first, case-insensitive', async () => {
    const root = mk();
    for (const d of ['B', 'a']) mkdirSync(join(root, d));
    for (const f of ['c.txt', 'A.md']) writeFileSync(join(root, f), '');
    expect((await listDir(root, '')).entries.map((x) => x.name)).toEqual(['a', 'B', 'A.md', 'c.txt']);
  });
  it('limit truncates and reports remainder', async () => {
    const root = mk();
    for (let i = 0; i < 5; i++) writeFileSync(join(root, `f${i}`), '');
    const r = await listDir(root, '', { limit: 3 });
    expect(r.entries).toHaveLength(3);
    expect(r.truncated).toBe(2);
  });
  it('a symlink to a dir does not break ignore marks of its siblings', async () => {
    const root = mk();
    gitInit(root);
    writeFileSync(join(root, '.gitignore'), GITIGNORE);
    for (const d of ['node_modules', 'src']) mkdirSync(join(root, d));
    symlinkSync('src', join(root, 'linked'));
    const e = byName(await listDir(root, ''));
    expect(e['linked']).toMatchObject({ kind: 'symlink', target: 'dir', ignored: false });
    expect(e['node_modules']!.ignored).toBe(true);
    expect(e['.git']!.ignored).toBe(true);
  });
  it('symlinks: dir inside, loop, outside', async () => {
    const root = mk();
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'x.txt'), '');
    const other = mk();
    symlinkSync('sub', join(root, 'link'));
    symlinkSync('.', join(root, 'loop'));
    symlinkSync(other, join(root, 'out'));
    symlinkSync('nowhere', join(root, 'broken'));
    const r = await listDir(root, '');
    const e = byName(r);
    expect(e['link']).toMatchObject({ kind: 'symlink', target: 'dir' });
    expect(e['loop']).toMatchObject({ kind: 'symlink', target: 'dir' });
    expect(e['out']).toMatchObject({ kind: 'symlink', target: 'outside' });
    expect(e['broken']).toMatchObject({ kind: 'symlink', target: 'outside' });
    expect(r.entries.slice(0, 3).map((x) => x.name)).toEqual(['link', 'loop', 'sub']);
    expect((await listDir(root, 'link')).entries.map((x) => x.name)).toEqual(['x.txt']);
  });
});

describe('readFileView', () => {
  it('reads text', async () => {
    const root = mk();
    writeFileSync(join(root, 'a.txt'), 'hello\r\nworld\r\n');
    expect(await readFileView(root, 'a.txt')).toEqual({ content: 'hello\r\nworld\r\n', size: 14, truncated: false, binary: false, mtimeMs: expect.any(Number) });
  });
  it('keeps a BOM through read then write', async () => {
    const root = mk();
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi\n')]);
    writeFileSync(join(root, 'bom.txt'), bytes);
    const r = await readFileView(root, 'bom.txt');
    expect(r.lossy).toBeUndefined();
    await writeFile(root, 'bom.txt', r.content, r.mtimeMs);
    expect(readFileSync(join(root, 'bom.txt')).equals(bytes)).toBe(true);
  });
  it('flags non-UTF-8 as lossy', async () => {
    const root = mk();
    writeFileSync(join(root, 'l1.txt'), Buffer.from([0x68, 0xe9, 0x6c]));
    const r = await readFileView(root, 'l1.txt');
    expect(r.lossy).toBe(true);
    expect(r.content).toContain('\uFFFD');
  });
  it('truncates at maxBytes', async () => {
    const root = mk();
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(2 * 1024 * 1024));
    const r = await readFileView(root, 'big.txt', { maxBytes: 1_048_576 });
    expect(r.truncated).toBe(true);
    expect(r.content.length).toBeLessThanOrEqual(1_048_576);
    expect(r.size).toBe(2 * 1024 * 1024);
  });
  it('binary when a 0 byte is in the first 8000', async () => {
    const root = mk();
    writeFileSync(join(root, 'p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    expect(await readFileView(root, 'p.png')).toMatchObject({ binary: true, content: '' });
  });
  it('latin1 decodes leniently', async () => {
    const root = mk();
    writeFileSync(join(root, 'l.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    const r = await readFileView(root, 'l.txt');
    expect(r.binary).toBe(false);
    expect(r.content).toContain('�');
  });
  it('a FIFO is 400 without opening it', async () => {
    const root = mk();
    execFileSync('mkfifo', [join(root, 'pipe')]);
    await expect(readFileView(root, 'pipe')).rejects.toMatchObject({ status: 400 });
  }, 3000);
  it('directory is 400', async () => {
    const root = mk();
    mkdirSync(join(root, 'd'));
    await expect(readFileView(root, 'd')).rejects.toMatchObject({ status: 400 });
  });
});
