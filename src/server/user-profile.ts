import 'server-only';
import { Types } from 'mongoose';
import {
  profileMutationSchema,
  type ProfileSnapshot,
  type ThemePreference,
} from '@gdmn/user-profile';
import { pinStatus, ProfileError } from '@gdmn/user-profile/server';
import { requireCurrentUser } from './identity';
import { requireReadyDatabase } from './database';
import { profileCredentials } from './profile-store';
import { AppError } from './errors';
import { defaultLocale } from '../i18n/server';
import { dictionaries } from '../i18n/dictionaries';
import { parseInput } from './validation';

export async function readStandaloneTheme(): Promise<ThemePreference> {
  const principal = await requireCurrentUser();
  const db = await requireReadyDatabase();
  const setting = await db.UserSetting.findOne({ userId: new Types.ObjectId(principal.id) })
    .select('theme')
    .lean();
  const theme = setting?.theme;
  return theme === 'light' || theme === 'dark' || theme === 'slate' ? theme : 'system';
}

export async function readUserProfile(): Promise<ProfileSnapshot> {
  const principal = await requireCurrentUser();
  const db = await requireReadyDatabase();
  const user = await db.User.findById(principal.id).lean();
  if (!user) throw new AppError('unauthenticated', 401);
  const setting = await db.UserSetting.findOne({ userId: user._id }).lean();
  return {
    user: { id: String(user._id), name: user.name, email: user.email },
    pin: pinStatus(user),
    preferences: {
      theme: setting?.theme ?? 'system',
      uiLocale: setting?.uiLocale ?? setting?.locale ?? 'system',
    },
  };
}
export async function mutateUserProfile(input: unknown) {
  const principal = await requireCurrentUser();
  const parsed = parseInput(
    profileMutationSchema(Object.keys(dictionaries)),
    input
  );
  const { action, ...value } = parsed;
  const db = await requireReadyDatabase();
  try {
    if (parsed.action === 'saveInfo') {
      const user = await db.User.findOneAndUpdate(
        { _id: principal.id },
        { $set: { name: parsed.name } },
        { new: true, runValidators: true }
      ).lean();
      if (!user) throw new AppError('unauthenticated', 401);
      return { id: String(user._id), name: user.name, email: user.email };
    }
    if (parsed.action === 'savePreferences') {
      const userId = new Types.ObjectId(principal.id);
      await db.UserSetting.updateOne(
        { userId },
        {
          $set: {
            theme: parsed.theme,
            uiLocale: parsed.uiLocale,
            ...(parsed.uiLocale === 'system'
              ? {}
              : { locale: parsed.uiLocale }),
          },
          $setOnInsert: {
            _id: new Types.ObjectId(),
            userId,
            homeMessage: '',
            ...(parsed.uiLocale === 'system'
              ? { locale: defaultLocale() }
              : {}),
          },
        },
        { upsert: true, runValidators: true }
      );
      return { theme: parsed.theme, uiLocale: parsed.uiLocale };
    }
    const credentials = await profileCredentials(principal.id);
    if (action === 'setPin') return await credentials.setPin(value);
    if (action === 'removePin') return await credentials.removePin(value);
    await credentials.changePassword(value);
    return { ok: true };
  } catch (error) {
    if (error instanceof ProfileError)
      throw new AppError(error.code, error.status);
    throw error;
  }
}
