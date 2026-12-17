import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import mongoose from 'mongoose';
import type { Role } from '../src/server/entities';
import bcrypt from 'bcryptjs';
import manifest from '../src/server/manifest';
import { launchBrowser, capture, call, login } from './browser';
import { dictionaries } from '../src/i18n/dictionaries';
import { provisionInitialAccounts } from '../src/server/initialAccounts';
import { closeDatabase } from '../src/server/database';

async function main() {
  // The maintainer harness owns these exact fresh databases. Never load platform .env files.
  const uri = process.env.STANDALONE_TEST_MONGODB_URI;
  const database = process.env.MONGODB_DATABASE;
  const peer = JSON.parse(process.env.STARTER_TEST_PEER ?? '{}') as {
    id: string;
    origin: string;
    database: string;
    directory: string;
    password: string;
  };
  const origin = process.env.NEXTAUTH_URL!;
  const email = process.env.STARTER_OWNER_EMAIL!;
  const password = process.env.STARTER_OWNER_PASSWORD!;
  assert.ok(
    uri && database === `standalone_test_${manifest.applicationId}`,
    'An explicitly named disposable database is required.'
  );
  assert.equal(peer.database, `standalone_test_${peer.id}`);
  assert.match(peer.id, /^[a-f0-9]{32}$/u);
  assert.notEqual(new URL(origin).hostname, new URL(peer.origin).hostname);
  assert.notEqual(database, peer.database);
  const connection = mongoose.createConnection();
  const peerConnection = mongoose.createConnection();
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  const checks: string[] = [];
  let activeCheck = 'setup';
  function setup(args: string[], environment = process.env) {
    const cli = process.env.npm_execpath!;
    const javascript = /\.[cm]?js$/iu.test(cli);
    return execFileSync(
      javascript ? process.execPath : cli,
      javascript ? [cli, ...args] : args,
      {
        cwd: process.cwd(),
        env: environment,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
  }
  try {
    await Promise.all([
      connection.openUri(uri, {
        dbName: database,
        serverSelectionTimeoutMS: 5000,
      }),
      peerConnection.openUri(uri, {
        dbName: peer.database,
        serverSelectionTimeoutMS: 5000,
      }),
    ]);
    const db = connection.db!;
    const peerDb = peerConnection.db!;
    {
      // Controlled local fixtures use the real app-owned helper and command against this disposable DB.
      const makeAccount = async (label: string) => ({
        userId: new mongoose.Types.ObjectId().toHexString(),
        email: `${label}-${manifest.applicationId}@example.test`,
        passwordHash: await bcrypt.hash(
          randomBytes(24).toString('base64url'),
          12
        ),
      });
      const admin = await makeAccount('initial-owner');
      const member = await makeAccount('initial-member');
      const prepared = { admin, user: member };
      await assert.rejects(async () => {
        await provisionInitialAccounts({ admin });
        throw new Error('Controlled interruption after first insert.');
      });
      const first = await db
        .collection('starter-User')
        .findOne({ _id: new mongoose.Types.ObjectId(admin.userId) });
      assert.ok(first);
      setup(['accounts:provision'], {
        ...process.env,
        STARTER_INITIAL_ACCOUNTS_SECRET: JSON.stringify(prepared),
      });
      const both = await db
        .collection('starter-User')
        .find({
          _id: { $in: [first._id, new mongoose.Types.ObjectId(member.userId)] },
        })
        .sort({ email: 1 })
        .toArray();
      assert.equal(both.length, 2);
      setup(['accounts:provision'], {
        ...process.env,
        STARTER_INITIAL_ACCOUNTS_SECRET: JSON.stringify(prepared),
      }); // Both inserted, checkpoint lost.
      assert.deepEqual(
        await db
          .collection('starter-User')
          .find({ _id: { $in: both.map((user) => user._id) } })
          .sort({ email: 1 })
          .toArray(),
        both
      );
      const memberRole = await db
        .collection('starter-Role')
        .findOne({ key: 'member' });
      assert.ok(memberRole);
      const changedHash = await bcrypt.hash(
        randomBytes(24).toString('base64url'),
        12
      );
      await db
        .collection('starter-User')
        .updateOne(
          { _id: first._id },
          { $set: { passwordHash: changedHash, roleIds: [memberRole._id] } }
        );
      await provisionInitialAccounts(prepared);
      const changed = await db
        .collection('starter-User')
        .findOne({ _id: first._id });
      assert.ok(changed?.passwordHash === changedHash);
      assert.deepEqual(changed?.roleIds, [memberRole._id]);
      await assert.rejects(
        provisionInitialAccounts({
          admin: {
            ...admin,
            userId: new mongoose.Types.ObjectId().toHexString(),
          },
        }),
        /database_conflict/
      );
      await assert.rejects(
        provisionInitialAccounts({
          admin: {
            ...admin,
            email: `other-${manifest.applicationId}@example.test`,
          },
        }),
        /database_conflict/
      );
      assert.equal(
        await db
          .collection('starter-User')
          .countDocuments({ email: admin.email }),
        1
      );
      await db
        .collection('starter-User')
        .deleteMany({ _id: { $in: both.map((user) => user._id) } });
      checks.push(
        'initial-accounts-real-command-partial-insert-lost-checkpoint-and-preserve-edits-conflicts'
      );
    }
    browser = await launchBrowser();
    const context = await browser.newContext();
    const a = await context.newPage();
    const b = await context.newPage();
    const unexpected: string[] = [];
    const pageErrors: string[] = [];
    const sentCookies: { origin: string; cookie: string }[] = [];
    const requests = new Set<Promise<void>>();
    const headerAuditFailures: { origin: string; path: string }[] = [];
    context.on('request', (request) => {
      const url = new URL(request.url());
      if (
        !['data:', 'blob:'].includes(url.protocol) &&
        ![origin, peer.origin].includes(url.origin)
      )
        unexpected.push(url.origin);
    });
    // Read full outgoing headers while the request is paused for interception.
    // Passive allHeaders reads can remain pending across canceled navigations.
    // Responses and application outcomes still come from the real test server.
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      let timeout: ReturnType<typeof setTimeout>;
      const pending = Promise.race([
        request.allHeaders(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Request header audit timed out.')),
            5000
          );
        }),
      ])
        .then((headers) => {
          sentCookies.push({
            origin: url.origin,
            cookie: headers.cookie ?? '',
          });
        })
        .finally(() => {
          clearTimeout(timeout);
        });
      requests.add(pending);
      try {
        await pending;
        requests.delete(pending);
        await route.continue();
      } catch {
        headerAuditFailures.push({ origin: url.origin, path: url.pathname });
        await route.abort();
      }
    });
    for (const page of [a, b])
      page.on('pageerror', (error) => pageErrors.push(error.name));
    await a.goto(`${origin}/login`);
    assert.equal((await call(a, '/api/me/settings')).status, 401);
    assert.equal((await call(a, '/api/app-settings')).status, 401);
    await a.goto(`${origin}/`);
    await a.waitForURL((url) => url.pathname === '/login');
    assert.equal(new URL(a.url()).pathname, '/login');
    checks.push('anonymous-boundary');
    assert.equal(await db.collection('starter-Role').countDocuments(), 2);
    assert.equal(await db.collection('starter-AppSetting').countDocuments(), 1);
    const owner = await db.collection('starter-User').findOne({ email });
    assert.ok(owner);
    assert.equal(
      await db.collection('starter-User').countDocuments({ email }),
      1
    );
    assert.ok(await bcrypt.compare(password, owner.passwordHash));
    const changedPassword = process.env.STARTER_TEST_RESTART_PASSWORD!;
    assert.ok(changedPassword);
    await db
      .collection('starter-User')
      .updateOne(
        { _id: owner._id },
        { $set: { passwordHash: await bcrypt.hash(changedPassword, 12) } }
      );
    setup(['db:bootstrap']);
    setup(['owner:create']);
    assert.ok(
      await bcrypt.compare(
        changedPassword,
        (await db.collection('starter-User').findOne({ _id: owner._id }))!
          .passwordHash
      )
    );
    checks.push('bootstrap-and-owner-preserve-password');
    await login(a, origin, email, changedPassword);
    await login(b, peer.origin, email, peer.password);
    await call(a, '/api/me/settings', 'PATCH', {
      homeMessage: 'Private application A',
      locale: 'en',
    });
    await call(b, '/api/me/settings', 'PATCH', {
      homeMessage: 'Личное приложение Б',
      locale: 'ru',
    });
    assert.equal(
      (await call(a, '/api/me/settings')).body.homeMessage,
      'Private application A'
    );
    assert.equal(
      (await call(b, '/api/me/settings')).body.homeMessage,
      'Личное приложение Б'
    );
    assert.equal(
      (
        await db
          .collection('starter-UserSetting')
          .findOne({ userId: owner._id })
      )?.homeMessage,
      'Private application A'
    );
    assert.equal(
      (await peerDb.collection('starter-UserSetting').findOne())?.homeMessage,
      'Личное приложение Б'
    );
    checks.push('two-app-persistence');
    const aCookies = await context.cookies(origin);
    const tokenA = aCookies.find((cookie) =>
      cookie.name.endsWith('session-token')
    );
    assert.ok(tokenA);
    const tokenB = (await context.cookies(peer.origin)).find((cookie) =>
      cookie.name.endsWith('session-token')
    );
    assert.ok(tokenB);
    assert.notEqual(tokenA.value, tokenB.value);
    await Promise.all([...requests]);
    assert.ok(
      sentCookies
        .filter((item) => item.origin === peer.origin)
        .every((item) => !item.cookie.includes(tokenA.value)),
      'A session cookie crossed into B.'
    );
    assert.ok(
      sentCookies
        .filter((item) => item.origin === origin)
        .every((item) => !item.cookie.includes(tokenB.value)),
      'B session cookie crossed into A.'
    );
    const replay = await browser.newContext();
    const replayPage = await replay.newPage();
    await replay.addCookies([
      { name: tokenA.name, value: tokenA.value, url: peer.origin },
    ]);
    await replayPage.goto(`${peer.origin}/login`);
    assert.equal((await call(replayPage, '/api/me/settings')).status, 401);
    await replay.close();
    checks.push('host-cookie-and-token-isolation');
    // Real foreign/missing Origin requests; browser JS cannot forge the Origin header.
    const port = new URL(origin).port;
    for (const foreign of [undefined, peer.origin]) {
      const response: Response = await fetch(
        `http://127.0.0.1:${port}/api/me/settings`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `${tokenA.name}=${tokenA.value}`,
            ...(foreign ? { Origin: foreign } : {}),
          },
          body: JSON.stringify({ homeMessage: 'forged', locale: 'en' }),
        }
      );
      assert.equal(response.status, 403);
    }
    assert.equal(
      (await call(a, '/api/me/settings')).body.homeMessage,
      'Private application A'
    );
    const attack = await call(a, '/api/me/settings', 'PATCH', {
      homeMessage: 'forged',
      locale: 'en',
      userId: 'someone-else',
      roleIds: [],
    });
    assert.equal(attack.status, 400);
    assert.equal(
      (
        await call(a, '/api/me/settings', 'PATCH', {
          homeMessage: 'x'.repeat(161),
          locale: 'en',
        })
      ).status,
      400
    );
    assert.equal(
      (
        await call(a, '/api/app-settings', 'PATCH', {
          displayName: 'Independent edited name',
        })
      ).status,
      200
    );
    checks.push('mutation-and-owner-boundary');
    const memberEmail = 'member@example.test';
    const memberPassword = ` ${randomBytes(18).toString('base64url')} `;
    await a.getByRole('button', { name: 'Sign Out', exact: true }).click();
    await a.waitForURL('**/login?locale=en');
    assert.equal((await call(a, '/api/me/settings')).status, 401);
    assert.equal((await call(b, '/api/me/settings')).status, 200);
    await a.goto(`${origin}/signup?locale=ru`);
    await a.locator('[name=email]').fill(memberEmail);
    await a.locator('[name=password]').fill(memberPassword);
    await a.locator('button[type=submit]').click();
    await a.waitForURL((url) => url.pathname === '/');
    await a.locator('[data-application-home]').waitFor();
    const member = await db
      .collection('starter-User')
      .findOne({ email: memberEmail });
    assert.ok(member);
    const memberRole = await db
      .collection('starter-Role')
      .findOne({ key: 'member' });
    assert.ok(memberRole);
    assert.deepEqual(member.roleIds.map(String), [String(memberRole._id)]);
    assert.ok(await bcrypt.compare(memberPassword, member.passwordHash));
    assert.equal(
      (
        await call(a, '/api/signup', 'POST', {
          email: ` ${memberEmail.toUpperCase()} `,
          password: memberPassword,
        })
      ).status,
      409
    );
    assert.equal(
      (
        await call(a, '/api/signup', 'POST', {
          email: 'attack@example.test',
          password: memberPassword,
          roleIds: [owner.roleIds[0]],
        })
      ).status,
      400
    );
    assert.equal((await call(a, '/api/app-settings')).status, 200);
    assert.equal(
      (
        await call(a, '/api/app-settings', 'PATCH', {
          displayName: 'forbidden',
        })
      ).status,
      403
    );
    assert.equal((await call(a, '/api/me/settings')).body.homeMessage, '');
    assert.equal(
      (
        await call(a, '/api/me/settings', 'PATCH', {
          homeMessage: 'Сообщение участника',
          locale: 'ru',
        })
      ).status,
      200
    );
    assert.equal(
      (
        await db
          .collection('starter-UserSetting')
          .findOne({ userId: member._id })
      )?.homeMessage,
      'Сообщение участника'
    );
    checks.push('signup-ownership-and-member-enforcement');
    assert.equal(
      (
        await db
          .collection('starter-UserSetting')
          .findOne({ userId: owner._id })
      )?.homeMessage,
      'Private application A'
    );
    assert.throws(
      () =>
        setup(['owner:create'], {
          ...process.env,
          STARTER_OWNER_EMAIL: memberEmail,
        }),
      (error) =>
        Boolean(
          error &&
          typeof error === 'object' &&
          'status' in error &&
          error.status === 1
        )
    );
    assert.deepEqual(
      (await db
        .collection('starter-User')
        .findOne({ _id: member._id }))!.roleIds.map(String),
      [String(memberRole._id)]
    );
    const grant = 'entity/starter:UserSetting/write/allow';
    await db
      .collection<Role>('starter-Role')
      .updateOne({ _id: memberRole._id }, { $pull: { permissions: grant } });
    setup(['db:bootstrap']);
    assert.ok(
      !(await db
        .collection('starter-Role')
        .findOne({ _id: memberRole._id }))!.permissions.includes(grant)
    );
    assert.equal(
      (
        await call(a, '/api/me/settings', 'PATCH', {
          homeMessage: 'revoked',
          locale: 'en',
        })
      ).status,
      403
    );
    assert.equal(
      (
        await db
          .collection('starter-UserSetting')
          .findOne({ userId: member._id })
      )?.homeMessage,
      'Сообщение участника'
    );
    await db
      .collection('starter-Role')
      .updateOne(
        { _id: memberRole._id },
        { $addToSet: { permissions: grant } }
      );
    await db.collection('starter-User').deleteOne({ _id: member._id });
    assert.equal((await call(a, '/api/me/settings')).status, 401);
    await db.collection('starter-User').insertOne(member);
    assert.equal((await call(a, '/api/me/settings')).status, 200);
    checks.push('live-role-reload-and-deleted-user');
    const html = await a.content();
    activeCheck = 'secret-exposure';
    const session = JSON.stringify((await call(a, '/api/auth/session')).body);
    assert.ok(
      !html.includes(member.passwordHash) &&
        !session.includes(member.passwordHash)
    );
    assert.ok(
      !session.includes('passwordHash') &&
        !session.includes(process.env.NEXTAUTH_SECRET!)
    );
    for (const locale of ['en', 'ru'] as const)
      for (const width of [360, 768, 1440]) {
        await a.setViewportSize({ width, height: 900 });
        for (const route of ['signup', 'login', '']) {
          activeCheck = `screen-${route || 'home'}-${locale}-${width}`;
          await a.goto(`${origin}/${route}?locale=${locale}`);
          await capture(a, `${route || 'home'}-${locale}-${width}`);
        }
      }
    // The preceding role check restores a signed-in member. A failed sign-in
    // must start anonymous or getSession() will return that existing session.
    await context.clearCookies({ name: tokenA.name, domain: tokenA.domain });
    assert.equal((await call(a, '/api/me/settings')).status, 401);
    activeCheck = 'localized-invalid-login';
    await a.goto(`${origin}/login?locale=en`);
    await a.locator('[name=email]').fill(memberEmail);
    await a.locator('[name=password]').fill('wrong valid password');
    await a.locator('button[type=submit]').click();
    await a.locator('p[role=alert]').waitFor();
    assert.equal(
      await a.locator('p[role=alert]').textContent(),
      dictionaries.en.errors.invalid_credentials
    );
    assert.equal(await a.locator('button[type=submit]').isEnabled(), true);
    activeCheck = 'missing-session-after-sign-in';
    // Simulate the HTTP 200 returned by NextAuth when a proxy loses the CSRF cookie.
    await a.route(
      '**/api/auth/callback/credentials*',
      (route) =>
        route.fulfill({ json: { url: origin + '/api/auth/signin?csrf=true' } }),
      { times: 1 }
    );
    await a.locator('[name=password]').fill(memberPassword);
    await a.locator('button[type=submit]').click();
    await a.getByText(dictionaries.en.errors.session_missing, { exact: true }).waitFor();
    assert.equal(new URL(a.url()).pathname, '/login');
    assert.equal((await call(a, '/api/me/profile')).status, 401);
    checks.push('missing-session-after-simulated-sign-in');

    // Raw MongoDB validation and unique-index errors prove the installed validators/indexes.
    activeCheck = 'database-unique-index';
    await assert.rejects(
      db
        .collection('starter-User')
        .insertOne({ ...member, _id: new mongoose.Types.ObjectId() }),
      (error) =>
        Boolean(
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 11000
        )
    );
    activeCheck = 'database-schema-validator';
    await assert.rejects(
      db.collection('starter-UserSetting').insertOne({
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        locale: 'xx',
        homeMessage: 'invalid',
      }),
      (error) =>
        Boolean(
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 121
        )
    );
    checks.push('schema-index-errors-and-localized-ui');
    await Promise.all([...requests]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(headerAuditFailures, []);
    checks.push('no-required-platform-requests');
    const record = {
      checks,
      applicationId: manifest.applicationId,
      database,
      peerApplicationId: peer.id,
      peerDatabase: peer.database,
      auditedRequests: sentCookies.length,
      lockfileSha256: createHash('sha256')
        .update(await readFile('pnpm-lock.yaml'))
        .digest('hex'),
    };
    await writeFile(
      join('test-evidence', 'acceptance.json'),
      JSON.stringify(record, null, 2)
    );
    // No credential values enter evidence. Parent restart verifies these exact persisted settings.
    console.log(JSON.stringify(record));
  } catch {
    await mkdir('test-evidence', { recursive: true });
    await writeFile(
      'test-evidence/acceptance-failure.json',
      JSON.stringify({
        completedChecks: checks,
        failedCheck: checks.length + 1,
        activeCheck,
      })
    );
    console.error(
      'Acceptance failed. Inspect test-evidence and the running test app locally.'
    );
    process.exitCode = 1;
  } finally {
    await Promise.allSettled([
      browser?.close(),
      connection.close(),
      peerConnection.close(),
      closeDatabase(),
    ]);
  }
}
void main().catch(() => {
  console.error(
    'Acceptance prerequisite failed. Check the explicit disposable database and installed browser.'
  );
  process.exitCode = 1;
});
