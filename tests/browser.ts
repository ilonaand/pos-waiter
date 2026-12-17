import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
export function launchBrowser() {
  // Use the existing local browser. No browser download, DNS override or hosts edit.
  return chromium.launch({
    headless: true,
    channel: process.env.STANDALONE_TEST_BROWSER_CHANNEL ?? 'chrome',
    ...(process.env.STANDALONE_TEST_BROWSER_EXECUTABLE
      ? { executablePath: process.env.STANDALONE_TEST_BROWSER_EXECUTABLE }
      : {}),
  });
}
export async function geometry(page: Page) {
  // Navigation hydrates from its desktop fallback into the mobile drawer. Measure
  // the settled, visible interface; hidden drawers are not available controls.
  const measure = () => ({
    overflow: document.documentElement.scrollWidth > innerWidth,
    bad: [...document.querySelectorAll('input,textarea,select,button')].some(
      (element) => {
        if (!element.checkVisibility()) return false;
        const rect = element.getBoundingClientRect();
        const compactDesktopNavigation =
          innerWidth >= 768 && Boolean(element.closest('.sidebar'));
        const minimumHeight = compactDesktopNavigation ? 24 : 44;
        return (
          rect.left < 0 ||
          rect.right > innerWidth + 1 ||
          rect.height < minimumHeight
        );
      }
    ),
  });
  await page
    .waitForFunction(
      () => {
        const controls = [
          ...document.querySelectorAll('input,textarea,select,button'),
        ];
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          controls.every((element) => {
            if (!element.checkVisibility()) return true;
            const rect = element.getBoundingClientRect();
            const minimumHeight =
              innerWidth >= 768 && element.closest('.sidebar') ? 24 : 44;
            return (
              rect.left >= 0 &&
              rect.right <= innerWidth + 1 &&
              rect.height >= minimumHeight
            );
          })
        );
      },
      undefined,
      { timeout: 10000 }
    )
    .catch(() => undefined);
  const result = await page.evaluate(measure);
  assert.ok(
    !result.overflow && !result.bad,
    'Page/controls overflow or have undersized touch targets.'
  );
}
export async function capture(page: Page, name: string) {
  await geometry(page);
  await mkdir('test-evidence', { recursive: true });
  await page.screenshot({
    path: join('test-evidence', `${name}.png`),
    fullPage: true,
  });
}
export async function call(
  page: Page,
  path: string,
  method = 'GET',
  data?: unknown
) {
  return page.evaluate(
    async ({ path, method, data }) => {
      const response = await fetch(path, {
        method,
        headers:
          data === undefined ? {} : { 'Content-Type': 'application/json' },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      return { status: response.status, body: await response.json() };
    },
    { path, method, data }
  );
}
export async function login(
  page: Page,
  origin: string,
  email: string,
  password: string,
  locale = 'en'
) {
  await page.goto(`${origin}/login?locale=${locale}`);
  await page.locator('[name=email]').fill(email);
  await page.locator('[name=password]').fill(password);
  await page.locator('button[type=submit]').click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 20000 });
  await page.locator('[data-application-home]').waitFor();
}
