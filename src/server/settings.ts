import manifest from './manifest';
import { headers } from 'next/headers';
import { selectSystemLocale } from '@gdmn/user-profile';
import { Types } from 'mongoose';
import { selectLocale } from '../i18n/dictionaries';
import { requireCurrentUser } from './identity';
import { requirePermission } from './permissions';
import { getDatabase } from './database';
import {
  parseInput,
  privateSettingSchema,
  appSettingSchema,
} from './validation';
import { AppError } from './errors';
export async function readPrivateSetting() {
  const user = await requireCurrentUser();
  requirePermission(user, 'read', 'starter:UserSetting');
  const db = await getDatabase();
  const setting = await db.UserSetting.findOne({
    userId: new Types.ObjectId(user.id),
  })
    .select('locale uiLocale homeMessage')
    .lean();
  return {
    locale: selectLocale(
      setting?.uiLocale === 'system'
        ? undefined
        : (setting?.uiLocale ?? setting?.locale),
      selectLocale(
        selectSystemLocale(
          ((await headers()).get('accept-language') ?? '')
            .split(',')
            .map((value) => value.split(';')[0]!),
          ['en', 'ru'],
          selectLocale(manifest.defaultLocale)
        )
      )
    ),
    homeMessage: setting?.homeMessage ?? '',
  };
}
export async function writePrivateSetting(input: unknown) {
  const user = await requireCurrentUser();
  requirePermission(user, 'write', 'starter:UserSetting');
  const setting = parseInput(privateSettingSchema, input);
  const db = await getDatabase();
  // Every access uses the session principal, including owners. No request ID is accepted.
  const userId = new Types.ObjectId(user.id);
  await db.UserSetting.updateOne(
    { userId },
    {
      $set: { ...setting, uiLocale: setting.locale },
      $setOnInsert: { _id: new Types.ObjectId(), userId },
    },
    { upsert: true, runValidators: true }
  );
  return setting;
}
export async function readAppSetting() {
  const user = await requireCurrentUser();
  requirePermission(user, 'read', 'starter:AppSetting');
  const db = await getDatabase();
  const setting = await db.AppSetting.findOne({ key: 'displayName' })
    .select('value')
    .lean();
  if (!setting) throw new AppError('setup_required', 503);
  return { displayName: setting.value };
}
export async function writeAppSetting(input: unknown) {
  const user = await requireCurrentUser();
  requirePermission(user, 'write', 'starter:AppSetting');
  const setting = parseInput(appSettingSchema, input);
  const db = await getDatabase();
  const result = await db.AppSetting.updateOne(
    { key: 'displayName' },
    { $set: { value: setting.displayName } },
    { runValidators: true }
  );
  if (!result.matchedCount) throw new AppError('setup_required', 503);
  return setting;
}
