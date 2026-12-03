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
