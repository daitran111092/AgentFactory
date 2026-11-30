import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AppEventBody, SessionConfigCountsDTO, SessionEnvDTO, SessionGitDTO } from '@af/shared';
import { FACTORY_MCP } from '../runner/projectMcp.ts';

/**
 * HUD environment of a session's cwd (spec 2026-11-30-hud "Data additions"): git state and the Claude config
 * counts the claude-hud statusline shows. Everything here tolerates a missing / broken source (git null, count 0).
 */

/** `git status --porcelain=v2 --branch` output → git state. Null when there is no `# branch.head` header. */
export function parseGitStatus(out: string): SessionGitDTO | null {
  let head: string | null = null, oid: string | null = null, ahead = 0, behind = 0, dirty = false;
  for (const line of out.split('\n')) {
    if (!line) continue;
    if (line.startsWith('# ')) {
      const [key, ...rest] = line.slice(2).split(' ');
      if (key === 'branch.head') head = rest.join(' ');
      else if (key === 'branch.oid') oid = rest[0] ?? null;
      else if (key === 'branch.ab') {
        for (const v of rest) {
          if (/^\+\d+$/.test(v)) ahead = Number(v.slice(1));
          else if (/^-\d+$/.test(v)) behind = Number(v.slice(1));
        }
      }
      continue;
    }
    dirty = true; // any entry line: changed, unmerged or untracked
  }
  if (head === null) return null;
  const branch = head === '(detached)' && oid && oid !== '(initial)' ? oid.slice(0, 7) : head;
  return { branch, dirty, ahead, behind };
}

/** Git state of `cwd`; null when it is not a git work tree, git is missing or too slow. */
export function readGit(cwd: string, timeoutMs = 2000): Promise<SessionGitDTO | null> {
  return new Promise((resolve) => {
    // --no-optional-locks: a background poll must not take index.lock away from the user's own git commands.
    execFile('git', ['--no-optional-locks', 'status', '--porcelain=v2', '--branch'], { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout) => resolve(err ? null : parseGitStatus(String(stdout))));
  });
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
async function readJson(file: string): Promise<Json> {
  try { const v: unknown = JSON.parse(await readFile(file, 'utf8')); return isObj(v) ? v : {}; } catch { return {}; }
}
const keysOf = (v: unknown): string[] => (isObj(v) ? Object.keys(v) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/** `.md` files under `dir`, recursively (symlinked dirs are not followed). */
async function countMd(dir: string): Promise<number> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  let n = 0;
  for (const e of entries) {
    if (e.isDirectory()) n += await countMd(join(dir, e.name));
    else if ((e.isFile() || e.isSymbolicLink()) && e.name.endsWith('.md')) n++;
  }
  return n;
}

/** Claude config items that apply in `cwd`, counted from the same files as the claude-hud statusline. */
export async function countConfig(cwd: string, home: string = homedir()): Promise<SessionConfigCountsDTO> {
  const claudeDir = join(home, '.claude');
  const mdFiles = [join(claudeDir, 'CLAUDE.md'), join(cwd, 'CLAUDE.md'), join(cwd, 'CLAUDE.local.md'), join(cwd, '.claude', 'CLAUDE.md'), join(cwd, '.claude', 'CLAUDE.local.md')];
  const [mdHits, rulesUser, rulesProject, userSettings, claudeJson, mcpJson, projSettings, projLocal] = await Promise.all([
    Promise.all(mdFiles.map(isFile)),
    countMd(join(claudeDir, 'rules')), countMd(join(cwd, '.claude', 'rules')),
    readJson(join(claudeDir, 'settings.json')), readJson(join(home, '.claude.json')), readJson(join(cwd, '.mcp.json')),
    readJson(join(cwd, '.claude', 'settings.json')), readJson(join(cwd, '.claude', 'settings.local.json')),
  ]);
  const local = isObj(claudeJson.projects) && isObj(claudeJson.projects[cwd]) ? claudeJson.projects[cwd] : {};

  const mcps = new Set<string>();
  const disabled = new Set([...strings(userSettings.disabledMcpServers), ...strings(claudeJson.disabledMcpServers), ...strings(local.disabledMcpServers)]);
  for (const src of [userSettings.mcpServers, claudeJson.mcpServers, local.mcpServers, projSettings.mcpServers, projLocal.mcpServers]) {
    for (const name of keysOf(src)) if (!disabled.has(name)) mcps.add(name);
  }
  const disabledJson = new Set([...strings(projLocal.disabledMcpjsonServers), ...strings(projSettings.disabledMcpjsonServers), ...strings(local.disabledMcpjsonServers)]);
  for (const name of keysOf(mcpJson.mcpServers)) if (!disabledJson.has(name)) mcps.add(name);
  mcps.delete(FACTORY_MCP); // the daemon's own injected server

  return {
    claudeMd: mdHits.filter(Boolean).length,
    rules: rulesUser + rulesProject,
    mcps: mcps.size,
    hooks: [userSettings, projSettings, projLocal].reduce((n, s) => n + keysOf(s.hooks).length, 0),
  };
}

export async function readEnv(cwd: string, home?: string): Promise<SessionEnvDTO> {
  const [git, config] = await Promise.all([readGit(cwd), countConfig(cwd, home)]);
  return { git, config };
}

export const ENV_POLL_MS = 15_000;

/** What SessionManager tells the tracker about a session's process. */
export interface SessionEnvHooks {
  started(sessionId: string, cwd: string): void;
  turnFinished(sessionId: string): void;
  exited(sessionId: string): void;
}

/**
 * Publishes `session.env` for sessions with a live process: on start, after each turn and every ENV_POLL_MS — only when
 * the env differs from the last one published for that session. One read in flight per session; a refresh asked for
 * meanwhile runs once more right after it.
 */
export class SessionEnvTracker implements SessionEnvHooks {
  private cwds = new Map<string, string>();
  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private last = new Map<string, string>();
  private running = new Map<string, Promise<void>>();
  private again = new Set<string>();
  /** Bumped per start/exit: a read that outlives its process must not publish. */
  private gen = new Map<string, number>();
  private seq = 0;

  constructor(private d: { publish: (b: AppEventBody) => unknown; read?: (cwd: string) => Promise<SessionEnvDTO>; intervalMs?: number }) {}

  started(id: string, cwd: string): void {
    this.exited(id);
    this.gen.set(id, ++this.seq);
    this.cwds.set(id, cwd);
    const t = setInterval(() => void this.refresh(id), this.d.intervalMs ?? ENV_POLL_MS);
    t.unref?.();
    this.timers.set(id, t);
    void this.refresh(id);
  }

  turnFinished(id: string): void { if (this.cwds.has(id)) void this.refresh(id); }

  exited(id: string): void {
    const t = this.timers.get(id);
    if (t) clearInterval(t);
    this.timers.delete(id); this.cwds.delete(id); this.last.delete(id); this.running.delete(id); this.again.delete(id); this.gen.delete(id);
  }

  stopAll(): void { for (const id of [...this.cwds.keys()]) this.exited(id); }

  /** Reads and publishes (if changed) now; resolves when this session's read loop is done. */
  refresh(id: string): Promise<void> {
    if (!this.cwds.has(id)) return Promise.resolve();
    const cur = this.running.get(id);
    if (cur) { this.again.add(id); return cur; }
    const g = this.gen.get(id);
    const p = (async () => {
      do {
        this.again.delete(id);
        const cwd = this.cwds.get(id);
        if (!cwd) return;
        let env: SessionEnvDTO;
        try { env = await (this.d.read ?? readEnv)(cwd); } catch (err) { console.warn('[env] read failed', id, err); return; }
        if (this.gen.get(id) !== g) return; // process exited / restarted meanwhile
        const key = JSON.stringify(env);
        if (key !== this.last.get(id)) { this.last.set(id, key); this.d.publish({ t: 'session.env', sessionId: id, env }); }
      } while (this.again.has(id));
    })().finally(() => { if (this.running.get(id) === p) this.running.delete(id); });
    this.running.set(id, p);
    return p;
  }
}
