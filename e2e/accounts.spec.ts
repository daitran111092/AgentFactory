// Multi-account e2e against the shared daemon + fake-claude (playwright.config.ts): add an account,
// log in, switch to it from the right column; and a limited default account auto-switches mid-session
// while the conversation keeps going on the new account.
import { test, expect } from '@playwright/test';
import { showSidebar } from './helpers/sidebar.ts';
import { token } from './helpers/m3.ts';
import { sessionByTitle } from './helpers/controls.ts';
import { configDirsFor, setDefaultLimited } from './helpers/accounts.ts';

const project = () => process.env.E2E_PROJECT!;

test.describe.serial('accounts', () => {
  test.afterAll(() => setDefaultLimited(false));

  test('add an account from the column header, log in, switch to it', async ({ page }) => {
    await page.goto(`/?token=${token()}`);
    await showSidebar(page);
    // The accounts panel is a hover popover over the dock at the bottom of the right column.
    await page.getByTestId('account-dock').hover();
    const card = page.getByTestId('account-card');
    // Once logged in, the default account is labelled with its email (AccountService.refreshAuth).
    await expect(card).toContainText('default@fake');
    await page.getByTestId('right-col').getByRole('button', { name: 'Add account' }).click();
    await page.getByTestId('right-col').getByRole('menuitem', { name: 'Claude' }).click();
    const second = page.getByTestId('acct-other').filter({ hasText: 'second@fake' });
    await expect(second).toBeVisible({ timeout: 10_000 });
    await second.getByRole('button', { name: 'Switch' }).click();
    await expect(card).toContainText('second@fake');
    // back to default for the next test
    await page.getByTestId('acct-other').filter({ hasText: 'default@fake' }).getByRole('button', { name: 'Switch' }).click();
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
    await expect(page.getByText('Switched to second@fake: default@fake hit its 5h limit')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('echo: Continue the unfinished work (account switched after the limit was hit).')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('account-dock').hover();
    await expect(page.getByTestId('account-card')).toContainText('second@fake');
    const s = await sessionByTitle(request, 'accounts auto switch');
    const dirs = configDirsFor(s.id);
    expect(dirs[0]).toBeNull();
    expect(dirs.at(-1)).toMatch(/accounts\//);
  });
});
