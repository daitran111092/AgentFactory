// Reported line e2e (spec reported-line §6): the agent reports its steps through the factory MCP tools.
import { test, expect } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { addProject, createSession, token } from './helpers/m3.ts';
import { makeLineProject } from './helpers/line.ts';

test('the main agent reports its line: brainstorm → spec → plan → tasks', async ({ page, playwright }) => {
  const root = makeLineProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  const s = await createSession(api, { projectId: p.id, text: 'report the line demo' });

  await page.goto(`/?token=${token()}`);

  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  const chip = page.getByTestId(`wf-chip-${s.id}`);
  await expect(chip).toHaveText('⚙ 1/2');

  await page.getByTestId('session-item').filter({ hasText: 'report the line demo' }).click();
  const tasks = page.getByTestId('task-list');
  await expect(page.getByTestId('rc-tab-tasks')).toHaveText('Tasks 1/2');
  await api.dispose();
});
