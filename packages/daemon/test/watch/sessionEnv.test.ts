import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppEventBody, SessionEnvDTO } from '@af/shared';
import { countConfig, parseGitStatus, readGit, SessionEnvTracker } from '../../src/watch/sessionEnv.ts';
import { openDb } from '../../src/store/db.ts';
import { Repo } from '../../src/store/repo.ts';
import { EventBus } from '../../src/events/bus.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { FakeRunner, tick } from '../fake-runner.ts';

const OID = '0123456789abcdef0123456789abcdef01234567';

describe('parseGitStatus', () => {
  it('reads branch, ahead/behind and a clean tree', () => {
    expect(parseGitStatus(`# branch.oid ${OID}\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -3\n`))
      .toEqual({ branch: 'main', dirty: false, ahead: 2, behind: 3 });
  });
  it('defaults ahead/behind to 0 without an upstream; any entry line is dirty', () => {
    expect(parseGitStatus(`# branch.oid ${OID}\n# branch.head feat/x\n1 .M N... 100644 100644 100644 a b src/a.ts\n`))
      .toEqual({ branch: 'feat/x', dirty: true, ahead: 0, behind: 0 });
    expect(parseGitStatus(`# branch.oid ${OID}\n# branch.head main\n? new.txt\n`)!.dirty).toBe(true);
  });
  it('uses the short sha when detached', () => {
    expect(parseGitStatus(`# branch.oid ${OID}\n# branch.head (detached)\n`)).toEqual({ branch: '0123456', dirty: false, ahead: 0, behind: 0 });
  });
  it('null without a branch header', () => { expect(parseGitStatus('')).toBeNull(); });
});

const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();

describe.skipIf(!hasGit)('readGit', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'af-env-git-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });

  it('null outside a repo; branch + clean after a commit; dirty after an edit; short sha when detached', async () => {
    expect(await readGit(dir)).toBeNull();
    git('init', '-q', '-b', 'trunk');
    writeFileSync(join(dir, 'a.txt'), '1');
    git('add', '.'); git('commit', '-q', '-m', 'one');
    expect(await readGit(dir)).toEqual({ branch: 'trunk', dirty: false, ahead: 0, behind: 0 });
    writeFileSync(join(dir, 'a.txt'), '2');
    expect(await readGit(dir)).toMatchObject({ branch: 'trunk', dirty: true });
    git('checkout', '-q', '.');
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
    git('checkout', '-q', '--detach');
    expect(await readGit(dir)).toEqual({ branch: sha.slice(0, 7), dirty: false, ahead: 0, behind: 0 });
  });
});

describe('countConfig', () => {
  let home: string, cwd: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'af-env-home-')); cwd = mkdtempSync(join(tmpdir(), 'af-env-cwd-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); rmSync(cwd, { recursive: true, force: true }); });
  const put = (file: string, body: unknown) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body)); };

  it('zero everywhere when nothing exists', async () => {
    expect(await countConfig(cwd, home)).toEqual({ claudeMd: 0, rules: 0, mcps: 0, hooks: 0 });
  });

  it('counts every source, minus the disabled lists and the factory server; tolerates broken JSON', async () => {
    for (const f of [join(home, '.claude', 'CLAUDE.md'), join(cwd, 'CLAUDE.md'), join(cwd, 'CLAUDE.local.md'), join(cwd, '.claude', 'CLAUDE.md'), join(cwd, '.claude', 'CLAUDE.local.md')]) put(f, '#');
    put(join(home, '.claude', 'rules', 'a.md'), 'x');
    put(join(home, '.claude', 'rules', 'nested', 'b.md'), 'x');
    put(join(home, '.claude', 'rules', 'c.txt'), 'x');
    put(join(cwd, '.claude', 'rules', 'd.md'), 'x');
    put(join(home, '.claude', 'settings.json'), { mcpServers: { s1: {}, s2: {} }, hooks: { PreToolUse: [], Stop: [] } });
    put(join(home, '.claude.json'), {
      mcpServers: { s2: {}, u3: {}, off: {}, factory: {} }, disabledMcpServers: ['off'],
      projects: { [cwd]: { mcpServers: { loc: {}, locOff: {} }, disabledMcpServers: ['locOff'] }, '/other': { mcpServers: { nope: {} } } },
    });
    put(join(cwd, '.mcp.json'), { mcpServers: { p1: {}, p2: {}, factory: {} } });
    put(join(cwd, '.claude', 'settings.json'), { mcpServers: { ps: {} }, hooks: { SessionStart: [] } });
    put(join(cwd, '.claude', 'settings.local.json'), { disabledMcpjsonServers: ['p2'], mcpServers: { pl: {} }, hooks: { Stop: [], Notification: [] } });
    // s1 s2 u3 loc ps pl p1
    expect(await countConfig(cwd, home)).toEqual({ claudeMd: 5, rules: 3, mcps: 7, hooks: 5 });

    put(join(home, '.claude.json'), '{ not json');
    put(join(cwd, '.claude', 'settings.local.json'), '[]');
    // s1 s2 ps p1 p2
    expect(await countConfig(cwd, home)).toEqual({ claudeMd: 5, rules: 3, mcps: 5, hooks: 3 });
  });
});

const env = (branch: string, dirty = false): SessionEnvDTO => ({ git: { branch, dirty, ahead: 0, behind: 0 }, config: { claudeMd: 1, rules: 0, mcps: 0, hooks: 0 } });

describe('SessionEnvTracker', () => {
  let out: AppEventBody[], cur: SessionEnvDTO, reads: number, tracker: SessionEnvTracker;
  beforeEach(() => {
    out = []; cur = env('main'); reads = 0;
    tracker = new SessionEnvTracker({ publish: (b) => out.push(b), read: async () => { reads++; return cur; }, intervalMs: 15_000 });
  });
  afterEach(() => { tracker.stopAll(); vi.useRealTimers(); });

  it('publishes on start, then only when the env changed', async () => {
    tracker.started('s1', '/w');
    await tracker.refresh('s1');
    expect(out).toEqual([{ t: 'session.env', sessionId: 's1', env: env('main') }]);
    await tracker.refresh('s1');
    expect(out).toHaveLength(1);
    cur = env('main', true);
    await tracker.refresh('s1');
    expect(out.at(-1)).toEqual({ t: 'session.env', sessionId: 's1', env: env('main', true) });
    expect(out).toHaveLength(2);
  });

  it('never overlaps reads; a refresh asked mid-read runs once more after it', async () => {
    let release!: () => void;
    tracker = new SessionEnvTracker({ publish: (b) => out.push(b), read: () => { reads++; return new Promise((r) => { release = () => r(cur); }); } });
    tracker.started('s1', '/w');
    const p = tracker.refresh('s1'); tracker.refresh('s1');
    expect(reads).toBe(1);
    cur = env('dev'); release(); await tick();
    expect(reads).toBe(2);
    release(); await p;
    expect(out.map((b) => (b as { env: SessionEnvDTO }).env.git!.branch)).toEqual(['dev']);
  });

  it('polls every interval while live; nothing after exit (a read in flight is dropped)', async () => {
    vi.useFakeTimers();
    tracker.started('s1', '/w');
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
    cur = env('dev');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reads).toBe(2);
    expect(out).toHaveLength(2);
    tracker.exited('s1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads).toBe(2);
    tracker.turnFinished('s1');
    expect(reads).toBe(2);
  });

  it('a restarted session publishes again even if unchanged', async () => {
    tracker.started('s1', '/w'); await tracker.refresh('s1');
    tracker.exited('s1');
    tracker.started('s1', '/w'); await tracker.refresh('s1');
    expect(out).toHaveLength(2);
  });
});

describe('SessionManager + SessionEnvTracker', () => {
  it('publishes session.env on process start and after a turn (changed only), stops on exit', async () => {
    const repo = new Repo(openDb(':memory:')); const bus = new EventBus(repo); const runner = new FakeRunner();
    let cur = env('main'); let reads = 0;
    const tracker = new SessionEnvTracker({ publish: (b) => bus.publish(b), read: async () => { reads++; return cur; } });
    const mgr = new SessionManager({ repo, bus, runner, env: tracker });
    const events: AppEventBody[] = []; bus.subscribe((e) => events.push(e));
    const projectId = repo.upsertProject('/work/web').id;
    const s = mgr.create({ projectId, prompt: { text: 'hi' } });
    await tick();
    const envs = () => events.filter((e) => e.t === 'session.env');
    expect(envs()).toEqual([expect.objectContaining({ t: 'session.env', sessionId: s.id, env: env('main') })]);
    const finish = () => runner.last.emit({ t: 'turn.finished', sessionId: s.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, durationMs: 1, isError: false });
    finish(); await tick();
    expect(reads).toBe(2);
    expect(envs()).toHaveLength(1); // unchanged
    cur = env('main', true);
    finish(); await tick();
    expect(envs()).toHaveLength(2);
    await mgr.close(s.id);
    tracker.turnFinished(s.id);
    await tick();
    expect(reads).toBe(3);
    tracker.stopAll();
  });
});
