import { expect, test, type Page } from '@playwright/test';
import { IS_PLAYWRIGHT_RUN } from './playwright-run';

function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console error: ${message.text()}`);
  });
  return errors;
}

if (IS_PLAYWRIGHT_RUN) {
test('boots the app shell, shows a visible canvas and starts a new game', async ({ page }) => {
  const errors = watchPageErrors(page);
  await page.goto('/');

  await expect(page.locator('#ui')).toBeVisible();
  await expect(page.locator('#top-bar')).toBeVisible();
  const canvas = page.locator('canvas#scene');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(100);
  expect(box!.height).toBeGreaterThan(100);

  const menu = page.locator('#main-menu');
  await expect(menu).toBeVisible();
  await expect(page.locator('#menu-new-game')).toBeVisible();
  await page.locator('#menu-new-game').click();

  const skipGuide = page.locator('#onboarding-skip');
  if (await skipGuide.isVisible().catch(() => false)) {
    await skipGuide.click();
  }

  await expect(menu).toBeHidden();
  await expect(page.locator('#top-bar')).toBeVisible();
  await expect(page.locator('#money')).toContainText('$');
  await expect(page.locator('#date')).toContainText('2000');
  await expect(canvas).toBeVisible();

  // Let a few animation frames and simulation ticks run before checking for errors.
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});
}
