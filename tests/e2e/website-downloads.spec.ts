import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let browser: Browser;
let page: Page;
const website = pathToFileURL(resolve('website/index.html')).href;
const defaultPage = 'https://cnb.cool/yxai_chat/yi-space/-/releases';
const githubPage = 'https://github.com/ccnetcore/yi-space/releases';

test.beforeEach(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
});
test.afterEach(async () => {
  await browser?.close();
});

test('opens locally with fixed latest-release links and switches both download and history routes', async () => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (['fetch', 'xhr'].includes(request.resourceType())) requests.push(request.url());
  });
  await page.goto(website);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const downloads = page.locator('[data-download-link]');
  await expect(downloads).toHaveCount(1);
  for (const link of await downloads.all())
    await expect(link).toHaveAttribute('href', defaultPage + '/latest');
  await page.locator('[data-source="github"]').click();
  for (const link of await downloads.all())
    await expect(link).toHaveAttribute('href', githubPage + '/latest');
  await expect(page.locator('#all-releases-link')).toHaveAttribute('href', githubPage);
  await page.reload();
  await expect(page.locator('[data-source="default"]')).toHaveAttribute('aria-pressed', 'true');
  for (const link of await downloads.all())
    await expect(link).toHaveAttribute('href', defaultPage + '/latest');
  expect(requests).toEqual([]);
});

test('fits mobile and desktop in both themes', async () => {
  await page.goto(website);
  await mkdir('.local/website-0.2.0', { recursive: true });
  await page
    .locator('#download')
    .screenshot({ path: '.local/website-0.2.0/download-dark.png', animations: 'disabled' });
  await page
    .locator('#contact')
    .screenshot({ path: '.local/website-0.2.0/contact-dark.png', animations: 'disabled' });
  await page.getByRole('button', { name: '切换到浅色主题' }).click();
  await page
    .locator('#download')
    .screenshot({ path: '.local/website-0.2.0/download-light.png', animations: 'disabled' });
  for (const width of [375, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '切换到深色主题' }).click();
  await page
    .locator('#download')
    .screenshot({ path: '.local/website-0.2.0/download-mobile.png', animations: 'disabled' });
  await page
    .locator('#contact')
    .screenshot({ path: '.local/website-0.2.0/contact-mobile.png', animations: 'disabled' });
});
