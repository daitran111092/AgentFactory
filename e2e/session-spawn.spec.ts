// Session spawn e2e (spec 2026-11-28 session-spawn): a parent asks for a child session → the spawn card in the parent's
// chat → "Create & run" → the child shows in the sidebar (↳, family-colored dot) and in the parent's "Session con" strip →
// the child finishes → the parent's transcript gets the `[Agent Factory] Child session …` notice.
// The parent's spawn_session MCP call is played by POSTing /internal/spawn directly (what the factory MCP bridge does),
// held in the background until the card is answered, like the bridge's request.
import { test, expect, type APIRequestContext } from '@playwright/test';
import { addProject, createSession, token } from './helpers/m3.ts';
import { makeLineProject } from './helpers/line.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';
import { FAMILY_COLORS } from '../packages/ui/src/familyColors.ts';

const auth = () => ({ authorization: `Bearer ${token()}` });
type S = { id: string; state: string; parentId: string | null; familyColor: string | null };
const sessions = async (api: APIRequestContext): Promise<S[]> =>
  ((await (await api.get('/api/state', { headers: auth() })).json()) as { sessions: S[] }).sessions;

test('a spawned child shows ↳ + family dot and its chip, and its finish wakes the parent', async ({ page, playwright }) => {
  test.setTimeout(60_000);
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const parent = await createSession(api, { projectId: p.id, text: 'parent of the spawn demo' });
  // Idle before the page loads: a running session's project opens by default, then folds once idle (expandTop race).
  await expect.poll(async () => (await sessions(api)).find((s) => s.id === parent.id)?.state, { timeout: 10_000 }).toBe('idle');

  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.locator(`[data-session-id="${parent.id}"]`).click();
  await expect(page.getByTestId('composer-input')).toBeVisible();

  // The bridge's held request: resolves 201 only once the user answers the card. The child's prompt plays a plain
  // scenario turn with no subagent (not `^spawn`): a background subagent's hand-back grace would hold the notice back.
  const spawned = api.post('/internal/spawn', {
    headers: auth(), timeout: 45_000,
    data: { sessionId: parent.id, projectId: p.id, prompt: 'child task: count the files', title: 'Count files child' },
  });

  const card = page.getByTestId('chat-pending');
  await expect(card.getByTestId('spawn-title')).toHaveText('Count files child');
  await expect(card.getByTestId('spawn-project')).toHaveText(p.name);
  await card.getByTestId('spawn-create').click();

  const res = await spawned;
  expect(res.status()).toBe(201);
  const child = await res.json() as { sessionId: string; title: string };
  expect(child.title).toBe('Count files child');

  // Parent and child share one family color.
  const all = await sessions(api);
  const ps = all.find((s) => s.id === parent.id)!;
  const cs = all.find((s) => s.id === child.sessionId)!;
  expect(cs.parentId).toBe(parent.id);
  expect(ps.familyColor).toBeTruthy();
  expect(cs.familyColor).toBe(ps.familyColor);
  const color = FAMILY_COLORS[ps.familyColor!];

  // Sidebar: the child row is marked ↳ and its lit dot (running, then "done · review") wears the family color.
  const row = page.locator(`[data-session-id="${child.sessionId}"]`);
  await expect(row.locator('.side-child')).toHaveText('↳');
  await expect(row).toContainText('Count files child');
  await expect(row.locator('i.dot')).toHaveAttribute('style', new RegExp(`--dot-color:\\s*${color}`, 'i'));

  // The parent's "Session con" strip lists the child.
  const strip = page.getByTestId('children-strip');
  await expect(strip).toContainText('Session con');
  await expect(strip.getByTestId('child-chip')).toHaveCount(1);
  await expect(strip.getByTestId('child-chip')).toContainText('Count files child');

  // The child finishes (no subagents) → the parent receives the system notice with the child's answer.
  const notice = page.locator('.msg-system').filter({ hasText: '[Agent Factory] Child session "Count files child"' });
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(notice).toContainText(`(${p.name}, id ${child.sessionId}) finished.`);
  await expect(notice).toContainText('Child result: 2 files.');
  await api.dispose();
});
