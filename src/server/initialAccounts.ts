import { z } from 'zod';
import { Types } from 'mongoose';
import { requireReadyDatabase } from './database';
import { AppError } from './errors';
import { parseInput } from './validation';

const accountSchema = z
  .object({
    userId: z.string().regex(/^[a-f0-9]{24}$/u),
    email: z
      .string()
      .max(254)
      .email()
      .refine((value) => value === value.trim().toLowerCase()),
    passwordHash: z.string().regex(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/u),
  })
  .strict();
export const preparedAccountsSchema = z
  .object({
    admin: accountSchema.optional(),
    user: accountSchema.optional(),
  })
  .strict()
  .refine((value) => !!value.admin || !!value.user)
  .refine(
    (value) =>
      !value.admin ||
      !value.user ||
      (value.admin.email !== value.user.email &&
        value.admin.userId !== value.user.userId)
  );

/** Insert-only setup. A retry recognizes its own identities without resetting user edits. */
export async function provisionInitialAccounts(input: unknown) {
  const accounts = parseInput(preparedAccountsSchema, input);
  const db = await requireReadyDatabase();
  for (const [kind, roleKey] of [
    ['admin', 'owner'],
    ['user', 'member'],
  ] as const) {
    const account = accounts[kind];
    if (!account) continue;
    const role = await db.Role.findOne({ key: roleKey }).lean();
    if (!role) throw new AppError('setup_required', 503);
    const id = new Types.ObjectId(account.userId);
    const alreadyProvisioned = async () => {
      const [byId, byEmail] = await Promise.all([
        db.User.findById(id).select('email').lean(),
        db.User.findOne({ email: account.email }).select('_id').lean(),
      ]);
      if (
        (byId && byId.email !== account.email) ||
        (byEmail && String(byEmail._id) !== account.userId)
      )
        throw new AppError('database_conflict', 409);
      return !!byId;
    };
    if (await alreadyProvisioned()) continue;
    try {
      await db.User.create({
        _id: id,
        email: account.email,
        passwordHash: account.passwordHash,
        roleIds: [role._id],
        createdAt: new Date(),
      });
    } catch (error) {
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 11000
      )
        throw error;
      if (!(await alreadyProvisioned()))
        throw new AppError('database_conflict', 409);
    }
  }
}
