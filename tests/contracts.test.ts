import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { entityCollectionName } from '@gdmn/db-er';
import { entity2schema, getEntityIndexDefinitions } from '@gdmn/db-mongo';
import {
  entities,
  memberPermissions,
  ownerPermissions,
} from '../src/server/entities';
import { can, requirePermission } from '../src/server/permissions';
import {
  credentialsSchema,
  privateSettingSchema,
  parseInput,
} from '../src/server/validation';
import {
  applicationConfig,
  databaseConfig,
  requireSameOrigin,
  safeRedirect,
} from '../src/server/config';
import { publicError } from '../src/server/errors';
import { dictionaries, selectLocale } from '../src/i18n/dictionaries';
import { preparedAccountsSchema } from '../src/server/initialAccounts';

test('ER declarations compile without a connection and enforce constraints/indexes', async () => {
  const connection = mongoose.createConnection();
  try {
    for (const entity of entities) {
      assert.equal(entityCollectionName(entity), `starter-${entity.name}`);
      assert.ok(
        getEntityIndexDefinitions(entity).some((index) => index.options?.unique)
      );
      const model = connection.model(entity.name, entity2schema(entity));
      if (entity.name === 'UserSetting') {
        const valid = new model({
          userId: new mongoose.Types.ObjectId(),
          locale: 'ru',
          homeMessage: '',
        });
        assert.ok(valid._id instanceof mongoose.Types.ObjectId);
        await valid.validate();
        await assert.rejects(
          new model({
            userId: new mongoose.Types.ObjectId(),
            locale: 'xx',
            homeMessage: 'x'.repeat(161),
          }).validate()
        );
      }
    }
  } finally {
    await connection.close();
  }
});
test('credentials normalize email while preserving password spaces and bounding UTF-8', () => {
  const password = '  password 1234  ';
  assert.deepEqual(
    parseInput(credentialsSchema, {
      email: '  Example@Example.test ',
      password,
    }),
    { email: 'example@example.test', password }
  );
  for (const input of [
    { email: 'invalid', password },
    { email: 'a@example.test', password: 'short' },
    { email: 'a@example.test', password: 'я'.repeat(37) },
    { email: 'a@example.test', password: '🙂'.repeat(11) },
    { email: 'a@example.test', password: '🙂'.repeat(19) },
    { email: 'a@example.test', password, roleIds: [] },
  ])
    assert.throws(() => parseInput(credentialsSchema, input), /invalid_input/);
  assert.equal(
    credentialsSchema.safeParse({
      email: 'a@example.test',
      password: 'я'.repeat(36),
    }).success,
    true
  );
  assert.ok(
    credentialsSchema.safeParse({
      email: 'a@example.test',
      password: '🙂'.repeat(18),
    }).success
  );
  assert.throws(
    () =>
      parseInput(privateSettingSchema, {
        locale: 'en',
        homeMessage: 'text',
        userId: 'someone-else',
      }),
    /invalid_input/
  );
});
test('setup accepts only normalized reserved identities and bcrypt hashes, with fixed account kinds', () => {
  const account = {
    userId: 'a'.repeat(24),
    email: 'a@example.test',
    passwordHash: '$2b$12$' + 'a'.repeat(53),
  };
  for (const input of [
    { admin: account },
    { user: account },
    {
      admin: account,
      user: { ...account, userId: 'b'.repeat(24), email: 'b@example.test' },
    },
  ])
    assert.ok(preparedAccountsSchema.safeParse(input).success);
  for (const input of [
    {},
    { guest: account },
    { admin: { ...account, password: 'plaintext' } },
    { admin: { ...account, email: 'A@example.test' } },
    { admin: { ...account, roleIds: [] } },
    { admin: { ...account, userId: 'bad' } },
    { admin: { ...account, passwordHash: 'bad' } },
    { admin: account, user: account },
  ])
    assert.equal(preparedAccountsSchema.safeParse(input).success, false);
});
test('permissions share the portable strategy and deny missing/revoked grants', () => {
  const member = {
    id: 'member',
    email: 'm@example.test',
    context: { permissions: memberPermissions },
  };
  const owner = { ...member, context: { permissions: ownerPermissions } };
  assert.equal(can(member, 'read', 'starter:AppSetting'), true);
  assert.throws(
    () => requirePermission(member, 'write', 'starter:AppSetting'),
    /forbidden/
  );
  requirePermission(owner, 'write', 'starter:AppSetting');
  assert.equal(
    can(
      { ...owner, context: { permissions: [] } },
      'read',
      'starter:UserSetting'
    ),
    false
  );
});
test('explicit configuration, canonical redirects/origins and localized bounded errors', () => {
  const keys = [
    'NEXTAUTH_URL',
    'NEXTAUTH_SECRET',
    'MONGODB_URI',
    'MONGODB_DATABASE',
  ] as const;
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    assert.throws(applicationConfig, /configuration/);
    assert.throws(databaseConfig, /configuration/);
    process.env.NEXTAUTH_URL = 'http://app-example.localhost:3456';
    process.env.NEXTAUTH_SECRET = 'a'.repeat(43);
    assert.equal(safeRedirect('//evil.example/path'), process.env.NEXTAUTH_URL);
    assert.equal(safeRedirect('/login'), `${process.env.NEXTAUTH_URL}/login`);
    assert.throws(
      () =>
        requireSameOrigin(
          new Request(`${process.env.NEXTAUTH_URL}/api/me/settings`, {
            method: 'PATCH',
          })
        ),
      /foreign_origin/
    );
    requireSameOrigin(
      new Request(`${process.env.NEXTAUTH_URL}/api/me/settings`, {
        headers: { Origin: process.env.NEXTAUTH_URL },
      })
    );
    assert.equal(
      publicError(new Error('raw mongodb://secret stack')).code,
      'internal_error'
    );
    assert.equal(publicError({ code: 121 }).code, 'database_conflict');
    assert.equal(selectLocale('unsupported'), 'en');
    assert.deepEqual(
      Object.keys(dictionaries.en.errors).sort(),
      Object.keys(dictionaries.ru.errors).sort()
    );
  } finally {
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});
