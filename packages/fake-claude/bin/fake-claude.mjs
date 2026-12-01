#!/usr/bin/env node
// Scripted stand-in for `claude -p --input-format stream-json --output-format stream-json` used in tests.
import { readFileSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

const authHome = process.env.CLAUDE_CONFIG_DIR ?? process.env.FAKE_CLAUDE_HOME ?? null;
const authFile = authHome ? join(authHome, 'fake-auth.json') : null;
const readAuth = () => {
  if (!authFile) return { loggedIn: true, email: 'default@fake', plan: 'pro' };
  try { return JSON.parse(readFileSync(authFile, 'utf8')); } catch { return { loggedIn: false }; }
};
const writeAuth = (a) => { mkdirSync(authHome, { recursive: true }); writeFileSync(authFile, JSON.stringify(a)); };
if (argv[0] === 'auth') {
  const sub = argv[1];
  if (sub === 'status') {
    const a = readAuth();
    process.stdout.write(JSON.stringify({ loggedIn: !!a.loggedIn, authMethod: a.loggedIn ? 'claude.ai' : 'none',
      email: a.loggedIn ? a.email : undefined, subscriptionType: a.loggedIn ? a.plan : undefined, configDirectory: authHome }) + '\n');
  } else if (sub === 'login') {
    await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_LOGIN_DELAY ?? 300)));
    const prev = readAuth();
    writeAuth({ ...prev, loggedIn: true, email: process.env.FAKE_CLAUDE_LOGIN_EMAIL ?? `user-${basename(authHome ?? 'default')}@fake`, plan: 'pro' });
  } else if (sub === 'logout') {
    writeAuth({ ...readAuth(), loggedIn: false });
  }
  process.exit(0);
}

if (process.env.FAKE_CLAUDE_ARGV_FILE) appendFileSync(process.env.FAKE_CLAUDE_ARGV_FILE, JSON.stringify(argv) + '\n');
const scenario = process.env.FAKE_CLAUDE_SCENARIO ? JSON.parse(readFileSync(process.env.FAKE_CLAUDE_SCENARIO, 'utf8')) : { turns: [] };
const sessionId = arg('--resume') ?? randomUUID();
let permissionMode = arg('--permission-mode') ?? 'default';
// The daemon session this process belongs to (lets tests/e2e filter the control log per session).
const factorySession = (() => { try { return JSON.parse(arg('--mcp-config')).mcpServers.factory.env.FACTORY_SESSION ?? null; } catch { return null; } })();
if (process.env.FAKE_CLAUDE_ENV_FILE) appendFileSync(process.env.FAKE_CLAUDE_ENV_FILE, JSON.stringify({ session: factorySession, configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
  ...(process.env.FAKE_CLAUDE_ENV_KEYS ? { env: Object.fromEntries(process.env.FAKE_CLAUDE_ENV_KEYS.split(',').map((k) => [k, process.env[k] ?? null])) } : {}) }) + '\n');
const rejectedInfo = () => ({ status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour',
  unifiedWindows: { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { utilization: 0.5, resetsAt: Math.floor(Date.now() / 1000) + 86400 } } });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
let wake = null; // lets an interrupt cut a scripted sleep short
const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });

let mcp = null;
async function factory() {
  if (!mcp) {
    const cfg = JSON.parse(arg('--mcp-config')).mcpServers.factory;
    mcp = new Client({ name: 'fake-claude', version: '0' });
    await mcp.connect(new StdioClientTransport({ command: cfg.command, args: cfg.args, env: { ...process.env, ...cfg.env } }));
  }
  return mcp;
}
async function askPermission(tool_name, input, tool_use_id) {
  const res = await (await factory()).callTool({ name: 'permission', arguments: { tool_name, input, tool_use_id } }, undefined, { timeout: 86_400_000 });
  return JSON.parse(res.content[0].text);
}

let interrupted = false;
async function runTurn(text) {
  if (readAuth().limited) {
    out({ type: 'rate_limit_event', rate_limit_info: rejectedInfo(), session_id: sessionId });
    out({ type: 'result', subtype: 'success', session_id: sessionId, is_error: true, result: 'Claude AI usage limit reached',
      duration_ms: 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 } });
    return;
  }
  if (process.env.FAKE_CLAUDE_RATE_LIMIT) out({ type: 'rate_limit_event', rate_limit_info: JSON.parse(process.env.FAKE_CLAUDE_RATE_LIMIT), session_id: sessionId });
  const turn = scenario.turns.find((t) => new RegExp(t.match).test(text)) ?? { steps: [{ text: `echo: ${text}` }] };
  for (const step of turn.steps) {
    if (interrupted) break;
    if (step.sleep) await sleep(step.sleep);
    if (interrupted) break;
    if (step.crash) { process.stderr.write(`fake crash: ${step.crash}\n`); process.exit(3); }
    if (step.rateLimit) out({ type: 'rate_limit_event', rate_limit_info: step.rateLimit, session_id: sessionId });
    const parent = step.parent ?? null;
    if (step.status) {
      // Simulates the CLI switching mode on its own (e.g. after ExitPlanMode) — spec §2.
      if (typeof step.status.permissionMode === 'string') permissionMode = step.status.permissionMode;
      out({ type: 'system', subtype: 'status', session_id: sessionId, ...step.status });
    }
    if (step.text) out({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'text', text: step.text }] } });
    if (step.tool) {
      const { id, name } = step.tool;
      const input = JSON.parse(JSON.stringify(step.tool.input ?? {}).replaceAll('{{cwd}}', process.cwd()));
      out({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } });
      let result = step.tool.result ?? 'ok';
      let isError = false;
      if (step.tool.mcp) {
        // A factory MCP tool (reported line): call it like claude would and hand its reply back as the tool result.
        const r = await (await factory()).callTool({ name: name.replace(/^mcp__factory__/, ''), arguments: input });
        result = r.content?.[0]?.text ?? '';
        isError = r.isError === true;
      }
      if (step.tool.ask) {
        const r = await askPermission(name, input, id);
        if (r.behavior === 'deny') { result = r.message; isError = true; } else result = JSON.stringify(r.updatedInput);
      }
      out({ type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: isError }] } });
    }
  }
  out({ type: 'result', subtype: interrupted ? 'error_during_execution' : 'success', session_id: sessionId, is_error: interrupted,
    duration_ms: 5, total_cost_usd: 0.001, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0 } });
}

out({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), tools: [], model: 'fake' });
// Test hook (fix round 1 #3/#4): emit one raw line verbatim right after init, to simulate a stray or
// malformed line from the CLI — e.g. a control_response with an unknown request_id or a non-object
// response, or valid JSON that isn't an object at all (`null`, a bare number/string).
if (process.env.FAKE_CLAUDE_RAW_LINE) process.stdout.write(process.env.FAKE_CLAUDE_RAW_LINE + '\n');
const oneShot = (() => { const i = argv.indexOf('-p'); const v = i >= 0 ? argv[i + 1] : undefined; return v && !v.startsWith('-') ? v : null; })();
if (oneShot !== null) { await runTurn(oneShot); process.exit(0); }
let busy = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {
    if (process.env.FAKE_CLAUDE_IGNORE_INTERRUPT !== '1') {
      interrupted = true;
      wake?.();
    }
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });
    return;
  }
  // `initialize` (slash commands list): answered before the control log / error hooks below so tests that count
  // or fail set_permission_mode / apply_flag_settings requests are not affected. FAKE_CLAUDE_COMMANDS = JSON list
  // overrides the default; FAKE_CLAUDE_IGNORE_INITIALIZE=1 never answers it.
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    if (process.env.FAKE_CLAUDE_IGNORE_INITIALIZE === '1') return;
    const commands = process.env.FAKE_CLAUDE_COMMANDS ? JSON.parse(process.env.FAKE_CLAUDE_COMMANDS) : [
      { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>', builtin: true },
      { name: 'review', description: 'Review a pull request', argumentHint: '', builtin: true },
      { name: 'fake-skill', description: 'A skill of the fake CLI', argumentHint: '[topic]' },
    ];
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id,
      response: { commands, output_style: 'default', available_output_styles: ['default'] } } });
    return;
  }
  if (msg.type === 'control_request') {
    if (process.env.FAKE_CLAUDE_CONTROL_FILE) appendFileSync(process.env.FAKE_CLAUDE_CONTROL_FILE, JSON.stringify({ session: factorySession, request: msg.request }) + '\n');
    if (process.env.FAKE_CLAUDE_IGNORE_CONTROL === '1') return; // simulates a CLI that never answers
    const reply = (response) => out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
    const fail = (error) => out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error } });
    if (process.env.FAKE_CLAUDE_CONTROL_ERROR) { fail(process.env.FAKE_CLAUDE_CONTROL_ERROR); return; }
    const r = msg.request ?? {};
    if (r.subtype === 'set_permission_mode') {
      permissionMode = r.mode;
      reply({ mode: r.mode });
      out({ type: 'system', subtype: 'status', session_id: sessionId, permissionMode });
      return;
    }
    if (r.subtype === 'apply_flag_settings') { reply({}); return; }
    fail(`Unsupported control request: ${r.subtype}`);
    return;
  }
  if (msg.type !== 'user') return;
  const c = msg.message.content;
  const text = typeof c === 'string' ? c : c.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const images = Array.isArray(c) ? c.filter((b) => b.type === 'image').length : 0;
  if (process.env.FAKE_CLAUDE_INPUT_FILE) appendFileSync(process.env.FAKE_CLAUDE_INPUT_FILE, JSON.stringify({ text, images }) + '\n');
  // Reset synchronously, in the same tick the turn is scheduled — not inside
  // the deferred runTurn() body. A control_request for interrupt can arrive
  // in the same stdin read as this user line (e.g. a client that clicks
  // "stop" right after sending); readline then fires both 'line' events
  // synchronously before the microtask running runTurn() gets a turn. If the
  // reset lived in runTurn(), it would silently stomp the `interrupted =
  // true` already set by that racing interrupt handler, and since `wake` is
  // still null at that point (sleep() hasn't been called yet), the interrupt
  // would be lost entirely and the turn would run to completion unstoppably.
  interrupted = false;
  busy = busy.then(() => runTurn(text));
});
if (process.env.FAKE_CLAUDE_IGNORE_SIGTERM === '1') {
  // Simulates a hung CLI: ignores SIGTERM and stays alive after stdin closes.
  process.on('SIGTERM', () => {});
  rl.on('close', () => { setInterval(() => {}, 1000); });
} else {
  rl.on('close', async () => { await busy; await mcp?.close(); process.exit(0); });
}
