import { test, expect } from '@playwright/test';

test('landing logo shrinks and fades on scroll, and Jaiph stays on the left', async ({ page }) => {
  await page.goto('/');

  const home = page.locator('a.landing-home');
  await expect(home).toHaveText('Jaiph');
  await expect(home).toHaveAttribute('href', '/');
  await expect(home.locator('img')).toHaveAttribute('src', 'favicon.png');
  await expect(home.locator('.top-nav-brand')).toHaveCSS('font-weight', '700');
  await expect(home.locator('.top-nav-brand')).toHaveCSS('font-size', '18.4px');
  const homeStartOpacity = await home.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(homeStartOpacity).toBeLessThan(0.05);

  const logo = page.locator('a.top-nav-logo-landing');
  await expect(logo).toBeVisible();
  const start = await logo.boundingBox();
  expect(start).not.toBeNull();
  const startOpacity = await logo.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(startOpacity).toBeGreaterThan(0.95);

  await page.evaluate(() => window.scrollTo(0, 80));
  await page.waitForTimeout(50);
  const mid = await logo.boundingBox();
  const midOpacity = await logo.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(mid).not.toBeNull();
  expect(mid!.width).toBeLessThan(start!.width);
  expect(mid!.x + mid!.width / 2).toBeLessThan(start!.x + start!.width / 2);
  expect(Math.abs(mid!.y - start!.y)).toBeLessThan(2);
  expect(midOpacity).toBeLessThan(startOpacity);
  expect(midOpacity).toBeGreaterThan(0.05);
  const homeMidOpacity = await home.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(homeMidOpacity).toBeLessThan(0.05);

  await page.evaluate(() => window.scrollTo(0, 120));
  await page.waitForTimeout(50);
  const homeLateOpacity = await home.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(homeLateOpacity).toBeGreaterThan(0.4);
  expect(homeLateOpacity).toBeLessThan(0.6);

  await page.evaluate(() => window.scrollTo(0, 200));
  await page.waitForTimeout(50);
  await expect(logo).toBeHidden();
  await expect(home).toBeVisible();
  const homeEndOpacity = await home.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(homeEndOpacity).toBeGreaterThan(0.95);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(50);
  await expect(logo).toBeVisible();
  const homeBackOpacity = await home.evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(homeBackOpacity).toBeLessThan(0.05);
});
