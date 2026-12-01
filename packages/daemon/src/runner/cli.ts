import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';
import type { RunnerEvent, SlashCommandDTO, UserInput } from '@af/shared';
import { claudeEnv } from '../accounts/env.ts';
import { parseRateLimit, limitFromResult } from '../accounts/rateLimit.ts';
import { AsyncQueue } from '../util/queue.ts';
import { normalizeCommands, probeCommands } from './commands.ts';
import { FACTORY_MCP, buildMcpServers, listSessionMcp, loadProjectEnv } from './projectMcp.ts';
import { REPORT_PROMPT, SPAWN_PROMPT, SPLIT_PROMPT } from './report-prompt.ts';
import { StreamTranslator, type CliLine } from './translate.ts';
import { RunnerGoneError, type ControlRequest, type RunHandle, type Runner, type StartOptions } from './types.ts';

export interface CliRunnerConfig {
  claude: { command: string; args: string[] };
  daemonUrl: string;
  token: string;
  bridge: { command: string; args: string[] };
  imageMode: 'inline' | 'file';
  tmpDir: string;
  /** How long a control_request may wait for its control_response. Default CONTROL_TIMEOUT_MS (spec §3.2). */
  controlTimeoutMs?: number;
  /** `~/.claude.json` (user + local scope MCP servers); default the real home file. */
  claudeJson?: string;
  /** Remote MCP urls logged in via mcp-remote; read per start. */
  oauthUrls?: () => readonly string[];
}

export const CONTROL_TIMEOUT_MS = 5000;

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

interface PendingControl { resolve(r: Record<string, unknown>): void; reject(e: Error): void; timer: NodeJS.Timeout }

export class CliRunner implements Runner {
  readonly kind = 'cli' as const;
  constructor(private cfg: CliRunnerConfig) {}

  start(opts: StartOptions): RunHandle {
    const mcp = { mcpServers: { ...buildMcpServers(listSessionMcp(opts.cwd, this.cfg.claudeJson), new Set(this.cfg.oauthUrls?.() ?? [])), [FACTORY_MCP]: { type: 'stdio', command: this.cfg.bridge.command, args: this.cfg.bridge.args,
      env: { FACTORY_URL: this.cfg.daemonUrl, FACTORY_TOKEN: this.cfg.token, FACTORY_SESSION: opts.sessionId } } } };
    const args = [
      ...this.cfg.claude.args,
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--permission-prompt-tool', 'mcp__factory__permission', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
      '--append-system-prompt', `${REPORT_PROMPT}\n\n${SPAWN_PROMPT}\n\n${SPLIT_PROMPT}`,
      ...(opts.resumeId ? ['--resume', opts.resumeId] : []),
      ...(opts.permissionMode ? ['--permission-mode', opts.permissionMode] : []),
      ...(opts.effort ? ['--effort', opts.effort] : []),
      ...(opts.model ? ['--model', opts.model] : []),
    ];
    const child = spawn(this.cfg.claude.command, args, {
      cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'],
      // Project settings env beats the inherited shell env, but claudeEnv/MCP_TOOL_TIMEOUT keep the daemon's own vars.
      env: { ...claudeEnv(opts.configDir ?? null, { ...process.env, ...loadProjectEnv(opts.cwd) }), MCP_TOOL_TIMEOUT: '86400000' },
    });
    const queue = new AsyncQueue<RunnerEvent>();
    const tr = new StreamTranslator(opts.sessionId);
    const stderr: string[] = [];
    const controls = new Map<string, PendingControl>();
    const timeoutMs = this.cfg.controlTimeoutMs ?? CONTROL_TIMEOUT_MS;
    let interruptTimer: NodeJS.Timeout | null = null;
    let exited = false;

    const settleControl = (id: string, fn: (p: PendingControl) => void) => {
      const p = controls.get(id);
      if (!p) return; // unknown id (e.g. the interrupt's reply) or already settled by a timeout
      controls.delete(id);
      clearTimeout(p.timer);
      fn(p);
    };

    readline.createInterface({ input: child.stdout }).on('line', (raw) => {
      let line: CliLine;
      try { line = JSON.parse(raw); } catch { stderr.push(`stdout: ${raw}`); return; }
      // Valid JSON that isn't an object (`null`, a bare number/string/bool) parses without throwing,
      // but `line.type` etc. below would throw on `null` and is meaningless on any of the others —
      // treat it as noise rather than let a stray line take the whole daemon down (fix round 1 #4).
      if (!line || typeof line !== 'object') { stderr.push(`stdout: ${raw}`); return; }
      if (line.type === 'control_response') {
        const r = line.response ?? {};
        if (typeof r.request_id === 'string') {
          settleControl(r.request_id, (p) => (r.subtype === 'success'
            ? p.resolve(r.response ?? {})
            : p.reject(new Error(typeof r.error === 'string' && r.error ? r.error : 'claude rejected the request'))));
        }
        return;
      }
      if (line.type === 'rate_limit_event') {
        const info = parseRateLimit(line.rate_limit_info);
        if (info) queue.push({ kind: 'rateLimit', info });
        return;
      }
      const limited = limitFromResult(line);
      if (limited) queue.push({ kind: 'rateLimit', info: limited });
      if (line.type === 'system' && line.subtype === 'status' && typeof line.permissionMode === 'string') {
        queue.push({ kind: 'permissionMode', mode: line.permissionMode });
      }
      if (line.type === 'result' && interruptTimer) { clearTimeout(interruptTimer); interruptTimer = null; }
      for (const body of tr.translate(line)) queue.push({ kind: 'event', body });
    });
    readline.createInterface({ input: child.stderr }).on('line', (l) => { stderr.push(l); if (stderr.length > 200) stderr.shift(); });
    child.on('error', (err) => stderr.push(`spawn error: ${err.message}`));
    // A write racing the process exit surfaces as an EPIPE 'error' on stdin; without a listener it would crash the daemon.
    child.stdin.on('error', (err) => stderr.push(`stdin error: ${err.message}`));
    child.on('close', (code, signal) => {
      exited = true;
      if (interruptTimer) clearTimeout(interruptTimer);
      for (const id of [...controls.keys()]) settleControl(id, (p) => p.reject(new RunnerGoneError()));
      queue.push({ kind: 'exit', code, signal, stderrTail: stderr.slice(-20) });
      queue.close();
    });

    const write = (obj: unknown) => new Promise<void>((resolve, reject) => {
      if (exited || !child.stdin.writable) return reject(new RunnerGoneError());
      // Any write error (almost always EPIPE) means the process is gone even if its own 'close' event
      // hasn't fired yet — never surface the raw stream error to callers (fix round 1 #2): a caller
      // like SessionManager.updateSettings must see RunnerGoneError to store the change for the next
      // start instead of a spurious 502.
      child.stdin.write(JSON.stringify(obj) + '\n', (err) => (err ? reject(new RunnerGoneError()) : resolve()));
    });

    /** One control_request ⇒ one promise, settled by the control_response with the same request_id. */
    const control = (request: ControlRequest) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => settleControl(id, (p) =>
        p.reject(new Error(`claude did not answer ${request.subtype} within ${timeoutMs} ms`))), timeoutMs);
      controls.set(id, { resolve, reject, timer });
      write({ type: 'control_request', request_id: id, request }).catch((err: Error) => settleControl(id, (p) => p.reject(err)));
    });

    const handle: RunHandle = {
      events: queue,
      send: (input) => write(this.userMessage(input)),
      interrupt: async () => {
        await write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }).catch(() => {});
        if (!interruptTimer && !exited) interruptTimer = setTimeout(() => { child.kill('SIGINT'); interruptTimer = null; }, 3000);
      },
      stop: () => new Promise<void>((resolve) => {
        if (exited) return resolve();
        let kill: NodeJS.Timeout | undefined;
        child.once('close', () => { clearTimeout(t); clearTimeout(kill); resolve(); });
        const t = setTimeout(() => {
          child.kill('SIGTERM');
          kill = setTimeout(() => child.kill('SIGKILL'), 3000);
        }, 2000);
        child.stdin.end();
      }),
      agentRefOf: (id) => (id ? tr.agentRefOf(id) : 'main'),
      setPermissionMode: async (mode) => { await control({ subtype: 'set_permission_mode', mode }); },
      setEffort: async (level) => { await control({ subtype: 'apply_flag_settings', settings: { effortLevel: level } }); },
    };
    // Slash commands for the composer's hints: never blocks start; an error/timeout just means no list.
    control({ subtype: 'initialize' }).then((r) => {
      if (exited) return;
      queue.push({ kind: 'event', body: { t: 'session.commands', sessionId: opts.sessionId, commands: normalizeCommands(r) } });
    }, () => {});
    if (opts.prompt) handle.send(opts.prompt).catch((err) => stderr.push(`send failed: ${err.message}`));
    return handle;
  }

  probeCommands(opts: { cwd: string; configDir: string | null }): Promise<SlashCommandDTO[]> {
    return probeCommands(this.cfg.claude, opts.cwd, opts.configDir);
  }

  private userMessage(input: UserInput) {
    const content: Record<string, unknown>[] = [];
    let text = input.text;
    for (const img of input.images ?? []) {
      if (this.cfg.imageMode === 'inline') {
        content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.dataBase64 } });
      } else {
        mkdirSync(this.cfg.tmpDir, { recursive: true });
        const file = join(this.cfg.tmpDir, `${randomUUID()}.${EXT[img.mediaType] ?? 'png'}`);
        writeFileSync(file, Buffer.from(img.dataBase64, 'base64'));
        text += `\n\n[Attached image: ${file}]`;
      }
    }
    content.push({ type: 'text', text });
    return { type: 'user', message: { role: 'user', content } };
  }
}
