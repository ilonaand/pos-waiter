import 'server-only';
import { removeRecordAttachments } from './record-attachments';
import { resolveDataContext, changeDataLinks } from './data-relations';
import { Types, type Model } from 'mongoose';
import { isAttrTypeDef, isServerAuditAttribute } from '@gdmn/db-er';
import {
  GridPreferencesSchema,
  publicPageDefinition,
  ListQuerySchema,
  allowedFields,
  validateCreateInput,
  temporalStoredValue,
  ReferenceQuerySchema,
  referenceDefinition,
  referenceLabel,
  validDataValue,
  publicDataRecord,
  mergePublicDataValue,
  referenceAttribute,
  dataReferenceEntries,
  type ReferenceLabels,
  type DataPageDefinition,
  type DataRecord,
  type DesignSnapshot,
} from '@gdmn/data-ui';
import { dataPages } from '../data-pages';
import { requireCurrentUser } from './identity';
import { requireReadyDatabase } from './database';
import {
  requirePermission,
  can,
  canAttribute,
  requireAttribute,
  guardedModel,
} from './permissions';
import { AppError, DataWriteRefusal } from './errors';
import manifest from './manifest';
import { sourceDesign, saveSourceDesign } from './form-source';
import { selectLocale } from '../i18n/dictionaries';
import { entities } from './data-model';
import { dataPageServerExtensions } from './data-page-extensions';
import { stampDataPageAudit } from './data-page-audit';
import { beforeCreate, beforeUpdate } from '@gdmn/db-er/methods';
import {
  serverMethodContext,
  invokeServerMethod,
} from './entity-method-runtime';

export async function pageContext(id: string, write = false) {
  const user = await requireCurrentUser();
  const page = dataPages.find((p) => p.id === id);
  if (
    !page ||
    !/^[a-zA-Z_][a-zA-Z0-9_-]{0,79}$/.test(id) ||
    page.entity.namespace === 'starter'
  )
    throw new AppError('invalid_input', 400);
  const entity = page.entity.namespace + ':' + page.entity.name;
  validateCreateInput(page);
  requirePermission(user, 'read', entity);
  if (write) requirePermission(user, 'write', entity);
  const database = await requireReadyDatabase();
  const db = {
    ...database,
    entity: <T = DataRecord>(name: string): Model<T> => {
      const definition = entities.find(
        (item) => item.namespace + ':' + item.name === name
      );
      if (!definition) throw new AppError('invalid_input', 400);
      return guardedModel<T>(user, definition, database.entity<T>(name));
    },
  };
  return { user, page, db, entity, model: db.entity<DataRecord>(entity) };
}
function input<T>(operation: () => T): T {
  try {
    return operation();
  } catch {
    throw new AppError('invalid_input', 400);
  }
}
function parseStored<T>(value: string | undefined, fallback: T): T {
  return value ? (JSON.parse(value) as T) : fallback;
}
export async function dataPageState(id: string, scope?: unknown) {
  const { user, page, db, entity, settingsKey, relation } =
    await resolveDataContext(id, false, scope);
  requirePermission(user, 'read', 'starter:UserSetting');
  const profile = await db.UserSetting.findOne({
    userId: new Types.ObjectId(user.id),
  }).lean();
  const source = await sourceDesign(page);
  const designAllowed = can(user, 'write', 'starter:PageDesign');
  const preferences = parseStored(
    profile?.pagePreferences &&
      Object.hasOwn(profile.pagePreferences, settingsKey)
      ? profile.pagePreferences[settingsKey]
      : undefined,
    null
  );
  return {
    preferences,
    definition: {
      ...authorizedDefinition(page, user),
      detail: relation ? undefined : page.detail,
    },
    design: source.snapshot,
    designAccess: designAllowed
      ? source.access
      : {
          enabled: false,
          context: source.access.context,
          reason: 'permission' as const,
        },
    designReadonly:
      !source.writable && can(user, 'write', 'starter:PageDesign'),
    access: {
      relate: relation?.canRelate ?? false,
      create:
        (!relation || relation.canRelate) &&
        page.operations?.create !== false &&
        can(user, 'write', entity),
      edit: page.operations?.update !== false && can(user, 'write', entity),
      delete: page.operations?.delete !== false && can(user, 'write', entity),
      design: source.writable && can(user, 'write', 'starter:PageDesign'),
    },
  };
}
function publicFields(
  page: DataPageDefinition,
  user?: Awaited<ReturnType<typeof requireCurrentUser>>
) {
  return allowedFields(page).filter(
    (field) =>
      !user ||
      canAttribute(
        user,
        'read',
        page.entity.namespace + ':' + page.entity.name,
        field
      )
  );
}
export function authorizedDefinition(
  page: DataPageDefinition,
  user: Awaited<ReturnType<typeof requireCurrentUser>>
) {
  const definition = publicPageDefinition(page);
  const name = page.entity.namespace + ':' + page.entity.name;
  const fields = publicFields(page, user);
  const writable = (allowed: string[] | undefined) =>
    fields.filter(
      (field) =>
        (!allowed || allowed.includes(field)) &&
        canAttribute(user, 'write', name, field)
    );
  return {
    ...definition,
    columns: definition.columns.filter((column) =>
      fields.includes(column.field)
    ),
    design: {
      ...definition.design,
      fields: definition.design.fields.filter((field) =>
        fields.includes(field.field)
      ),
    },
    entity: {
      ...definition.entity,
      attributes: Object.fromEntries(
        Object.entries(definition.entity.attributes).filter(
          ([field]) => field === '_id' || fields.includes(field)
        )
      ),
    },
    operations: {
      ...definition.operations,
      createFields: writable(definition.operations?.createFields),
      updateFields: writable(definition.operations?.updateFields),
    },
  };
}
function filterValue(
  page: DataPageDefinition,
  field: string,
  value: unknown
): unknown {
  const attr = page.entity.attributes[field];
  if (Array.isArray(value))
    return value.map((item) => filterValue(page, field, item));
  if (!isAttrTypeDef(attr)) throw new AppError('invalid_input', 400);
  if (attr.type === 'number') {
    if (value === '' || typeof value === 'boolean')
      throw new AppError('invalid_input', 400);
    const number = Number(value);
    if (!Number.isFinite(number)) throw new AppError('invalid_input', 400);
    return number;
  }
  if (attr.type === 'boolean') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw new AppError('invalid_input', 400);
  }
  if (
    attr.type === 'date' ||
    attr.type === 'timestamp' ||
    attr.type === 'time'
  ) {
    const date = new Date(
      attr.type === 'time'
        ? temporalStoredValue('time', String(value))!
        : String(value)
    );
    if (!Number.isFinite(date.valueOf()))
      throw new AppError('invalid_input', 400);
    return date;
  }
  if (attr.enum) {
    if (!attr.enum.includes(value as never))
      throw new AppError('invalid_input', 400);
    return value;
  }
  if (attr.type === 'objectid') {
    if (typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value))
      throw new AppError('invalid_input', 400);
    return new Types.ObjectId(value);
  }
  return String(value);
}
export async function listDataRecords(
  id: string,
  raw: unknown,
  scope?: unknown
) {
  const context = await resolveDataContext(id, false, scope);
  const { page, model } = context;
  const query = input(() => ListQuerySchema.parse(raw));
  const fields = publicFields(page, context.user);
  if (
    (query.sortTerms ?? (query.sort ? [query.sort] : [])).some(
      (term) => !fields.includes(term.field)
    )
  )
    throw new AppError('invalid_input', 400);
  const clauses: Record<string, unknown>[] = query.filters.map((f) => {
    if (!fields.includes(f.field)) throw new AppError('invalid_input', 400);
    const value = filterValue(page, f.field, f.value);
    if (f.operator === 'contains') {
      const attr = page.entity.attributes[f.field];
      if (
        !isAttrTypeDef(attr) ||
        attr.type !== 'string' ||
        String(value).length > 200
      )
        throw new AppError('invalid_input', 400);
      return {
        [f.field]: {
          $regex: String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          $options: 'i',
        },
      };
    }
    return {
      [f.field]: {
        [{
          eq: '$eq',
          gte: '$gte',
          lte: '$lte',
          gt: '$gt',
          lt: '$lt',
          in: '$in',
        }[f.operator]]: value,
      },
    };
  });
  if (query.tree) {
    const profile = page.tree;
    if (!profile || profile.entityName !== context.entity)
      throw new AppError('invalid_input', 400);
    requireAttribute(context.user, 'read', context.entity, profile.parentField);
    if (profile.hierarchyField)
      requireAttribute(
        context.user,
        'read',
        context.entity,
        profile.hierarchyField
      );
    const parent = page.entity.attributes[profile.parentField];
    if (
      !isAttrTypeDef(parent) ||
      parent.type !== 'objectid' ||
      parent.referencesEntity !== context.entity ||
      parent.visibility === 'private'
    )
      throw new AppError('invalid_input', 400);
    clauses.push({
      [profile.parentField]: query.tree.parentId
        ? new Types.ObjectId(query.tree.parentId)
        : null,
    } as (typeof clauses)[number]);
    if (query.tree.hierarchyId) {
      if (!profile.hierarchyField) throw new AppError('invalid_input', 400);
      clauses.push({
        [profile.hierarchyField]: new Types.ObjectId(query.tree.hierarchyId),
      } as (typeof clauses)[number]);
    }
    if (!fields.includes(profile.parentField)) fields.push(profile.parentField);
  }
  const filter = { $and: [context.filter, ...clauses] };
  const terms = query.sortTerms ?? (query.sort ? [query.sort] : []);
  const sort: Record<string, 1 | -1> = {
    ...Object.fromEntries(
      terms.map((term) => [
        term.field,
        term.direction === 'asc' ? (1 as const) : (-1 as const),
      ])
    ),
    _id: 1,
  };
  const [rows, total] = await Promise.all([
    model
      .find(filter)
      .select(['_id', ...fields].join(' '))
      .sort(sort)
      .skip(query.page * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    model.countDocuments(filter),
  ]);
  const referenceLabels: ReferenceLabels = {};
  let labelsTruncated = false;
  for (const field of fields) {
    const attr = page.entity.attributes[field];
    if (
      !isAttrTypeDef(attr) ||
      !attr.referencesEntity ||
      attr.type !== 'objectid'
    )
      continue;
    if (
      !can(context.user, 'read', attr.referencesEntity) ||
      !can(context.user, 'reference', attr.referencesEntity) ||
      !canAttribute(context.user, 'reference', context.entity, field)
    )
      continue;
    const ids = [
      ...new Set(
        rows
          .map((row) => row[field])
          .filter(Boolean)
          .map(String)
      ),
    ];
    if (!ids.length) continue;
    const result = await lookupReferences(context, { field, ids });
    const labels = Object.fromEntries(
      result.items.map((item) => [item.id, item.label])
    );
    if (
      Buffer.byteLength(
        JSON.stringify({ ...referenceLabels, [field]: labels })
      ) >
      64 * 1024
    ) {
      labelsTruncated = true;
      break;
    }
    referenceLabels[field] = labels;
    if (result.nextCursor) labelsTruncated = true;
  }
  return {
    rows: (JSON.parse(JSON.stringify(rows)) as DataRecord[]).map((row) =>
      publicDataRecord(page.entity, row)
    ),
    total,
    referenceLabels,
    labelsTruncated,
  };
}

async function lookupReferences(
  context: Awaited<ReturnType<typeof pageContext>>,
  raw: unknown,
  eligible = false
) {
  const query = input(() => ReferenceQuerySchema.parse(raw));
  if (
    !publicFields(context.page, context.user).includes(
      query.field.split('.')[0]!
    )
  )
    throw new AppError('invalid_input', 400);
  const definition = input(() =>
    referenceDefinition(context.page, query.field, entities)
  );
  const targetName = `${definition.target.namespace}:${definition.target.name}`;
  requirePermission(context.user, 'reference', targetName);
  requirePermission(context.user, 'read', targetName);
  requireAttribute(context.user, 'reference', context.entity, query.field);
  for (const field of definition.fields)
    requireAttribute(context.user, 'read', targetName, field);
  for (const item of definition.filters)
    requireAttribute(context.user, 'read', targetName, item.field);
  const model = context.db.entity<DataRecord>(targetName);
  const clauses: Record<string, unknown>[] = [];
  if (!query.ids || eligible)
    for (const item of definition.filters)
      clauses.push({
        [item.field]: filterValue(
          { ...context.page, entity: definition.target },
          item.field,
          item.value
        ),
      });
  if (query.ids)
    clauses.push({
      _id: { $in: query.ids.map((id) => new Types.ObjectId(id)) },
    });
  if (query.cursor)
    clauses.push({ _id: { $gt: new Types.ObjectId(query.cursor) } });
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fields = definition.fields.filter((field) => {
      const attr = definition.target.attributes[field];
      return isAttrTypeDef(attr) && attr.type === 'string';
    });
    if (!fields.length) return { items: [] };
    clauses.push({
      $or: fields.map((field) => ({
        [field]: { $regex: escaped, $options: 'i' },
      })),
    });
  }
  const limit = query.ids ? 100 : 25;
  const rows = await model
    .find(clauses.length ? { $and: clauses } : {})
    .select(['_id', ...definition.fields].join(' '))
    .sort({ _id: 1 })
    .limit(limit + 1)
    .lean();
  const items: { id: string; label: string }[] = [];
  for (const row of rows.slice(0, limit)) {
    const item = {
      id: String(row._id),
      label: referenceLabel(row, definition.fields),
    };
    if (Buffer.byteLength(JSON.stringify([...items, item])) > 24 * 1024) break;
    items.push(item);
  }
  return {
    items,
    ...(items.length < rows.length && items.length
      ? { nextCursor: items.at(-1)!.id }
      : {}),
  };
}
export async function referenceRecords(
  id: string,
  raw: unknown,
  scope?: unknown
) {
  return lookupReferences(await resolveDataContext(id, false, scope), raw);
}
function recordValues(page: DataPageDefinition, raw: unknown): DataRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new AppError('invalid_input', 400);
  const fields = publicFields(page);
  const record = raw as DataRecord;
  for (const [key, value] of Object.entries(record)) {
    if (key === '_id') {
      if (typeof value !== 'string' || !Types.ObjectId.isValid(value))
        throw new AppError('invalid_input', 400);
      continue;
    }
    if (!fields.includes(key)) throw new AppError('invalid_input', 400);
    const attr = page.entity.attributes[key];
    if (!isAttrTypeDef(attr)) throw new AppError('invalid_input', 400);
    if (['array', 'object', 'map', 'mixed'].includes(String(attr.type))) {
      if (!validDataValue(attr, value))
        throw new AppError('invalid_input', 400);
      continue;
    }
    if (
      !record._id &&
      page.operations?.createOptionalFields?.includes(key) &&
      value === ''
    )
      continue;
    if (value === null) continue;
    if (
      attr.type === 'number' &&
      (typeof value !== 'number' || !Number.isFinite(value))
    )
      throw new AppError('invalid_input', 400);
    if (attr.type === 'boolean' && typeof value !== 'boolean')
      throw new AppError('invalid_input', 400);
    if (
      attr.type !== 'number' &&
      attr.type !== 'boolean' &&
      typeof value !== 'string'
    )
      throw new AppError('invalid_input', 400);
    if (attr.enum && !attr.enum.includes(value as never))
      throw new AppError('invalid_input', 400);
  }
  return record;
}
export async function getDataRecord(
  id: string,
  recordId: unknown,
  scope?: unknown
) {
  const { page, model, filter, user } = await resolveDataContext(
    id,
    false,
    scope
  );
  if (typeof recordId !== 'string' || !/^[a-f0-9]{24}$/i.test(recordId))
    throw new AppError('invalid_input', 400);
  const record = await model
    .findOne({ $and: [filter, { _id: recordId }] })
    .select(['_id', ...publicFields(page, user)].join(' '))
    .lean();
  if (!record) throw new AppError('invalid_input', 404);
  return publicDataRecord(page.entity, JSON.parse(JSON.stringify(record)));
}
export async function checkReferenceValue(
  context: Awaited<ReturnType<typeof pageContext>>,
  key: string,
  value: unknown,
  prior: unknown
) {
  const rawAttr = context.page.entity.attributes[key];
  if (
    isAttrTypeDef(rawAttr) &&
    ['array', 'object'].includes(String(rawAttr.type)) &&
    value != null &&
    typeof value === 'object'
  ) {
    const previous = dataReferenceEntries(rawAttr, prior, key);
    for (const item of dataReferenceEntries(rawAttr, value, key))
      await checkReferenceValue(
        context,
        item.field,
        item.value,
        previous.find(
          (old) =>
            old.field === item.field && String(old.value) === String(item.value)
        )?.value
      );
    return;
  }
  const attr = referenceAttribute(context.page.entity, key);
  if (
    !isAttrTypeDef(attr) ||
    attr.type !== 'objectid' ||
    !attr.referencesEntity
  )
    return;
  if (value == null) {
    if (attr.required || attr.nullable === false)
      throw new AppError('invalid_input', 400);
    return;
  }
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/iu.test(value))
    throw new AppError('invalid_input', 400);
  if (publicFields(context.page).includes(key.split('.')[0]!)) {
    const result = await lookupReferences(
      context,
      { field: key, ids: [value] },
      String(prior) !== value
    );
    if (!result.items.some((item) => item.id === value))
      throw new AppError('invalid_input', 400);
  } else {
    requirePermission(context.user, 'read', attr.referencesEntity);
    if (
      !(await context.db.entity(attr.referencesEntity).exists({ _id: value }))
    )
      throw new AppError('invalid_input', 400);
  }
}
export async function saveDataRecord(
  id: string,
  raw: unknown,
  scope?: unknown
) {
  const context = await resolveDataContext(id, true, scope);
  const { page, model } = context;
  const record = recordValues(page, raw);
  const { _id, ...values } = record;
  if ((_id ? page.operations?.update : page.operations?.create) === false)
    throw new AppError('forbidden', 403);
  if (!_id && context.relation) {
    if (!context.relation.canRelate) throw new AppError('forbidden', 403);
    requirePermission(context.user, 'write', context.relation.writeEntity);
  }
  const doc = _id
    ? await model.findOne({ $and: [context.filter, { _id }] })
    : new model();
  if (!doc) throw new AppError('invalid_input', 404);
  const extension = Object.hasOwn(dataPageServerExtensions, page.id)
    ? dataPageServerExtensions[page.id]
    : undefined;
  const current: DataRecord = { ...doc.toObject(), _id: String(doc._id) };
  const originalValues: DataRecord = doc.toObject();
  const writableValues: DataRecord = {};
  for (const [key, value] of Object.entries(values)) {
    if (isServerAuditAttribute(key, page.entity.attributes[key])) continue;
    const editableFields = _id
      ? page.operations?.updateFields
      : page.operations?.createFields;
    if (
      !canAttribute(context.user, 'write', context.entity, key) ||
      (editableFields && !editableFields.includes(key))
    ) {
      if (JSON.stringify(doc.get(key)) !== JSON.stringify(value))
        throw Object.hasOwn(page.entity.attributes, key)
          ? new DataWriteRefusal(
              key,
              _id ? 'update' : 'create',
              editableFields && !editableFields.includes(key)
                ? 'operation_field'
                : 'field_access'
            )
          : new AppError('forbidden', 403);
      continue;
    }
    if (
      !_id &&
      page.operations?.createOptionalFields?.includes(key) &&
      (value === null || value === '')
    )
      continue;
    await checkReferenceValue(context, key, value, current[key]);
    let merged: unknown;
    try {
      merged = mergePublicDataValue(
        page.entity.attributes[key] as import('@gdmn/db-er').AttrTypeDef,
        value,
        JSON.parse(JSON.stringify(doc.get(key) ?? null))
      );
    } catch {
      throw Object.hasOwn(page.entity.attributes, key)
        ? new DataWriteRefusal(key, _id ? 'update' : 'create', 'public_value')
        : new AppError('forbidden', 403);
    }
    doc.set(key, merged);
    writableValues[key] = merged;
  }
  const relationField =
    context.relation?.binding.mode === 'detail-ref-master'
      ? context.relation.binding.masterLinkField
      : undefined;
  if (relationField) {
    if (Object.hasOwn(values, relationField)) {
      const submitted = values[relationField];
      const array =
        isAttrTypeDef(page.entity.attributes[relationField]) &&
        page.entity.attributes[relationField].type === 'array';
      const parentId = String(context.relation!.masterId);
      if (
        array
          ? !Array.isArray(submitted) ||
            !submitted.map(String).includes(parentId)
          : submitted != null && String(submitted) !== parentId
      )
        throw new AppError('forbidden', 403);
    }
    const prior = doc.get(relationField);
    const attr = page.entity.attributes[relationField];
    const value =
      isAttrTypeDef(attr) && attr.type === 'array'
        ? [
            ...new Set([
              ...(Array.isArray(prior) ? prior.map(String) : []),
              context.relation!.masterId,
            ]),
          ]
        : context.relation!.masterId;
    doc.set(relationField, value);
    writableValues[relationField] = value;
  }
  const create = !_id ? extension?.create : undefined;
  let savedId = String(doc._id);
  if (create) {
    // Shape, writable-field and reference checks ran above. The handler may normalize inputs
    // and supply defaults before its model persistence performs full schema validation.
    const saved = await create(context, writableValues);
    if (typeof saved?.id !== 'string' || !/^[a-f0-9]{24}$/i.test(saved.id))
      throw new AppError('internal_error', 500);
    savedId = saved.id;
  } else {
    const methodContext = await serverMethodContext(context.entity);
    const outcome = _id
      ? await invokeServerMethod(
          beforeUpdate,
          { oldRecord: current, changes: writableValues },
          methodContext,
          writableValues
        )
      : await invokeServerMethod(
          beforeCreate,
          { values: writableValues },
          methodContext,
          writableValues
        );
    if (outcome.status === 'cancel')
      throw new AppError('method_cancelled', 409);
    const patch = outcome.value;
    if (
      !patch ||
      typeof patch !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(patch)) ||
      Object.keys(patch).some(
        (key) =>
          key === '_id' ||
          key.startsWith('$') ||
          key.includes('.') ||
          !Object.hasOwn(page.entity.attributes, key)
      )
    )
      throw new AppError('invalid_method_result', 400);
    // A complete returned patch replaces the checked input, rather than merging dropped keys back in.
    for (const key of Object.keys(writableValues))
      doc.set(key, originalValues[key]);
    for (const [key, value] of Object.entries(patch)) {
      if (isServerAuditAttribute(key, page.entity.attributes[key])) continue;
      await checkReferenceValue(context, key, value, current[key]);
      doc.set(key, value);
    }
    if (relationField) doc.set(relationField, writableValues[relationField]);
    stampDataPageAudit(doc, page.entity, context.user.id, !_id);
    await doc.save();
  }
  if (!_id && context.relation)
    await changeDataLinks(id, [String(savedId)], scope, true);
  // Never return unprojected model defaults/private fields.
  const saved = await model
    .findById(savedId)
    .select(['_id', ...publicFields(page, context.user)].join(' '))
    .lean();
  if (!saved) throw new AppError('internal_error', 500);
  return publicDataRecord(page.entity, JSON.parse(JSON.stringify(saved)));
}
export async function removeDataRecord(
  id: string,
  recordId: unknown,
  scope?: unknown
) {
  const { model, page, filter, db } = await resolveDataContext(id, true, scope);
  if (page.operations?.delete === false) throw new AppError('forbidden', 403);
  if (typeof recordId !== 'string' || !Types.ObjectId.isValid(recordId))
    throw new AppError('invalid_input', 400);
  const removed = await model.deleteOne({
    $and: [filter, { _id: new Types.ObjectId(recordId) }],
  });
  if (removed.deletedCount)
    await removeRecordAttachments(page.id, recordId, db);
  return { ok: true };
}
export async function saveGridPreferences(
  id: string,
  raw: unknown,
  scope?: unknown
) {
  const { user, page, db, settingsKey } = await resolveDataContext(
    id,
    false,
    scope
  );
  requirePermission(user, 'write', 'starter:UserSetting');
  const preferences = input(() => GridPreferencesSchema.parse(raw));
  if (
    Object.keys(preferences.columnSettings ?? {}).some(
      (key) => !page.columns.some((column) => column.field === key)
    ) ||
    (preferences.detail?.viewId &&
      !page.detail?.views.some(
        (view) => view.id === preferences.detail?.viewId
      )) ||
    preferences.columns.some(
      (c) => !page.columns.some((p) => p.field === c.field)
    ) ||
    (
      preferences.sortTerms ?? (preferences.sort ? [preferences.sort] : [])
    ).some((term) => !page.columns.some((p) => p.field === term.field))
  )
    throw new AppError('invalid_input', 400);
  await db.UserSetting.updateOne(
    { userId: new Types.ObjectId(user.id) },
    {
      $set: { ['pagePreferences.' + settingsKey]: JSON.stringify(preferences) },
      $setOnInsert: {
        locale: selectLocale(manifest.defaultLocale),
        uiLocale: 'system',
        homeMessage: '',
      },
    },
    { upsert: true, runValidators: true }
  );
  return { ok: true };
}
export async function savePageDesign(
  id: string,
  raw: unknown,
  scope?: unknown
): Promise<DesignSnapshot<string | null>> {
  const { user, page } = await resolveDataContext(id, false, scope);
  requirePermission(user, 'write', 'starter:PageDesign');
  return saveSourceDesign(page, raw);
}
