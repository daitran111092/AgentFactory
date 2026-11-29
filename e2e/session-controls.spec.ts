// Session controls e2e against the shared daemon + fake-claude (playwright.config.ts): flags at spawn, live
// set_permission_mode / apply_flag_settings over stream-json, a CLI-side mode switch reaching the UI, Shift+Tab
// cycling, the ExitPlanMode approval card, and a suspended session resuming with settings chosen while closed.
import { test, expect, type Page } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { token } from './helpers/m3.ts';
import { argvFor, controlsFor, flag, sessionByTitle } from './helpers/controls.ts';

const project = () => process.env.E2E_PROJECT!;

async function openApp(page: Page) {
  await page.goto(`/?token=${token()}`);
  await showSidebar(page);
  await expect(page.getByTestId('brand')).toHaveAttribute('data-conn', 'on');
  // A fresh browser context has no persisted nav mode, so once any project already exists
  // (m1.spec.ts shares this same project() root and typically runs first) the app defaults to
  // Bản đồ instead of Chat (spec §2.7: "≥ 1 visible project ⇒ map"). The removed top "+ Session
  // mới" button used to force Chat mode as a side effect of dispatch's chat() helper; forcing it
  // here restores that for these chat-only tests (mode-chat is a harmless no-op if already on).
  await page.getByTestId('mode-chat').click();
}
async function startSession(page: Page, text: string, opts: { mode?: string; effort?: string } = {}) {
  // A fresh page load already lands on the "Session mới" composer (App.tsx's initial view
  // state), so no button click is needed here — the top "+ Session mới" button that used to
  // do this was removed (646fc6f) as redundant with the per-project "+ Session" buttons.
  await page.getByTestId('project-root').fill(project());
  if (opts.mode) await page.getByTestId('new-mode-select').selectOption(opts.mode);
  if (opts.effort) await page.getByTestId('new-effort-select').selectOption(opts.effort);
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-send').click();
  await expect(page.getByTestId('chat-title')).toHaveText(text);
}
async function say(page: Page, text: string) {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('composer-input').press('Enter');
}
// SessionRow now renders the mode as an icon glyph with the Vietnamese label in its `title`
// tooltip (format.ts's MODE_ICON_MAP), not as the glyph's text content — assert the attribute.
const sideLabel = (page: Page, title: string) =>
  page.getByTestId('session-item').filter({ hasText: title }).getByTestId('session-mode');

test('a session started in Lập kế hoạch + effort high runs claude with those flags; the choice is remembered', async ({ page, request }) => {
  await openApp(page);
  await startSession(page, 'controls: start in plan', { mode: 'plan', effort: 'high' });
  await expect(page.getByText('echo: controls: start in plan')).toBeVisible();
  const s = await sessionByTitle(request, 'controls: start in plan');
  expect(s).toMatchObject({ permissionMode: 'plan', effort: 'high' });
  const [argv] = argvFor(s.id);
  expect(flag(argv, '--permission-mode')).toBe('plan');
  expect(flag(argv, '--effort')).toBe('high');
  await expect(page.getByTestId('mode-select')).toHaveValue('plan');
  await expect(page.getByTestId('effort-select')).toHaveValue('high');
  await expect(sideLabel(page, 'controls: start in plan')).toHaveAttribute('title', 'kế hoạch');
  // Back to the "Session mới" composer: the per-project "+ Session" button now covers what the
  // removed top-level "new-session" button used to (646fc6f). Scoped to this test's own project
  // node — other spec files sharing the same daemon/data dir (m2, m3-map) add their own projects,
  // so an unscoped "+ Session" role lookup is ambiguous once the full suite runs together.
  const projectNode = page.locator('.project-node').filter({ hasText: project().split('/').pop()! });
  await projectNode.getByRole('button', { name: '+ Session' }).click();
  await expect(page.getByTestId('new-mode-select')).toHaveValue('plan');
  await expect(page.getByTestId('new-effort-select')).toHaveValue('high');
});

test('switching mode and effort on a live session goes over the control channel; a CLI-side switch shows without reload', async ({ page, request }) => {
  await openApp(page);
  await startSession(page, 'controls: live switch');
  await expect(page.getByText('echo: controls: live switch')).toBeVisible();
  const { id } = await sessionByTitle(request, 'controls: live switch');
  await page.getByTestId('mode-select').selectOption('acceptEdits');
  await expect(page.getByTestId('mode-select')).toHaveValue('acceptEdits');
  await expect.poll(() => controlsFor(id)).toContainEqual({ subtype: 'set_permission_mode', mode: 'acceptEdits' });
  await expect(sideLabel(page, 'controls: live switch')).toHaveAttribute('title', 'tự sửa file');
  await page.getByTestId('effort-select').selectOption('low');
  await expect(page.getByTestId('effort-select')).toHaveValue('low');
  await expect.poll(() => controlsFor(id)).toContainEqual({ subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } });
  expect(argvFor(id)).toHaveLength(1); // changed live: no restart
  await say(page, 'cli flips mode');
  await expect(page.getByText('Mode flipped by the CLI.')).toBeVisible();
  await expect(page.getByTestId('mode-select')).toHaveValue('plan'); // Review Focus 3: system/status reached the UI
  await expect(sideLabel(page, 'controls: live switch')).toHaveAttribute('title', 'kế hoạch');
});

test('Shift+Tab in the composer cycles the mode, inserts nothing and stays in Chat', async ({ page, request }) => {
  await openApp(page);
  await startSession(page, 'controls: shift tab');
  await expect(page.getByText('echo: controls: shift tab')).toBeVisible();
  const { id } = await sessionByTitle(request, 'controls: shift tab');
  const input = page.getByTestId('composer-input');
  await input.fill('draft');
  for (const mode of ['acceptEdits', 'plan', 'auto', 'default']) {
    await input.press('Shift+Tab');
    await expect(page.getByTestId('mode-select')).toHaveValue(mode);
    await expect(input).toBeFocused();
  }
  await expect(input).toHaveValue('draft');
  await expect(page.getByTestId('mode-chat')).toHaveAttribute('aria-pressed', 'true'); // Review Focus 4
  expect(controlsFor(id).filter((r) => r.subtype === 'set_permission_mode').map((r) => r.mode)).toEqual(['acceptEdits', 'plan', 'auto', 'default']);
});

test('ExitPlanMode shows the plan; "Duyệt, tự sửa file" approves and switches to Tự sửa file', async ({ page, request }) => {
  await openApp(page);
  await startSession(page, 'draft a plan please', { mode: 'plan' });
  // The plan card sits in the chat's pending block (chat cards start expanded).
  const card = page.getByTestId('chat-pending').getByTestId('inbox-card').filter({ hasText: 'Claude xin duyệt kế hoạch' });
  await expect(card.getByTestId('plan-body').getByRole('heading', { name: 'Kế hoạch' })).toBeVisible();
  await card.getByTestId('plan-approve-edits').click();
  await expect(card).toHaveCount(0);
  await expect(page.getByText('Plan step done.')).toBeVisible();
  await expect(page.getByTestId('mode-select')).toHaveValue('acceptEdits');
  const { id } = await sessionByTitle(request, 'draft a plan please');
  await expect.poll(() => controlsFor(id)).toContainEqual({ subtype: 'set_permission_mode', mode: 'acceptEdits' });
});

test('"Chưa, tiếp tục lập kế hoạch" denies with the note and keeps Lập kế hoạch', async ({ page, request }) => {
  await openApp(page);
  await startSession(page, 'draft a plan again', { mode: 'plan' });
  const card = page.getByTestId('chat-pending').getByTestId('inbox-card').filter({ hasText: 'Claude xin duyệt kế hoạch' });
  await card.getByTestId('plan-note').fill('thêm bước viết test');
  await card.getByTestId('plan-keep-planning').click();
  await expect(card).toHaveCount(0);
  await page.getByTestId('tool-card').first().click();
  await expect(page.getByTestId('tool-card').first()).toContainText('thêm bước viết test');
  await expect(page.getByTestId('mode-select')).toHaveValue('plan');
  const { id } = await sessionByTitle(request, 'draft a plan again');
  expect(controlsFor(id)).toEqual([]);
});

test('a suspended session resumes with the mode and effort chosen while it was closed', async ({ page, request }) => {
  await openApp(page);
  await startSession(page, 'controls: resume later');
  await expect(page.getByText('echo: controls: resume later')).toBeVisible();
  const { id } = await sessionByTitle(request, 'controls: resume later');
  await page.getByTestId('close-button').click();
  await expect(page.getByTestId('chat-head')).toHaveAttribute('data-state', 'suspended');
  await page.getByTestId('mode-select').selectOption('auto');
  await expect(page.getByTestId('mode-select')).toHaveValue('auto');
  await page.getByTestId('effort-select').selectOption('max');
  await expect(page.getByTestId('effort-select')).toHaveValue('max');
  expect(controlsFor(id)).toEqual([]); // no process: stored, nothing sent
  await say(page, 'are you there?');
  await expect(page.getByText('echo: are you there?')).toBeVisible();
  const spawns = argvFor(id);
  expect(spawns).toHaveLength(2);
  const argv = spawns[1];
  expect(flag(argv, '--resume')).toBeTruthy();
  expect(flag(argv, '--permission-mode')).toBe('auto'); // Review Focus 5
  expect(flag(argv, '--effort')).toBe('max');
});
