// Codex session e2e against the second daemon (port 4899, playwright.config.ts) wired to fake-codex:
// pick Codex in "Session mới", approve a command, see its tool row + answer, then send a second turn.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { showSidebar } from './helpers/sidebar.ts';

test.use({ baseURL: 'http://127.0.0.1:4899' });
const token = () => readFileSync(join(process.env.E2E_CODEX_DATA!, 'token'), 'utf8').trim();

test('Codex session: approve a command, see result and answer, send a second turn', async ({ page }) => {
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await page.getByTestId('project-root').fill(process.env.E2E_CODEX_PROJECT!);
  await page.getByRole('radio', { name: 'Codex' }).click();
  await page.getByTestId('composer-input').fill('codex e2e');
  await page.getByRole('button', { name: 'Bắt đầu' }).click();
  await expect(page.getByTestId('chat-title')).toContainText('codex e2e');
  const card = page.getByTestId('chat-pending').getByTestId('inbox-card');
  await expect(card).toContainText('ls');
  await page.getByTestId('chat-pending').getByTestId('allow').click();
  await expect(page.getByTestId('inbox-card')).toHaveCount(0);
  await expect(page.getByTestId('tool-card').first()).toContainText('ls');
  await expect(page.getByText('done', { exact: true })).toBeVisible();
  await expect(page.getByTestId('chat-head')).toHaveAttribute('data-state', 'idle');
  await page.getByTestId('composer-input').fill('again');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByText('second answer')).toBeVisible();
  await expect(page.getByTestId('chat-head')).toHaveAttribute('data-state', 'idle');
});
