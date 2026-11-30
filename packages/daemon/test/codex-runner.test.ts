import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEventBody, InteractionAnswer, RunnerEvent } from '@af/shared';
import { CodexRunner, type CodexRunnerConfig } from '../src/runner/codex.ts';
import type { PermissionRequest } from '../src/interactions/permission.ts';
import type { RunHandle } from '../src/runner/types.ts';
import { FAKE_CODEX, tmpDir, writeScenario } from './helpers.ts';

type Ask = CodexRunnerConfig['ask'];
interface Fake { runner: CodexRunner; log: () => any[]; asks: PermissionRequest[] }

/** A CodexRunner over fake-codex; the env is per test because the runner spawns with process.env. */
function fake(scenario: object, ask?: (req: PermissionRequest, signal: AbortSignal) => Promise<InteractionAnswer | null>, extra: Partial<CodexRunnerConfig> = {}): Fake {
  const dir = tmpDir('af-cxr-');
  const logFile = join(dir, 'log.jsonl');
  Object.assign(process.env, { FAKE_CODEX_SCENARIO: writeScenario(scenario), FAKE_CODEX_STATE: join(dir, 'state.json'), FAKE_CODEX_LOG: logFile });
  const asks: PermissionRequest[] = [];
  const a: Ask = (req, signal) => { asks.push(req); return ask ? ask(req, signal) : Promise.resolve({ kind: 'permission', decision: 'allow' }); };
  const runner = new CodexRunner({ codex: { command: process.execPath, args: [FAKE_CODEX] }, ask: a, ...extra });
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
const answers = (log: any[]) => log.filter((m) => m.method === undefined && m.result?.decision).map((m) => m.result.decision);

describe('CodexRunner', () => {
  it('passes the chosen model on thread/start; none when unset', async () => {
    const f = fake({ turns: [[{ say: 'a' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'hi' }, model: 'gpt-5.3-codex' });
    await collect(h, (_e, all) => turns(all) === 1); await h.stop();
    expect(calls(f.log(), 'thread/start')[0].params).toMatchObject({ model: 'gpt-5.3-codex' });
    const g = fake({ turns: [[{ say: 'b' }]] });
    const h2 = g.runner.start({ sessionId: 's2', cwd: tmpDir(), prompt: { text: 'hi' } });
    await collect(h2, (_e, all) => turns(all) === 1); await h2.stop();
    expect(calls(g.log(), 'thread/start')[0].params).not.toHaveProperty('model');
  });

  it('start without resume → thread/start, emits session.claudeId, runs the prompt', async () => {
    const f = fake({ turns: [[{ say: 'hello' }]] });
    const cwd = tmpDir();
    const h = f.runner.start({ sessionId: 's1', cwd, prompt: { text: 'hi' } });
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(bodies(evs)).toEqual(expect.arrayContaining([
      { t: 'session.claudeId', sessionId: 's1', claudeSessionId: 'fake-thread-0' },
      { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'hello' },
    ]));
    const log = f.log();
    expect(calls(log, 'thread/start')[0].params).toMatchObject({ cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write' });
    expect(calls(log, 'thread/resume')).toHaveLength(0);
    expect(calls(log, 'turn/start')[0].params).toEqual({ threadId: 'fake-thread-0', input: [{ type: 'text', text: 'hi', text_elements: [] }] });
    expect(h.agentRefOf('anything')).toBe('main');
    await expect(h.setPermissionMode('plan')).rejects.toThrow('Codex does not support this yet');
    await expect(h.setEffort('high')).rejects.toThrow('Codex does not support this yet');
  });

  it('resume → thread/resume {threadId}, continues in a new process', async () => {
    const f = fake({ turns: [[{ say: 'one' }], [{ say: 'two' }]] });
    const h1 = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'a' } });
    await collect(h1, (_e, all) => turns(all) === 1);
    await h1.stop();
    const h2 = f.runner.start({ sessionId: 's1', cwd: tmpDir(), resumeId: 'fake-thread-0', prompt: { text: 'b' } });
    const evs = await collect(h2, (_e, all) => turns(all) === 1);
    await h2.stop();
    expect(bodies(evs)).toEqual(expect.arrayContaining([
      { t: 'session.claudeId', sessionId: 's1', claudeSessionId: 'fake-thread-0' },
      { t: 'message.assistant', sessionId: 's1', agentRef: 'main', text: 'two' },
    ]));
    const log = f.log();
    expect(calls(log, 'thread/resume')[0].params).toMatchObject({ threadId: 'fake-thread-0' });
    expect(calls(log, 'thread/start')).toHaveLength(1); // only the first process
  });

  it('resume failure → exit with the spec copy, no thread/start', async () => {
    const f = fake({ turns: [[{ say: 'x' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), resumeId: 'gone', prompt: { text: 'a' } });
    const evs = await collect(h, isExit);
    const exit = evs.find(isExit) as Extract<RunnerEvent, { kind: 'exit' }>;
    expect(exit.code).toBe(1);
    expect(exit.stderrTail).toContain('Could not resume the Codex conversation');
    expect(calls(f.log(), 'thread/start')).toHaveLength(0);
    expect(calls(f.log(), 'turn/start')).toHaveLength(0);
  });

  it('approvals: allow → accept, allow_always → acceptForSession, deny → decline; ask gets Bash / Edit inputs', async () => {
    const decisions: InteractionAnswer[] = [
      { kind: 'permission', decision: 'allow' }, { kind: 'permission', decision: 'allow_always' }, { kind: 'permission', decision: 'deny' }];
    const f = fake({ turns: [[{ cmd: 'ls', approve: true }, { cmd: 'pwd', approve: true }, { patch: 'b.txt', approve: true }, { say: 'ok' }]] },
      () => Promise.resolve(decisions.shift()!));
    const cwd = tmpDir();
    const h = f.runner.start({ sessionId: 's1', cwd, prompt: { text: 'go' } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(answers(f.log())).toEqual(['accept', 'acceptForSession', 'decline']);
    expect(f.asks[0]).toMatchObject({ sessionId: 's1', toolName: 'Bash', input: { command: 'ls', reason: null } });
    expect(typeof f.asks[0].input.cwd).toBe('string');
    expect(f.asks[0].toolUseId).toBe('item-0');
    expect(f.asks[2]).toMatchObject({ toolName: 'Edit', toolUseId: 'item-2',
      input: { file_path: 'b.txt', changes: [{ path: 'b.txt', kind: { type: 'add' }, diff: '+fake\n' }] } });
  });

  it('stop while an approval is pending answers cancel and aborts ask', async () => {
    let aborted = false;
    const f = fake({ turns: [[{ cmd: 'ls', approve: true }, { say: 'after' }]] }, (_req, signal) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted = true; resolve(null); });
    }));
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'go' } });
    await collect(h, (e) => e.kind === 'event' && e.body.t === 'tool.called');
    for (let i = 0; i < 50 && f.asks.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(f.asks).toHaveLength(1);
    const stopping = h.stop();
    const rest = await collect(h, isExit);
    await stopping;
    expect(aborted).toBe(true);
    expect(answers(f.log())).toEqual(['cancel']);
    expect(rest.some(isExit)).toBe(true);
  });

  it('queues send during a turn: one turn/start in flight at a time, in order', async () => {
    const f = fake({ turns: [[{ sleepMs: 400 }, { say: 'first' }], [{ say: 'second' }], [{ say: 'third' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'p1' } });
    await collect(h, (e) => e.kind === 'event' && e.body.t === 'session.claudeId');
    await h.send({ text: 'p2' });
    await h.send({ text: 'p3' });
    const evs = await collect(h, (_e, all) => turns(all) === 3);
    await h.stop();
    expect(bodies(evs).filter((b) => b.t === 'message.assistant').map((b: any) => b.text)).toEqual(['first', 'second', 'third']);
    const log = f.log();
    expect(calls(log, 'turn/start').map((m) => m.params.input[0].text)).toEqual(['p1', 'p2', 'p3']);
    // The fake logs a turn/start only after the previous turn completed: its turn counter matches the order.
    expect(bodies(evs).filter((b) => b.t === 'message.assistant' || b.t === 'turn.finished').map((b) => b.t))
      .toEqual(['message.assistant', 'turn.finished', 'message.assistant', 'turn.finished', 'message.assistant', 'turn.finished']);
  });

  it('interrupt → turn/interrupt with the running turnId, turn.finished isError false; idle interrupt sends nothing', async () => {
    const f = fake({ turns: [[{ sleepMs: 30000 }, { say: 'never' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir() });
    await collect(h, (e) => e.kind === 'event' && e.body.t === 'session.claudeId');
    await h.interrupt(); // idle
    await h.send({ text: 'long' });
    for (let i = 0; i < 50 && calls(f.log(), 'turn/start').length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    await h.interrupt();
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const fin = bodies(evs).find((b) => b.t === 'turn.finished') as any;
    expect(fin.isError).toBe(false);
    expect(bodies(evs).some((b) => b.t === 'message.assistant')).toBe(false);
    const ints = calls(f.log(), 'turn/interrupt');
    expect(ints).toHaveLength(1);
    expect(ints[0].params).toEqual({ threadId: 'fake-thread-0', turnId: 'turn-0' });
  });

  it('images are dropped with the note', async () => {
    const f = fake({ turns: [[{ say: 'ok' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'look', images: [{ mediaType: 'image/png', dataBase64: 'AAAA' }] } });
    await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    const input = calls(f.log(), 'turn/start')[0].params.input;
    expect(input).toHaveLength(1);
    expect(input[0].text.startsWith('look')).toBe(true);
    expect(input[0].text.endsWith('(image attachments are not supported with Codex yet)')).toBe(true);
  });

  it('spawn failure (no codex / bad path) → exit with Codex CLI not found', async () => {
    for (const codex of [null, { command: join(tmpDir(), 'no-such-codex'), args: [] }]) {
      const r = new CodexRunner({ codex, ask: async () => null });
      const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'a' } });
      const evs = await collect(h, isExit);
      expect(evs.find(isExit)).toEqual({ kind: 'exit', code: 1, signal: null, stderrTail: ['Codex CLI not found'] });
      await expect(h.send({ text: 'x' })).rejects.toThrow();
      await h.stop();
    }
  });

  it('no answer to initialize within startTimeoutMs → killed, exit', async () => {
    const r = new CodexRunner({ codex: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }, ask: async () => null, startTimeoutMs: 300 });
    const t0 = Date.now();
    const h = r.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'a' } });
    const evs = await collect(h, isExit, 5000);
    const exit = evs.find(isExit) as Extract<RunnerEvent, { kind: 'exit' }>;
    expect(exit).toBeTruthy();
    expect(exit.code).toBe(1);
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  it('a rejected turn/start shows ⚠ + turn.finished isError, and the next queued input still runs', async () => {
    const f = fake({ turns: [[{ rejectStart: 'model overloaded' }], [{ say: 'second' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'p1' } });
    await h.send({ text: 'p2' });
    const evs = await collect(h, (_e, all) => turns(all) === 2);
    await h.stop();
    expect(bodies(evs).filter((b) => b.t === 'message.assistant' || b.t === 'turn.finished').map((b: any) => b.t === 'turn.finished' ? `fin:${b.isError}` : b.text))
      .toEqual(['⚠ model overloaded', 'fin:true', 'second', 'fin:false']);
  });

  it('a non-limit failed turn shows ⚠ with the error text, then turn.finished isError', async () => {
    const f = fake({ turns: [[{ fail: 'stream disconnected before completion' }]] });
    const h = f.runner.start({ sessionId: 's1', cwd: tmpDir(), prompt: { text: 'p1' } });
    const evs = await collect(h, (_e, all) => turns(all) === 1);
    await h.stop();
    expect(evs.some((e) => e.kind === 'rateLimit')).toBe(false);
    expect(bodies(evs).filter((b) => b.t === 'message.assistant' || b.t === 'turn.finished').map((b: any) => b.t === 'turn.finished' ? `fin:${b.isError}` : b.text))
      .toEqual(['⚠ stream disconnected before completion', 'fin:true']);
  });
});
