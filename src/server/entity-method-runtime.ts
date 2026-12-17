import 'server-only';
import {
  invokeEntityMethod,
  invokeParsedEntityMethod,
  type EntityMethod,
  type MethodInput,
  type MethodOutput,
  type EnvironmentContext,
} from '@gdmn/db-er/methods';
import type { MongoMethodContext } from '@gdmn/db-mongo/methods';
import type { Model } from 'mongoose';
import type {
  ApplicationMethodContext,
  EntityDocument,
  EntityName,
} from '../generated/entity-documents';
import type { z } from 'zod';
import { entityMethods } from '../generated/entity-methods.server';
import { requireCurrentUser } from './identity';
import { requireReadyDatabase } from './database';
import { requirePermission,guardedModel } from './permissions';
import { applicationLocale } from '../i18n/server';
import {entities} from './data-model';
import { AppError } from './errors';

/** Context is constructed on the server, never accepted from an HTTP body. */
export async function serverMethodContext(
  entityName: string,
  options: Pick<ApplicationMethodContext, 'session' | 'signal'> & {
    locale?: string;
  } = {}
): Promise<ApplicationMethodContext> {
  const user = await requireCurrentUser();
  const db = await requireReadyDatabase();
  function model<N extends EntityName>(entity: N, access: 'read' | 'write'): Promise<Model<EntityDocument<N>>>;
  function model<T = Record<string, unknown>>(entity: string, access: 'read' | 'write'): Promise<Model<T>>;
  async function model<T>(entity: string, access: 'read' | 'write'): Promise<Model<T>> {
    if (entity.startsWith('starter:')) throw new AppError('forbidden', 403);
    requirePermission(user, access, entity);
    const definition=entities.find(item=>item.namespace+':'+item.name===entity);if(!definition)throw new AppError('invalid_input',400);return guardedModel<T>(user,definition,db.entity<T>(entity),options.session);
  }
  return {
    entityName,
    locale: applicationLocale({ requested: options.locale }),
    user: Object.freeze({ id: user.id, email: user.email }),
    signal: options.signal,
    session: options.session,
    requirePermission: (access, entity) =>
      requirePermission(user, access, entity),
    model,
  };
}
/** Call after the endpoint/operation has authorized its business action. Declaration is not exposure. */
export function invokeServerMethod<
  M extends EntityMethod<z.ZodType, z.ZodType, 'server'>,
>(
  method: M,
  input: z.input<M['input']>,
  context: MongoMethodContext,
  initial?: MethodOutput<M>
) {
  return invokeEntityMethod(
    entityMethods,
    method,
    input,
    context as EnvironmentContext<M['environment']>,
    initial
  );
}
/** For endpoints that have already parsed method.input; transformations must run exactly once. */
export function invokeParsedServerMethod<
  M extends EntityMethod<z.ZodType, z.ZodType, 'server'>,
>(
  method: M,
  input: MethodInput<M>,
  context: MongoMethodContext,
  initial?: MethodOutput<M>
) {
  return invokeParsedEntityMethod(
    entityMethods,
    method,
    input,
    context as EnvironmentContext<M['environment']>,
    initial
  );
}
