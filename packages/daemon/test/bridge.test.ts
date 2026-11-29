import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveBridge } from '../src/config.ts';

let server: http.Server | null = null;
afterEach(() => server?.close());

async function connect(env: Record<string, string>) {
  const b = resolveBridge();
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({ command: b.command, args: b.args, env: { ...process.env, ...env } as Record<string, string> }));
  return client;
}

describe('permission-bridge', () => {
  it('forwards the prompt with the token and returns the daemon answer after a delay', async () => {
    let seen: any = null;
    server = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen = { auth: req.headers.authorization, url: req.url, body: JSON.parse(body) };
        setTimeout(() => res.end(JSON.stringify({ behavior: 'allow', updatedInput: { command: 'ls' } })), 1500);
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as any).port;
    const client = await connect({ FACTORY_URL: `http://127.0.0.1:${port}`, FACTORY_TOKEN: 'tok', FACTORY_SESSION: 's1' });
    const res: any = await client.callTool({ name: 'permission', arguments: { tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' } });
    await client.close();
    expect(JSON.parse(res.content[0].text)).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } });
    expect(seen).toEqual({ auth: 'Bearer tok', url: '/internal/permission', body: { sessionId: 's1', toolName: 'Bash', input: { command: 'ls' }, toolUseId: 't1' } });
  });

  it('denies when the daemon is unreachable', async () => {
    const client = await connect({ FACTORY_URL: 'http://127.0.0.1:1', FACTORY_TOKEN: 't', FACTORY_SESSION: 's' });
    const res: any = await client.callTool({ name: 'permission', arguments: { tool_name: 'Bash', input: {} } });
    await client.close();
    expect(JSON.parse(res.content[0].text)).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/unreachable/) });
  });

  it('step / tasks / task post to /internal/report and surface a rejection as isError', async () => {
    const seen: any[] = [];
    server = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => (body += c));
      req.on('end', () => {
        const b = JSON.parse(body); seen.push({ url: req.url, auth: req.headers.authorization, body: b });
        res.end(JSON.stringify(b.tool === 'task' ? { ok: false, text: 'Rejected: unknown task T9' } : { ok: true, text: 'W1 "A" · build' }));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as any).port;
    const client = await connect({ FACTORY_URL: `http://127.0.0.1:${port}`, FACTORY_TOKEN: 'tok', FACTORY_SESSION: 's1' });
    const a: any = await client.callTool({ name: 'step', arguments: { step: 'build', title: 'A', new: true } });
    const b: any = await client.callTool({ name: 'tasks', arguments: { tasks: [{ id: 'T1', title: 'One' }] } });
    const c: any = await client.callTool({ name: 'task', arguments: { id: 'T9', state: 'done' } });
    await client.close();
    expect([a.isError, a.content[0].text]).toEqual([false, 'W1 "A" · build']);
    expect(b.isError).toBe(false);
    expect([c.isError, c.content[0].text]).toEqual([true, 'Rejected: unknown task T9']);
    expect(seen[0]).toEqual({ url: '/internal/report', auth: 'Bearer tok', body: { sessionId: 's1', tool: 'step', input: { step: 'build', title: 'A', new: true } } });
    expect(seen[1].body).toEqual({ sessionId: 's1', tool: 'tasks', input: { tasks: [{ id: 'T1', title: 'One' }] } });
  });

  it('a report while the daemon is unreachable is an error, not a crash', async () => {
    const client = await connect({ FACTORY_URL: 'http://127.0.0.1:1', FACTORY_TOKEN: 't', FACTORY_SESSION: 's' });
    const r: any = await client.callTool({ name: 'step', arguments: { step: 'brainstorm', title: 'A', new: true } });
    await client.close();
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/unreachable/);
  });

  it('projects / spawn_session / children / child_result call the spawn routes; 403 and 409 are readable errors', async () => {
    const seen: any[] = [];
    server = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
        const send = (code: number, o: unknown) => { res.statusCode = code; res.end(JSON.stringify(o)); };
        if (req.url === '/internal/projects') return send(200, [{ id: 'p1', name: 'P', path: '/p' }]);
        if (req.url === '/internal/spawn') {
          const b = JSON.parse(body);
          return b.prompt === 'no' ? send(403, { error: 'denied' }) : b.prompt === 'late' ? send(409, { error: 'expired' }) : send(201, { sessionId: 'c1', title: 'T' });
        }
        if (req.url!.startsWith('/internal/children')) return send(200, [{ id: 'c1', title: 'T' }]);
        if (req.url!.startsWith('/internal/child-result')) return send(req.url!.includes('childId=x') ? 403 : 200, req.url!.includes('childId=x') ? { error: 'Not a child of this session' } : { state: 'idle', lastError: null, text: 'done' });
        send(404, {});
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as any).port;
    const client = await connect({ FACTORY_URL: `http://127.0.0.1:${port}`, FACTORY_TOKEN: 'tok', FACTORY_SESSION: 's1' });
    const p: any = await client.callTool({ name: 'projects', arguments: {} });
    const sp: any = await client.callTool({ name: 'spawn_session', arguments: { projectId: 'p1', prompt: 'go', title: 'T' } });
    const no: any = await client.callTool({ name: 'spawn_session', arguments: { projectId: 'p1', prompt: 'no' } });
    const late: any = await client.callTool({ name: 'spawn_session', arguments: { projectId: 'p1', prompt: 'late' } });
    const ch: any = await client.callTool({ name: 'children', arguments: {} });
    const cr: any = await client.callTool({ name: 'child_result', arguments: { sessionId: 'c1' } });
    const bad: any = await client.callTool({ name: 'child_result', arguments: { sessionId: 'x' } });
    await client.close();
    expect(p.isError).toBe(false);
    expect(JSON.parse(p.content[0].text)).toEqual([{ id: 'p1', name: 'P', path: '/p' }]);
    expect(JSON.parse(sp.content[0].text)).toEqual({ sessionId: 'c1', title: 'T' });
    expect([no.isError, no.content[0].text]).toEqual([true, 'The user declined to create this session.']);
    expect(late.isError).toBe(true);
    expect(late.content[0].text).toMatch(/expired/);
    expect(JSON.parse(ch.content[0].text)).toEqual([{ id: 'c1', title: 'T' }]);
    expect(JSON.parse(cr.content[0].text)).toEqual({ state: 'idle', lastError: null, text: 'done' });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/not a child/);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/internal/projects', auth: 'Bearer tok' });
    expect(seen[1]).toEqual({ method: 'POST', url: '/internal/spawn', auth: 'Bearer tok', body: { sessionId: 's1', projectId: 'p1', prompt: 'go', title: 'T' } });
    expect(seen[4].url).toBe('/internal/children?sessionId=s1');
    expect(seen[5].url).toBe('/internal/child-result?sessionId=s1&childId=c1');
  });

  it('spawn_session while the daemon is unreachable is an error', async () => {
    const client = await connect({ FACTORY_URL: 'http://127.0.0.1:1', FACTORY_TOKEN: 't', FACTORY_SESSION: 's' });
    const r: any = await client.callTool({ name: 'spawn_session', arguments: { projectId: 'p', prompt: 'x' } });
    await client.close();
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/unreachable/);
  });
  it('spawn_sessions posts the batch to /internal/spawn-batch and maps 403/409/400', async () => {
    const seen: any[] = [];
    server = http.createServer((req, res) => {
      let body = ''; req.on('data', (c) => (body += c));
      req.on('end', () => {
        const b = JSON.parse(body); seen.push({ url: req.url, auth: req.headers.authorization, body: b });
        const t = b.sessions[0].title;
        if (t === 'no') { res.statusCode = 403; return res.end('{}'); }
        if (t === 'late') { res.statusCode = 409; return res.end('{}'); }
        if (t === 'bad') { res.statusCode = 400; return res.end(JSON.stringify({ error: 'unknown project p9' })); }
        res.statusCode = 201; res.end(JSON.stringify({ created: [{ index: 0, sessionId: 'c1', title: t }], skipped: [] }));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as any).port;
    const client = await connect({ FACTORY_URL: `http://127.0.0.1:${port}`, FACTORY_TOKEN: 'tok', FACTORY_SESSION: 's1' });
    const rows = (title: string) => [{ projectId: 'p1', title, prompt: 'go', items: ['A-1'] }, { projectId: 'p2', title: 'B', prompt: 'go' }];
    const ok: any = await client.callTool({ name: 'spawn_sessions', arguments: { sessions: rows('ok') } });
    const no: any = await client.callTool({ name: 'spawn_sessions', arguments: { sessions: rows('no') } });
    const late: any = await client.callTool({ name: 'spawn_sessions', arguments: { sessions: rows('late') } });
    const bad: any = await client.callTool({ name: 'spawn_sessions', arguments: { sessions: rows('bad') } });
    const one: any = await client.callTool({ name: 'spawn_sessions', arguments: { sessions: rows('x').slice(0, 1) } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    const many: any = await client.callTool({ name: 'spawn_sessions', arguments: { sessions: Array.from({ length: 11 }, () => rows('x')[0]) } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    await client.close();
    expect(ok.isError).toBe(false);
    expect(JSON.parse(ok.content[0].text).created[0].sessionId).toBe('c1');
    expect(seen[0]).toEqual({ url: '/internal/spawn-batch', auth: 'Bearer tok', body: { sessionId: 's1', sessions: rows('ok') } });
    expect([no.isError, no.content[0].text]).toEqual([true, 'The user declined to create these sessions.']);
    expect(late.content[0].text).toMatch(/expired/);
    expect(bad.content[0].text).toMatch(/unknown project p9/);
    expect(one.isError).toBe(true);
    expect(many.isError).toBe(true);
    expect(seen).toHaveLength(4); // 1 and 11 rows never reach the daemon
  });
});
