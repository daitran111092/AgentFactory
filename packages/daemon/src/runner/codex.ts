import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import readline from 'node:readline';
import { t, type InteractionAnswer, type RunnerEvent, type UserInput } from '@af/shared';
import { codexEnv, type Cmd } from '../accounts/codex.ts';
import type { PermissionRequest } from '../interactions/permission.ts';
import { AsyncQueue } from '../util/queue.ts';
import { CodexTranslator } from './codexTranslate.ts';
import { RunnerGoneError, type RunHandle, type Runner, type StartOptions } from './types.ts';

export interface CodexRunnerConfig {
  /** `codex` command; null ⇒ not installed. */
  codex: Cmd | null;
  /** Raises the approval card (PermissionService.ask); null = stopped before an answer. */
  ask(req: PermissionRequest, signal: AbortSignal): Promise<InteractionAnswer | null>;
  /** How long `initialize` + `thread/start|resume` may take. Default 30 000 (spec §7). */
  startTimeoutMs?: number;
}

export const CODEX_NOT_FOUND = t('codex.notFound');
export const CODEX_RESUME_FAILED = t('codex.resumeFailed');
export const CODEX_START_TIMEOUT = t('codex.startTimeout');
export const CODEX_IMAGE_NOTE = t('codex.imageNote');
const UNSUPPORTED = t('codex.unsupported');
/** Spec §5 default: run inside the project, ask when going outside it. */
const THREAD_POLICY = { approvalPolicy: 'on-request', sandbox: 'workspace-write' } as const;

type Decision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';
interface Pending { resolve(r: any): void; reject(e: Error): void }

function decisionOf(a: InteractionAnswer | null): Decision {
  if (!a) return 'cancel';
  if (a.kind !== 'permission') return 'decline';
  // allow_always ⇒ only this Codex session; never a rule in .claude/settings (spec §5).
  return a.decision === 'allow' ? 'accept' : a.decision === 'allow_always' ? 'acceptForSession' : 'decline';
}

/** Runs a session on `codex app-server` (JSON-RPC over stdio, spec codex-sessions §2/§5). */
export class CodexRunner implements Runner {
  readonly kind = 'cli' as const;
  constructor(private cfg: CodexRunnerConfig) {}

  start(opts: StartOptions): RunHandle {
    const queue = new AsyncQueue<RunnerEvent>();
    const unsupported = () => Promise.reject(new Error(UNSUPPORTED));
    if (!this.cfg.codex) {
      queue.push({ kind: 'exit', code: 1, signal: null, stderrTail: [CODEX_NOT_FOUND] });
      queue.close();
      return { events: queue, send: () => Promise.reject(new RunnerGoneError()), interrupt: async () => {}, stop: async () => {},
        agentRefOf: () => 'main', setPermissionMode: unsupported, setEffort: unsupported };
    }
    const codex = this.cfg.codex;
    const home = opts.configDir ?? null;
    try { if (home) mkdirSync(home, { recursive: true }); } catch { /* codex reports it */ } // codex refuses a missing CODEX_HOME
    const child = spawn(codex.command, [...codex.args, 'app-server'], { cwd: opts.cwd, env: codexEnv(home), stdio: ['pipe', 'pipe', 'pipe'] });
    const tr = new CodexTranslator(opts.sessionId);
    const stderr: string[] = [];
    const requests = new Map<number, Pending>();
    const approvals = new Set<{ ac: AbortController; done: Promise<void> }>();
    const inputs: string[] = [];
    let nextId = 1;
    let exited = false;
    let failure: string | null = null;    // our own reason for ending the process: becomes the exit's stderrTail
    let threadId: string | null = null;
    let busy = false;                     // a turn/start is in flight or its turn is running
    let turnId: string | null = null;
    let turnGen = 0;
    let interruptWanted = false;
    let killTimer: NodeJS.Timeout | undefined;

    const write = (obj: unknown) => new Promise<void>((resolve, reject) => {
      if (exited || !child.stdin.writable) return reject(new RunnerGoneError());
      child.stdin.write(JSON.stringify(obj) + '\n', (err) => (err ? reject(new RunnerGoneError()) : resolve()));
    });
    const request = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
      const id = nextId++;
      requests.set(id, { resolve, reject });
      write({ id, method, params }).catch((err: Error) => { requests.delete(id); reject(err); });
    });
    const fail = (msg: string) => {
      if (exited || failure) return;
      failure = msg;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
    };

    const sendInterrupt = () => {
      if (!threadId || !turnId) return;
      interruptWanted = false;
      request('turn/interrupt', { threadId, turnId }).catch((err: Error) => stderr.push(`interrupt failed: ${err.message}`));
    };
    const pump = () => {
      if (!threadId || busy || exited || !inputs.length) return;
      busy = true; turnId = null;
      const gen = ++turnGen;
      const text = inputs.shift()!;
      request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] }).then((res) => {
        if (gen !== turnGen || !busy || turnId) return;
        turnId = typeof res?.turn?.id === 'string' ? res.turn.id : null;
        if (interruptWanted) sendInterrupt();
      }, (err: Error) => {
        if (gen !== turnGen) return;
        stderr.push(`turn/start failed: ${err.message}`);
        busy = false; interruptWanted = false;
        if (!exited) for (const ev of tr.turnRejected(err.message)) queue.push(ev); // else the session would stay `running`
        pump();
      });
    };

    const approve = (id: unknown, method: string, p: any) => {
      const itemId = typeof p?.itemId === 'string' ? p.itemId : null;
      const req: PermissionRequest = method === 'item/commandExecution/requestApproval'
        ? { sessionId: opts.sessionId, toolName: 'Bash', input: { command: p?.command, cwd: p?.cwd, reason: p?.reason ?? null }, toolUseId: itemId }
        : { sessionId: opts.sessionId, toolName: 'Edit', toolUseId: itemId,
            input: { ...((itemId && tr.editInputOf(itemId)) || {}), ...(p?.reason ? { reason: p.reason } : {}) } };
      const ac = new AbortController();
      const entry = { ac, done: Promise.resolve() };
      entry.done = this.cfg.ask(req, ac.signal).catch(() => null)
        .then((a) => write({ id, result: { decision: ac.signal.aborted ? 'cancel' : decisionOf(a) } }))
        .catch(() => { /* process gone */ })
        .finally(() => approvals.delete(entry));
      approvals.add(entry);
    };

    const onMessage = (m: any) => {
      if (m.method === undefined) {                       // response to one of our requests
        const p = requests.get(m.id);
        if (!p) return;
        requests.delete(m.id);
        if (m.error) p.reject(new Error(typeof m.error.message === 'string' ? m.error.message : 'codex error'));
        else p.resolve(m.result);
        return;
      }
      if (m.id !== undefined) {                           // server → client request
        if (m.method === 'item/commandExecution/requestApproval' || m.method === 'item/fileChange/requestApproval') approve(m.id, m.method, m.params);
        else write({ id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } }).catch(() => {});
        return;
      }
      if (m.method === 'turn/started' && busy && typeof m.params?.turn?.id === 'string') {
        turnId = m.params.turn.id;
        if (interruptWanted) sendInterrupt();
      }
      for (const ev of tr.translate(m)) queue.push(ev);
      if (m.method === 'turn/completed') { busy = false; turnId = null; interruptWanted = false; pump(); }
    };

    readline.createInterface({ input: child.stdout }).on('line', (raw) => {
      let m: any;
      try { m = JSON.parse(raw); } catch { stderr.push(`stdout: ${raw}`); return; }
      if (!m || typeof m !== 'object') { stderr.push(`stdout: ${raw}`); return; }
      onMessage(m);
    });
    readline.createInterface({ input: child.stderr }).on('line', (l) => { stderr.push(l); if (stderr.length > 200) stderr.shift(); });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'EACCES') failure ??= CODEX_NOT_FOUND;
      stderr.push(`spawn error: ${err.message}`);
    });
    child.stdin.on('error', (err) => stderr.push(`stdin error: ${err.message}`));
    child.on('close', (code, signal) => {
      exited = true;
      clearTimeout(startTimer); clearTimeout(killTimer);
      for (const a of approvals) a.ac.abort();
      for (const [id, p] of requests) { requests.delete(id); p.reject(new RunnerGoneError()); }
      queue.push(failure
        ? { kind: 'exit', code: 1, signal: null, stderrTail: [failure] }
        : { kind: 'exit', code, signal, stderrTail: stderr.slice(-20) });
      queue.close();
    });

    const model = opts.model ? { model: opts.model } : {};
    const startTimer = setTimeout(() => fail(CODEX_START_TIMEOUT), this.cfg.startTimeoutMs ?? 30_000);
    void (async () => {
      try { await request('initialize', { clientInfo: { name: 'agent-factory', version: '0' } }); } catch { return; }
      write({ method: 'initialized' }).catch(() => {});
      let res: any;
      try {
        res = opts.resumeId
          ? await request('thread/resume', { threadId: opts.resumeId, cwd: opts.cwd, ...THREAD_POLICY, ...model })
          : await request('thread/start', { cwd: opts.cwd, ...THREAD_POLICY, ...model });
      } catch (err) {
        // Never fall back to a fresh thread: that would silently lose the conversation (spec §7).
        if (!exited) fail(opts.resumeId ? CODEX_RESUME_FAILED : t('codex.startFailed', { reason: (err as Error).message }));
        return;
      }
      clearTimeout(startTimer);
      const id = res?.thread?.id;
      if (typeof id !== 'string') return fail(t('codex.startFailed', { reason: 'no thread id' }));
      threadId = id;
      queue.push({ kind: 'event', body: { t: 'session.claudeId', sessionId: opts.sessionId, claudeSessionId: id } });
      pump();
    })();

    const handle: RunHandle = {
      events: queue,
      send: async (input: UserInput) => {
        if (exited || failure) throw new RunnerGoneError();
        inputs.push(input.images?.length ? [input.text, CODEX_IMAGE_NOTE].filter(Boolean).join('\n\n') : input.text);
        pump();
      },
      interrupt: async () => {
        if (!busy || exited) return;                      // no turn ⇒ nothing to interrupt
        interruptWanted = true;
        sendInterrupt();                                  // waits for the turn id when it is not known yet
      },
      stop: () => new Promise<void>((resolve) => {
        if (exited) return resolve();
        let kill: NodeJS.Timeout | undefined;
        const t = setTimeout(() => {
          child.kill('SIGTERM');
          kill = setTimeout(() => child.kill('SIGKILL'), 3000);
        }, 2000);
        child.once('close', () => { clearTimeout(t); clearTimeout(kill); resolve(); });
        // Pending approvals answer `cancel` before stdin closes (spec §5).
        const pending = [...approvals];
        for (const a of pending) a.ac.abort();
        void Promise.allSettled(pending.map((a) => a.done)).then(() => child.stdin.end());
      }),
      agentRefOf: () => 'main',
      setPermissionMode: unsupported,
      setEffort: unsupported,
    };
    if (opts.prompt) handle.send(opts.prompt).catch((err: Error) => stderr.push(`send failed: ${err.message}`));
    return handle;
  }
}
