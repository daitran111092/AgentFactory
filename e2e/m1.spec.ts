import { test, expect, type Page } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const token = () => readFileSync(join(process.env.E2E_DATA!, 'token'), 'utf8').trim();
const project = () => process.env.E2E_PROJECT!;

async function openApp(page: Page) {
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByText('Đã kết nối')).toBeVisible();
}
async function newSession(page: Page, text: string) {
  // A fresh page load already lands on the "Session mới" composer (App.tsx's initial view
  // state), so no button click is needed here — the top "+ Session mới" button that used to
  // do this was removed (646fc6f) as redundant with the per-project "+ Session" buttons.
  await page.getByTestId('project-root').fill(project());
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-send').click();
  await expect(page.getByTestId('chat-title')).toHaveText(text.split('\n')[0]);
}
async function say(page: Page, text: string) {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}

test('the app has Chat and File only; a session sits right under its project', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'flat list');
  await expect(page.getByTestId('mode-chat')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('mode-files')).toBeVisible();
  await expect(page.getByTestId('mode-map')).toHaveCount(0);
  await expect(page.getByTestId('terminal-toggle')).toHaveCount(0);
  await expect(page.locator('.project-body > [data-testid="session-item"]').filter({ hasText: 'flat list' })).toBeVisible();
});

test('choosing a skin changes the app, survives a reload, and loads no character art', async ({ page }) => {
  const images: string[] = [];
  page.on('request', (r) => { if (r.resourceType() === 'image') images.push(r.url()); });
  await openApp(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'shapez');
  await page.getByTestId('theme-select').selectOption('strange');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'strange');
  await expect(page.getByTestId('strange-sparks')).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'strange');
  await page.getByTestId('theme-select').selectOption('spidey');
  await expect(page.getByTestId('strange-sparks')).toHaveCount(0);
  expect(images.filter((u) => /\.(?:png|jpe?g)/.test(u))).toEqual([]);
  await page.getByTestId('theme-select').selectOption('shapez');
});

test('chat round trip, reload keeps the session', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'hi there');
  await expect(page.getByText('echo: hi there')).toBeVisible();
  await expect(page.getByTestId('chat-state')).toHaveText('Rảnh');
  await page.reload();
  await showSidebar(page);
  await expect(page.getByTestId('session-item').filter({ hasText: 'hi there' })).toBeVisible();
});

// A pending question renders inside its session's chat (chat-pending).
const pending = (page: Page) => page.getByTestId('chat-pending');

test('permission prompt answered in the chat; second tab sees it disappear', async ({ page, context }) => {
  await openApp(page);
  await newSession(page, 'run tests please');
  const other = await context.newPage();
  await openApp(other);
  // The second tab opens the same session from the sidebar to see its pending question.
  await other.getByTestId('session-item').filter({ hasText: 'run tests please' }).click();
  await expect(pending(page).getByTestId('inbox-card')).toContainText('Bash');
  await expect(pending(other).getByTestId('inbox-card')).toContainText('pnpm test');
  await expect(page.getByTestId('chat-state')).toHaveText('Chờ bạn');
  await expect(page).toHaveTitle('(1) Agent Factory');
  await pending(page).getByTestId('allow').click();
  await expect(page.getByTestId('inbox-card')).toHaveCount(0);
  await expect(other.getByTestId('inbox-card')).toHaveCount(0);
  await expect(page.getByText('Tests finished.')).toBeVisible();
  await expect(page.getByTestId('tool-card').first()).toContainText('✓');
});

test('AskUserQuestion shows options and returns the choice', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'ask me something');
  await expect(pending(page).getByTestId('inbox-card')).toContainText('Tea or coffee?');
  await pending(page).getByTestId('option').filter({ hasText: 'Coffee' }).click();
  await expect(page.getByTestId('inbox-card')).toHaveCount(0);
  await page.getByTestId('tool-card').first().click();
  await expect(page.getByTestId('tool-card').first()).toContainText('Coffee');
});

test('denying with a reason marks the tool as failed', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'run tests again');
  await pending(page).getByTestId('deny-reason').fill('not now');
  await pending(page).getByTestId('deny').click();
  await page.getByTestId('tool-card').first().click();
  await expect(page.getByTestId('tool-card').first()).toContainText('not now');
  await expect(page.getByTestId('tool-card').first()).toContainText('✗');
});

test('stop interrupts a long turn', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'long task');
  await expect(page.getByTestId('chat-state')).toHaveText('Đang chạy');
  await page.getByTestId('stop-button').click();
  await expect(page.getByText('Lượt bị dừng')).toBeVisible({ timeout: 6000 });
  await expect(page.getByTestId('chat-state')).toHaveText('Rảnh');
  await say(page, 'still alive?');
  await expect(page.getByText('echo: still alive?')).toBeVisible();
});

test('a crashed session shows the error and can run again', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'boom now');
  await expect(page.getByTestId('chat-state')).toHaveText('Lỗi');
  await expect(page.getByText('claude process died')).toBeVisible();
  await page.getByRole('button', { name: 'Chạy lại' }).click();
  await expect(page.getByText('echo: Tiếp tục công việc đang dở.')).toBeVisible();
});

test('subagent work is nested under its spawn', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'spawn a helper');
  await expect(page.locator('.subagent-head')).toContainText('Explore');
  await expect(page.locator('.subagent .tool')).toContainText('RiskScore');
  await expect(page.getByText('Found 3 usages.')).toBeVisible();
});

test('pasting an image attaches it to the message', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'first');
  await page.getByTestId('composer-input').focus();
  await page.evaluate(async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([png], 'dot.png', { type: 'image/png' }));
    document.getElementById('composer-input')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('.thumbs img')).toHaveCount(1);
  await say(page, 'look at this');
  await expect(page.getByText('(kèm 1 ảnh)')).toBeVisible();
});

test('closing a session suspends it and the next message resumes it', async ({ page }) => {
  await openApp(page);
  await newSession(page, 'close me later');
  await expect(page.getByText('echo: close me later')).toBeVisible();
  await page.getByTestId('close-button').click();
  await expect(page.getByTestId('chat-state')).toHaveText('Tạm ngưng');
  await expect(page.getByTestId('close-button')).toHaveCount(0);
  await say(page, 'are you back?');
  await expect(page.getByText('echo: are you back?')).toBeVisible();
});

test('a rotated token shows the reconnect banner and a pasted link reconnects', async ({ page }) => {
  await page.goto('/?token=stale-token');
  await expect(page.getByTestId('reauth')).toContainText('Daemon đã khởi động lại');
  await page.getByTestId('reauth-input').fill(`Agent Factory ready: http://127.0.0.1:4898/?token=${token()}`);
  await page.getByTestId('reauth-submit').click();
  await expect(page.getByText('Đã kết nối')).toBeVisible();
  await expect(page.getByTestId('reauth')).toHaveCount(0);
});
