import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEventBody, InteractionAnswer, RunnerEvent } from '@af/shared';
import { OpencodeRunner, type OpencodeRunnerConfig } from '../src/runner/opencode.ts';
import type { PermissionRequest } from '../src/interactions/permission.ts';
import type { RunHandle } from '../src/runner/types.ts';
import { FAKE_OPENCODE, tmpDir, writeScenario } from './helpers.ts';

type Ask = OpencodeRunnerConfig['ask'];
interface Fake { runner: OpencodeRunner; log: () => any[]; asks: PermissionRequest[] }

function fake(scenario: object, ask?: (req: PermissionRequest, signal: AbortSignal) => Promise<InteractionAnswer | null>, extra: Partial<OpencodeRunnerConfig> = {}): Fake {
  const dir = tmpDir('af-opr-');
  const logFile = join(dir, 'log.jsonl');
  Object.assign(process.env, { FAKE_OPENCODE_SCENARIO: writeScenario(scenario), FAKE_OPENCODE_LOG: logFile });
  const asks: PermissionRequest[] = [];
  const a: Ask = (req, signal) => { asks.push(req); return ask ? ask(req, signal) : Promise.resolve({ kind: 'permission', decision: 'allow' }); };
  const runner = new OpencodeRunner({ opencode: { command: process.execPath, args: [FAKE_OPENCODE] }, ask: a, ...extra });
  const log = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { runner, log, asks };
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
const isExit = (e: RunnerEvent) => e.kind === 'exit';
const calls = (log: any[], method: string) => log.filter((m) => m.method === method);
const answers = (log: any[]) => log.filter((m) => m.method === undefined && m.result?.outcome).map((m) => m.result.outcome.optionId);

describe('OpencodeRunner', () => {
  it('start → initialize, session/new, session id, prompt, assistant text and turn.finished', async () => {
    const f = fake({ turns: [[{ say: 'hello' }, { usage: { used: 120, size: 1000, cost: 0.01 } }]], usage: { inputTokens: 7, outputTokens: 3, cachedReadTokens: 2 } });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'hi' } });
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(bodies(evs)).toEqual(expect.arrayContaining([
      { t: 'session.claudeId', sessionId: 's1', claudeSessionId: 'op-sess-0' },
      { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hello' },
      { t: 'session.context', sessionId: 's1', used: 120, window: 1000 },
      { t: 'turn.finished', sessionId: 's1', usage: { input: 7, output: 3, cacheRead: 2, cacheWrite: 0 }, costUsd: 0.01, durationMs: expect.any(Number), isError: false },
    ]));
    const log = f.log();
    expect(calls(log, 'initialize')[0].params).toMatchObject({ protocolVersion: 1 });
    expect(calls(log, 'session/new')[0].params).toMatchObject({ cwd: expect.any(String), mcpServers: [] });
    expect(calls(log, 'session/prompt')[0].params.prompt).toEqual([{ type: 'text', text: 'hi' }]);
    expect(h.agentRefOf('x')).toBe('main');
  });

  it('resume → session/resume with the stored id, no session/new', async () => {
    const f = fake({ turns: [[{ say: 'again' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), resumeId: 'op-sess-9', prompt: { text: 'b' } });
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(bodies(evs)).toEqual(expect.arrayContaining([
      { t: 'session.claudeId', sessionId: 's1', claudeSessionId: 'op-sess-9' },
      { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'again' },
    ]));
    expect(calls(f.log(), 'session/resume')[0].params).toMatchObject({ sessionId: 'op-sess-9' });
    expect(calls(f.log(), 'session/new')).toHaveLength(0);
  });

  it('resume failure → exit with the resume copy, never session/new', async () => {
    const f = fake({ turns: [] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), resumeId: 'gone', prompt: { text: 'a' } });
    const evs = await collect(h, isExit);
    const exit = evs.find(isExit) as Extract<RunnerEvent, { kind: 'exit' }>;
    expect(exit.code).toBe(1);
    expect(exit.stderrTail).toContain('Could not resume the OpenCode conversation');
    expect(calls(f.log(), 'session/new')).toHaveLength(0);
  });

  it('permissions: allow → allow_once, allow_always → allow_always, deny → reject_once; ask gets the tool input', async () => {
    const decisions: InteractionAnswer[] = [
      { kind: 'permission', decision: 'allow' }, { kind: 'permission', decision: 'allow_always' }, { kind: 'permission', decision: 'deny' }];
    const f = fake({ turns: [[
      { tool: 'shell', command: 'ls', approve: true, rawInput: { command: 'ls', cwd: '/w' } },
      { tool: 'shell', command: 'pwd', approve: true, rawInput: { command: 'pwd' } },
      { tool: 'shell', command: 'rm x', approve: true, rawInput: { command: 'rm x' } },
      { say: 'ok' },
    ]] }, () => Promise.resolve(decisions.shift()!));
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'go' } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(answers(f.log())).toEqual(['once', 'always', 'reject']);
    expect(f.asks[0]).toMatchObject({ sessionId: 's1', toolName: 'shell', input: { command: 'ls', cwd: '/w' }, toolUseId: 'call-0' });
  });

  it('auto mode answers permissions itself; acceptEdits auto-allows edits but asks for a command', async () => {
    const f = fake({ turns: [
      [{ tool: 'shell', command: 'ls', approve: true, rawInput: { command: 'ls' } }, { say: 'a' }],
      [{ tool: 'edit', approve: true, kind: 'edit', rawInput: { filePath: 'a.txt' } }, { tool: 'shell', command: 'ls', approve: true, rawInput: { command: 'ls' } }, { say: 'b' }],
    ] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), permissionMode: 'auto', prompt: { text: 'go' } });
    await collect(h, (_e, all) => turns(all) === 1);
    expect(f.asks).toHaveLength(0);
    await h.stop();
    const g = fake({ turns: [[{ tool: 'edit', approve: true, kind: 'edit', rawInput: { filePath: 'a.txt' } }, { tool: 'shell', command: 'ls', approve: true, rawInput: { command: 'ls' } }, { say: 'b' }]] });
    const k = g.runner.start({ sessionId: 's2', cwd: tmpDir(), permissionMode: 'acceptEdits', prompt: { text: 'go' } });
    await collect(k, (_e, all) => turns(all) === 1);
    await k.stop();
    expect(g.asks).toHaveLength(1);
    expect(g.asks[0].toolName).toBe('shell');
  });

  it('tool updates → tool.called/tool.result and files.touched; assistant text around the tool stays separate', async () => {
    const f = fake({ turns: [[
      { say: 'before' },
      { tool: 'edit', kind: 'edit', approve: true, rawInput: { filePath: 'a.txt', oldString: 'x', newString: 'y' }, output: 'edited' },
      { say: 'after' },
    ]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'go' } });
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const b = bodies(evs);
    expect(b.filter((e) => e.t === 'message.assistant').map((e: any) => e.text)).toEqual(['before', 'after']);
    expect(b).toEqual(expect.arrayContaining([
      { t: 'tool.called', sessionId: 's1', agentRef: 'main', toolUseId: 'call-0', name: 'edit', input: { filePath: 'a.txt', oldString: 'x', newString: 'y' } },
      { t: 'files.touched', sessionId: 's1', agentRef: 'main', paths: ['a.txt'] },
      { t: 'tool.result', sessionId: 's1', agentRef: 'main', toolUseId: 'call-0', ok: true, summary: 'edited' },
    ]));
  });

  it('queues sends during a turn, in order', async () => {
    const f = fake({ turns: [[{ sleepMs: 300 }, { say: 'first' }], [{ say: 'second' }], [{ say: 'third' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'p1' } });
    await collect(h, (e) => e.kind === 'event' && e.body.t === 'session.claudeId');
    await h.send({ text: 'p2' });
    await h.send({ text: 'p3' });
    const evs = await collect(h, (_e, all) => turns(all) === 3);
    await h.stop();
    expect(bodies(evs).filter((b) => b.t === 'message.assistant').map((b: any) => b.text)).toEqual(['first', 'second', 'third']);
    expect(calls(f.log(), 'session/prompt').map((m) => m.params.prompt[0].text)).toEqual(['p1', 'p2', 'p3']);
  });

  it('interrupt sends session/cancel; the turn ends without error', async () => {
    const f = fake({ turns: [[{ sleepMs: 30000 }, { say: 'never' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir() });
    await collect(h, (e) => e.kind === 'event' && e.body.t === 'session.claudeId');
    await h.interrupt(); // idle: no notification
    await h.send({ text: 'long' });
    for (let i = 0; i < 50 && calls(f.log(), 'session/prompt').length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 80));
    await h.interrupt();
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    expect((bodies(evs).find((b) => b.t === 'turn.finished') as any).isError).toBe(false);
    expect(calls(f.log(), 'session/cancel')).toHaveLength(1);
    await h.stop();
  });

  it('images go through as ACP image content blocks', async () => {
    const f = fake({ turns: [[{ say: 'ok' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'look', images: [{ mediaType: 'image/png', dataBase64: 'AAAA' }] } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(calls(f.log(), 'session/prompt')[0].params.prompt).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
    ]);
  });

  it('applies the chosen model on start through the ACP model config option', async () => {
    const f = fake({ turns: [[{ say: 'ok' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), model: 'github-copilot/claude-opus-5.5', prompt: { text: 'go' } });
    await collect(h, (_e, all) => turns(all) === 1); await h.stop();
    expect(calls(f.log(), 'session/set_config_option').map((m) => m.params)).toEqual([
      { sessionId: 'op-sess-0', configId: 'model', value: 'github-copilot/claude-opus-5.5' },
    ]);
  });

  it('applies the stored mode/effort on start, and setPermissionMode/setEffort while live', async () => {
    const f = fake({ turns: [[{ say: 'ok' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), permissionMode: 'plan', effort: 'high', prompt: { text: 'go' } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.setPermissionMode('auto');
    await h.setEffort('low');
    await h.stop();
    const log = f.log();
    expect(calls(log, 'session/set_mode').map((m) => m.params.modeId)).toEqual(['plan', 'build']);
    expect(calls(log, 'session/set_config_option').map((m) => m.params)).toEqual([
      { sessionId: 'op-sess-0', configId: 'effort', value: 'high' },
      { sessionId: 'op-sess-0', configId: 'effort', value: 'low' },
    ]);
  });

  it('a rejected prompt shows ⚠ + turn.finished isError, then the next queued input still runs', async () => {
    const f = fake({ turns: [[{ reject: 'model overloaded' }], [{ say: 'second' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'p1' } });
    await h.send({ text: 'p2' });
    const evs = await collect(h, (_e, all) => turns(all) === 2);
    await h.stop();
    expect(bodies(evs).filter((b) => b.t === 'message.assistant' || b.t === 'turn.finished').map((b: any) => b.t === 'turn.finished' ? `fin:${b.isError}` : b.text))
      .toEqual(['⚠ model overloaded', 'fin:true', 'second', 'fin:false']);
  });

  it('spawn failure (no opencode / bad path) → exit with OpenCode CLI not found', async () => {
    for (const opencode of [null, { command: join(tmpDir(), 'no-such-opencode'), args: [] }]) {
      const r = new OpencodeRunner({ opencode, ask: async () => null });
      const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'a' } });
      const evs = await collect(h, isExit);
      expect(evs.find(isExit)).toEqual({ kind: 'exit', code: 1, signal: null, stderrTail: ['OpenCode CLI not found'] });
      await expect(h.send({ text: 'x' })).rejects.toThrow();
      await h.stop();
    }
  });

  it('no answer to initialize within startTimeoutMs → killed, exit', async () => {
    const r = new OpencodeRunner({ opencode: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }, ask: async () => null, startTimeoutMs: 300 });
    const t0 = Date.now();
    const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'a' } });
    const evs = await collect(h, isExit, 5000);
    const exit = evs.find(isExit) as Extract<RunnerEvent, { kind: 'exit' }>;
    expect(exit).toBeTruthy();
    expect(exit.code).toBe(1);
    expect(Date.now() - t0).toBeLessThan(4000);
  });
});
