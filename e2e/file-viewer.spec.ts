// Read-only file viewer e2e against the real daemon + built UI + fake-claude: browse a session's project in the
// 📁 panel, see an ignored dir dimmed, watch a live file change arrive, use File mode's project picker and Ctrl/Cmd+P
// Quick Open, and check Monaco stays out of the main chunk.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, expect } from '@playwright/test';
import { addProject, createSession, token } from './helpers/api.ts';
import { expandTop, showSidebar } from './helpers/sidebar.ts';

function makeFilesProject(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'af-e2e-files-')));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(join(root, '.gitignore'), '.claude/settings.local.json\nnode_modules/\n');
  mkdirSync(join(root, '.claude'));
  writeFileSync(join(root, '.claude', 'settings.local.json'), '{"permissions":{"allow":["Bash(git status)"]}}');
  writeFileSync(join(root, 'package.json'), '{"name":"files-e2e"}');
  writeFileSync(join(root, 'README.md'), '# Xin chào\n');
  writeFileSync(join(root, 'page.html'), '<a href="#b">go</a><div style="height:3000px">filler</div><h2 id="b">B</h2>');
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'x', 'index.js'), 'module.exports = 1;\n');
  return root;
}

test('browse, dim ignored, live-update, File-mode picker, quick open, Monaco kept out of the main chunk', async ({ page, playwright }) => {
  const root = makeFilesProject();
  const api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:4898' });
  const p = await addProject(api, root);
  await createSession(api, { projectId: p.id, text: 'files: open viewer' });

  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByText('Đã kết nối')).toBeVisible();
  await page.getByTestId('mode-chat').click();
  await expandTop(page, root);
  await page.getByTestId('session-item').filter({ hasText: 'files: open viewer' }).click();

  await page.getByTestId('files-toggle').click();
  await page.getByTestId('fs-row-.claude').click();
  await page.getByTestId('fs-row-.claude/settings.local.json').click();
  const lines = page.locator('.view-lines');
  await expect(lines).toContainText('Bash(git status)', { timeout: 15_000 });
  await expect(page.getByTestId('fs-row-node_modules')).toHaveClass(/is-ignored/);

  // Live update: no click, the daemon pushes the change through /api/fs/ws.
  writeFileSync(join(root, '.claude', 'settings.local.json'), '{"permissions":{"allow":["Bash(git status)","Bash(ls)"]}}');
  await expect(lines).toContainText('Bash(ls)', { timeout: 5_000 });

  // Markdown opens rendered; the Mã toggle shows the source in Monaco.
  await page.getByTestId('fs-row-README.md').click();
  await expect(page.getByTestId('fs-md-view').getByRole('heading', { name: 'Xin chào' })).toBeVisible({ timeout: 15_000 });
  // ⛶ puts the rendered view into real browser fullscreen; clicking again leaves it.
  await page.getByTestId('fs-fullscreen').click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className ?? '')).toContain('fs-render');
  await expect(page.getByTestId('fs-full-name')).toHaveText('README.md');
  await page.getByTestId('fs-fullscreen').click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await page.getByTestId('fs-mode-code').click();
  await expect(page.locator('.view-lines')).toContainText('# Xin chào', { timeout: 15_000 });

  // HTML opens in a sandboxed frame; a fragment link scrolls inside the frame and never loads the app into it.
  await page.getByTestId('fs-row-page.html').click();
  const frame = page.frameLocator('[data-testid="fs-html-view"]');
  await expect(frame.getByText('go')).toBeVisible({ timeout: 15_000 });
  await frame.getByText('go').click();
  await expect(frame.getByRole('heading', { name: 'B' })).toBeInViewport();
  await expect(frame.locator('[data-testid="mode-files"]')).toHaveCount(0);

  // File mode with no session selected: pick a project.
  await page.locator('.project-node').filter({ hasText: basename(root) }).getByRole('button', { name: '+ Session' }).click();
  await page.getByTestId('mode-files').click();
  await expect(page.getByText('Chọn project để xem file')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: new RegExp(basename(root)) }).click();
  await expect(page.getByTestId('fs-row-package.json')).toBeVisible();

  // Quick Open: Ctrl/Cmd+P, type, Enter → the file opens as a kept tab. Git-ignored files are listed (only ignored
  // directories are not), so .claude/settings.local.json is findable.
  // Show package.json first, so `Bash(` below can only come from the Quick Open pick (the view state is per root
  // and already holds settings.local.json from the 📁 panel step).
  await page.getByTestId('fs-row-package.json').click();
  await expect(page.locator('.view-lines')).toContainText('files-e2e', { timeout: 15_000 });
  await page.keyboard.press('ControlOrMeta+p');
  await expect(page.getByTestId('quick-open-input')).toBeFocused();
  await page.getByTestId('quick-open-input').fill('settings.local');
  await expect(page.getByTestId('quick-open-item').first()).toHaveAttribute('data-path', '.claude/settings.local.json');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('quick-open')).toHaveCount(0);
  await expect(page.locator('.view-lines')).toContainText('Bash(', { timeout: 15_000 });

  // Monaco is lazy: the entry chunk must not carry it.
  const html = await (await api.get('/')).text();
  const src = /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html)?.[1]
    ?? /<script[^>]*src="([^"]+)"[^>]*type="module"/.exec(html)?.[1];
  expect(src).toBeTruthy();
  const js = await (await api.get(src!)).text();
  expect(js).not.toContain('monaco-editor');
  expect(js).not.toContain('vs/editor');
});
