// Desks e2e (spec 2026-11-29 desks): Cmd/Ctrl+click a sidebar row → two panes side by side; each pane has its own
// composer/transcript; the outer divider resizes; "+" makes a second Desk (one empty pane); the Desk tabs switch back;
// the layout survives a reload (localStorage af.desks.v1).
import { test, expect } from '@playwright/test';
import { addProject, createSession, token } from './helpers/m3.ts';
import { makeLineProject } from './helpers/line.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';

test('split into two panes, send in one, resize, new Desk, switch tabs, reload', async ({ page, playwright }) => {
  test.setTimeout(90_000);
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const a = await createSession(api, { projectId: p.id, text: 'desk session alpha' });
  const b = await createSession(api, { projectId: p.id, text: 'desk session bravo' });

  await page.addInitScript(() => {
    if (!sessionStorage.getItem('af-desks-cleared')) { localStorage.removeItem('af.desks.v1'); sessionStorage.setItem('af-desks-cleared', '1'); }
  });
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);

  await page.locator(`[data-session-id="${a.id}"]`).click();
  await expect(page.getByTestId('desk-pane')).toHaveCount(1);
  await expect(page.getByTestId('desk-tab')).toHaveCount(1);

  // Tag pane A's transcript DOM: it must survive the split (no remount → no refetch, scroll kept).
  await page.getByTestId('desk-pane').first().evaluate((el) => { (el.firstElementChild as HTMLElement & { _keep?: number })._keep = 1; });
  await page.locator(`[data-session-id="${b.id}"]`).click({ modifiers: ['ControlOrMeta'] });
  const panes = page.getByTestId('desk-pane');
  await expect(panes).toHaveCount(2);
  expect(await panes.nth(0).evaluate((el) => (el.firstElementChild as HTMLElement & { _keep?: number })._keep)).toBe(1);
  const box0 = (await panes.nth(0).boundingBox())!;
  const box1 = (await panes.nth(1).boundingBox())!;
  expect(box1.x).toBeGreaterThan(box0.x);

  // Send in pane 1 only.
  await panes.nth(1).getByTestId('composer-input').fill('hello B');
  await panes.nth(1).getByTestId('composer-send').click();
  await expect(panes.nth(1)).toContainText('hello B');
  await expect(panes.nth(0)).not.toContainText('hello B');

  // Drag the outer divider 100px right → pane 0 grows.
  const w0 = (await panes.nth(0).boundingBox())!.width;
  const div = (await page.getByTestId('desk-divider-outer').boundingBox())!;
  const cx = div.x + div.width / 2, cy = div.y + div.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 50, cy, { steps: 5 });
  await page.mouse.move(cx + 100, cy, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await panes.nth(0).boundingBox())!.width).toBeGreaterThan(w0 + 50);

  // New Desk → one empty pane; Desk 1 tab → both panes back.
  await page.getByTestId('desk-new').click();
  await expect(page.getByTestId('desk-tab')).toHaveCount(2);
  await expect(panes).toHaveCount(1);
  await expect(panes.first().getByTestId('chat-title')).toHaveCount(0); // empty pane: no session open
  await page.getByTestId('desk-tab').nth(0).click();
  await expect(panes).toHaveCount(2);

  // Reload: still 2 Desks, Desk 1 has 2 panes.
  await page.reload();
  await expect(page.getByTestId('desk-tab')).toHaveCount(2);
  await expect(page.getByTestId('desk-tab').nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(panes).toHaveCount(2);
  await api.dispose();
});

test('an empty pane in a short split still reaches its composer and "Start" by scrolling', async ({ page, playwright }) => {
  test.setTimeout(60_000);
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const a = await createSession(api, { projectId: p.id, text: 'short pane session' });

  await page.setViewportSize({ width: 1280, height: 560 });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('af-desks-cleared')) { localStorage.removeItem('af.desks.v1'); sessionStorage.setItem('af-desks-cleared', '1'); }
  });
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.locator(`[data-session-id="${a.id}"]`).click();

  const panes = page.getByTestId('desk-pane');
  await expect(panes).toHaveCount(1);
  await panes.first().getByRole('button', { name: 'Split down' }).click();
  await expect(panes).toHaveCount(2);
  const empty = panes.nth(1);
  const form = empty.locator('.panel-page');
  // The form is taller than the pane: it scrolls inside the pane instead of being clipped.
  expect(await form.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const start = empty.getByRole('button', { name: 'Start' });
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport();
  const paneBox = (await empty.boundingBox())!, btn = (await start.boundingBox())!;
  expect(btn.y + btn.height).toBeLessThanOrEqual(paneBox.y + paneBox.height + 1);
  await empty.getByTestId('composer-input').fill('typed in a short pane');
  await expect(empty.getByTestId('composer-input')).toHaveValue('typed in a short pane');
  await api.dispose();
});
