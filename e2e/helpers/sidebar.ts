import { expect, type Page } from '@playwright/test';

/** Open a level-1 sidebar node by project root. Idempotent: a hub with a gate or a running
 *  session is already open by default, and clicking it would close it. */
export async function expandTop(page: Page, root: string): Promise<void> {
  const header = page.locator(`.project-header[title^="${root}"]`);
  await expect(header).toBeVisible();
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
}

/** The Session panel starts hidden (a rail): open it. Idempotent. */
export async function showSidebar(page: Page): Promise<void> {
  const toggle = page.getByTestId('sidebar-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await expect(page.getByRole('navigation', { name: 'Session' })).toBeVisible();
}
