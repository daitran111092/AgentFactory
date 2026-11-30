import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { t, type InteractionAnswer, type PermissionMode, type RunnerEvent, type UserInput } from '@af/shared';
import type { Cmd } from '../accounts/codex.ts';
import type { PermissionRequest } from '../interactions/permission.ts';
import { AsyncQueue } from '../util/queue.ts';
import { OpencodeTranslator, usageOf } from './opencodeTranslate.ts';
import { RunnerGoneError, type RunHandle, type Runner, type StartOptions } from './types.ts';

export interface OpencodeRunnerConfig {
  /** `opencode` command; null ⇒ not installed. */
  opencode: Cmd | null;
  /** Raises the approval card (PermissionService.ask); null = stopped before an answer. */
  ask(req: PermissionRequest, signal: AbortSignal): Promise<InteractionAnswer | null>;
  /** How long `initialize` + `session/new|resume` may take. Default 30 000. */
  startTimeoutMs?: number;
}

export const OPENCODE_NOT_FOUND = t('opencode.notFound');
export const OPENCODE_RESUME_FAILED = t('opencode.resumeFailed');
export const OPENCODE_START_TIMEOUT = t('opencode.startTimeout');

type Pending = { resolve(r: any): void; reject(e: Error): void };
type Decision = 'allow' | 'allow_always' | 'deny';

/** OpenCode's ACP agent has two modes; the app's four permission modes map onto them. */
const acpMode = (mode: PermissionMode | undefined): 'plan' | 'build' => (mode === 'plan' ? 'plan' : 'build');
const isEditKind = (kind: unknown): boolean => kind === 'edit' || kind === 'delete' || kind === 'move';

/** Runs a session on `opencode acp` (Agent Client Protocol over stdio). */
export class OpencodeRunner implements Runner {
  readonly kind = 'cli' as const;
  constructor(private cfg: OpencodeRunnerConfig) {}

  start(opts: StartOptions): RunHandle {
    const queue = new AsyncQueue<RunnerEvent>();
    if (!this.cfg.opencode) {
      queue.push({ kind: 'exit', code: 1, signal: null, stderrTail: [OPENCODE_NOT_FOUND] });
      queue.close();
      return { events: queue, send: () => Promise.reject(new RunnerGoneError()), interrupt: async () => {}, stop: async () => {},
        agentRefOf: () => 'main', setPermissionMode: async () => { throw new RunnerGoneError(); }, setEffort: async () => { throw new RunnerGoneError(); } };
    }
    const opencode = this.cfg.opencode;
    // OpenCode keeps credentials globally; OPENCODE_CONFIG_DIR only isolates config (a future per-account option).
    const env = opts.configDir ? { ...process.env, OPENCODE_CONFIG_DIR: opts.configDir } : process.env;
    const child = spawn(opencode.command, [...opencode.args, 'acp'], { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const tr = new OpencodeTranslator(opts.sessionId);
    const stderr: string[] = [];
    const requests = new Map<number, Pending>();
    const approvals = new Set<{ ac: AbortController; done: Promise<void> }>();
    const inputs: any[][] = [];
    let nextId = 1;
    let exited = false;
    let failure: string | null = null;
    let sessionId: string | null = null;
    let busy = false;
    let currentMode: PermissionMode = opts.permissionMode ?? 'default';
    let killTimer: NodeJS.Timeout | undefined;

    /** Resolves once initialize + session/new|resume + the first settings are done (setters wait for it). */
    let readyResolve!: () => void;
    let readyReject!: (e: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    void ready.catch(() => {}); // a failed startup is reported by the exit event

    const write = (obj: unknown) => new Promise<void>((resolve, reject) => {
      if (exited || !child.stdin.writable) return reject(new RunnerGoneError());
      child.stdin.write(JSON.stringify(obj) + '\n', (err) => (err ? reject(new RunnerGoneError()) : resolve()));
    });
    const request = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
      const id = nextId++;
      requests.set(id, { resolve, reject });
      write({ jsonrpc: '2.0', id, method, params }).catch((err: Error) => { requests.delete(id); reject(err); });
    });
    const notify = (method: string, params: unknown) => write({ jsonrpc: '2.0', method, params }).catch(() => {});
    const fail = (msg: string) => {
      if (exited || failure) return;
      failure = msg;
      readyReject(new Error(msg));
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
    };

    const finishPrompt = (content: any[], started: number) => {
      request('session/prompt', { sessionId, prompt: content }).then((res) => {
        const isError = res?.stopReason === 'refusal';
        for (const ev of tr.finishTurn({ usage: usageOf(res), durationMs: Date.now() - started, isError, costUsd: null })) queue.push(ev);
      }, (err: Error) => {
        for (const ev of tr.warning(err.message, Date.now() - started)) queue.push(ev);
      }).finally(() => {
        busy = false;
        pump();
      });
    };
    const pump = () => {
      if (!sessionId || busy || exited || failure || !inputs.length) return;
      busy = true;
      const started = Date.now();
      finishPrompt(inputs.shift()!, started);
    };

    const decide = (answer: InteractionAnswer | null): Decision => {
      if (!answer || answer.kind !== 'permission') return 'deny';
      return answer.decision;
    };
    const permission = (id: unknown, p: any) => {
      const tool = p?.toolCall ?? {};
      const req: PermissionRequest = {
        sessionId: opts.sessionId,
        toolName: String(tool.name ?? tool.title ?? tool.kind ?? 'tool'),
        input: tool.rawInput && typeof tool.rawInput === 'object' ? tool.rawInput : {},
        toolUseId: typeof tool.toolCallId === 'string' ? tool.toolCallId : null,
      };
      const options: any[] = Array.isArray(p?.options) ? p.options : [];
      const answerWith = (decision: Decision) => {
        const order = decision === 'allow_always' ? ['allow_always', 'allow_once'] : decision === 'allow' ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
        const pick = order.map((k) => options.find((o) => o?.kind === k)).find(Boolean);
        return write({ jsonrpc: '2.0', id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } });
      };
      // Modes with an automatic answer never raise a card (the ACP agent still asks; we answer locally).
      if (currentMode === 'auto' || (currentMode === 'acceptEdits' && isEditKind(tool.kind))) {
        answerWith('allow').catch(() => {});
        return;
      }
      const ac = new AbortController();
      const entry = { ac, done: Promise.resolve() };
      entry.done = this.cfg.ask(req, ac.signal).catch(() => null)
        .then((a) => answerWith(ac.signal.aborted ? 'deny' : decide(a)))
        .catch(() => { /* process gone */ })
        .finally(() => approvals.delete(entry));
      approvals.add(entry);
    };

    const onMessage = (m: any) => {
      if (typeof m?.method !== 'string') {                    // response to one of our requests
        const p = requests.get(m?.id);
        if (!p) return;
        requests.delete(m.id);
        if (m.error) p.reject(new Error(typeof m.error.message === 'string' ? m.error.message : 'opencode error'));
        else p.resolve(m.result);
        return;
      }
      if (m.id !== undefined) {                              // server → client request
        if (m.method === 'session/request_permission') permission(m.id, m.params);
        else write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } }).catch(() => {});
        return;
      }
      if (m.method === 'session/update' && m.params?.sessionId === sessionId) {
        for (const ev of tr.translate(m.params.update)) queue.push(ev);
      }
    };

    readline.createInterface({ input: child.stdout }).on('line', (raw) => {
      let m: any;
      try { m = JSON.parse(raw); } catch { stderr.push(`stdout: ${raw}`); return; }
      if (!m || typeof m !== 'object') { stderr.push(`stdout: ${raw}`); return; }
      onMessage(m);
    });
    readline.createInterface({ input: child.stderr }).on('line', (l) => { stderr.push(l); if (stderr.length > 200) stderr.shift(); });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'EACCES') fail(OPENCODE_NOT_FOUND);
      stderr.push(`spawn error: ${err.message}`);
    });
    child.stdin.on('error', (err) => stderr.push(`stdin error: ${err.message}`));
    child.on('close', (code, signal) => {
      exited = true;
      clearTimeout(startTimer); clearTimeout(killTimer);
      for (const a of approvals) a.ac.abort();
      for (const [id, p] of requests) { requests.delete(id); p.reject(new RunnerGoneError()); }
      readyReject(new Error('OpenCode process exited'));
      queue.push(failure
        ? { kind: 'exit', code: 1, signal: null, stderrTail: [failure] }
        : { kind: 'exit', code, signal, stderrTail: stderr.slice(-20) });
      queue.close();
    });

    const startTimer = setTimeout(() => fail(OPENCODE_START_TIMEOUT), this.cfg.startTimeoutMs ?? 30_000);
    void (async () => {
      try { await request('initialize', { protocolVersion: 1, clientCapabilities: {} }); } catch { return; }
      let res: any;
      try {
        res = opts.resumeId
          ? await request('session/resume', { sessionId: opts.resumeId, cwd: opts.cwd, mcpServers: [] })
          : await request('session/new', { cwd: opts.cwd, mcpServers: [] });
      } catch (err) {
        // Never fall back to a fresh session: that would silently lose the conversation.
        if (!exited) fail(opts.resumeId ? OPENCODE_RESUME_FAILED : t('opencode.startFailed', { reason: (err as Error).message }));
        return;
      }
      clearTimeout(startTimer);
      const id = opts.resumeId ?? res?.sessionId;
      if (typeof id !== 'string' || !id) return fail(t('opencode.startFailed', { reason: 'no session id' }));
      sessionId = id;
      queue.push({ kind: 'event', body: { t: 'session.claudeId', sessionId: opts.sessionId, claudeSessionId: id } });
      // Non-fatal: an unsupported effort/mode must not kill an otherwise working session.
      await request('session/set_mode', { sessionId, modeId: acpMode(currentMode) }).catch((err: Error) => stderr.push(`set_mode: ${err.message}`));
      if (opts.model) await request('session/set_config_option', { sessionId, configId: 'model', value: opts.model }).catch((err: Error) => stderr.push(`set_config_option model: ${err.message}`));
      if (opts.effort) await request('session/set_config_option', { sessionId, configId: 'effort', value: opts.effort }).catch((err: Error) => stderr.push(`set_config_option: ${err.message}`));
      readyResolve();
      pump();
    })();

    const handle: RunHandle = {
      events: queue,
      send: async (input: UserInput) => {
        if (exited || failure) throw new RunnerGoneError();
        const content: any[] = [];
        if (input.text.trim()) content.push({ type: 'text', text: input.text });
        for (const img of input.images ?? []) content.push({ type: 'image', data: img.dataBase64, mimeType: img.mediaType });
        if (!content.length) return;
        inputs.push(content);
        pump();
      },
      interrupt: async () => {
        if (!busy || exited || !sessionId) return;
        await notify('session/cancel', { sessionId });
      },
      stop: () => new Promise<void>((resolve) => {
        if (exited) return resolve();
        let kill: NodeJS.Timeout | undefined;
        const t = setTimeout(() => {
          child.kill('SIGTERM');
          kill = setTimeout(() => child.kill('SIGKILL'), 3000);
        }, 2000);
        child.once('close', () => { clearTimeout(t); clearTimeout(kill); resolve(); });
        if (sessionId) void notify('session/cancel', { sessionId });
        const pending = [...approvals];
        for (const a of pending) a.ac.abort();
        void Promise.allSettled(pending.map((a) => a.done)).then(() => child.stdin.end());
      }),
      agentRefOf: () => 'main',
      setPermissionMode: async (mode) => {
        currentMode = mode;
        await ready;
        await request('session/set_mode', { sessionId, modeId: acpMode(mode) });
      },
      setEffort: async (level) => {
        await ready;
        await request('session/set_config_option', { sessionId, configId: 'effort', value: level });
      },
    };
    if (opts.prompt) handle.send(opts.prompt).catch((err: Error) => stderr.push(`send failed: ${err.message}`));
    return handle;
  }
}
