// Chat | File split e2e: in Chat mode the 📁 toggle shows the session's files beside the chat, so a file can be read
// while the conversation stays on screen; Ctrl/Cmd+P opens Quick Open in that panel without leaving Chat.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { addProject, createSession, token } from './helpers/m3.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';

test('files beside the chat: browse, read, quick open, all while the chat stays visible', async ({ page, playwright }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'af-e2e-split-')));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'README.md'), '# Split view\n\nRead me next to the chat.\n');
  writeFileSync(join(root, 'notes.txt'), 'side by side\n');
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  await createSession(api, { projectId: p.id, text: 'split: chat and files' });

  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.getByTestId('session-item').filter({ hasText: 'split: chat and files' }).click();

  const toggle = page.getByTestId('files-split-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('mode-chat')).toHaveAttribute('aria-pressed', 'true');

  const panel = page.getByTestId('chat-split-files');
  await panel.getByTestId('fs-row-README.md').click();
  await expect(panel.getByTestId('fs-md-view').getByRole('heading', { name: 'Split view' })).toBeVisible({ timeout: 15_000 });
  // The chat is still there, beside the file.
  await expect(page.locator('.chat-split-chat .desk-panes')).toBeVisible();
  await expect(page.locator('.chat-split-chat')).toContainText('split: chat and files');

  // Quick Open lands in the split panel; Chat mode stays.
  await page.keyboard.press('ControlOrMeta+p');
  await expect(page.getByTestId('mode-chat')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByTestId('quick-open-input')).toBeFocused();
  await panel.getByTestId('quick-open-input').fill('notes');
  await expect(panel.getByTestId('quick-open-item').first()).toHaveAttribute('data-path', 'notes.txt');
  await page.keyboard.press('Enter');
  await expect(panel.getByTestId('quick-open')).toHaveCount(0);
  await expect(panel.locator('.view-lines')).toContainText('side by side', { timeout: 15_000 });

  // Remembered across a reload; pressing again hides it.
  await page.reload();
  await expect(page.getByTestId('chat-split-files')).toBeVisible();
  await page.getByTestId('files-split-toggle').click();
  await expect(page.getByTestId('chat-split-files')).toHaveCount(0);
});

test('a tool card opens its file in the split; tasks column rail; narrow window stacks the files under the chat', async ({ page, playwright }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'af-e2e-split2-')));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, 'notes.txt'), 'side by side\n');
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  await createSession(api, { projectId: p.id, text: 'split: read notes' });

  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.getByTestId('session-item').filter({ hasText: 'split: read notes' }).click();
  await expect(page.getByTestId('chat-split-files')).toHaveCount(0);

  // The Read card's ↗ opens the split on that file (a cwd-relative path).
  const open = page.getByTestId('tool-open-file').first();
  await expect(open).toBeVisible({ timeout: 15_000 });
  await open.click();
  const panel = page.getByTestId('chat-split-files');
  await expect(panel.locator('.view-lines')).toContainText('side by side', { timeout: 15_000 });
  await expect(panel.locator('.fs-tab.is-active')).toContainText('notes.txt');
  // With the split on, the tasks column is a rail by default.
  await expect(page.getByTestId('right-rail')).toBeVisible();
  await page.screenshot({ path: 'test-results/split-wide.png' });

  // Icon buttons show a quick tooltip on hover (data-tip, drawn by CSS).
  await page.getByTestId('mark-done').hover();
  await expect.poll(() => page.getByTestId('mark-done').evaluate((el) => getComputedStyle(el, '::after').opacity)).toBe('1');

  // Hide the tree: the viewer takes the panel; bring it back.
  await panel.getByTestId('fs-tree-hide').click();
  await expect(panel.getByTestId('files-root')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/split-notree.png' });
  await panel.getByTestId('fs-tree-show').click();

  // Narrow window: the files panel goes under the chat, with a height handle.
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(panel).toHaveAttribute('data-stacked', 'true');
  await expect(panel.getByRole('separator', { name: /files panel height/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/split-stacked.png' });

  // Ctrl/Cmd+\ turns it off.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect(page.getByTestId('chat-split-files')).toHaveCount(0);
});
