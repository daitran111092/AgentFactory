import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, dirname, join } from 'node:path';

const MARK = '__AF_PATH__';
const FIRST_PORT = 4880;

/** PATH entries from the login shell's output, between the markers (rc files may print anything around them). */
export function parseShellPath(out: string): string | null {
  const m = new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(out);
  return m?.[1]?.trim() || null;
}

/** `a` then whatever of `b` it lacks. */
export function mergePaths(a: string, b: string): string {
  return [...new Set([...a.split(delimiter), ...b.split(delimiter)].filter(Boolean))].join(delimiter);
}

/**
 * The PATH a terminal would have: apps opened from Finder or a desktop menu get a minimal one, without `claude` or
 * Homebrew's `git`. Keeps the current PATH if the shell fails. Windows GUI apps already get the user's PATH.
 */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env, platform = process.platform): Promise<string> {
  const cur = env.PATH ?? '';
  if (platform === 'win32') return Promise.resolve(cur);
  const home = env.HOME ?? '';
  const extra = [`${home}/.local/bin`, `${home}/.npm-global/bin`, '/opt/homebrew/bin', '/usr/local/bin'].join(delimiter);
  return new Promise((done) => {
    execFile(env.SHELL || '/bin/sh', ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], { timeout: 5000, env: { ...env, TERM: 'dumb' } }, (_err, stdout) => {
      done(mergePaths(mergePaths(parseShellPath(String(stdout)) ?? '', cur), extra));
    });
  });
}

const tryPort = (port: number): Promise<number | null> => new Promise((done) => {
  const s = createServer();
  s.once('error', () => done(null));
  s.listen(port, '127.0.0.1', () => {
    const got = (s.address() as { port: number }).port;
    s.close(() => done(got));
  });
});

/**
 * The port saved last time when it is still free, else a new one (saved). It has to stay the same across launches: the
 * app's origin carries the port, and the UI keeps its settings and drafts in that origin's localStorage.
 */
export async function stablePort(file: string): Promise<number> {
  let saved: number | null = null;
  try { saved = Number(readFileSync(file, 'utf8').trim()) || null; } catch { /* first launch */ }
  const port = (saved !== null ? await tryPort(saved) : null) ?? (await tryPort(FIRST_PORT)) ?? (await tryPort(0));
  if (port === null) throw new Error('no free port');
  if (port !== saved) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, String(port));
  }
  return port;
}

/** The app URL in the daemon's "ready" line, if this output has it. */
export function readyUrl(out: string): string | null {
  return /Agent Factory ready: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(out)?.[1] ?? null;
}

/** Links worth handing to the system browser: only http(s) and mail. */
export function isExternalUrl(url: string): boolean {
  try { return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol); } catch { return false; }
}

export const logFile = (dir: string) => join(dir, 'daemon.log');
