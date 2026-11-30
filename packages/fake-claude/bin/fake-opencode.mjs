#!/usr/bin/env node
// Scripted ACP agent for OpenCodeRunner tests. Mirrors the subset of `opencode acp` the runner uses.
import { createInterface } from 'node:readline';
import { appendFileSync, readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
if (argv[0] === 'auth' && argv[1] === 'export') {
  process.stdout.write(process.env.FAKE_OPENCODE_AUTH ?? '[]');
  process.exit(0);
}
const scenario = process.env.FAKE_OPENCODE_SCENARIO ? JSON.parse(readFileSync(process.env.FAKE_OPENCODE_SCENARIO, 'utf8')) : { turns: [] };
const logFile = process.env.FAKE_OPENCODE_LOG ?? '';
const log = (o) => { if (logFile) appendFileSync(logFile, JSON.stringify(o) + '\n'); };
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const turns = Array.isArray(scenario.turns) ? scenario.turns : [];
let turn = 0;
let serverId = 1;
const pendingServer = new Map();
let current = null;                 // { id, cancelled }
const cancelWaiters = new Set();    // resolve a sleeping step on session/cancel
const sleep = (ms) => new Promise((resolve) => {
  if (current?.cancelled || ms <= 0) return resolve();
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); cancelWaiters.delete(done); resolve(); }
  cancelWaiters.add(done);
});
const stepDone = () => current?.cancelled === true;

function notify(update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: current?.sessionId ?? 'op-sess-0', update } });
}

function askPermission(toolCall, options) {
  const id = serverId++;
  return new Promise((resolve) => {
    pendingServer.set(id, resolve);
    send({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: current?.sessionId ?? 'op-sess-0', toolCall, options } });
  });
}

async function runTurn(id, params) {
  current = { id, sessionId: params.sessionId, cancelled: false };
  const steps = turns[turn++] ?? [];
  const toolNumber = { n: 0 };
  for (const s of steps) {
    if (stepDone()) break;
    if (typeof s.sleepMs === 'number') { await sleep(s.sleepMs); continue; }
    if (typeof s.think === 'string') { notify({ sessionUpdate: 'agent_thought_chunk', messageId: 'msg-think', content: { type: 'text', text: s.think } }); continue; }
    if (typeof s.say === 'string') {
      notify({ sessionUpdate: 'agent_message_chunk', messageId: `msg-${turn}-${Math.random().toString(36).slice(2)}`, content: { type: 'text', text: s.say } });
      continue;
    }
    if (s.usage) {
      notify({ sessionUpdate: 'usage_update', used: s.usage.used ?? 123, size: s.usage.size ?? 1000, ...(s.usage.cost !== undefined ? { cost: { amount: s.usage.cost, currency: 'USD' } } : {}) });
      continue;
    }
    if (s.tool) {
      const toolCallId = `call-${toolNumber.n++}`;
      const kind = s.kind ?? (s.tool === 'edit' ? 'edit' : 'execute');
      const toolCall = { toolCallId, name: s.tool, title: s.title ?? s.tool, kind, status: 'pending', rawInput: s.rawInput ?? { cwd: '/tmp' } };
      notify({ sessionUpdate: 'tool_call', ...toolCall });
      notify({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress', kind, title: toolCall.title, rawInput: s.rawInput ?? { command: s.command ?? 'ls' } });
      if (s.approve) {
        const answer = await askPermission({ ...toolCall, rawInput: s.rawInput ?? { command: s.command ?? 'ls' } }, [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ]);
        const selected = answer?.result?.outcome;
        if (selected?.outcome !== 'selected' || selected?.optionId === 'reject') {
          notify({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { error: 'denied' } });
          continue;
        }
      }
      notify({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: s.output ?? 'ok\n' } }],
        rawOutput: { metadata: { exit: s.exit ?? 0 } } });
      continue;
    }
    if (typeof s.reject === 'string') {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: s.reject } });
      current = null;
      return;
    }
  }
  if (current?.cancelled) {
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled', usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 } } });
  } else {
    const u = scenario.usage ?? { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 };
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: u } });
  }
  current = null;
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  log(m);
  if (typeof m.method !== 'string') {                  // a response to a permission request
    const p = pendingServer.get(m.id);
    if (p) { pendingServer.delete(m.id); p(m); }
    return;
  }
  switch (m.method) {
    case 'initialize':
      send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
      break;
    case 'session/new':
      send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'op-sess-0', configOptions: [] } });
      break;
    case 'session/resume':
      if (m.params?.sessionId === 'gone') send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'session not found' } });
      else send({ jsonrpc: '2.0', id: m.id, result: { configOptions: [] } });
      break;
    case 'session/set_mode':
    case 'session/set_config_option':
      send({ jsonrpc: '2.0', id: m.id, result: {} });
      break;
    case 'session/prompt':
      void runTurn(m.id, m.params);
      break;
    case 'session/cancel':
      if (current) current.cancelled = true;
      for (const w of [...cancelWaiters]) w();
      break;
    default:
      if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } });
  }
});
rl.on('close', () => process.exit(0));
