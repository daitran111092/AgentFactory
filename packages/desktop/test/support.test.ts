import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isExternalUrl, loginShellPath, mergePaths, parseShellPath, readyUrl, stablePort } from '../src/support.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'af-desktop-'));

describe('login shell PATH', () => {
  it('reads PATH between the markers, ignoring what rc files print', () => {
    expect(parseShellPath('welcome!\n__AF_PATH__/a:/b__AF_PATH__\nbye')).toBe('/a:/b');
    expect(parseShellPath('nothing here')).toBeNull();
  });
  it('merges without duplicates, first list first', () => {
    expect(mergePaths(['/a', '/b'].join(delimiter), ['/b', '/c'].join(delimiter))).toBe(['/a', '/b', '/c'].join(delimiter));
  });
  it('asks the real shell, and keeps the current PATH if it fails', async () => {
    const p = await loginShellPath({ PATH: '/kept', HOME: '/h', SHELL: '/nonexistent/shell' }, 'darwin');
    expect(p.split(delimiter)).toEqual(expect.arrayContaining(['/kept', '/h/.local/bin', '/opt/homebrew/bin']));
  });
  it('leaves Windows alone', async () => {
    expect(await loginShellPath({ PATH: 'C:\\x' }, 'win32')).toBe('C:\\x');
  });
});

describe('stablePort', () => {
  it('saves the port and reuses it next launch', async () => {
    const f = join(tmp(), 'port');
    const a = await stablePort(f);
    expect(readFileSync(f, 'utf8')).toBe(String(a));
    expect(await stablePort(f)).toBe(a);
  });
  it('moves on when the saved port is taken', async () => {
    const f = join(tmp(), 'port');
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const busy = (s.address() as { port: number }).port;
    writeFileSync(f, String(busy));
    const got = await stablePort(f);
    s.close();
    expect(got).not.toBe(busy);
    expect(readFileSync(f, 'utf8')).toBe(String(got));
  });
});

describe('readyUrl', () => {
  it('finds the link in the daemon output', () => {
    expect(readyUrl('x\nAgent Factory ready: http://127.0.0.1:4880/?token=abc\nDev UI')).toBe('http://127.0.0.1:4880/?token=abc');
    expect(readyUrl('starting…')).toBeNull();
  });
});

describe('isExternalUrl', () => {
  it('allows web and mail links only', () => {
    expect(isExternalUrl('https://example.com')).toBe(true);
    expect(isExternalUrl('mailto:a@b.c')).toBe(true);
    expect(isExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isExternalUrl('not a url')).toBe(false);
  });
});
