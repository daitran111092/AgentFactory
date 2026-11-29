// Multi-account e2e against the shared daemon + fake-claude (playwright.config.ts): add an account,
// log in, pick it from the sidebar dropdown; and a limited default account auto-switches mid-session
// while the conversation keeps going on the new account.
import { test, expect } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { token } from './helpers/api.ts';
import { sessionByTitle } from './helpers/controls.ts';
import { configDirsFor, setDefaultLimited } from './helpers/accounts.ts';

const project = () => process.env.E2E_PROJECT!;

test.describe.serial('accounts', () => {
  test.afterAll(() => setDefaultLimited(false));

  test('add an account, log in, pick it from the dropdown', async ({ page }) => {
    await page.goto(`/?token=${token()}`);
    await showSidebar(page);
    const card = page.getByTestId('account-card');
    // Once logged in, the default account is labelled with its email (AccountService.refreshAuth).
    await expect(card).toContainText('default@fake');
    await card.getByRole('button', { name: /default@fake/ }).click();
    await page.getByRole('button', { name: /Quản lý account/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Quản lý account' });
    await dialog.getByRole('button', { name: '+ Thêm account' }).click();
    await expect(dialog.getByText('second@fake')).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Xong' }).click();
    const listbox = page.getByRole('listbox', { name: 'Chọn account' });
    await card.getByRole('button', { name: /default@fake/ }).click();
    await listbox.getByRole('option', { name: /second@fake/ }).click();
    await expect(card).toContainText('second@fake');
    // back to default for the next test
    await card.getByRole('button', { name: /second@fake/ }).click();
    await listbox.getByRole('option', { name: /default@fake/ }).click();
    await expect(card).toContainText('default@fake');
  });

  test('a limited account auto-switches and the session keeps going', async ({ page, request }) => {
    setDefaultLimited(true);
    await page.goto(`/?token=${token()}`);
    await showSidebar(page);
    // create a session in the e2e project exactly like session-controls.spec.ts does, with the prompt 'accounts auto switch'
    // (a fresh page load already lands on the "Session mới" composer — see the note in session-controls.spec.ts)
    await page.getByTestId('project-root').fill(project());
    await page.getByTestId('composer-input').fill('accounts auto switch');
    await page.getByTestId('composer-send').click();
    await expect(page.getByTestId('chat-title')).toHaveText('accounts auto switch');
    await expect(page.getByText('Đã chuyển sang second@fake vì default@fake hết limit 5h')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('echo: Tiếp tục công việc đang dở (đã chuyển account do hết limit).')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('account-card')).toContainText('second@fake');
    const s = await sessionByTitle(request, 'accounts auto switch');
    const dirs = configDirsFor(s.id);
    expect(dirs[0]).toBeNull();
    expect(dirs.at(-1)).toMatch(/accounts\//);
  });
});
