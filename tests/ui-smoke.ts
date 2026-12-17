import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchBrowser, capture, call } from './browser';
import { dictionaries } from '../src/i18n/dictionaries';
const origin = process.env.STARTER_TEST_ORIGIN;
assert.ok(origin, 'STARTER_TEST_ORIGIN is required.');
const browser = await launchBrowser();
try {
  const context = await browser.newContext();
  const requests = new Set<string>();
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http'))
      requests.add(`${url.origin}${url.pathname}`);
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  for (const locale of ['en', 'ru'] as const)
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const mode of ['signup', 'login']) {
        await page.goto(`${origin}/${mode}?locale=${locale}`);
        await page.locator('input[name=email]').waitFor();
        await capture(page, `${mode}-${locale}-${width}`);
      }
    }
  await page.goto(`${origin}/login?locale=ru`);
  // Keyboard-only form completion must reach a localized server error and remain usable.
  await page.locator('[name=email]').focus();
  await page.keyboard.type('member@example.test');
  await page.keyboard.press('Tab');
  await page.keyboard.type('a valid password');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.locator('p[role=alert]').waitFor();
  assert.equal(
    await page.locator('p[role=alert]').textContent(),
    dictionaries.ru.errors.configuration
  );
  assert.equal(await page.locator('button[type=submit]').isEnabled(), true);
  await capture(page, 'login-ru-configuration-error');
  const anonymous = await call(page, '/api/me/settings');
  assert.equal(anonymous.status, 401);
  assert.equal(
    (
      await call(page, '/api/me/settings', 'PATCH', {
        homeMessage: 'anonymous',
        locale: 'en',
      })
    ).status,
    401
  );
  await call(page, '/api/auth/csrf');
  const cookies = await context.cookies(origin);
  assert.ok(cookies.length > 0);
  assert.ok(
    cookies.every(
      (cookie) => cookie.domain === new URL(origin).hostname && cookie.httpOnly
    )
  );
  assert.ok(!(await page.content()).includes(process.env.NEXTAUTH_SECRET!));
  await page.goto(`${origin}/`);
  await page.waitForURL((url) => url.pathname === '/login');
  assert.equal(new URL(page.url()).pathname, '/login');
  assert.deepEqual(errors, []);
  assert.ok(
    [...requests].every((url) => new URL(url).origin === origin),
    'A required request left the standalone app origin.'
  );
  await mkdir('test-evidence', { recursive: true });
  await writeFile(
    'test-evidence/public-ui.json',
    JSON.stringify(
      {
        origin,
        requests: [...requests],
        widths: [360, 768, 1440],
        locales: ['en', 'ru'],
        secretExcluded: true,
      },
      null,
      2
    )
  );
  console.log(
    JSON.stringify({
      anonymousUi: 'PASS',
      localesAndGeometry: 'PASS',
      keyboardAndLocalizedError: 'PASS',
    })
  );
} finally {
  await browser.close();
}
