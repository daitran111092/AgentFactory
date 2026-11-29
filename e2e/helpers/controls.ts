// Reads what fake-claude recorded (argv per spawn, control requests per session) so the spec can assert on the
// real CLI contract — flags at spawn and stream-json control requests — not just on the UI.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { token } from './api.ts';

const jsonl = (name: string): any[] => {
  const file = join(process.env.E2E_DATA!, name);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

/** argv of every claude spawn for this daemon session, oldest first (matched through the MCP config's FACTORY_SESSION). */
export function argvFor(sessionId: string): string[][] {
  return (jsonl('fake-argv.jsonl') as string[][]).filter((argv) => {
    try { return JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers.factory.env.FACTORY_SESSION === sessionId; }
    catch { return false; }
  });
}

/** Control requests (minus interrupts) fake-claude received for this session, oldest first. */
export function controlsFor(sessionId: string): Record<string, unknown>[] {
  return jsonl('fake-control.jsonl').filter((c) => c.session === sessionId).map((c) => c.request);
}

export async function sessionByTitle(api: APIRequestContext, title: string): Promise<{ id: string; permissionMode: string; effort: string | null }> {
  const res = await api.get('/api/state', { headers: { authorization: `Bearer ${token()}` } });
  const s = ((await res.json()) as { sessions: { id: string; title: string; permissionMode: string; effort: string | null }[] })
    .sessions.find((x) => x.title === title);
  if (!s) throw new Error(`no session titled ${title}`);
  return s;
}

export const flag = (argv: string[], name: string): string | undefined =>
  argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
