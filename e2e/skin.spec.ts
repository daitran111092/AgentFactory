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
