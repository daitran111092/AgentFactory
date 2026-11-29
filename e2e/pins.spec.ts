// Pin messages e2e against the shared daemon + fake-claude (playwright.config.ts): pin an answer, keep it across a
// reload, read it in the right panel, jump back to it in a collapsed turn, unpin.
import { test, expect, type Page } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { token } from './helpers/m3.ts';

const project = () => process.env.E2E_PROJECT!;

async function openApp(page: Page) {
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
}

test('pin an answer, reopen it from the panel after more turns, jump to it, unpin', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('project-root').fill(project());
  await page.getByTestId('composer-input').fill('pins: list tasks');
  await page.getByTestId('composer-send').click();
  await expect(page.getByTestId('chat-title')).toHaveText('pins: list tasks');

  const answer = page.locator('.msg.assistant', { hasText: 'echo: pins: list tasks' });
  await expect(answer).toBeVisible();
  await answer.hover();
  await answer.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(page.getByTestId('rc-tab-pins')).toHaveText('Pinned 1');

  await page.getByTestId('composer-input').fill('pins: do task 1');
  await page.getByTestId('composer-input').press('Enter');
  await expect(page.getByText('echo: pins: do task 1')).toBeVisible();

  // The pin lives in the daemon: it survives a reload, where only the latest turn is expanded.
  await page.reload();
  await showSidebar(page);
  await page.getByTestId('session-item').filter({ hasText: 'pins: list tasks' }).click();
  await expect(page.getByText('echo: pins: do task 1')).toBeVisible();
  await expect(answer).toHaveCount(0);
  await page.getByTestId('rc-tab-pins').click();
  const panel = page.getByTestId('pins-panel');
  await expect(panel.getByText('echo: pins: list tasks')).toBeVisible();

  await panel.getByRole('button', { name: 'Go to' }).click();
  await expect(answer).toBeInViewport();

  await panel.getByRole('button', { name: 'Unpin' }).click();
  await expect(panel).toContainText('Nothing pinned');
  await expect(page.getByTestId('rc-tab-pins')).toHaveText('Pinned');
});
