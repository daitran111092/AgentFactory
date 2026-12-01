import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import type { SlashCommandDTO } from '@af/shared';
import { claudeEnv } from '../accounts/env.ts';
import { loadProjectEnv } from './projectMcp.ts';

/** How long a one-off commands probe may take before it is killed (empty list). */
export const COMMANDS_PROBE_TIMEOUT_MS = 15_000;

/** The `commands` of an `initialize` control response, defensively: entries without a string name are dropped,
 *  a leading slash is stripped, other fields are kept only when they have the right type. */
export function normalizeCommands(response: unknown): SlashCommandDTO[] {
  const list = (response as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(list)) return [];
  const out: SlashCommandDTO[] = [];
  const seen = new Set<string>();
  for (const c of list) {
    if (!c || typeof c !== 'object') continue;
    const e = c as Record<string, unknown>;
    if (typeof e.name !== 'string') continue;
    const name = e.name.replace(/^\//, '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const cmd: SlashCommandDTO = { name, description: typeof e.description === 'string' ? e.description : '' };
    if (typeof e.argumentHint === 'string' && e.argumentHint) cmd.argumentHint = e.argumentHint;
    if (e.builtin === true) cmd.builtin = true;
    out.push(cmd);
  }
  return out;
}

/** One-off `claude -p` in stream-json mode that only answers `initialize` (no prompt, no model call, no transcript),
 *  then is killed. Any failure or the timeout ⇒ []. */
export function probeCommands(claude: { command: string; args: string[] }, cwd: string, configDir: string | null,
  timeoutMs = COMMANDS_PROBE_TIMEOUT_MS): Promise<SlashCommandDTO[]> {
  return new Promise((resolve) => {
    let done = false;
    let child: ReturnType<typeof spawn> | null = null;
    let timer: NodeJS.Timeout | undefined;
    const finish = (cmds: SlashCommandDTO[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child?.kill('SIGKILL'); } catch { /* already gone */ }
      resolve(cmds);
    };
    try {
      const id = randomUUID();
      const c = spawn(claude.command, [...claude.args, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
        '--verbose', '--no-session-persistence'], {
        cwd, stdio: ['pipe', 'pipe', 'ignore'], env: claudeEnv(configDir, { ...process.env, ...loadProjectEnv(cwd) }),
      });
      child = c;
      timer = setTimeout(() => finish([]), timeoutMs);
      c.on('error', () => finish([]));
      c.on('close', () => finish([]));
      c.stdin!.on('error', () => finish([]));
      readline.createInterface({ input: c.stdout! }).on('line', (raw) => {
        let l: any;
        try { l = JSON.parse(raw); } catch { return; }
        if (l?.type !== 'control_response' || l.response?.request_id !== id) return;
        finish(l.response.subtype === 'success' ? normalizeCommands(l.response.response) : []);
      });
      c.stdin!.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'initialize' } }) + '\n');
    } catch {
      finish([]);
    }
  });
}
