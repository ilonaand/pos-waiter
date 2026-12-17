import 'server-only';
import { requireReadyDatabase } from './database';
import type { CurrentUser } from './permissions';
import { requireCurrentUser } from './identity';
import { requirePermission, guardedModel } from './permissions';
import { entities } from './data-model';
import { AppError } from './errors';

/** Server-only accessor: identity and entity permission precede database access. */
export async function applicationModel<T>(
  fullName: string,
  access: 'read' | 'write'
) {
  return applicationModelForUser<T>(
    await requireCurrentUser(),
    fullName,
    access
  );
}

export async function applicationModelForUser<T>(
  user: CurrentUser,
  fullName: string,
  access: 'read' | 'write'
) {
  if (fullName.startsWith('starter:')) throw new AppError('forbidden', 403);
  requirePermission(user, access, fullName);
  const database = await requireReadyDatabase();
  const entity = entities.find(
    (entity) => entity.namespace + ':' + entity.name === fullName
  );
  if (!entity) throw new AppError('invalid_input', 400);
  return {
    user,
    model: guardedModel<T>(user, entity, database.entity<T>(fullName)),
  };
}
