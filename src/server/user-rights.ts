import 'server-only';
import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  parsePermissionDescriptor,
  uniquePermissions,
} from '@gdmn/permissions';
import type {
  RightsSnapshot,
  UserRightsRole,
  UserRightsWorkspaceUser,
} from '@gdmn/user-rights';
import { requireCurrentUser } from './identity';
import { requireReadyDatabase } from './database';
import { applicationRolePermissions } from './application-access';
import type { Role, User } from './entities';
import { AppError } from './errors';
import { screenCatalog, validateDefaultScreen } from './default-screen';

export const RIGHTS_LIMITS = {
  roles: 200,
  users: 500,
  assignments: 32,
  snapshotBytes: 2 * 1024 * 1024,
};
export async function requireRightsAdministrator() {
  const user = await requireCurrentUser();
  if (!user.roleKeys?.includes('owner')) throw new AppError('forbidden', 403);
  return user;
}
const builtIn = (key: string) => key === 'owner' || key === 'member';
export const roleProjection = (role: Role): UserRightsRole => ({
  id: String(role._id),
  name: role.name ?? role.key,
  description: role.description ?? '',
  permissions: role.permissions,
  readOnlyPermissions: builtIn(role.key)
    ? (applicationRolePermissions[role.key as 'owner' | 'member'] ?? [])
    : [],
  builtIn: builtIn(role.key),
  order:
    role.order ?? (role.key === 'owner' ? 0 : role.key === 'member' ? 1 : 2),
  defaultScreen: role.defaultScreen ?? null,
});
const userProjection = (
  user: Pick<User, '_id' | 'email' | 'roleIds' | 'defaultScreen'>
): UserRightsWorkspaceUser => ({
  userId: String(user._id),
  assignmentId: String(user._id),
  name: user.email,
  email: user.email,
  roleIds: user.roleIds.map(String),
  defaultScreen: user.defaultScreen ?? null,
});
export async function loadUserRights(locale?: string): Promise<RightsSnapshot> {
  const actor = await requireRightsAdministrator();
  const db = await requireReadyDatabase();
  const [roles, users] = await Promise.all([
    db.Role.find()
      .limit(RIGHTS_LIMITS.roles + 1)
      .lean(),
    db.User.find()
      .select('_id email roleIds defaultScreen')
      .limit(RIGHTS_LIMITS.users + 1)
      .lean(),
  ]);
  if (roles.length > RIGHTS_LIMITS.roles || users.length > RIGHTS_LIMITS.users)
    throw new AppError('rights_snapshot_limit', 413);
  const snapshot = {
    roles: roles
      .map(roleProjection)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)),
    users: users.map(userProjection),
    screens: screenCatalog(actor, locale),
  };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > RIGHTS_LIMITS.snapshotBytes)
    throw new AppError('rights_snapshot_limit', 413);
  return snapshot;
}
const id = z.string().regex(/^[a-f0-9]{24}$/i);
const metadata = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000),
    order: z.number().int().min(0).max(100000),
  })
  .strict();
const permission = z
  .string()
  .max(512)
  .refine((value) => !!parsePermissionDescriptor(value));
const request = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('rolePermissions'),
      id,
      permissions: z.array(permission).max(512),
    })
    .strict(),
  z
    .object({
      operation: z.literal('userRoles'),
      id,
      roleIds: z.array(id).min(1).max(RIGHTS_LIMITS.assignments),
    })
    .strict(),
  z.object({ operation: z.literal('createRole'), value: metadata }).strict(),
  z
    .object({ operation: z.literal('roleMetadata'), id, value: metadata })
    .strict(),
  z.object({ operation: z.literal('deleteRole'), id }).strict(),
  z
    .object({
      operation: z.literal('roleDefaultScreen'),
      id,
      value: z.string().max(2048).nullable(),
    })
    .strict(),
  z
    .object({
      operation: z.literal('userDefaultScreen'),
      id,
      value: z.string().max(2048).nullable(),
    })
    .strict(),
]);
export async function saveUserRights(raw: unknown) {
  await requireRightsAdministrator();
  const parsed = request.safeParse(raw);
  if (!parsed.success) throw new AppError('invalid_input', 400);
  const body = parsed.data,
    db = await requireReadyDatabase();
  if (
    body.operation === 'roleDefaultScreen' ||
    body.operation === 'userDefaultScreen'
  ) {
    const kind = body.operation === 'roleDefaultScreen' ? 'role' : 'user';
    await validateDefaultScreen(kind, body.id, body.value);
    if (kind === 'role') {
      const role = await db.Role.findByIdAndUpdate(
        body.id,
        { $set: { defaultScreen: body.value } },
        { returnDocument: 'after', runValidators: true }
      ).lean();
      if (!role) throw new AppError('invalid_input', 404);
      return { role: roleProjection(role) };
    }
    const user = await db.User.findByIdAndUpdate(
      body.id,
      { $set: { defaultScreen: body.value } },
      { returnDocument: 'after', runValidators: true }
    )
      .select('_id email roleIds defaultScreen')
      .lean();
    if (!user) throw new AppError('invalid_input', 404);
    return { user: userProjection(user) };
  }
  if (body.operation === 'createRole') {
    if ((await db.Role.countDocuments()) >= RIGHTS_LIMITS.roles)
      throw new AppError('rights_snapshot_limit', 413);
    const role = await db.Role.create({
      ...body.value,
      key: 'role-' + randomUUID(),
      permissions: [],
    });
    return { role: roleProjection(role) };
  }
  if (body.operation === 'deleteRole') {
    const role = await db.Role.findById(body.id).lean();
    if (!role) throw new AppError('invalid_input', 404);
    if (builtIn(role.key)) throw new AppError('forbidden', 403);
    if (await db.User.exists({ roleIds: new Types.ObjectId(body.id) }))
      throw new AppError('rights_role_assigned', 409);
    await db.Role.deleteOne({ _id: role._id });
    return { ok: true };
  }
  if (
    body.operation === 'rolePermissions' ||
    body.operation === 'roleMetadata'
  ) {
    const role = await db.Role.findOneAndUpdate(
      { _id: body.id },
      {
        $set:
          body.operation === 'rolePermissions'
            ? { permissions: uniquePermissions(body.permissions) }
            : body.value,
      },
      { returnDocument: 'after', runValidators: true }
    ).lean();
    if (!role) throw new AppError('invalid_input', 404);
    return { role: roleProjection(role) };
  }
  const ids = [...new Set(body.roleIds)];
  if ((await db.Role.countDocuments({ _id: { $in: ids } })) !== ids.length)
    throw new AppError('invalid_input', 400);
  const user = await db.User.findOneAndUpdate(
    { _id: body.id },
    { $set: { roleIds: ids.map((value) => new Types.ObjectId(value)) } },
    { returnDocument: 'after', runValidators: true }
  )
    .select('_id email roleIds defaultScreen')
    .lean();
  if (!user) throw new AppError('invalid_input', 404);
  return { user: userProjection(user) };
}
