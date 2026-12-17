import 'server-only';
import { Types } from 'mongoose';
import { toFullEntityName, isAttrTypeDef } from '@gdmn/db-er';
import {
  RelationScopeSchema,
  publicPageDefinition,
  type DataRecord,
} from '@gdmn/data-ui';
import { collectReferenceFields } from '@gdmn/data-ui/master-detail';
import { pageContext } from './data-pages';
import { entities } from './data-model';
import { requirePermission, can,requireAttribute } from './permissions';
import { AppError } from './errors';
type Context = Awaited<ReturnType<typeof pageContext>>;
const invalid = () => new AppError('invalid_input', 400);
const writableRelationField = (
  page: Context['page'],
  field: string | null | undefined
) => {
  if (!field || page.operations?.update === false) return false;
  const attr = page.entity.attributes[field];
  return (
    isAttrTypeDef(attr) &&
    !attr.readonly &&
    (!page.operations?.updateFields ||
      page.operations.updateFields.includes(field))
  );
};

export async function resolveDataContext(
  id: string,
  write = false,
  rawScope?: unknown
) {
  const parent = await pageContext(id, rawScope ? false : write);
  if (rawScope === undefined)
    return { ...parent, filter: {}, settingsKey: id, relation: null };
  const parsed = RelationScopeSchema.safeParse(rawScope);
  if (!parsed.success) throw invalid();
  const scope = parsed.data;
  const view = parent.page.detail?.views.find(
    (item) => item.id === scope.viewId
  );
  if (!view) throw invalid();
  const detail = await pageContext(view.pageId, write);
  const binding = view.relation;
  if (binding.detailEntityName !== detail.entity) throw invalid();
  const masterId = new Types.ObjectId(scope.masterId);
  const master = await parent.model.findById(masterId).lean();
  if (!master) throw new AppError('invalid_input', 404);
  let filter: Record<string, unknown> = {};
  let linkEntity: string | undefined;
  let linkFilter: Record<string, unknown> | undefined;
  const reference = (
    entity: Context['page']['entity'],
    field: string | undefined | null,
    target: string
  ) => {
    const ref = collectReferenceFields(entity).find(
      (item) => item.fieldName === field && item.referencesEntity === target
    );
    if (!ref) throw invalid();
    return ref;
  };
  if (binding.mode === 'detail-ref-master') {
    reference(detail.page.entity, binding.masterLinkField, parent.entity);
    filter = { [binding.masterLinkField!]: masterId };
  } else if (binding.mode === 'master-ref-detail') {
    reference(parent.page.entity, binding.detailLinkField, detail.entity);
    const raw = master[binding.detailLinkField!];
    const ids = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(
      (value) => new Types.ObjectId(String(value))
    );
    filter = { _id: { $in: ids } };
  } else if (binding.mode === 'link-entity') {
    const entity = entities.find(
      (entity) => toFullEntityName(entity) === binding.linkCollectionName
    );
    if (!entity) throw invalid();
    linkEntity = toFullEntityName(entity);
    requirePermission(parent.user, 'read', linkEntity);
    reference(entity, binding.linkCollectionMasterField, parent.entity);
    reference(entity, binding.linkCollectionDetailField, detail.entity);
    linkFilter = { [binding.linkCollectionMasterField!]: masterId };
    if (binding.subtreeLinkField) {
      const ref = reference(entity, binding.subtreeLinkField, parent.entity);
      if (!ref.isArray) throw invalid();
      linkFilter = {
        $or: [linkFilter, { [binding.subtreeLinkField]: masterId }],
      };
    }
    const links = await parent.db
      .entity<DataRecord>(linkEntity)
      .find(linkFilter)
      .select(binding.linkCollectionDetailField!)
      .lean();
    const ids = links.flatMap((link) => {
      const value = link[binding.linkCollectionDetailField!];
      return Array.isArray(value) ? value : value ? [value] : [];
    });
    filter = { _id: { $in: ids } };
  } else throw invalid();
  const writeEntity =
    binding.mode === 'detail-ref-master'
      ? detail.entity
      : binding.mode === 'master-ref-detail'
        ? parent.entity
        : linkEntity!;
  return {
    ...detail,
    filter,
    settingsKey: id + ':detail:' + scope.viewId,
    relation: {
      binding,
      master,
      masterId,
      parent,
      linkEntity,
      linkFilter,
      canRelate:
        can(parent.user, 'write', writeEntity) &&
        (binding.mode === 'detail-ref-master'
          ? writableRelationField(detail.page, binding.masterLinkField)
          : binding.mode === 'master-ref-detail'
            ? writableRelationField(parent.page, binding.detailLinkField)
            : true),
      writeEntity,
    },
  };
}

export async function changeDataLinks(
  id: string,
  raw: unknown,
  scope: unknown,
  link: boolean
) {
  const context = await resolveDataContext(id, false, scope);
  const relation = context.relation;
  if (!relation) throw invalid();
  if (!relation.canRelate) throw new AppError('forbidden', 403);
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > 100 ||
    raw.some(
      (value) => typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value)
    )
  )
    throw invalid();
  requirePermission(context.user, 'write', relation.writeEntity);
  const field=relation.binding.mode==='master-ref-detail'?relation.binding.detailLinkField:relation.binding.mode==='detail-ref-master'?relation.binding.masterLinkField:relation.binding.linkCollectionDetailField;
  requireAttribute(context.user,'write',relation.writeEntity,field!);
  requirePermission(context.user,'reference',context.entity);
  const ids = [...new Set(raw as string[])].map(
    (value) => new Types.ObjectId(value)
  );
  const count = await context.model.countDocuments({ _id: { $in: ids } });
  if (count !== ids.length) throw invalid();
  const { binding, parent, masterId } = relation;
  if (binding.mode === 'master-ref-detail') {
    const ref = collectReferenceFields(parent.page.entity).find(
      (item) => item.fieldName === binding.detailLinkField
    )!;
    if (!ref.isArray && ids.length !== 1) throw invalid();
    if (ref.isArray)
      await parent.model.updateOne(
        { _id: masterId },
        link
          ? { $addToSet: { [binding.detailLinkField!]: { $each: ids } } }
          : { $pull: { [binding.detailLinkField!]: { $in: ids } } },
        { runValidators: true }
      );
    else if (link)
      await parent.model.updateOne(
        { _id: masterId },
        { $set: { [binding.detailLinkField!]: ids[0] } },
        { runValidators: true }
      );
    else
      await parent.model.updateOne(
        { _id: masterId, [binding.detailLinkField!]: { $in: ids } },
        { $unset: { [binding.detailLinkField!]: 1 } },
        { runValidators: true }
      );
  } else if (binding.mode === 'detail-ref-master') {
    const field = binding.masterLinkField!;
    const ref = collectReferenceFields(context.page.entity).find(
      (item) => item.fieldName === field
    )!;
    if (ref.isArray)
      await context.model.updateMany(
        { _id: { $in: ids } },
        link
          ? { $addToSet: { [field]: masterId } }
          : { $pull: { [field]: masterId } },
        { runValidators: true }
      );
    else if (link)
      await context.model.updateMany(
        { _id: { $in: ids } },
        { $set: { [field]: masterId } },
        { runValidators: true }
      );
    else
      await context.model.updateMany(
        { _id: { $in: ids }, [field]: masterId },
        { $unset: { [field]: 1 } },
        { runValidators: true }
      );
  } else {
    const model = context.db.entity<DataRecord>(relation.linkEntity!);
    for (const target of ids) {
      const fields = {
        [binding.linkCollectionMasterField!]: masterId,
        [binding.linkCollectionDetailField!]: target,
      };
      if (link) {
        if (!(await model.exists(fields))) await model.create(fields);
      } else await model.deleteMany(fields);
    }
  }
  return { ok: true };
}

export async function relationOptions(
  id: string,
  raw: unknown,
  scope: unknown
) {
  const context = await resolveDataContext(id, false, scope);
  if (!context.relation?.canRelate) throw new AppError('forbidden', 403);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const query = raw as { search?: string; cursor?: string };
  if (
    Object.keys(query).some((key) => !['search', 'cursor'].includes(key)) ||
    (query.search !== undefined &&
      (typeof query.search !== 'string' || query.search.length > 200)) ||
    (query.cursor !== undefined && !/^[a-f0-9]{24}$/i.test(query.cursor))
  )
    throw invalid();
  const columns = publicPageDefinition(context.page)
    .columns.slice(0, 3)
    .map((column) => column.field);
  const stringFields = columns.filter((field) => {
    const attr = context.page.entity.attributes[field];
    return isAttrTypeDef(attr) && attr.type === 'string';
  });
  const filter = {
    ...(query.cursor ? { _id: { $gt: new Types.ObjectId(query.cursor) } } : {}),
    ...(query.search && stringFields.length
      ? {
          $or: stringFields.map((field) => ({
            [field]: {
              $regex: query.search!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
              $options: 'i',
            },
          })),
        }
      : {}),
  };
  const rows = await context.model
    .find(filter)
    .select(['_id', ...columns].join(' '))
    .sort({ _id: 1 })
    .limit(26)
    .lean();
  return {
    items: rows.slice(0, 25).map((row) => ({
      id: String(row._id),
      label:
        columns
          .map((field) => String(row[field] ?? ''))
          .filter(Boolean)
          .join(' · ') || String(row._id),
    })),
    ...(rows.length > 25 ? { nextCursor: String(rows[24]!._id) } : {}),
  };
}
