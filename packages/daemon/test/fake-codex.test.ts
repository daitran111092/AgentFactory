import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';
import { FAKE_CODEX, tmpDir, writeScenario } from './helpers.ts';

function start(scenario: unknown, env: Record<string, string> = {}) {
  const dir = tmpDir('af-fcx-');
  const p = spawn(process.execPath, [FAKE_CODEX, 'app-server'], { env: { ...process.env, FAKE_CODEX_SCENARIO: writeScenario(scenario),
    FAKE_CODEX_STATE: join(dir, 'fstate.json'), FAKE_CODEX_LOG: join(dir, 'log.jsonl'), ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const msgs: any[] = []; const waiters: Array<() => void> = [];
  readline.createInterface({ input: p.stdout! }).on('line', (l) => { msgs.push(JSON.parse(l)); waiters.splice(0).forEach((w) => w()); });
  const send = (o: unknown) => p.stdin!.write(JSON.stringify(o) + '\n');
  const until = async (pred: (m: any) => boolean) => {
    for (;;) { const m = msgs.find(pred); if (m) return m; await new Promise<void>((r) => waiters.push(r)); }
  };
  return { p, msgs, send, until, dir };
}
const tag = (m: any) => m.method === 'item/started' || m.method === 'item/completed' ? `${m.method} ${m.params.item.type}` : m.method ?? `res${m.id}`;

describe('fake-codex', () => {
  it('plays a scripted turn with an approval round-trip', async () => {
    const f = start({ turns: [[{ cmd: 'ls', approve: true }, { say: 'done' }]] });
    f.send({ id: 1, method: 'initialize', params: {} });
    await f.until((m) => m.id === 1);
    f.send({ method: 'initialized' });
    f.send({ id: 2, method: 'thread/start', params: {} });
    const th = await f.until((m) => m.id === 2);
    expect(th.result.thread.id).toBe('fake-thread-0');
    f.send({ id: 3, method: 'turn/start', params: { threadId: 'fake-thread-0', input: [{ type: 'text', text: 'hi' }] } });
    const req = await f.until((m) => m.method === 'item/commandExecution/requestApproval');
    f.send({ id: req.id, result: { decision: 'accept' } });
    await f.until((m) => m.method === 'turn/completed');
    expect(f.msgs.filter((m) => m.method).map(tag).filter((t) => !['thread/started', 'item/started agentMessage', 'thread/tokenUsage/updated'].includes(t))).toEqual([
      'turn/started', 'item/started commandExecution', 'item/commandExecution/requestApproval',
      'item/completed commandExecution', 'item/completed agentMessage', 'turn/completed']);
    expect(f.msgs.find((m) => m.method === 'item/completed' && m.params.item.type === 'agentMessage').params.item.text).toBe('done');
    expect(f.msgs.find((m) => m.method === 'turn/completed').params.turn.status).toBe('completed');
    f.p.kill();
  });
  it('interrupts a sleeping turn, and declined approvals mark the item declined', async () => {
    const f = start({ turns: [[{ sleepMs: 30000 }], [{ patch: 'a.txt', approve: true }]] });
    f.send({ id: 1, method: 'initialize', params: {} });
    f.send({ id: 2, method: 'thread/start', params: {} });
    const turn = await (async () => { f.send({ id: 3, method: 'turn/start', params: { threadId: 'fake-thread-0' } }); return f.until((m) => m.id === 3); })();
    f.send({ id: 4, method: 'turn/interrupt', params: { threadId: 'fake-thread-0', turnId: turn.result.turn.id } });
    expect((await f.until((m) => m.id === 4)).result).toEqual({});
    expect((await f.until((m) => m.method === 'turn/completed')).params.turn.status).toBe('interrupted');
    f.send({ id: 5, method: 'turn/start', params: { threadId: 'fake-thread-0' } });
    const req = await f.until((m) => m.method === 'item/fileChange/requestApproval');
    f.send({ id: req.id, result: { decision: 'decline' } });
    const done = await f.until((m) => m.method === 'item/completed' && m.params.item.type === 'fileChange');
    expect(done.params.item.status).toBe('declined');
    f.p.kill();
  });
  it('limit fails the turn; resume of an unknown thread errors; rate + account/read work', async () => {
    const f = start({ turns: [[{ rate: { five: 42, week: 7 } }, { limit: true }]] });
    writeFileSync(join(f.dir, 'state.json'), JSON.stringify({ account: { account: { email: 'e' } }, limits: { rateLimits: {} } }));
    f.send({ id: 1, method: 'initialize', params: {} });
    f.send({ id: 2, method: 'thread/resume', params: { threadId: 'nope' } });
    expect((await f.until((m) => m.id === 2)).error).toEqual({ code: -32600, message: 'thread not found' });
    f.send({ id: 3, method: 'thread/start', params: {} });
    f.send({ id: 4, method: 'turn/start', params: { threadId: 'fake-thread-0' } });
    const rl = await f.until((m) => m.method === 'account/rateLimits/updated');
    expect(rl.params.rateLimits.primary.usedPercent).toBe(42);
    expect(rl.params.rateLimits.secondary.windowDurationMins).toBe(10080);
    const done = await f.until((m) => m.method === 'turn/completed');
    expect(done.params.turn).toMatchObject({ status: 'failed', error: { message: "You've hit your usage limit" } });
    f.send({ id: 5, method: 'thread/resume', params: { threadId: 'fake-thread-0' } });
    expect((await f.until((m) => m.id === 5)).result.thread.id).toBe('fake-thread-0');
    f.p.kill();
  });
  it('answers account/read from $CODEX_HOME/state.json and login exits 0', async () => {
    const dir = tmpDir('af-fcx-home-');
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ account: { account: { email: 'e' } }, limits: { x: 1 } }));
    const f = start({ turns: [] }, { CODEX_HOME: dir });
    f.send({ id: 1, method: 'initialize', params: {} });
    f.send({ id: 2, method: 'account/read', params: {} });
    f.send({ id: 3, method: 'account/rateLimits/read' });
    expect((await f.until((m) => m.id === 2)).result).toEqual({ account: { email: 'e' } });
    expect((await f.until((m) => m.id === 3)).result).toEqual({ x: 1 });
    f.p.kill();
    const code = await new Promise((r) => spawn(process.execPath, [FAKE_CODEX, 'login']).on('exit', r));
    expect(code).toBe(0);
  });
  it('FAKE_CODEX_HOME is the home when CODEX_HOME is unset (CODEX_HOME wins)', async () => {
    const a = tmpDir('af-fcx-home-'); const b = tmpDir('af-fcx-home-');
    writeFileSync(join(a, 'state.json'), JSON.stringify({ account: { account: { email: 'a' } }, limits: {} }));
    writeFileSync(join(b, 'state.json'), JSON.stringify({ account: { account: { email: 'b' } }, limits: {} }));
    const f = start({ turns: [] }, { FAKE_CODEX_HOME: a });
    f.send({ id: 1, method: 'account/read', params: {} });
    expect((await f.until((m) => m.id === 1)).result).toEqual({ account: { email: 'a' } });
    f.p.kill();
    const g = start({ turns: [] }, { FAKE_CODEX_HOME: a, CODEX_HOME: b });
    g.send({ id: 1, method: 'account/read', params: {} });
    expect((await g.until((m) => m.id === 1)).result).toEqual({ account: { email: 'b' } });
    g.p.kill();
  });
  it('rejectStart makes turn/start answer a JSON-RPC error; fail fails the turn with that text', async () => {
    const f = start({ turns: [[{ rejectStart: 'nope' }], [{ fail: 'boom' }]] });
    f.send({ id: 1, method: 'initialize', params: {} });
    f.send({ id: 2, method: 'thread/start', params: {} });
    f.send({ id: 3, method: 'turn/start', params: { threadId: 'fake-thread-0' } });
    expect((await f.until((m) => m.id === 3)).error).toEqual({ code: -32603, message: 'nope' });
    f.send({ id: 4, method: 'turn/start', params: { threadId: 'fake-thread-0' } });
    const done = await f.until((m) => m.method === 'turn/completed');
    expect(done.params.turn).toMatchObject({ status: 'failed', error: { message: 'boom' } });
    f.p.kill();
  });
});
