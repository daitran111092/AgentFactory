// Session Line e2e (spec session-line §7): brainstorm → spec → plan → build → finish → release, one rocket.
import { test, expect } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { addProject, createSession, token } from './helpers/m3.ts';
import { makeLineProject, writeLineLedger } from './helpers/line.ts';

test('a superpowers session walks its line from idea to a released rocket', async ({ page, playwright }) => {
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const s = await createSession(api, { projectId: p.id, text: 'build the line demo' });

  await page.goto(`/?token=${token()}`);

  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  const chip = page.getByTestId(`wf-chip-${s.id}`);
  await expect(chip).toHaveText('⚙ 0/2');
  await expect(chip).toHaveClass(/\brun\b/);

  writeLineLedger(root, 'Task 1: complete (commits a..b, tests ok)\n');
  await expect(chip).toHaveText('⚙ 1/2');

  await page.getByTestId('session-item').filter({ hasText: 'build the line demo' }).click();
  await page.getByTestId('session-item').filter({ hasText: 'build the line demo' }).click();
  const tasks = page.getByTestId('task-list');
  await expect(page.getByTestId('rc-tab-tasks')).toHaveText('Tasks 1/2');
  await expect(tasks).toContainText('First');
  await expect(tasks).toContainText('Second');

  writeLineLedger(root, 'Task 1: complete\nTask 2: complete\nFinal review clean\n');
  await expect(chip).toHaveText('🏁 Finish');
  await expect(page.getByTestId('rc-tab-tasks')).toHaveText('Tasks 2/2');
  await expect(chip).not.toHaveClass(/\brun\b/, { timeout: 20_000 }); // first turn (10 s sleep) has ended
  await page.getByTestId('composer-input').fill('ship the line demo');
  await page.getByTestId('composer-send').click();
  await expect(chip).toHaveText('🚀 1');
  await api.dispose();
});
