import mongoose, { type Connection, type Model } from 'mongoose';
import { entity2schema, registerEntityModel, installMutationRules } from '@gdmn/db-mongo';
import { toFullEntityName } from '@gdmn/db-er';
import { entities } from './data-model';
import {
  type User,
  type Role,
  type UserSetting,
  type AppSetting,
} from './entities';
import { databaseConfig } from './config';
import { AppError } from './errors';
import type { EntityDocument, EntityName } from '../generated/entity-documents';
function register(connection: Connection) {
  for (const entity of entities)
    if (!entity.abc)
      registerEntityModel({
        connection,
        entity,
        schema: entity2schema(entity),
      });
  function model<N extends EntityName>(name: N): Model<EntityDocument<N>>;
  function model<T>(name: string): Model<T>;
  function model<T>(name: string): Model<T> {
    const entity = entities.find((item) => toFullEntityName(item) === name);
    if (!entity) throw new AppError('internal_error', 500);
    return registerEntityModel<T>({
      connection,
      entity,
      schema: entity2schema<T>(entity),
    });
  }
  return {
    connection,
    User: model<User>('starter:User'),
    Role: model<Role>('starter:Role'),
    UserSetting: model<UserSetting>('starter:UserSetting'),
    AppSetting: model<AppSetting>('starter:AppSetting'),
    entity: model,
  };
}
type Database = ReturnType<typeof register>;
const cache = globalThis as typeof globalThis & {
  starterDatabase?: Promise<Database>;
};
export function getDatabase(): Promise<Database> {
  // Configuration/connection are lazy. Builds and imports never contact MongoDB.
  if (!cache.starterDatabase) {
    const { uri, database } = databaseConfig();
    const connection = mongoose.createConnection(uri, {
      dbName: database,
      autoCreate: false,
      autoIndex: false,
      bufferCommands: false,
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: 10,
    });
    cache.starterDatabase = connection
      .asPromise()
      .then(() => {
        const models = register(connection);
        installMutationRules(connection, entities);
        return models;
      })
      .catch(async () => {
        cache.starterDatabase = undefined;
        await connection.close().catch(() => undefined);
        throw new AppError('database_unavailable', 503);
      });
  }
  return cache.starterDatabase;
}
export async function startDatabaseSession() {
  return (await getDatabase()).connection.startSession();
}
export async function closeDatabase() {
  const pending = cache.starterDatabase;
  cache.starterDatabase = undefined;
  if (pending) await (await pending).connection.close();
}
export async function requireReadyDatabase() {
  const db = await getDatabase();
  const roles = await db.Role.find({ key: { $in: ['owner', 'member'] } })
    .select('_id key')
    .lean();
  if (
    roles.length !== 2 ||
    !(await db.AppSetting.exists({ key: 'displayName' }))
  )
    throw new AppError('setup_required', 503);
  return db;
}
