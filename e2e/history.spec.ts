// History e2e: the transcript seeded in playwright.config.ts (a conversation "started in a terminal") is listed,
// previewed, and resumed into an app session — fake-claude must be spawned with `--resume old-1`.
import { test, expect } from '@playwright/test';
import { token } from './helpers/m3.ts';
import { argvFor, sessionByTitle } from './helpers/controls.ts';

test('History lists a Claude transcript from disk and resumes it with --resume', async ({ page, playwright }) => {
  await page.goto(`/?token=${token()}`);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-history').click();
  await expect(page.getByTestId('history-pane')).toBeVisible();

  const item = page.getByTestId('history-item').filter({ hasText: 'Refactor the risk service' });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.getByTestId('history-preview')).toContainText('Refactored RiskService.');

  await page.getByTestId('composer-input').fill('history: carry on');
  await page.getByTestId('composer-send').click();

  // The new session opens in Chat mode with the conversation's title.
  await expect(page.getByTestId('mode-chat')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('chat-title')).toHaveText('Refactor the risk service');

  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const s = await sessionByTitle(api, 'Refactor the risk service');
  await expect.poll(() => argvFor(s.id).length).toBeGreaterThan(0);
  const argv = argvFor(s.id)[0];
  expect(argv[argv.indexOf('--resume') + 1]).toBe('old-1');

  // Back in History, the conversation now shows as running in the app and offers to open it.
  await page.getByTestId('mode-history').click();
  await expect(item).toContainText('In app');
  await item.click();
  await expect(page.getByTestId('history-open-session')).toBeVisible();
  await api.dispose();
});
