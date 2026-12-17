import manifest from './manifest';
import { entityCollectionName, type Entity } from '@gdmn/db-er';
import {
  buildCollectionJsonSchema,
  registerEntityModel, entity2schema,
  reconcileCollectionValidator,
  reconcileSharedCollectionIndexes,
} from '@gdmn/db-mongo';
import { Types } from 'mongoose';
import bcrypt from 'bcryptjs';
import { memberPermissions, ownerPermissions } from './entities';
import { entities } from './data-model';
import { getDatabase, requireReadyDatabase } from './database';
import { AppError } from './errors';
import { credentialsSchema, parseInput } from './validation';
export async function applyDatabaseStructure() {
  const { connection } = await getDatabase();
  const db = connection.db;
  if (!db) throw new AppError('database_unavailable', 503);
  const groups = new Map<string, Entity[]>();
  for (const entity of entities)
    if (!entity.abc) {
      const name = entityCollectionName(entity);
      groups.set(name, [...(groups.get(name) ?? []), entity]);
    }
  const outcomes: Record<string, unknown>[] = [];
  for (const [collectionName, definitions] of groups) {
    const { jsonSchema, validatorExpressions, coverage } =
      buildCollectionJsonSchema(definitions);
    const outcome = await reconcileCollectionValidator({
      db,
      collectionName,
      jsonSchema,
      validatorExpressions,
      validationLevel: 'strict',
      validationAction: 'error',
    });
    if (outcome.action === 'error' || outcome.action === 'skipped')
      throw new AppError('database_conflict', 409);
    const entity = definitions[0]!;
    const model = registerEntityModel({ connection, entity, schema: entity2schema(entity) });
    const indexes = await reconcileSharedCollectionIndexes({
      collectionName,
      entities: definitions,
      model,
      dropObsolete: false,
    });
    outcomes.push({ collectionName, validator: outcome, indexes, coverage });
  }
  return outcomes;
}
export async function bootstrapDatabase() {
  await applyDatabaseStructure();
  const models = await getDatabase();
  for (const [key, permissions] of [
    ['member', memberPermissions],
    ['owner', ownerPermissions],
  ] as const) {
    await models.Role.updateOne(
      { key },
      { $setOnInsert: { _id: new Types.ObjectId(), key, permissions } },
      { upsert: true, runValidators: true }
    );
  }
  await models.AppSetting.updateOne(
    { key: 'displayName' },
    {
      $setOnInsert: {
        _id: new Types.ObjectId(),
        key: 'displayName',
        value: manifest.name,
      },
    },
    { upsert: true, runValidators: true }
  );
}
export async function createOwner(
  input: unknown
): Promise<'created' | 'already_exists'> {
  const { email, password } = parseInput(credentialsSchema, input);
  const db = await requireReadyDatabase();
  const role = await db.Role.findOne({ key: 'owner' }).lean();
  if (!role) throw new AppError('setup_required', 503);
  const existing = await db.User.findOne({ email }).select('roleIds').lean();
  if (existing) {
    if (existing.roleIds.some((id) => String(id) === String(role._id)))
      return 'already_exists';
    throw new AppError('owner_conflict', 409);
  }
  await db.User.create({
    _id: new Types.ObjectId(),
    email,
    passwordHash: await bcrypt.hash(password, 12),
    roleIds: [role._id],
    createdAt: new Date(),
  });
  return 'created';
}
