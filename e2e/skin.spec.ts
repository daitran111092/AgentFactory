// Skin picker e2e: a non-default skin chosen in the topbar survives a reload (localStorage `af.theme`).
import { test, expect } from '@playwright/test';
import { token } from './helpers/m3.ts';

test('the skin picked in the topbar is still applied after a reload', async ({ page }) => {
  await page.goto(`/?token=${token()}`, { waitUntil: 'domcontentloaded' });
  const picker = page.getByTestId('theme-select');
  await expect(picker).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'shapez');

  await picker.selectOption('yone');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'yone');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'yone');
  await expect(page.getByTestId('theme-select')).toHaveValue('yone');
});

test('the Spider-Man skin hangs its spiders, and takes them down on leaving', async ({ page }) => {
  await page.goto(`/?token=${token()}`, { waitUntil: 'domcontentloaded' });
  const picker = page.getByTestId('theme-select');
  await picker.selectOption('spidey');
  await expect(page.getByTestId('spidey-danglers')).toBeVisible();

  await picker.selectOption('shapez');
  await expect(page.getByTestId('spidey-danglers')).toHaveCount(0);
});

test('the themed picker opens a listbox, takes a click and the keyboard, and matches the skin', async ({ page }) => {
  await page.goto(`/?token=${token()}`, { waitUntil: 'domcontentloaded' });
  const trigger = page.locator('.ui-select-trigger.theme-select');
  await trigger.click();
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  await list.locator('[role="option"][data-value="hud"]').click();
  await expect(list).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'hud');
  await expect(page.getByTestId('theme-select')).toHaveValue('hud');
  // The popover takes the skin's tokens (HUD has square corners), not the OS menu look.
  await trigger.click();
  await expect(list).toHaveCSS('border-radius', '2px');

  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'shapez');
});
