// Captures the README screenshots into docs/images/. See shots.config.ts for the demo daemon + relay.
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OUT = resolve(import.meta.dirname, '../../docs/images');
const home = process.env.AF_DEMO_HOME!;
const proj = (n: string) => join(home, 'Projects', n);
const token = () => readFileSync(join(process.env.AF_DEMO_DATA!, 'token'), 'utf8').trim();

let api: APIRequestContext;
const ids: Record<string, string> = {};

async function post(path: string, body: unknown) {
  const r = await api.post(path, { data: body });
  expect(r.ok(), `${path}: ${await r.text()}`).toBeTruthy();
  return r.json();
}
async function patch(path: string, body: unknown) {
  const r = await api.patch(path, { data: body });
  expect(r.ok(), `${path}: ${await r.text()}`).toBeTruthy();
  return r.json();
}
async function session(project: string, text: string) {
  const s = await post('/api/sessions', { projectId: ids[project], text });
  ids[text] = s.id;
  return s.id as string;
}
const shot = (page: Page, name: string, opts: Parameters<Page['screenshot']>[0] = {}) =>
  page.screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 85, ...opts });
const card = (page: Page) => page.getByTestId('chat-pending');
const cardShot = (page: Page, name: string) => card(page).screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 88 });

async function openApp(page: Page, theme = 'hud') {
  await page.addInitScript((t) => localStorage.setItem('af.theme', t), theme);
  await page.goto(`/?token=${token()}`);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  const toggle = page.getByTestId('sidebar-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}
async function openSession(page: Page, title: string) {
  await page.getByTestId('session-item').filter({ hasText: title }).first().click();
  await expect(page.getByTestId('chat-title')).toContainText(title.slice(0, 20));
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token()}` } });
  for (const n of ['storefront', 'orders-api', 'mobile-app']) ids[n] = (await post('/api/projects', { root: proj(n) })).id;
  const g = await post(`/api/projects/${ids.storefront}/groups`, { name: 'Checkout v2' });
  await session('orders-api', 'Work through the Q4 backlog');
  await session('mobile-app', 'Fix the flaky login test');
  await session('orders-api', 'Pick a database for the orders API');
  await session('storefront', 'Review the pull request #42');
  await session('storefront', 'Ship the release notes page');
  await session('storefront', 'Plan the checkout refactor');
  await session('storefront', 'Run the full test suite');
  await session('storefront', 'Add a dark mode toggle to the storefront');
  await new Promise((r) => setTimeout(r, 3000));
  for (const t of ['Plan the checkout refactor', 'Run the full test suite']) await patch(`/api/sessions/${ids[t]}`, { groupId: g.id });
  await patch(`/api/sessions/${ids['Review the pull request #42']}`, { inReview: true });
});

test('desktop shots', async ({ page }) => {
  await openApp(page);
  await openSession(page, 'Add a dark mode toggle');
  await expect(page.getByText('All 12 theme tests pass')).toBeVisible();
  await shot(page, 'hero');

  await openSession(page, 'Run the full test suite');
  await expect(page.getByTestId('chat-pending').getByTestId('inbox-card')).toBeVisible();
  await cardShot(page, 'permission');

  await openSession(page, 'Pick a database');
  await expect(page.getByTestId('chat-pending').getByTestId('inbox-card')).toBeVisible();
  await cardShot(page, 'question');
  await shot(page, 'sidebar', { clip: { x: 0, y: 50, width: 260, height: 600 } });

  await openSession(page, 'Plan the checkout refactor');
  await expect(page.getByTestId('plan-body')).toBeVisible();
  await cardShot(page, 'plan');

  await openSession(page, 'Ship the release notes');
  await expect(page.getByText('working on the release notes page')).toBeVisible();
  await shot(page, 'tasks', { clip: { x: 260, y: 50, width: 1180, height: 560 } });

  // Split work into child sessions: the factory MCP's spawn_sessions call, held until the card is answered.
  await openSession(page, 'Work through the Q4 backlog');
  const batch = api.post('/internal/spawn-batch', { timeout: 60_000, data: { sessionId: ids['Work through the Q4 backlog'], sessions: [
    { projectId: ids['mobile-app'], title: 'Mobile: offline cart', prompt: 'Fix the flaky login test, then add an offline cart', items: ['MOB-12 offline cart', 'MOB-15 flaky login test'] },
    { projectId: ids['orders-api'], title: 'API: refunds endpoint', prompt: 'Review the pull request for refunds', items: ['API-31 refunds endpoint', 'API-33 idempotency keys'] },
    { projectId: ids.storefront, title: 'Web: wishlist page', prompt: 'Review the pull request for the wishlist', items: ['WEB-88 wishlist page'] },
  ] } });
  await expect(page.getByTestId('chat-pending').getByTestId('batch-row').first()).toBeVisible();
  await cardShot(page, 'split');
  await page.getByTestId('batch-create').click();
  expect((await batch).status()).toBe(201);
  await expect(page.getByTestId('children-strip')).toBeVisible();
  await page.waitForTimeout(2500);
  await shot(page, 'children');

  // Files: tree + Monaco editor, rendered Markdown, Quick Open.
  await openSession(page, 'Add a dark mode toggle');
  await page.getByTestId('mode-files').click();
  const expand = async (dir: string, child: string) => {
    await expect(async () => {
      if (!(await page.getByTestId(`fs-row-${child}`).isVisible())) await page.getByTestId(`fs-row-${dir}`).click();
      await expect(page.getByTestId(`fs-row-${child}`)).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 20_000 });
  };
  await expand('src', 'src/components');
  await expand('src/components', 'src/components/ThemeToggle.tsx');
  await expand('src/checkout', 'src/checkout/totals.ts');
  await page.getByTestId('fs-row-src/components/ThemeToggle.tsx').click();
  await expect(page.locator('.monaco-editor').first()).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'files');
  await page.getByTestId('fs-row-README.md').click();
  await expect(page.getByTestId('fs-md-view').getByRole('heading', { name: 'Storefront' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(800);
  await page.keyboard.press('ControlOrMeta+p');
  await page.getByTestId('quick-open-input').fill('totals');
  await expect(page.getByTestId('quick-open-item').first()).toBeVisible();
  await shot(page, 'quick-open');
  await page.keyboard.press('Escape');
  await page.getByTestId('mode-chat').click();

  // Terminal next to the chat.
  await page.getByTestId('terminal-toggle').click();
  await expect(page.getByTestId('terminal-xterm')).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByTestId('terminal-xterm').click();
  await page.keyboard.type('ls src && cat package.json\n');
  await page.waitForTimeout(1500);
  await shot(page, 'terminal');
  await page.getByTestId('terminal-toggle').click();

  // MCP servers of this project + global.
  await page.getByTestId('mcp-toggle').click();
  await expect(page.getByTestId('mcp-pop')).toBeVisible();
  await page.waitForTimeout(800);
  await shot(page, 'mcp', { clip: { x: 940, y: 0, width: 500, height: 170 } });
  await page.getByTestId('mcp-toggle').click();
  await expect(page.getByTestId('mcp-pop')).toBeHidden();

  // Accounts dock popover.
  await page.getByTestId('account-dock').hover();
  await page.waitForTimeout(800);
  await shot(page, 'accounts', { clip: { x: 1120, y: 560, width: 320, height: 340 } });
  await page.mouse.move(700, 400);

  // Desks: three sessions on one screen (Cmd/Ctrl+click opens beside), a second Desk tab in the top bar.
  const row = (title: string) => page.getByTestId('session-item').filter({ hasText: title }).first();
  await row('Ship the release notes').click({ modifiers: ['ControlOrMeta'] });
  await row('Pick a database').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByTestId('desk-pane')).toHaveCount(3);
  const rename = async (i: number, name: string) => {
    await page.getByTestId('desk-tab').nth(i).dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
  };
  await rename(0, 'Release');
  await page.getByTestId('desk-new').click();
  await rename(1, 'Backend');
  await page.getByTestId('desk-tab').first().click();
  await expect(page.getByTestId('desk-pane')).toHaveCount(3);
  await page.waitForTimeout(1500);
  await shot(page, 'desks');
});

test('skins', async ({ page }) => {
  for (const theme of ['shapez', 'jinx', 'yone', 'strange']) {
    await openApp(page, theme);
    await openSession(page, 'Add a dark mode toggle');
    await expect(page.getByText('All 12 theme tests pass')).toBeVisible();
    await page.waitForTimeout(1200);
    await shot(page, `skin-${theme}`);
  }
});

test('phone', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto(`${process.env.AF_DEMO_RELAY}/?token=${process.env.AF_DEMO_PHONE_TOKEN}`);
  await expect(page.getByText('Add a dark mode toggle').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1000);
  await shot(page, 'phone-list');
  await page.getByText('Pick a database').first().click();
  await page.waitForTimeout(2000);
  await shot(page, 'phone-question');
  await page.goBack().catch(() => {});
  await page.goto(`${process.env.AF_DEMO_RELAY}/?token=${process.env.AF_DEMO_PHONE_TOKEN}`);
  await page.getByText('Add a dark mode toggle').first().click();
  await page.waitForTimeout(2000);
  await shot(page, 'phone-chat');
  // New session straight from the phone (the + on a project header).
  await page.goto(`${process.env.AF_DEMO_RELAY}/?token=${process.env.AF_DEMO_PHONE_TOKEN}`);
  await page.getByTestId('p-new').first().click();
  await page.locator('textarea').first().fill('Add a share button to the wishlist page');
  await page.waitForTimeout(1200);
  await shot(page, 'phone-new', { clip: { x: 0, y: 0, width: 390, height: 320 } });
  await ctx.close();
});
