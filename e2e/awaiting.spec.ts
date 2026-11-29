// 👋 awaiting approval e2e: a brainstorm turn that ends asking "ổn chưa?" shows the session waiting for you.
import { test, expect } from '@playwright/test';
import { addProject, createSession, token } from './helpers/m3.ts';
import { makeLineProject } from './helpers/line.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';

test('a brainstorm handed back for approval shows 👋 in the sidebar; the chip opens the chat', async ({ page, playwright }) => {
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const s = await createSession(api, { projectId: p.id, text: 'design the attach feature' });

  await page.goto(`/?token=${token()}`);

  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root); // an idle session's project starts collapsed
  const chip = page.getByTestId(`wf-chip-${s.id}`);
  await expect(chip).toHaveText('approve');
  await expect(chip).toHaveClass(/\bwait\b/);
  const hand = page.locator(`[data-session-id="${s.id}"] [data-testid="session-wave"]`);
  await expect(hand).toHaveText('👋');
  await expect(hand).toHaveAttribute('title', 'Bạn thấy thiết kế này ổn chưa?');
  await expect(hand).toHaveCSS('animation-name', 'wave');

  await chip.click();
  await expect(page.getByTestId('composer-input')).toBeVisible();
  await api.dispose();
});

test('a chat session (no superpowers) whose turn ends asking shows the waving 👋 by its title', async ({ page, playwright }) => {
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const s = await createSession(api, { projectId: p.id, text: 'check the release build' });

  await page.goto(`/?token=${token()}`);

  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  const hand = page.locator(`[data-session-id="${s.id}"] [data-testid="session-wave"]`);
  await expect(hand).toHaveText('👋');
  await expect(hand).toHaveAttribute('title', 'Bạn có muốn mình chạy release không?');
  await expect(hand).toHaveAttribute('aria-label', 'Needs your approval');
  await page.locator(`[data-session-id="${s.id}"]`).screenshot({ path: '/tmp/af-wave-row.png' });
  await api.dispose();
});
