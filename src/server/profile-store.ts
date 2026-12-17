import {
  createProfileCredentials,
  pinFailureUpdate,
  type ProfileAccountStore,
  type StoredProfileAccount,
} from '@gdmn/user-profile/server';
import { standalonePasswordValid } from '@gdmn/user-profile';
import { requireReadyDatabase } from './database';
import { applicationConfig } from './config';
import type { User } from './entities';
export function storedProfileAccount(user: User): StoredProfileAccount {
  return { ...user, id: String(user._id), passwordHash: user.passwordHash };
}
export const pinPepper = () =>
  process.env.PIN_LOOKUP_PEPPER?.trim() || applicationConfig().secret;
export async function profileStore(
  authenticatedId?: string
): Promise<ProfileAccountStore> {
  const { User } = await requireReadyDatabase();
  const clear = { pinFailedAttempts: '', pinLastFailedAt: '' };
  return {
    async loadAuthenticatedAccount() {
      const user = authenticatedId
        ? await User.findById(authenticatedId).lean()
        : null;
      return user ? storedProfileAccount(user) : null;
    },
    async savePasswordHash(id, passwordHash) {
      await User.updateOne(
        { _id: id },
        { $set: { passwordHash }, $unset: clear }
      );
    },
    async savePin(id, fields) {
      await User.updateOne(
        { _id: id },
        { $set: fields, $unset: clear },
        { runValidators: true }
      );
    },
    async removePin(id) {
      await User.updateOne(
        { _id: id },
        {
          $unset: { ...clear, pinHash: '', pinLookupKey: '', pinUpdatedAt: '' },
        }
      );
    },
    async resolvePinAccount(pinLookupKey) {
      const found = await User.findOne({ pinLookupKey }).lean();
      if (found?.pinHash) return storedProfileAccount(found);
      const candidates = await User.find({
        pinHash: { $type: 'string', $gt: '' },
        pinLookupKey: { $type: 'string', $gt: '' },
      })
        .limit(2)
        .lean();
      return candidates.length === 1
        ? storedProfileAccount(candidates[0]!)
        : null;
    },
    async recordPinFailure(id, now) {
      await User.updateOne({ _id: id }, pinFailureUpdate(now), {
        updatePipeline: true,
      });
    },
    async clearPinFailures(id) {
      await User.updateOne({ _id: id }, { $unset: clear });
    },
  };
}
export async function profileCredentials(id: string) {
  return createProfileCredentials(await profileStore(id), {
    pepper: pinPepper(),
    validateNewPassword: standalonePasswordValid,
  });
}
