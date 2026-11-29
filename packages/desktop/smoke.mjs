#!/usr/bin/env node
// Drives the packaged app end to end with fake-claude: daemon starts inside Electron, a chat turn runs, a permission
// prompt travels through the bundled MCP bridge, and quitting stops everything. `pnpm desktop:dist` first.
// Usage: node smoke.mjs [path to the app executable]
import { chmodSync, existsSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from '@playwright/test';

const here = import.meta.dirname;
const release = join(here, 'release');

function findApp() {
  if (process.argv[2]) return resolve(process.argv[2]);
  // release/ may also hold other OSes' builds from cross-building.
  const dirs = existsSync(release) ? readdirSync(release) : [];
  const candidates = process.platform === 'darwin'
    ? dirs.filter((d) => d.startsWith('mac')).map((d) => join(release, d, 'Agent Factory.app/Contents/MacOS/Agent Factory'))
    : process.platform === 'win32'
      ? [join(release, 'win-unpacked', 'Agent Factory.exe')]
      : dirs.filter((d) => /^linux.*-unpacked$/.test(d) && (d === 'linux-unpacked') === (process.arch === 'x64')).map((d) => join(release, d, 'agent-factory'));
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(`no packaged app under ${release}: run pnpm desktop:dist first`);
}

const work = realpathSync(mkdtempSync(join(tmpdir(), 'af-smoke-')));
const scenario = join(work, 'scenario.json');
writeFileSync(scenario, JSON.stringify({ turns: [
  { match: 'hello', steps: [{ text: 'hi from the packaged app' }] },
  { match: 'write', steps: [{ tool: { id: 't1', name: 'Write', input: { file_path: join(work, 'a.txt'), content: 'x' }, ask: true } }, { text: 'written' }] },
] }));
// The app strips Electron's node mode from claude's env, so the fake needs a real `node` to run in.
const fake = join(work, 'claude');
const fakeBin = resolve(here, '../fake-claude/bin/fake-claude.mjs');
writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" "${fakeBin}" "$@"\n`);
chmodSync(fake, 0o755);

const userData = join(work, 'user-data');
const app = await electron.launch({
  executablePath: findApp(), args: [`--user-data-dir=${userData}`],
  env: { ...process.env, FACTORY_CLAUDE_BIN: fake, FAKE_CLAUDE_SCENARIO: scenario, FACTORY_CLAUDE_PROJECTS: join(work, 'history'), FACTORY_CLAUDE_HOME: join(work, 'claude-home'), FAKE_CLAUDE_HOME: work },
});
const step = (s) => console.log(`ok - ${s}`);
try {
  const page = await app.firstWindow();
  await page.getByText('Đã kết nối').waitFor({ timeout: 30_000 });
  step('daemon started, UI connected');
  const seen = await page.evaluate(() => typeof window.afDesktop?.pickFolder);
  if (seen !== 'function') throw new Error('preload bridge missing');
  step('preload bridge present');

  await page.getByTestId('project-root').fill(work);
  await page.getByTestId('composer-input').fill('hello');
  await page.getByTestId('composer-send').click();
  await page.getByText('hi from the packaged app').waitFor({ timeout: 15_000 });
  step('chat turn ran');

  await page.getByTestId('composer-input').fill('write it');
  await page.getByTestId('composer-input').press('Enter');
  await page.getByTestId('inbox-card').getByRole('button', { name: /Cho phép/ }).first().click({ timeout: 15_000 });
  await page.getByText('written').waitFor({ timeout: 15_000 });
  step('permission prompt went through the bundled bridge');

  await page.getByTestId('files-toggle').click();
  await page.getByTestId('files-pane-panel').waitFor();
  step('file panel opens');

  await page.getByTestId('fs-row-scenario.json').click();
  await page.locator('.monaco-editor').waitFor({ timeout: 15_000 });
  await page.getByTestId('theme-select').selectOption('hud');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.monaco-editor-background')).backgroundColor === 'rgb(7, 26, 42)');
  step('skin reaches the code viewer');
  const pid = app.process().pid;
  await app.close();
  try { process.kill(pid, 0); throw new Error('app still running after quit'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  step('quit stops the app');
} catch (err) {
  await app.close().catch(() => {});
  throw err;
}
console.log('smoke passed');
