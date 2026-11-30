import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, resolveBridge } from './config.ts';
import { acquireLock } from './lock.ts';
import { createToken } from './security.ts';
import { openDb } from './store/db.ts';
import { Repo } from './store/repo.ts';
import { AccountsRepo } from './store/accounts.ts';
import { EventBus } from './events/bus.ts';
import { Broker } from './interactions/broker.ts';
import { PermissionService } from './interactions/permission.ts';
import { CliRunner } from './runner/cli.ts';
import { CodexRunner, type CodexRunnerConfig } from './runner/codex.ts';
import { OpencodeRunner } from './runner/opencode.ts';
import { ModelCatalog } from './models/list.ts';
import { VendorRunner } from './runner/vendor.ts';
import { SessionManager } from './sessions/manager.ts';
import { IdleSweeper } from './sessions/idle.ts';
import { ArchiveSweeper } from './sessions/archive.ts';
import { ChildNotifier } from './sessions/child-notifier.ts';
import { McpLoginService } from './mcp/login.ts';
import { McpOAuthUrls } from './mcp/oauthUrls.ts';
import { buildServer } from './http/server.ts';
import { SessionEnvTracker } from './watch/sessionEnv.ts';
import { CompanionStore } from './companion/store.ts';
import { WorldModel } from './world/model.ts';
import { WatcherPool } from './watch/watcher.ts';
import { BranchTracker } from './watch/branch.ts';
import { MemberTracker } from './watch/members.ts';
import { AgentTracker } from './agents/tracker.ts';
import { LineTracker } from './workflow/line-tracker.ts';
import { CiRepo } from './store/ci.ts';
import { CiTracker } from './ci/tracker.ts';
import { execGh } from './ci/gh.ts';
import { AccountService } from './accounts/service.ts';
import { ClaudeAuthCli } from './accounts/auth.ts';
import { probeUsage, UsagePoller } from './accounts/probe.ts';
import { CodexAuthCli, probeCodexUsage } from './accounts/codex.ts';
import { OpencodeAuthCli } from './accounts/opencode.ts';

const cfg = loadConfig();
mkdirSync(cfg.dataDir, { recursive: true });
const lock = await acquireLock(cfg.dataDir, cfg.port);
if (!lock.ok) {
  console.log(`Agent Factory is already running (pid ${lock.pid}): http://127.0.0.1:${lock.port}`);
  process.exit(0);
}
// Captured here (not via `lock.release()` inline below) because TypeScript's
// control-flow narrowing of `lock` to the `{ ok: true }` arm does not survive
// into the `shutdown` closure defined further down.
const releaseLock = lock.release;
process.on('uncaughtException', (err) => {
  // Last-resort safety: log, free the lock so a restart is possible, and exit non-zero.
  console.error('[fatal] uncaught exception', err);
  releaseLock();
  process.exit(1);
});

const token = createToken(cfg.dataDir);
const db = openDb(join(cfg.dataDir, 'factory.db'));
const repo = new Repo(db);
const bus = new EventBus(repo);
const broker = new Broker(repo, bus);
const stale = broker.markAllStale();
const pruned = repo.pruneEvents(new Date(Date.now() - 30 * 86_400_000).toISOString());

const accountsRepo = new AccountsRepo(db);
const oauthUrls = new McpOAuthUrls(accountsRepo);
const accounts = new AccountService({ repo: accountsRepo, bus, auth: new ClaudeAuthCli(cfg.claude, cfg.loginMode),
  codexAuth: cfg.codex ? new CodexAuthCli(cfg.codex) : undefined,
  opencodeAuth: cfg.opencode ? new OpencodeAuthCli(cfg.opencode) : undefined,
  accountsRoot: join(cfg.dataDir, 'accounts'), claudeHome: cfg.claudeHome, codexHome: join(homedir(), '.codex'),
  // `sessions` is declared below; a login only completes long after boot, once it exists.
  onLoggedIn: (id) => void sessions.refreshAccount(id) });
await accounts.boot();

const claudeRunner = new CliRunner({
  claude: cfg.claude, daemonUrl: `http://127.0.0.1:${cfg.port}`, token,
  bridge: resolveBridge(), imageMode: cfg.imageMode, tmpDir: join(cfg.dataDir, 'tmp'),
  oauthUrls: () => oauthUrls.list(),
});
// `permissions` is declared below; a Codex approval request only arrives once a session runs.
const codexAsk: CodexRunnerConfig['ask'] = (r, s) => permissions.ask(r, s);
const codexRunner = new CodexRunner({ codex: cfg.codex, ask: codexAsk });
const opencodeRunner = new OpencodeRunner({ opencode: cfg.opencode, ask: codexAsk });
const runner = new VendorRunner({ claude: claudeRunner, codex: codexRunner, opencode: opencodeRunner });
const agents = new AgentTracker({ repo, bus });
const sessionEnv = new SessionEnvTracker({ publish: (b) => {
  const ev = bus.publish(b);
  if (b.t === 'session.env') repo.pruneEnvEvents(b.sessionId, ev.seq);
} });
const sessions = new SessionManager({ repo, bus, runner, accounts, agents, env: sessionEnv, onExit: (id) => broker.cancelForSession(id),
  // `children` is declared below; Mark Done only happens once the server is up.
  onMarkedDone: (id) => void children.notifyDone(id) });
sessions.boot();
// After boot(): the rebuild sees the sessions it just suspended. Before listen(): no event is missed.
const poller = new UsagePoller({ accounts, probe: (dir, vendor) => (vendor === 'opencode'
  ? Promise.resolve(null) // OpenCode exposes no account-wide quota windows
  : vendor === 'codex' && cfg.codex
    ? probeCodexUsage(cfg.codex, dir) : probeUsage(cfg.claude, dir, join(cfg.dataDir, 'probe'))) });
poller.start();
agents.start();
const idle = new IdleSweeper({ sessions, repo });
idle.start();
const archive = new ArchiveSweeper({ repo, bus, isBusy: (id) => sessions.isBusy(id) });
archive.start();
// Spawned children wake their parent (spec session-spawn): follows the bus from here, before listen().
const children = new ChildNotifier({ repo, bus, sessions });
const stopChildren = children.start();
const fast = cfg.ciPollMs ? { tickMs: cfg.ciPollMs, poll: { openMs: cfg.ciPollMs, pendingMs: cfg.ciPollMs } } : {};
const ci = new CiTracker({ repo, ci: new CiRepo(db), gh: execGh(cfg.gh), onChange: (sid) => lines.recompute(sid), ...fast });
const lines = new LineTracker({ repo, bus, decorate: (l) => ci.decorate(l) });
lines.start();
ci.start();
const permissions = new PermissionService({
  repo, broker, onWaiting: (id, w) => sessions.setWaiting(id, w), agentRefOf: (id, t) => sessions.agentRefOf(id, t),
});

const world = new WorldModel({ bus, broker, repo });
const watcherPool = new WatcherPool({ world, repo });
// Starts a chokidar watcher per visible project (capped at MAX_VISIBLE_PROJECTS)
// and does an initial refreshProject for each as part of ProjectWatcher.start().
await watcherPool.syncFromRepo();
const branches = new BranchTracker({ repo, bus });
branches.start();
const members = new MemberTracker({ repo, bus });
members.start();

const mcpLogins = new McpLoginService({ bus, onOk: (url) => { oauthUrls.add(url); sessions.refreshMcp(url).catch((err) => console.error('[mcp] refresh after login failed', err)); } });
const companion = new CompanionStore(repo);
const models = new ModelCatalog({ codex: cfg.codex, opencode: cfg.opencode });
const app = await buildServer({ cfg, token, repo, bus, broker, sessions, permissions, world, watcherPool, agents, lines, accounts, poller, mcpLogins, companion, models });
let bridgeClient: { stop(): void } | null = null;
// Remote relay bridge (optional): on only when ~/.agent-factory/relay.json exists. Fail-safe:
// any error here is logged and swallowed; the daemon is unaffected.
try {
  const { readRelayConfig } = await import('./bridge/config.ts');
  const relayCfg = readRelayConfig(cfg.dataDir);
  if (relayCfg) {
    const { BridgeClient } = await import('./bridge/client.ts');
    const { makeDispatcher } = await import('./bridge/dispatch.ts');
    const { buildBridgeSync } = await import('./bridge/sync.ts');
    const WS = (await import('ws')).WebSocket;
    const client: InstanceType<typeof BridgeClient> = new BridgeClient({
      cfg: relayCfg, bus, onCmd: (c) => { void dispatch(c); },
      sync: () => buildBridgeSync(repo, broker, companion), companion,
      connect: (url, headers) => {
        const ws = new WS(url, { headers });
        ws.on('error', (err) => console.error('[bridge] socket error', err.message));
        return {
          send: (d: string) => { if (ws.readyState === WS.OPEN) ws.send(d); }, close: () => ws.close(),
          onMessage: (fn) => ws.on('message', (d) => fn(String(d))),
          onOpen: (fn) => ws.on('open', fn), onClose: (fn) => ws.on('close', fn),
        };
      },
    });
    const dispatch = makeDispatcher({ sessions, broker, repo, companion, reply: (m) => client.sendToRelay(m) });
    bridgeClient = client;
    client.start();
    console.log(`[bridge] relay enabled → ${relayCfg.relayUrl}`);
  }
} catch (err) { console.error('[bridge] failed to start (daemon unaffected)', err); }
await app.listen({ host: '127.0.0.1', port: cfg.port });
console.log(`Agent Factory ready: http://127.0.0.1:${cfg.port}/?token=${token}`);
// After listen(): a woken parent's claude reaches the daemon's MCP endpoints.
children.notifyInterruptedAtStartup();
for (const o of cfg.devOrigins) console.log(`Dev UI: ${o}/?token=${token}`);
if (stale || pruned) console.log(`(marked ${stale} pending questions stale, pruned ${pruned} old events)`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) { process.exit(1); return; }
  closing = true;
  console.log(`Stopping (${signal})…`);
  try {
    try { bridgeClient?.stop(); } catch { /* best effort */ }
    poller.stop(); accounts.cancelLogins(); mcpLogins.shutdown(); sessionEnv.stopAll(); branches.stop(); members.stop();
    idle.stop();
    archive.stop();
    stopChildren();
    await watcherPool.stopAll();
    await sessions.shutdown();
    agents.stop();
    ci.stop();
    lines.stop();
    await app.close();
  } finally {
    releaseLock();
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
