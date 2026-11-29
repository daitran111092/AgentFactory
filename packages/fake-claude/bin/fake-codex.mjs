#!/usr/bin/env node
// Scripted stand-in for `codex app-server` (JSON lines over stdio) used in tests. See docs/specs/2026-11-28-codex-sessions.md §2.
import { readFileSync, appendFileSync, writeFileSync, existsSync } from 'node:fs';
import readline from 'node:readline';

const argv = process.argv.slice(2);
if (argv[0] !== 'app-server') process.exit(0); // login / logout / anything else

const home = process.env.CODEX_HOME ?? process.env.FAKE_CODEX_HOME ?? 'DEFAULT'; // FAKE_CODEX_HOME = home of the default account (~/.codex), like FAKE_CLAUDE_HOME
const scenario = process.env.FAKE_CODEX_SCENARIO ? JSON.parse(readFileSync(process.env.FAKE_CODEX_SCENARIO, 'utf8')) : { turns: [] };
const stateFile = process.env.FAKE_CODEX_STATE ?? null;
let memState = { threads: [], turns: 0 }; // FAKE_CODEX_STATE unset ⇒ state lives as long as this process
const readState = () => { if (!stateFile) return memState; try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return { threads: [], turns: 0 }; } };
const writeState = (s) => { if (stateFile) writeFileSync(stateFile, JSON.stringify(s)); else memState = s; };
const homeState = existsSync(home + '/state.json') ? JSON.parse(readFileSync(home + '/state.json', 'utf8')) : null;

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const note = (method, params) => out({ method, params });
const thread = (id) => ({ id, cwd: process.cwd(), turns: [] });

let seq = 0, reqSeq = 1000, itemSeq = 0;
const pending = new Map(); // server-request id → resolve(decision)
let running = null;        // { threadId, turnId, interrupted, wake }

const askApproval = (method, params) => new Promise((resolve) => {
  const id = reqSeq++;
  pending.set(id, resolve);
  out({ id, method, params });
});
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); running.wake = () => { clearTimeout(t); r(); }; });
const usage = (n) => ({ inputTokens: n, cachedInputTokens: 0, outputTokens: n, totalTokens: 2 * n });

async function playTurn(threadId, turnId, steps) {
  const t0 = Date.now();
  const ctx = { threadId, turnId };
  let status = 'completed', error = null;
  note('turn/started', { threadId, turn: { id: turnId } });
  for (const step of steps) {
    if (running.interrupted) break;
    const itemId = `item-${itemSeq++}`;
    if ('say' in step) {
      const item = { type: 'agentMessage', id: itemId, text: step.say, phase: 'final_answer' };
      note('item/started', { ...ctx, item: { ...item, text: '' } });
      note('item/completed', { ...ctx, item });
    } else if ('cmd' in step) {
      const base = { type: 'commandExecution', id: itemId, command: step.cmd, cwd: process.cwd(), exitCode: null, aggregatedOutput: '' };
      note('item/started', { ...ctx, item: { ...base, status: 'inProgress' } });
      let decision = 'accept';
      if (step.approve) decision = await askApproval('item/commandExecution/requestApproval', { ...ctx, itemId, command: step.cmd, cwd: process.cwd(), reason: null });
      if (decision === 'decline' || decision === 'cancel') note('item/completed', { ...ctx, item: { ...base, status: 'declined' } });
      else {
        const exit = step.exit ?? 0;
        note('item/completed', { ...ctx, item: { ...base, status: exit === 0 ? 'completed' : 'failed', exitCode: exit, aggregatedOutput: step.output ?? '' } });
      }
    } else if ('patch' in step) {
      const base = { type: 'fileChange', id: itemId, changes: [{ path: step.patch, kind: { type: 'add' }, diff: '+fake\n' }] };
      note('item/started', { ...ctx, item: { ...base, status: 'inProgress' } });
      let decision = 'accept';
      if (step.approve) decision = await askApproval('item/fileChange/requestApproval', { ...ctx, itemId, reason: null });
      note('item/completed', { ...ctx, item: { ...base, status: decision === 'decline' || decision === 'cancel' ? 'declined' : 'completed' } });
    } else if ('sleepMs' in step) {
      await sleep(step.sleepMs);
    } else if ('fail' in step) {
      status = 'failed'; error = { message: step.fail };
      break;
    } else if (step.limit) {
      status = 'failed'; error = { message: "You've hit your usage limit" };
      break;
    } else if (step.rate) {
      note('account/rateLimits/updated', { rateLimits: { limitId: 'codex',
        primary: { usedPercent: step.rate.five, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 18000 },
        secondary: { usedPercent: step.rate.week, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 604800 } } });
    }
  }
  if (running.interrupted) status = 'interrupted';
  note('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: usage(10), last: usage(10) } });
  note('turn/completed', { threadId, turn: { id: turnId, status, error, durationMs: Date.now() - t0 } });
  running = null;
}

function handle(m) {
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(m) + '\n');
  if (m.method === undefined) { // response to one of our approval requests
    const r = pending.get(m.id);
    if (r) { pending.delete(m.id); r(m.result?.decision ?? 'cancel'); }
    return;
  }
  const reply = (result) => m.id !== undefined && out({ id: m.id, result });
  const fail = (code, message) => out({ id: m.id, error: { code, message } });
  switch (m.method) {
    case 'initialize': return reply({ userAgent: 'fake-codex', codexHome: home });
    case 'initialized': return;
    case 'account/read': return reply(homeState ? homeState.account : { account: null });
    case 'account/rateLimits/read': return homeState ? reply(homeState.limits) : fail(-32600, 'auth required');
    case 'thread/start': {
      const s = readState(); const id = `fake-thread-${s.threads.length}`;
      s.threads.push(id); writeState(s);
      reply({ thread: thread(id), model: 'fake' });
      return note('thread/started', { thread: thread(id) });
    }
    case 'thread/resume': {
      const id = m.params?.threadId;
      if (!readState().threads.includes(id)) return fail(-32600, 'thread not found');
      return reply({ thread: thread(id), model: 'fake' });
    }
    case 'turn/start': {
      const s = readState(); const n = s.turns ?? 0; s.turns = n + 1; writeState(s);
      const steps = scenario.turns?.[n] ?? [];
      if (steps[0] && 'rejectStart' in steps[0]) return fail(-32603, steps[0].rejectStart); // turn/start answered with an error
      const turnId = `turn-${seq++}`;
      running = { threadId: m.params?.threadId, turnId, interrupted: false, wake: null };
      reply({ turn: { id: turnId, status: 'inProgress', items: [] } });
      return void playTurn(m.params?.threadId, turnId, steps);
    }
    case 'turn/interrupt': {
      reply({});
      if (running) { running.interrupted = true; running.wake?.(); for (const [id, r] of pending) { pending.delete(id); r('cancel'); } }
      return;
    }
    default: if (m.id !== undefined) return fail(-32601, `method not found: ${m.method}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (l) => { try { handle(JSON.parse(l)); } catch { /* ignore garbage */ } })
  .on('close', () => process.exit(0)); // stdin closed ⇒ exit, even mid-sleepMs (like the real app-server)
