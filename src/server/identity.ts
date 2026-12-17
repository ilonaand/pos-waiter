import 'server-only';
import { expandPermissionDescriptors } from '@gdmn/permissions';
import { toFullEntityName } from '@gdmn/db-er';
import { entities } from './data-model';
import { getServerSession } from 'next-auth';
import { Types } from 'mongoose';
import { authOptions } from './auth-options';
import { requireReadyDatabase } from './database';
import { AppError } from './errors';
import type { CurrentUser } from './permissions';
import { applicationRolePermissions } from './application-access';
import type { Role } from './entities';
export function currentUserFromRoles(
  user: { id: string; email: string },
  roles: Role[]
): CurrentUser {
  return {
    ...user,
    roleKeys: roles.map((role) => role.key),
    context: {
      roleIds: roles.map((role) => String(role._id)),
      permissions: expandPermissionDescriptors(
        roles.flatMap((role) => [
          ...role.permissions,
          ...(role.key === 'owner' || role.key === 'member'
            ? (applicationRolePermissions[role.key] ?? [])
            : []),
        ]),
        entities.map((entity) => ({
          name: toFullEntityName(entity),
          parent: entity.parent,
        }))
      ),
    },
  };
}
export async function requireCurrentUser(): Promise<CurrentUser> {
  const session = await getServerSession(authOptions());
  if (!session?.user?.id || !/^[a-f0-9]{24}$/u.test(session.user.id))
    throw new AppError('unauthenticated', 401);
  return currentUserById(session.user.id);
}

export async function currentUserById(id: string): Promise<CurrentUser> {
  if (!/^[a-f0-9]{24}$/u.test(id)) throw new AppError('unauthenticated', 401);
  const db = await requireReadyDatabase();
  const user = await db.User.findById(new Types.ObjectId(id))
    .select('_id email roleIds')
    .lean();
  if (!user) throw new AppError('unauthenticated', 401);
  const roles = await db.Role.find({ _id: { $in: user.roleIds } })
    .select('_id key permissions')
    .lean();
  if (!roles.length || roles.length !== new Set(user.roleIds.map(String)).size)
    throw new AppError('forbidden', 403);
  return currentUserFromRoles(
    { id: String(user._id), email: user.email },
    roles
  );
}
