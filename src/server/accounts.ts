import manifest from './manifest';
import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import { requireReadyDatabase } from './database';
import {
  credentialsSchema,
  loginCredentialsSchema,
  parseInput,
} from './validation';
import { AppError } from './errors';
import { defaultLocale } from '../i18n/server';
import {
  computePinLookupKey,
  verifyPin,
  ProfileError,
} from '@gdmn/user-profile/server';
import { pinSchema } from '@gdmn/user-profile';
import { profileStore, pinPepper } from './profile-store';
async function ensureUserSettings(
  db: Awaited<ReturnType<typeof requireReadyDatabase>>,
  id: Types.ObjectId
) {
  await db.UserSetting.updateOne(
    { userId: id },
    {
      $setOnInsert: {
        userId: id,
        locale: defaultLocale(),
        uiLocale: 'system',
        homeMessage: '',
      },
    },
    { upsert: true }
  );
}
export async function signup(input: unknown, telegram = false) {
  if (
    manifest.accounts?.signup === 'admin-only' ||
    (telegram &&
      (manifest.integrations?.telegram?.access !== 'members' ||
        manifest.integrations.telegram.registration !== 'allow-signup'))
  )
    throw new AppError('forbidden', 403);
  const { email, password } = parseInput(credentialsSchema, input);
  const db = await requireReadyDatabase();
  const member = await db.Role.findOne({ key: 'member' }).lean();
  if (!member) throw new AppError('setup_required', 503);
  try {
    const user = await db.User.create({
      _id: new Types.ObjectId(),
      email,
      passwordHash: await bcrypt.hash(password, 12),
      roleIds: [member._id],
      createdAt: new Date(),
    });
    await ensureUserSettings(db, user._id);
    return { id: String(user._id), email: user.email };
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 11000
    )
      throw new AppError('duplicate_email', 409);
    throw error;
  }
}
export async function authenticate(input: unknown) {
  const { email, password } = parseInput(loginCredentialsSchema, input);
  const db = await requireReadyDatabase();
  const user = await db.User.findOne({ email }).lean();
  if (!user || !(await bcrypt.compare(password, user.passwordHash)))
    return null;
  if (!(await db.UserSetting.exists({ userId: user._id })))
    await ensureUserSettings(db, user._id);
  await (await profileStore()).clearPinFailures(String(user._id));
  return { id: String(user._id), email: user.email, name: user.name };
}
export async function authenticatePin(input: unknown) {
  const parsed = pinSchema.safeParse(input);
  if (!parsed.success) return null;
  const store = await profileStore();
  const account = await store.resolvePinAccount(
    computePinLookupKey(parsed.data, pinPepper())
  );
  if (!account) return null;
  try {
    if (!(await verifyPin(account, parsed.data, store))) return null;
  } catch (error) {
    if (error instanceof ProfileError)
      throw new AppError(error.code, error.status);
    throw error;
  }
  const db = await requireReadyDatabase();
  const user = await db.User.findById(account.id).lean();
  return user ? { id: account.id, email: user.email, name: user.name } : null;
}
