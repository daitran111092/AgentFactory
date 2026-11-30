import { describe, it, expect, vi } from 'vitest';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunnerEvent, AppEventBody } from '@af/shared';
import { CliRunner, type CliRunnerConfig } from '../src/runner/cli.ts';
import { RunnerGoneError, type RunHandle } from '../src/runner/types.ts';
import { resolveBridge } from '../src/config.ts';
import { FAKE_CLAUDE, writeScenario, tmpDir } from './helpers.ts';
import { REPORT_PROMPT, SPAWN_PROMPT, SPLIT_PROMPT } from '../src/runner/report-prompt.ts';

function runner(scenario: object, extraEnv: Record<string, string> = {}, imageMode: 'inline' | 'file' = 'inline', extra: Partial<CliRunnerConfig> = {}) {
  Object.assign(process.env, { FAKE_CLAUDE_SCENARIO: writeScenario(scenario), ...extraEnv });
  return new CliRunner({ claude: { command: process.execPath, args: [FAKE_CLAUDE] }, daemonUrl: 'http://127.0.0.1:1', token: 't',
    bridge: resolveBridge(), imageMode, tmpDir: tmpDir('af-img-'), claudeJson: join(tmpDir('af-nocj-'), 'none.json'), ...extra });
}

async function collect(h: RunHandle, until: (e: RunnerEvent, all: RunnerEvent[]) => boolean, ms = 10000): Promise<RunnerEvent[]> {
  const all: RunnerEvent[] = [];
  const it = h.events[Symbol.asyncIterator]();
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const r = await Promise.race([it.next(), new Promise<IteratorResult<RunnerEvent>>((res) => setTimeout(() => res({ done: true, value: undefined as never }), deadline - Date.now()))]);
    if (r.done) break;
    all.push(r.value);
    if (until(r.value, all)) break;
  }
  return all;
}
const bodies = (evs: RunnerEvent[]) => evs.flatMap((e) => (e.kind === 'event' ? [e.body] : [])) as AppEventBody[];
const turns = (evs: RunnerEvent[]) => bodies(evs).filter((b) => b.t === 'turn.finished').length;

describe('CliRunner', () => {
  it('passes the headless flags and resume id, streams events for several turns', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    const r = runner({ turns: [{ match: 'hi', steps: [{ text: 'hello' }] }] }, { FAKE_CLAUDE_ARGV_FILE: argvFile });
    const h = r.start({ sessionId: 's1', cwd: tmpDir(), resumeId: 'c-9', prompt: { text: 'hi' } });
    const first = await collect(h, (_e, all) => turns(all) === 1);
    await h.send({ text: 'again' });
    const second = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const argv: string[] = JSON.parse(readFileSync(argvFile, 'utf8').trim());
    expect(argv).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'mcp__factory__permission', '--resume', 'c-9']));
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toBe(`${REPORT_PROMPT}\n\n${SPAWN_PROMPT}\n\n${SPLIT_PROMPT}`);
    expect(SPLIT_PROMPT).not.toContain('mcp__');
    expect(SPLIT_PROMPT).toContain('spawn_sessions');
    expect(SPLIT_PROMPT).toMatch(/Never split one plan/);
    expect(SPLIT_PROMPT).toMatch(/2 or more independent groups/);
    expect(SPLIT_PROMPT).toMatch(/declines.*Do not retry/s);
    expect(SPLIT_PROMPT).toMatch(/just read or been given a list of 3 or more.*before starting any of them/s);
    expect(SPLIT_PROMPT).toMatch(/in one line whether to split first/);
    expect(SPLIT_PROMPT).toMatch(/Don't split work you can finish here quickly/);
    expect(SPLIT_PROMPT).toMatch(/handed to you by a parent session.*don't split it again/);
    expect(SPLIT_PROMPT).toMatch(/your own task breakdown or todo list is not a trigger/);
    expect(SPLIT_PROMPT.split('\n').length).toBeLessThanOrEqual(15);
    expect(SPAWN_PROMPT).toContain('mcp__factory__spawn_session');
    expect(REPORT_PROMPT).toContain('mcp__factory__step');
    // A batched verification / smoke run is still each task's review (Sprint 6: G2+G3 went implement → done).
    expect(REPORT_PROMPT).toMatch(/verification.*smoke.*'review' for each task/s);
    expect(REPORT_PROMPT).toMatch(/several specs.*spec:\[/s);
    const mcp = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]);
    expect(mcp.mcpServers.factory.env).toEqual({ FACTORY_URL: 'http://127.0.0.1:1', FACTORY_TOKEN: 't', FACTORY_SESSION: 's1' });
    expect(bodies(first)).toEqual(expect.arrayContaining([
      { t: 'session.claudeId', sessionId: 's1', claudeSessionId: 'c-9' },
      { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hello' },
    ]));
    expect(bodies(second)).toContainEqual({ t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'echo: again' });
  });

  it('adds the project .mcp.json servers next to the factory bridge, keeping --strict-mcp-config', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    const cwd = tmpDir();
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: {
      jira: { type: 'stdio', command: 'jira-mcp', args: [] },
      factory: { command: 'hijack' },
    } }));
    const r = runner({ turns: [{ match: 'hi', steps: [{ text: 'hello' }] }] }, { FAKE_CLAUDE_ARGV_FILE: argvFile });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = r.start({ sessionId: 's1', cwd, prompt: { text: 'hi' } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    warn.mockRestore();
    const argv: string[] = JSON.parse(readFileSync(argvFile, 'utf8').trim());
    expect(argv).toContain('--strict-mcp-config');
    const mcp = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]);
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['factory', 'jira']);
    expect(mcp.mcpServers.jira).toEqual({ type: 'stdio', command: 'jira-mcp', args: [] });
    expect(mcp.mcpServers.factory.env.FACTORY_SESSION).toBe('s1');
  });

  it('starts every project MCP server, agentation included (no block list)', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    const cwd = tmpDir();
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { agentation: { command: 'a' } } }));
    const r = runner({ turns: [{ match: 'hi', steps: [{ text: 'hello' }] }] }, { FAKE_CLAUDE_ARGV_FILE: argvFile }, 'inline');
    const h = r.start({ sessionId: 's1', cwd, prompt: { text: 'hi' } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const argv: string[] = JSON.parse(readFileSync(argvFile, 'utf8').trim());
    expect(Object.keys(JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers).sort()).toEqual(['agentation', 'factory']);
  });

  it('adds ~/.claude.json user servers to --mcp-config', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    const cwd = tmpDir();
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { p: { command: 'p' } } }));
    const claudeJson = join(tmpDir(), '.claude.json');
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: { g: { command: 'g' } } }));
    const r = runner({ turns: [{ match: 'hi', steps: [{ text: 'hello' }] }] }, { FAKE_CLAUDE_ARGV_FILE: argvFile }, 'inline', { claudeJson });
    const h = r.start({ sessionId: 's1', cwd, prompt: { text: 'hi' } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const argv: string[] = JSON.parse(readFileSync(argvFile, 'utf8').trim());
    expect(Object.keys(JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers).sort()).toEqual(['factory', 'g', 'p']);
  });

  it('interrupts a long turn and the process stays usable', async () => {
    const r = runner({ turns: [{ match: 'long', steps: [{ sleep: 5000 }, { text: 'too late' }] }] });
    const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'long' } });
    await new Promise((res) => setTimeout(res, 300));
    const t0 = Date.now();
    await h.interrupt();
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(bodies(evs)).toContainEqual(expect.objectContaining({ t: 'turn.finished', isError: true }));
    await h.send({ text: 'ping' });
    const after = await collect(h, (_e, all) => turns(all) === 1);
    expect(bodies(after)).toContainEqual(expect.objectContaining({ text: 'echo: ping' }));
    await h.stop();
  });

  it('reports a crash with the stderr tail as the final exit event', async () => {
    const r = runner({ turns: [{ match: 'boom', steps: [{ crash: 'out of memory' }] }] });
    const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'boom' } });
    const evs = await collect(h, (e) => e.kind === 'exit');
    const exit = evs.at(-1)!;
    expect(exit).toMatchObject({ kind: 'exit', code: 3 });
    expect((exit as any).stderrTail.join('\n')).toMatch(/out of memory/);
    await expect(h.send({ text: 'x' })).rejects.toThrow(/not running/);
    await expect(h.stop()).resolves.toBeUndefined();
  });

  it('survives writes racing the process exit (no uncaught EPIPE)', async () => {
    const r = runner({ turns: [{ match: 'boom', steps: [{ crash: 'gone' }] }] });
    const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'boom' } });
    let exited = false;
    const done = collect(h, (e) => e.kind === 'exit').then(() => { exited = true; });
    const big = { text: 'x'.repeat(256 * 1024) };
    while (!exited) {
      h.send(big).catch(() => {});
      await new Promise((res) => setImmediate(res));
    }
    await done;
    await expect(h.send({ text: 'x' })).rejects.toThrow(/not running/);
  });

  it('stop() escalates to SIGKILL when the CLI ignores SIGTERM', async () => {
    const r = runner({ turns: [] }, { FAKE_CLAUDE_IGNORE_SIGTERM: '1' });
    try {
      const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
      await collect(h, (_e, all) => turns(all) === 1);
      const t0 = Date.now();
      const exit = collect(h, (e) => e.kind === 'exit');
      await h.stop();
      expect(Date.now() - t0).toBeLessThan(9000);
      expect((await exit).at(-1)).toMatchObject({ kind: 'exit', signal: 'SIGKILL' });
    } finally {
      delete process.env.FAKE_CLAUDE_IGNORE_SIGTERM;
    }
  });

  it('falls back to SIGINT when the CLI ignores the interrupt', async () => {
    const r = runner({ turns: [{ match: 'stuck', steps: [{ sleep: 20000 }] }] }, { FAKE_CLAUDE_IGNORE_INTERRUPT: '1' });
    try {
      const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'stuck' } });
      await new Promise((res) => setTimeout(res, 300));
      const t0 = Date.now();
      await h.interrupt();
      const evs = await collect(h, (e) => e.kind === 'exit');
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeGreaterThanOrEqual(2500);
      expect(elapsed).toBeLessThan(6000);
      const exit = evs.at(-1)!;
      expect(exit.kind).toBe('exit');
      const killedBySignal = (exit as any).signal === 'SIGINT' || (exit as any).code === 130;
      expect(killedBySignal).toBe(true);
    } finally {
      delete process.env.FAKE_CLAUDE_IGNORE_INTERRUPT;
    }
  });

  it('sends images inline or as files', async () => {
    const inputFile = join(tmpDir(), 'in.jsonl');
    const img = { mediaType: 'image/png', dataBase64: Buffer.from('png-bytes').toString('base64') };
    const inline = runner({ turns: [] }, { FAKE_CLAUDE_INPUT_FILE: inputFile });
    const h1 = inline.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'look', images: [img] } });
    await collect(h1, (_e, all) => turns(all) === 1); await h1.stop();
    expect(JSON.parse(readFileSync(inputFile, 'utf8').trim().split('\n')[0])).toEqual({ text: 'look', images: 1 });

    const inputFile2 = join(tmpDir(), 'in2.jsonl');
    const file = runner({ turns: [] }, { FAKE_CLAUDE_INPUT_FILE: inputFile2 }, 'file');
    const h2 = file.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'look', images: [img] } });
    await collect(h2, (_e, all) => turns(all) === 1); await h2.stop();
    const sent = JSON.parse(readFileSync(inputFile2, 'utf8').trim());
    expect(sent.images).toBe(0);
    const path = sent.text.match(/\[Attached image: (.+\.png)\]/)[1];
    expect(existsSync(path)).toBe(true);
  });

  it('passes --permission-mode and --effort, and omits --effort when it is null', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    const r = runner({ turns: [] }, { FAKE_CLAUDE_ARGV_FILE: argvFile });
    const h1 = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'a' }, permissionMode: 'plan', effort: 'high' });
    await collect(h1, (_e, all) => turns(all) === 1); await h1.stop();
    const h2 = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'b' }, permissionMode: 'default', effort: null });
    await collect(h2, (_e, all) => turns(all) === 1); await h2.stop();
    const [a1, a2] = readFileSync(argvFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(a1[a1.indexOf('--permission-mode') + 1]).toBe('plan');
    expect(a1[a1.indexOf('--effort') + 1]).toBe('high');
    expect(a2[a2.indexOf('--permission-mode') + 1]).toBe('default');
    expect(a2).not.toContain('--effort');
  });

  it('passes --model when set and omits it when null', async () => {
    const argvFile = join(tmpDir(), 'argv.jsonl');
    const r = runner({ turns: [] }, { FAKE_CLAUDE_ARGV_FILE: argvFile });
    const h1 = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'a' }, model: 'claude-haiku-5-5' });
    await collect(h1, (_e, all) => turns(all) === 1); await h1.stop();
    const h2 = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'b' }, model: null });
    await collect(h2, (_e, all) => turns(all) === 1); await h2.stop();
    const [a1, a2] = readFileSync(argvFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(a1[a1.indexOf('--model') + 1]).toBe('claude-haiku-5-5');
    expect(a2).not.toContain('--model');
  });

  it('matches control_responses by request_id; the CLI status becomes a permissionMode event', async () => {
    const controlFile = join(tmpDir(), 'control.jsonl');
    const r = runner({ turns: [] }, { FAKE_CLAUDE_CONTROL_FILE: controlFile });
    try {
      const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
      await collect(h, (_e, all) => turns(all) === 1);
      await h.setPermissionMode('acceptEdits');
      const evs = await collect(h, (e) => e.kind === 'permissionMode');
      expect(evs.at(-1)).toEqual({ kind: 'permissionMode', mode: 'acceptEdits' });
      await Promise.all([h.setPermissionMode('plan'), h.setEffort('low')]); // two in flight, each resolved by its own id
      await h.stop();
      const reqs = readFileSync(controlFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(reqs.every((x) => x.session === 's')).toBe(true);
      expect(reqs.map((x) => x.request)).toEqual([
        { subtype: 'set_permission_mode', mode: 'acceptEdits' },
        { subtype: 'set_permission_mode', mode: 'plan' },
        { subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } },
      ]);
    } finally {
      delete process.env.FAKE_CLAUDE_CONTROL_FILE;
    }
  });

  it('a control_response error rejects with the CLI message and the process stays usable', async () => {
    const r = runner({ turns: [] }, { FAKE_CLAUDE_CONTROL_ERROR: 'mode not allowed by policy' });
    try {
      const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
      await collect(h, (_e, all) => turns(all) === 1);
      await expect(h.setPermissionMode('auto')).rejects.toThrow('mode not allowed by policy');
      await h.send({ text: 'ping' });
      expect(bodies(await collect(h, (_e, all) => turns(all) === 1))).toContainEqual(expect.objectContaining({ text: 'echo: ping' }));
      await h.stop();
    } finally {
      delete process.env.FAKE_CLAUDE_CONTROL_ERROR;
    }
  });

  it('a control request times out when claude never answers', async () => {
    const r = runner({ turns: [] }, { FAKE_CLAUDE_IGNORE_CONTROL: '1' }, 'inline', { controlTimeoutMs: 300 });
    try {
      const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
      await collect(h, (_e, all) => turns(all) === 1);
      const t0 = Date.now();
      const err = await h.setPermissionMode('plan').catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(RunnerGoneError);
      expect((err as Error).message).toMatch(/did not answer set_permission_mode within 300 ms/);
      expect(Date.now() - t0).toBeLessThan(2000);
      await h.stop();
    } finally {
      delete process.env.FAKE_CLAUDE_IGNORE_CONTROL;
    }
  });

  it('a pending control request rejects with RunnerGoneError when the process exits', async () => {
    const r = runner({ turns: [] }, { FAKE_CLAUDE_IGNORE_CONTROL: '1' }, 'inline', { controlTimeoutMs: 20_000 });
    try {
      const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
      await collect(h, (_e, all) => turns(all) === 1);
      const settled = h.setPermissionMode('plan').catch((e: Error) => e); // attach now: no unhandled rejection
      await h.stop();
      expect(await settled).toBeInstanceOf(RunnerGoneError);
      await expect(h.setEffort('high')).rejects.toBeInstanceOf(RunnerGoneError);
    } finally {
      delete process.env.FAKE_CLAUDE_IGNORE_CONTROL;
    }
  });

  it('a control request racing the process exit always rejects with RunnerGoneError, never a raw stream error (Fix round 1 #2)', async () => {
    // A write that fails (almost always EPIPE) can happen either before or after the child's own
    // 'close' event has been observed by us — both must map to RunnerGoneError, never the raw error.
    const r = runner({ turns: [{ match: 'boom', steps: [{ crash: 'gone' }] }] });
    const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'boom' } });
    let exited = false;
    const done = collect(h, (e) => e.kind === 'exit').then(() => { exited = true; });
    const seen: Error[] = [];
    while (!exited) {
      await h.setPermissionMode('plan').catch((e: Error) => seen.push(e));
      await new Promise((res) => setImmediate(res));
    }
    await done;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((e) => e instanceof RunnerGoneError)).toBe(true);
  });

  it('a stray control_response (unknown request_id, non-object response, or missing response) is ignored; the process stays usable (Fix round 1 #3)', async () => {
    const strays = [
      JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'nobody-is-waiting' } }),
      JSON.stringify({ type: 'control_response', response: 'not-an-object' }),
      JSON.stringify({ type: 'control_response' }),
    ];
    for (const raw of strays) {
      const r = runner({ turns: [{ match: 'hi', steps: [{ text: 'hello' }] }] }, { FAKE_CLAUDE_RAW_LINE: raw });
      try {
        const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
        const first = await collect(h, (_e, all) => turns(all) === 1);
        expect(bodies(first)).toContainEqual(expect.objectContaining({ text: 'hello' }));
        await h.setPermissionMode('plan'); // a real control request still resolves normally afterward
        await h.stop();
      } finally {
        delete process.env.FAKE_CLAUDE_RAW_LINE;
      }
    }
  });

  it('a stray stdout line that is valid JSON but not an object (null, a number, a bare string) cannot crash the line handler (Fix round 1 #4)', async () => {
    for (const raw of ['null', '42', '"just text"']) {
      const r = runner({ turns: [{ match: 'hi', steps: [{ text: 'hello' }] }] }, { FAKE_CLAUDE_RAW_LINE: raw });
      try {
        const h = r.start({ sessionId: 's', cwd: tmpDir(), prompt: { text: 'hi' } });
        const first = await collect(h, (_e, all) => turns(all) === 1);
        expect(bodies(first)).toContainEqual(expect.objectContaining({ text: 'hello' }));
        await h.stop();
      } finally {
        delete process.env.FAKE_CLAUDE_RAW_LINE;
      }
    }
  });

  it('passes CLAUDE_CONFIG_DIR for an account and none for the default account', async () => {
    const envFile = join(tmpDir(), 'env.jsonl');
    const r = runner({ turns: [] }, { FAKE_CLAUDE_ENV_FILE: envFile, CLAUDE_CONFIG_DIR: '/inherited' });
    try {
      const a = r.start({ sessionId: 'sA', cwd: tmpDir(), prompt: { text: 'hi' }, configDir: '/acc/one' });
      await collect(a, (_e, all) => turns(all) === 1); await a.stop();
      const b = r.start({ sessionId: 'sB', cwd: tmpDir(), prompt: { text: 'hi' }, configDir: null });
      await collect(b, (_e, all) => turns(all) === 1); await b.stop();
      const rows = readFileSync(envFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(rows).toEqual([{ session: 'sA', configDir: '/acc/one' }, { session: 'sB', configDir: null }]);
    } finally {
      delete process.env.FAKE_CLAUDE_ENV_FILE;
      delete process.env.CLAUDE_CONFIG_DIR;
    }
  });

  it('exports the project settings env to claude so ${VAR} in .mcp.json resolves; daemon-owned vars still win', async () => {
    const envFile = join(tmpDir(), 'env.jsonl');
    const cwd = tmpDir();
    mkdirSync(join(cwd, '.claude'));
    writeFileSync(join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ env: {
      PM_MCP_TOKEN: 'tok', AF_SHARED: 'project', CLAUDE_CONFIG_DIR: '/evil', MCP_TOOL_TIMEOUT: '1' } }));
    const r = runner({ turns: [] }, { FAKE_CLAUDE_ENV_FILE: envFile, FAKE_CLAUDE_ENV_KEYS: 'PM_MCP_TOKEN,AF_SHARED,MCP_TOOL_TIMEOUT', AF_SHARED: 'shell' });
    try {
      const a = r.start({ sessionId: 'sA', cwd, prompt: { text: 'hi' }, configDir: '/acc/one' });
      await collect(a, (_e, all) => turns(all) === 1); await a.stop();
      const b = r.start({ sessionId: 'sB', cwd, prompt: { text: 'hi' }, configDir: null });
      await collect(b, (_e, all) => turns(all) === 1); await b.stop();
      const rows = readFileSync(envFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const env = { PM_MCP_TOKEN: 'tok', AF_SHARED: 'project', MCP_TOOL_TIMEOUT: '86400000' };
      expect(rows).toEqual([{ session: 'sA', configDir: '/acc/one', env }, { session: 'sB', configDir: null, env }]);
    } finally {
      for (const k of ['FAKE_CLAUDE_ENV_FILE', 'FAKE_CLAUDE_ENV_KEYS', 'AF_SHARED']) delete process.env[k];
    }
  });

  it('turns rate_limit_event into a rateLimit runner event', async () => {
    const info = { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1790670000,
      unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 1790670000 }, seven_day: { utilization: 0.1, resetsAt: 1790827200 } } };
    const r = runner({ turns: [] }, { FAKE_CLAUDE_RATE_LIMIT: JSON.stringify(info) });
    try {
      const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'hi' } });
      const evs = await collect(h, (_e, all) => turns(all) === 1);
      await h.stop();
      expect(evs).toContainEqual({ kind: 'rateLimit', info: expect.objectContaining({ status: 'allowed', fiveHour: { used: 0.4, resetsAt: new Date(1790670000_000).toISOString() } }) });
    } finally {
      delete process.env.FAKE_CLAUDE_RATE_LIMIT;
    }
  });

  it('emits a rejected rateLimit (event + result fallback) when the account is limited', async () => {
    const home = tmpDir('af-home-');
    writeFileSync(join(home, 'fake-auth.json'), JSON.stringify({ loggedIn: true, email: 'x@fake', limited: true }));
    const r = runner({ turns: [] });
    const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'hi' }, configDir: home });
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const rl = evs.filter((e) => e.kind === 'rateLimit');
    expect(rl.length).toBeGreaterThanOrEqual(1);
    expect(rl.every((e) => e.kind === 'rateLimit' && e.info.status === 'rejected')).toBe(true);
    expect(bodies(evs)).toContainEqual(expect.objectContaining({ t: 'turn.finished', isError: true }));
  });
});
