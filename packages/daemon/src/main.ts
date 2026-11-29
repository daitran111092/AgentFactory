import { mkdirSync } from 'node:fs';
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
import { SessionManager } from './sessions/manager.ts';
import { buildServer } from './http/server.ts';
import { BranchTracker } from './watch/branch.ts';
import { AgentTracker } from './agents/tracker.ts';
import { AccountService } from './accounts/service.ts';
import { ClaudeAuthCli } from './accounts/auth.ts';
import { probeUsage, UsagePoller } from './accounts/probe.ts';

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

const accounts = new AccountService({ repo: new AccountsRepo(db), bus, auth: new ClaudeAuthCli(cfg.claude, cfg.loginMode),
  accountsRoot: join(cfg.dataDir, 'accounts'), claudeHome: cfg.claudeHome });
await accounts.boot();

const runner = new CliRunner({
  claude: cfg.claude, daemonUrl: `http://127.0.0.1:${cfg.port}`, token,
  bridge: resolveBridge(), imageMode: cfg.imageMode, tmpDir: join(cfg.dataDir, 'tmp'),
});
const sessions = new SessionManager({ repo, bus, runner, accounts, onExit: (id) => broker.cancelForSession(id) });
sessions.boot();
// After boot(): the rebuild sees the sessions it just suspended. Before listen(): no event is missed.
const poller = new UsagePoller({ accounts, probe: (dir) => probeUsage(cfg.claude, dir, join(cfg.dataDir, 'probe')) });
poller.start();
const agents = new AgentTracker({ repo, bus });
agents.start();
const permissions = new PermissionService({
  repo, broker, onWaiting: (id, w) => sessions.setWaiting(id, w), agentRefOf: (id, t) => sessions.agentRefOf(id, t),
});

const branches = new BranchTracker({ repo, bus });
branches.start();
const app = await buildServer({ cfg, token, repo, bus, broker, sessions, permissions, agents, accounts, poller });
await app.listen({ host: '127.0.0.1', port: cfg.port });
console.log(`Agent Factory ready: http://127.0.0.1:${cfg.port}/?token=${token}`);
for (const o of cfg.devOrigins) console.log(`Dev UI: ${o}/?token=${token}`);
if (stale || pruned) console.log(`(marked ${stale} pending questions stale, pruned ${pruned} old events)`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) { process.exit(1); return; }
  closing = true;
  console.log(`Stopping (${signal})…`);
  try {
    poller.stop(); accounts.cancelLogins(); branches.stop();
    await sessions.shutdown();
    agents.stop();
    await app.close();
  } finally {
    releaseLock();
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// Desktop app: Windows has no catchable signals, so the parent asks over IPC; a vanished parent stops the daemon too.
if (process.send) {
  process.on('message', (m) => { if (m === 'shutdown') void shutdown('parent'); });
  process.on('disconnect', () => void shutdown('parent gone'));
}
