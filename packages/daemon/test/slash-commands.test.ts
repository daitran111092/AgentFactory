import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AppEvent, AppEventBody, RunnerEvent, SlashCommandDTO } from '@af/shared';
import { openDb } from '../src/store/db.ts';
import { Repo } from '../src/store/repo.ts';
import { EventBus } from '../src/events/bus.ts';
import { Broker } from '../src/interactions/broker.ts';
import { PermissionService } from '../src/interactions/permission.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { buildServer } from '../src/http/server.ts';
import { loadConfig, resolveBridge } from '../src/config.ts';
import { WorldModel } from '../src/world/model.ts';
import { WatcherPool } from '../src/watch/watcher.ts';
import { CliRunner } from '../src/runner/cli.ts';
import { normalizeCommands, probeCommands } from '../src/runner/commands.ts';
import { FakeRunner, tick } from './fake-runner.ts';
import { FAKE_CLAUDE, tmpDir, writeScenario } from './helpers.ts';

const FAKE = { command: process.execPath, args: [FAKE_CLAUDE] };
const cmds: SlashCommandDTO[] = [{ name: 'review', description: 'Review a PR', builtin: true }, { name: 'my-skill', description: 'Mine', argumentHint: '[x]' }];

describe('normalizeCommands', () => {
  it('keeps string-named entries, strips a leading slash, drops bad fields and duplicates', () => {
    expect(normalizeCommands({ commands: [
      { name: '/compact', description: 'Compact', argumentHint: '<instr>', builtin: true },
      { name: 'skill', description: 5, argumentHint: '' },
      { name: 'skill', description: 'dup' },
      { description: 'no name' }, null, 'str', { name: 7 },
    ] })).toEqual([
      { name: 'compact', description: 'Compact', argumentHint: '<instr>', builtin: true },
      { name: 'skill', description: '' },
    ]);
    expect(normalizeCommands({})).toEqual([]);
    expect(normalizeCommands(null)).toEqual([]);
  });
});

describe('CliRunner initialize', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  async function commandsEvent(env: Record<string, string>): Promise<AppEventBody | undefined> {
    Object.assign(process.env, { FAKE_CLAUDE_SCENARIO: writeScenario({ turns: [] }), ...env });
    const r = new CliRunner({ claude: FAKE, daemonUrl: 'http://127.0.0.1:1', token: 't', bridge: resolveBridge(), imageMode: 'inline',
      tmpDir: tmpDir('af-img-'), claudeJson: join(tmpDir('af-nocj-'), 'none.json'), controlTimeoutMs: 1500 });
    const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'hi' } });
    const seen: RunnerEvent[] = [];
    const it = h.events[Symbol.asyncIterator]();
    const deadline = Date.now() + 5000;
    let found: AppEventBody | undefined;
    let turnDone = false;
    while (Date.now() < deadline && !(found && turnDone)) {
      const n = await Promise.race([it.next(), new Promise<IteratorResult<RunnerEvent>>((res) => setTimeout(() => res({ done: true, value: undefined as never }), 2500))]);
      if (n.done) break;
      seen.push(n.value);
      if (n.value.kind === 'event' && n.value.body.t === 'session.commands') found = n.value.body;
      if (n.value.kind === 'event' && n.value.body.t === 'turn.finished') turnDone = true;
    }
    await h.stop();
    // Start is never blocked by initialize: the prompt's turn still runs.
    expect(turnDone).toBe(true);
    return found;
  }

  it('sends initialize after spawn and emits session.commands with the normalized list', async () => {
    const ev = await commandsEvent({ FAKE_CLAUDE_COMMANDS: JSON.stringify([...cmds, { nope: 1 }]) });
    expect(ev).toEqual({ t: 'session.commands', sessionId: 's1', commands: cmds });
  });

  it('a CLI that never answers initialize emits nothing (the turn still runs)', async () => {
    expect(await commandsEvent({ FAKE_CLAUDE_IGNORE_INITIALIZE: '1' })).toBeUndefined();
  });
});

describe('probeCommands', () => {
  it('reads the list from a one-off claude without sending a prompt', async () => {
    const list = await probeCommands(FAKE, tmpDir(), null);
    expect(list.map((c) => c.name)).toEqual(['compact', 'review', 'fake-skill']);
  });

  it('returns [] when the CLI cannot start or never answers', async () => {
    expect(await probeCommands({ command: join(tmpDir(), 'missing-claude'), args: [] }, tmpDir(), null)).toEqual([]);
    const silent = { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] };
    expect(await probeCommands(silent, tmpDir(), null, 300)).toEqual([]);
  });
});

describe('SessionManager slash commands', () => {
  let repo: Repo, bus: EventBus, runner: FakeRunner, mgr: SessionManager, events: AppEvent[], projectId: string;
  let probes: { cwd: string; configDir: string | null }[];
  let probeResult: () => Promise<SlashCommandDTO[]>;
  beforeEach(() => {
    repo = new Repo(openDb(':memory:')); bus = new EventBus(repo); runner = new FakeRunner();
    probes = []; probeResult = async () => cmds;
    (runner as any).probeCommands = (o: { cwd: string; configDir: string | null }) => { probes.push(o); return probeResult(); };
    mgr = new SessionManager({ repo, bus, runner });
    events = []; bus.subscribe((e) => events.push(e));
    projectId = repo.upsertProject('/work/web').id;
  });

  it('publishes session.commands, keeps it for the snapshot and the project cwd, drops it on exit', async () => {
    const s = mgr.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.commands', sessionId: s.id, commands: cmds });
    await tick();
    expect(events.at(-1)).toMatchObject({ t: 'session.commands', sessionId: s.id, commands: cmds });
    expect(mgr.commandsStatus()).toEqual({ [s.id]: cmds });
    runner.last.exit(0);
    await tick();
    expect(mgr.commandsStatus()).toEqual({});
    expect(events.filter((e) => e.t === 'session.commands').at(-1)).toMatchObject({ sessionId: s.id, commands: [] });
    // Only the latest session.commands row stays in the event log.
    expect(repo.eventsSince(0).filter((e) => e.t === 'session.commands')).toHaveLength(1);
    // The cwd cache outlives the process: no probe needed.
    expect(await mgr.projectCommands(projectId)).toEqual(cmds);
    expect(probes).toEqual([]);
  });

  it('probes once per cwd (concurrent calls share it) and caches the result; [] is not cached', async () => {
    probeResult = async () => [];
    expect(await mgr.projectCommands(projectId)).toEqual([]);
    let release!: () => void;
    probeResult = () => new Promise((r) => { release = () => r(cmds); });
    const a = mgr.projectCommands(projectId); const b = mgr.projectCommands(projectId);
    await tick();
    release();
    expect(await a).toEqual(cmds);
    expect(await b).toEqual(cmds);
    expect(await mgr.projectCommands(projectId)).toEqual(cmds);
    expect(probes).toEqual([{ cwd: '/work/web', configDir: null }, { cwd: '/work/web', configDir: null }]);
  });

  it('404s an unknown project', async () => {
    await expect(mgr.projectCommands('nope')).rejects.toMatchObject({ status: 404 });
  });
});

describe('GET /api/projects/:id/commands', () => {
  let app: FastifyInstance, repo: Repo, runner: FakeRunner, sessions: SessionManager, watcherPool: WatcherPool;
  const H = { host: '127.0.0.1:4870', authorization: 'Bearer secret' };
  beforeEach(async () => {
    repo = new Repo(openDb(':memory:')); const bus = new EventBus(repo); const broker = new Broker(repo, bus); runner = new FakeRunner();
    // The probe path runs the real one-off spawn against fake-claude.
    (runner as any).probeCommands = (o: { cwd: string; configDir: string | null }) => probeCommands(FAKE, o.cwd, o.configDir);
    sessions = new SessionManager({ repo, bus, runner });
    const permissions = new PermissionService({ repo, broker, onWaiting: () => {}, agentRefOf: () => 'main' });
    const cfg = { ...loadConfig({ FACTORY_CLAUDE_PROJECTS: tmpDir() }), uiDir: null };
    const world = new WorldModel({ bus, broker, repo });
    watcherPool = new WatcherPool({ world, repo });
    app = await buildServer({ cfg, token: 'secret', repo, bus, broker, sessions, permissions, world, watcherPool });
  });
  afterEach(async () => { await watcherPool.stopAll(); await app.close(); });

  it('needs the token and 404s an unknown project', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/projects/x/commands', headers: { host: H.host } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/projects/x/commands', headers: H })).statusCode).toBe(404);
  });

  it('returns the list a live session reported, and it is in the state snapshot', async () => {
    const projectId = repo.upsertProject(tmpDir('af-proj-')).id;
    const s = sessions.create({ projectId, prompt: { text: 'a' } });
    runner.last.emit({ t: 'session.commands', sessionId: s.id, commands: cmds });
    await tick();
    const res = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/commands`, headers: H });
    expect(res.json()).toEqual({ commands: cmds });
    const snap = (await app.inject({ method: 'GET', url: '/api/state', headers: H })).json();
    expect(snap.commands).toEqual({ [s.id]: cmds });
  });

  it('probes claude when nothing is cached', async () => {
    const projectId = repo.upsertProject(tmpDir('af-proj-')).id;
    const res = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/commands`, headers: H });
    expect(res.statusCode).toBe(200);
    expect(res.json().commands.map((c: SlashCommandDTO) => c.name)).toEqual(['compact', 'review', 'fake-skill']);
  });
});
