// Session split e2e (spec 2026-11-28 session-split): the parent proposes a batch of child sessions (POST
// /internal/spawn-batch, what the factory MCP bridge does) → the "Chia thành 3 session" card → uncheck row 3 →
// "Create & run (2)" → 201 with 2 created + the unchecked row skipped → two ↳ children with the family dot + 2 strip chips.
import { test, expect, type APIRequestContext } from '@playwright/test';
import { addProject, createSession, token } from './helpers/m3.ts';
import { makeLineProject } from './helpers/line.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';
import { FAMILY_COLORS } from '../packages/ui/src/familyColors.ts';

const auth = () => ({ authorization: `Bearer ${token()}` });
type S = { id: string; state: string; parentId: string | null; familyColor: string | null };
const sessions = async (api: APIRequestContext): Promise<S[]> =>
  ((await (await api.get('/api/state', { headers: auth() })).json()) as { sessions: S[] }).sessions;

test('a batch split creates only the checked rows, as ↳ children with the family dot and chips', async ({ page, playwright }) => {
  test.setTimeout(60_000);
  const root = makeLineProject();
  const root2 = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const p2 = await addProject(api, root2);
  const parent = await createSession(api, { projectId: p.id, text: 'parent of the split demo' });
  // Idle before the page loads (expandTop race).
  await expect.poll(async () => (await sessions(api)).find((s) => s.id === parent.id)?.state, { timeout: 10_000 }).toBe('idle');

  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.locator(`[data-session-id="${parent.id}"]`).click();
  await expect(page.getByTestId('composer-input')).toBeVisible();

  // The bridge's held request: resolves 201 only once the user answers the card. Prompts avoid a leading "spawn".
  const batch = api.post('/internal/spawn-batch', {
    headers: auth(), timeout: 45_000,
    data: {
      sessionId: parent.id,
      sessions: [
        { projectId: p.id, title: 'Split A', prompt: 'child task: count the files', items: ['count', 'report'] },
        { projectId: p2.id, title: 'Split B', prompt: 'child task: count the files' },
        { projectId: p.id, title: 'Split C', prompt: 'child task: count the files' },
      ],
    },
  });

  const card = page.getByTestId('chat-pending');
  await expect(card.getByTestId('batch-title')).toHaveText('Split into 3 sessions');
  await expect(card.getByTestId('batch-row')).toHaveCount(3);
  await card.getByTestId('batch-include').nth(2).uncheck();
  await expect(card.getByTestId('batch-create')).toHaveText('Create & run (2)');
  await card.getByTestId('batch-create').click();

  const res = await batch;
  expect(res.status()).toBe(201);
  const body = await res.json() as { created: { index: number; sessionId: string; title: string }[]; skipped: { index: number; reason: string }[] };
  expect(body.created).toHaveLength(2);
  expect(body.created.map((c) => c.title)).toEqual(['Split A', 'Split B']);
  expect(body.skipped).toEqual([{ index: 2, reason: 'excluded by the user' }]);

  const all = await sessions(api);
  const ps = all.find((s) => s.id === parent.id)!;
  expect(ps.familyColor).toBeTruthy();
  const color = FAMILY_COLORS[ps.familyColor!];
  expect(all.some((s) => s.parentId === parent.id && s.id !== body.created[0].sessionId && s.id !== body.created[1].sessionId)).toBe(false);

  for (const c of body.created) {
    const cs = all.find((s) => s.id === c.sessionId)!;
    expect(cs.parentId).toBe(parent.id);
    expect(cs.familyColor).toBe(ps.familyColor);
    const row = page.locator(`[data-session-id="${c.sessionId}"]`);
    await expect(row.locator('.side-child')).toHaveText('↳');
    await expect(row).toContainText(c.title);
    await expect(row.locator('i.dot')).toHaveAttribute('style', new RegExp(`--dot-color:\\s*${color}`, 'i'));
  }

  const strip = page.getByTestId('children-strip');
  await expect(strip).toContainText('Session con');
  await expect(strip.getByTestId('child-chip')).toHaveCount(2);
  await api.dispose();
});
