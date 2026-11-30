import { execFile, spawn } from 'node:child_process';
import readline from 'node:readline';
import { CLAUDE_MODELS, isModelId, type ModelOption, type Vendor } from '@af/shared';
import { codexEnv, type Cmd } from '../accounts/codex.ts';

/** `opencode models`: one `provider/model` per line. */
export function parseOpencodeModels(stdout: string): ModelOption[] {
  return stdout.split('\n').map((l) => l.trim()).filter(isModelId).map((id) => ({ id, label: id }));
}

/** Result of codex app-server `model/list`: `{ data: [{ model | id, displayName?, hidden? }] }`. */
export function parseCodexModels(res: unknown): ModelOption[] {
  const data = (res as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: ModelOption[] = [];
  for (const m of data as Record<string, unknown>[]) {
    if (!m || typeof m !== 'object' || m.hidden === true) continue;
    const id = typeof m.model === 'string' ? m.model : typeof m.id === 'string' ? m.id : null;
    if (!id || !isModelId(id)) continue;
    out.push({ id, label: typeof m.displayName === 'string' && m.displayName ? m.displayName : id });
  }
  return out;
}

function opencodeModels(cmd: Cmd, timeoutMs: number): Promise<ModelOption[]> {
  return new Promise((resolve) => {
    execFile(cmd.command, [...cmd.args, 'models'], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => resolve(err ? [] : parseOpencodeModels(String(stdout))));
  });
}

/** Spawns `codex app-server`, handshakes, asks `model/list`, exits. Any failure ⇒ []. */
function codexModels(cmd: Cmd, timeoutMs: number): Promise<ModelOption[]> {
  return new Promise((resolve) => {
    let done = false;
    try {
      const child = spawn(cmd.command, [...cmd.args, 'app-server'], { env: codexEnv(null), stdio: ['pipe', 'pipe', 'ignore'] });
      const finish = (v: ModelOption[]) => { if (done) return; done = true; clearTimeout(timer); child.kill('SIGTERM'); resolve(v); };
      const timer = setTimeout(() => finish([]), timeoutMs);
      const send = (o: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(o) + '\n'); };
      child.on('error', () => finish([]));
      child.on('close', () => finish([]));
      child.stdin.on('error', () => {});
      readline.createInterface({ input: child.stdout }).on('line', (raw) => {
        let m: any;
        try { m = JSON.parse(raw); } catch { return; }
        if (!m || typeof m !== 'object') return;
        if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'model/list', params: {} }); }
        else if (m.id === 2) finish(parseCodexModels(m.result));
      });
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-factory', version: '0' } } });
    } catch { resolve([]); }
  });
}

const TTL_MS = 5 * 60_000;

/** Models a new session can pick per vendor. Claude: the fixed list; Codex / OpenCode: asked from the CLI,
 *  cached for a few minutes. An empty answer (CLI missing, logged out, timeout) is not cached. */
export class ModelCatalog {
  private cache = new Map<Vendor, { at: number; list: ModelOption[] }>();
  constructor(private cli: { codex: Cmd | null; opencode: Cmd | null }, private timeoutMs = 20_000, private now = () => Date.now()) {}

  async list(vendor: Vendor): Promise<ModelOption[]> {
    if (vendor === 'claude') return CLAUDE_MODELS.map((m) => ({ id: m.id, label: m.label }));
    const hit = this.cache.get(vendor);
    if (hit && this.now() - hit.at < TTL_MS) return hit.list;
    const cmd = this.cli[vendor];
    if (!cmd) return [];
    const list = vendor === 'codex' ? await codexModels(cmd, this.timeoutMs) : await opencodeModels(cmd, this.timeoutMs);
    if (list.length) this.cache.set(vendor, { at: this.now(), list });
    return list;
  }
}
