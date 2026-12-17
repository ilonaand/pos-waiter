import assert from 'node:assert/strict';
import { launchBrowser, login, call } from './browser';
async function main() {
  const peer = JSON.parse(process.env.STARTER_TEST_PEER!);
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    const a = await context.newPage();
    const b = await context.newPage();
    await login(
      a,
      process.env.NEXTAUTH_URL!,
      process.env.STARTER_OWNER_EMAIL!,
      process.env.STARTER_TEST_RESTART_PASSWORD!
    );
    await login(
      b,
      peer.origin,
      process.env.STARTER_OWNER_EMAIL!,
      peer.password
    );
    assert.equal(
      (await call(a, '/api/me/settings')).body.homeMessage,
      'Private application A'
    );
    assert.equal(
      (await call(a, '/api/app-settings')).body.displayName,
      'Independent edited name'
    );
    assert.equal(
      (await call(b, '/api/me/settings')).body.homeMessage,
      'Личное приложение Б'
    );
    console.log(
      JSON.stringify({
        restartPersistence: 'PASS',
        appDatabaseSeparation: 'PASS',
      })
    );
  } finally {
    await browser.close();
  }
}
void main().catch(() => {
  console.error(
    'Restart acceptance failed. Check the owned test application and browser locally.'
  );
  process.exitCode = 1;
});
