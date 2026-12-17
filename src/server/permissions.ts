import {
  hasPermission,
  type PermissionAccessType,
  type PermissionEvaluationContext,
} from '@gdmn/permissions';
import { AccessRefusal } from './errors';
import type {Entity} from '@gdmn/db-er';
import type {ClientSession, Model} from 'mongoose';
import {guardModel} from './access-guard';
import {buildPortableRecordAccessFilter} from '@gdmn/db-mongo/permissions';
export function recordAccessFilter(user: CurrentUser, access: 'read' | 'write' | 'reference') {
  return buildPortableRecordAccessFilter(user.context.roleIds ?? [], access);
}
export interface CurrentUser {
  id: string;
  email: string;
  context: PermissionEvaluationContext;
  roleKeys?: string[];
}
export function can(
  user: CurrentUser,
  access: PermissionAccessType,
  entity: string
) {
  return hasPermission(user.context, access, 'entity', entity);
}
export function requirePermission(
  user: CurrentUser,
  access: PermissionAccessType,
  entity: string
) {
  if (!can(user, access, entity)) throw new AccessRefusal({ kind: 'entity', entity, access });
}
export function canAttribute(user:CurrentUser,access:PermissionAccessType,entity:string,field:string){return hasPermission(user.context,access,'attribute',entity,field.split('.')[0]);}
export function requireAttribute(user:CurrentUser,access:PermissionAccessType,entity:string,field:string){if(!canAttribute(user,access,entity,field))throw new AccessRefusal({kind:'attribute',entity,access,field:field.split('.')[0]});}
export function guardedModel<T>(user: CurrentUser, entity: Entity, model: Model<T>, session?: ClientSession): Model<T> {
  return guardModel(model, entity, user.context, session);
}
