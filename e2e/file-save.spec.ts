// Editable files e2e: type into Monaco in the 📁 panel, Cmd/Ctrl+S → the ● goes away and the file on disk has the edit.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { addProject, createSession, token } from './helpers/m3.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';

test('editing a file in the viewer and pressing Cmd/Ctrl+S writes it to disk', async ({ page, playwright }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'af-e2e-save-')));
  const file = join(root, 'notes.txt');
  writeFileSync(file, 'alpha\n');
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  await createSession(api, { projectId: p.id, text: 'save: edit a file' });

  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.getByTestId('session-item').filter({ hasText: 'save: edit a file' }).click();

  await page.getByTestId('mode-files').click();
  await page.getByTestId('fs-row-notes.txt').click();
  const lines = page.locator('.view-lines');
  await expect(lines).toContainText('alpha', { timeout: 15_000 });

  await lines.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('beta-edit');
  const dirty = page.locator('.fs-tab-dirty');
  await expect(dirty).toBeVisible();
  expect(readFileSync(file, 'utf8')).toBe('alpha\n'); // nothing written before saving

  await page.keyboard.press('ControlOrMeta+s');
  await expect(dirty).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => readFileSync(file, 'utf8')).toContain('beta-edit');
  expect(readFileSync(file, 'utf8')).toContain('alpha');
  await api.dispose();
});
