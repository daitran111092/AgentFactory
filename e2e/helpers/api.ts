// Thin wrappers over the real HTTP API so a spec can set up sessions without going through the UI.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext } from '@playwright/test';

export const token = (): string => readFileSync(join(process.env.E2E_DATA!, 'token'), 'utf8').trim();
const auth = () => ({ authorization: `Bearer ${token()}` });

export async function addProject(api: APIRequestContext, root: string): Promise<{ id: string; name: string }> {
  const res = await api.post('/api/projects', { headers: auth(), data: { root } });
  if (!res.ok()) throw new Error(`POST /api/projects → ${res.status()} ${await res.text()}`);
  return res.json();
}

export async function createSession(api: APIRequestContext, body: { projectId: string; text: string }): Promise<{ id: string }> {
  const res = await api.post('/api/sessions', { headers: auth(), data: body });
  if (!res.ok()) throw new Error(`POST /api/sessions → ${res.status()} ${await res.text()}`);
  return res.json();
}

/** Pending question interactions whose payload mentions `text`. */
export async function pendingQuestions(api: APIRequestContext, text: string): Promise<number> {
  const res = await api.get('/api/state', { headers: auth() });
  const snap = await res.json() as { interactions: { kind: string; payload: unknown }[] };
  return snap.interactions.filter((i) => i.kind === 'question' && JSON.stringify(i.payload).includes(text)).length;
}
