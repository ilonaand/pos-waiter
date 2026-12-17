import {
  hasPermission,
  canAccessRecord,
  type PermissionEvaluationContext,
} from '@gdmn/permissions';
import { buildPortableRecordAccessFilter } from '@gdmn/db-mongo/permissions';
import { isAttrTypeDef, type Entity } from '@gdmn/db-er';
import type { ClientSession, Model } from 'mongoose';
import { AccessRefusal, AppError, type AccessRefusalDetail } from './errors';

/** The existing Model contract is retained; guarded helpers reject unsupported raw escape routes. */
export function guardModel<T>(
  model: Model<T>,
  entity: Entity,
  context: PermissionEvaluationContext,
  boundSession?: ClientSession
): Model<T> {
  const name = entity.namespace + ':' + entity.name;
  const fail = (detail?: AccessRefusalDetail) => {
    if (detail) throw new AccessRefusal({ entity: name, ...detail });
    throw new AppError('forbidden', 403);
  };
  const operationSession = (supplied?: ClientSession | null) => {
    if (boundSession && supplied && boundSession !== supplied)
      throw new AppError('invalid_input', 400);
    return boundSession ?? supplied;
  };
  const permission = (access: 'read' | 'write' | 'reference', field?: string) =>
    hasPermission(context, access, field ? 'attribute' : 'entity', name, field);
  const checkFields = (
    value: unknown,
    access: 'read' | 'write',
    prefix = ''
  ) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [key, item] of Object.entries(value)) {
      if (key.startsWith('$')) {
        if (
          ![
            '$and',
            '$or',
            '$nor',
            '$eq',
            '$ne',
            '$in',
            '$nin',
            '$gt',
            '$gte',
            '$lt',
            '$lte',
            '$exists',
            '$regex',
            '$options',
            '$not',
            '$set',
            '$unset',
            '$inc',
            '$push',
            '$pull',
            '$addToSet',
            '$each',
            '$setOnInsert',
          ].includes(key)
        )
          fail({ kind: 'operator', access, key });
        if (Array.isArray(item))
          item.forEach((child) => checkFields(child, access, prefix));
        else checkFields(item, access, prefix);
        continue;
      }
      const field = (prefix ? prefix + '.' : '') + key;
      const owner = field.split('.')[0];
      if (owner !== '_id') {
        if (!Object.hasOwn(entity.attributes, owner)) fail({ kind: 'attribute_unknown', access, field: owner });
        if (!permission(access, owner)) fail({ kind: 'attribute', access, field: owner });
      }
    }
  };
  const checkReferences = async (
    value: Record<string, unknown>,
    fields: string[],
    session?: ClientSession | null
  ) => {
    for (const field of fields) {
      const attr = entity.attributes[field];
      if (
        !isAttrTypeDef(attr) ||
        !attr.referencesEntity ||
        value[field] == null
      )
        continue;
      if (!permission('reference', field)) fail({ kind: 'attribute', access: 'reference', field });
      if (!hasPermission(context, 'reference', 'entity', attr.referencesEntity))
        fail({ kind: 'entity', entity: attr.referencesEntity, access: 'reference' });
      const target = model.db.models[attr.referencesEntity];
      // A record-level refusal names the referenced entity and field: the record is absent or hidden by its ACL.
      const recordRefusal = { kind: 'record' as const, entity: attr.referencesEntity, access: 'reference' as const, field };
      if (!target) fail(recordRefusal);
      const ids = Array.isArray(value[field]) ? value[field] : [value[field]];
      for (const id of ids)
        if (
          !(await target.exists({
            $and: [
              { _id: id },
              buildPortableRecordAccessFilter(
                context.roleIds ?? [],
                'reference'
              ),
            ],
          }).session(session ?? null))
        )
          fail(recordRefusal);
    }
  };
  const wrapDocument = (document: any): any => {
    if (!document || typeof document.save !== 'function') return document;
    return new Proxy(document, {
      get(target, key) {
        if (key === 'save')
          return async (...args: any[]) => {
            if (!permission('write')) fail({ kind: 'entity', access: 'write' });
            const session = operationSession(args[0]?.session ?? target.$session?.());
            let stored: Record<string, unknown> | null = null;
            if (!target.isNew) {
              stored = (await model.findById(target._id).session(session ?? null).lean()) as Record<
                string,
                unknown
              > | null;
              if (!canAccessRecord(context, name, 'write', stored)) fail({ kind: 'record', access: 'write' });
            }
            for (const field of target.modifiedPaths()) {
              const owner = field.split('.')[0];
              if (owner !== '_id' && !permission('write', owner)) fail({ kind: 'attribute', access: 'write', field: owner });
            }
            await checkReferences(
              target.toObject(),
              target.modifiedPaths().map((field: string) => field.split('.')[0]), session
            );
            const next = stored
              ? {
                  ...stored,
                  ...Object.fromEntries(
                    target
                      .modifiedPaths()
                      .map((field: string) => [
                        field.split('.')[0],
                        target.get(field.split('.')[0]),
                      ])
                  ),
                }
              : target.toObject();
            if (!canAccessRecord(context, name, 'write', next)) fail({ kind: 'record', access: 'write' });
            return wrapDocument(await (boundSession ? target.save({ ...args[0], session: boundSession }) : target.save(...args)));
          };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };
  const wrapResult = (result: any): any =>
    Array.isArray(result) ? result.map(wrapDocument) : wrapDocument(result);
  const reads = new Set([
    'find',
    'findOne',
    'findById',
    'countDocuments',
    'exists',
    'distinct',
  ]);
  const writes = new Set([
    'updateOne',
    'updateMany',
    'findOneAndUpdate',
    'findByIdAndUpdate',
    'deleteOne',
    'deleteMany',
    'findOneAndDelete',
    'findByIdAndDelete',
  ]);
  const wrapQuery = (query: any, access: 'read' | 'write') => {
    const original = query.exec.bind(query);
    let checked = false;
    query.exec = async (...args: any[]) => {
      if (checked) throw new AppError('invalid_input', 400);
      checked = true;
      if (boundSession) query.session(operationSession(query.getOptions().session));
      if (!permission(access)) fail({ kind: 'entity', access });
      if (query.getOptions().upsert) fail();
      checkFields(query.getFilter(), 'read');
      checkFields(query.getOptions().sort, 'read');
      if (access === 'write') {
        const update = query.getUpdate();
        if (Array.isArray(update)) fail();
        checkFields(update, 'write');
        if (update) {
          const values = update.$set ?? update;
          await checkReferences(values, Object.keys(values), query.getOptions().session);
          for (const operation of ['$push', '$addToSet'])
            for (const [field, value] of Object.entries(
              update[operation] ?? {}
            )) {
              const owner = field.split('.')[0];
              if (
                field !== owner &&
                isAttrTypeDef(entity.attributes[owner]) &&
                entity.attributes[owner].referencesEntity
              )
                fail();
              const inserted =
                value && typeof value === 'object' && '$each' in value
                  ? (value as { $each: unknown }).$each
                  : value;
              await checkReferences({ [owner]: inserted }, [owner], query.getOptions().session);
            }
        }
      }
      if (
        query.getOptions().populate ||
        (query._mongooseOptions?.populate &&
          Object.keys(query._mongooseOptions.populate).length)
      )
        fail();
      const projection = query.projection();
      if (projection)
        for (const field of Object.keys(projection))
          if (!permission('read', field.replace(/^\+/, '')) && field !== '_id')
            fail({ kind: 'attribute', access: 'read', field: field.replace(/^\+/, '') });
      const denied = Object.keys(entity.attributes).filter(
        (field) => field !== '_id' && !permission('read', field)
      );
      // Mongo forbids mixing inclusion/exclusion. An inclusion is already checked; absent/exclusion projections add denied fields.
      if (
        !projection ||
        !Object.entries(projection).some(
          ([field, value]) => field !== '_id' && !!value
        )
      )
        query.select(Object.fromEntries(denied.map((field) => [field, 0])));
      query.setQuery({
        $and: [
          query.getFilter(),
          buildPortableRecordAccessFilter(context.roleIds ?? [], access),
        ],
      });
      return wrapResult(await original(...args));
    };
    return query;
  };
  return new Proxy(model, {
    construct(target, args) {
      if (!permission('write')) fail({ kind: 'entity', access: 'write' });
      checkFields(args[0], 'write');
      return wrapDocument(Reflect.construct(target, args));
    },
    get(target, key) {
      if (typeof key === 'string' && (reads.has(key) || writes.has(key)))
        return (...args: any[]) => {
          if (key === 'distinct' && !permission('read', args[0])) fail({ kind: 'attribute', access: 'read', field: args[0] });
          return wrapQuery(
            (target as any)[key](...args),
            writes.has(key) ? 'write' : 'read'
          );
        };
      if (key === 'create')
        return async (values: any, options?: any) => {
          if (!permission('write')) fail({ kind: 'entity', access: 'write' });
          const list = Array.isArray(values) ? values : [values];
          const saved = [];
          for (const item of list) {
            checkFields(item, 'write');
            const document = wrapDocument(new target(item));
            saved.push(await document.save(options));
          }
          return Array.isArray(values) ? saved : saved[0];
        };
      if (
        key === 'insertMany' ||
        key === 'aggregate' ||
        key === 'bulkWrite' ||
        key === 'collection' ||
        key === 'db' ||
        key === 'watch' ||
        key === 'replaceOne' ||
        key === 'findOneAndReplace' ||
        key === 'estimatedDocumentCount'
      )
        return () => fail();
      const value = Reflect.get(target, key, target);
      if (typeof value === 'function' && typeof key === 'string') return () => fail();
      return value;
    },
  });
}
