import 'server-only';
import {Types, type PipelineStage} from 'mongoose';
import {entityCollectionName, toFullEntityName, isAttrTypeDef, type Entity} from '@gdmn/db-er';
import {DATA_PAGE_QUERY_LIMITS, allowedFields, createBoundedDataPageRows, type DataPageReadResult} from '@gdmn/data-ui';
import {compileDataPageQuery, DataPageQueryError, type QuerySource} from '@gdmn/data-ui/server/data-page-query';
import {collectReferenceFields} from '@gdmn/data-ui/master-detail';
import {resolveDataContext} from './data-relations';
import {entities} from './data-model';
import {requireReadyDatabase} from './database';
import {canAttribute, requirePermission, recordAccessFilter} from './permissions';
import {AppError} from './errors';

/** The sole authorized aggregate entry for a registered data page. Application models remain guarded. */
export async function queryDataPage(id: string, raw: unknown, scope?: unknown): Promise<DataPageReadResult> {
  const context = await resolveDataContext(id, false, scope);
  const {user} = context;
  const registry = await requireReadyDatabase();
  const definitions = new Map(entities.map(entity => [toFullEntityName(entity), entity]));
  function attribute(entity: Entity, path: string): any {
    let attributes: any = entity.attributes, value: any;
    for (const name of path.split('.')) {
      if (!attributes || !Object.hasOwn(attributes, name)) throw new DataPageQueryError('invalid_input');
      value = attributes[name];
      if (value?.visibility === 'private') throw new DataPageQueryError('forbidden');
      attributes = isAttrTypeDef(value) ? value.of : value;
      if (isAttrTypeDef(attributes) && attributes.type === 'object') attributes = attributes.of;
      if (Array.isArray(value)) attributes = value[0];
    }
    return value;
  }
  const readablePaths = (entity: Entity, permitted?: string[], prefix = '', attributes: any = entity.attributes): string[] => {
    const result: string[] = [];
    for (const [name, value] of Object.entries(attributes ?? {}) as [string, any][]) {
      const field = prefix + name;
      if (!prefix && permitted && !permitted.includes(name) && name !== '_id') continue;
      if (value?.visibility === 'private' || name !== '_id' && !canAttribute(user, 'read', toFullEntityName(entity), field)) continue;
      let nested = isAttrTypeDef(value) ? value.of : Array.isArray(value) ? value[0] : value;
      if (isAttrTypeDef(nested) && nested.type === 'object') nested = nested.of;
      if (nested && typeof nested === 'object' && !isAttrTypeDef(nested)) result.push(...readablePaths(entity, undefined, field + '.', nested));
      else result.push(field);
    }
    return result;
  };
  const source = (entity: Entity, locked: Record<string, unknown> = {}, permitted?: string[]): QuerySource => {
    requirePermission(user, 'read', toFullEntityName(entity));
    if (entity.abc || entity.namespace === 'starter') throw new DataPageQueryError('forbidden');
    return {entity: toFullEntityName(entity), collection: entityCollectionName(entity), fields: readablePaths(entity, permitted), scope: {$and: [locked, recordAccessFilter(user, 'read')]}};
  };
  let plan: ReturnType<typeof compileDataPageQuery>;
  try {
    plan = compileDataPageQuery(raw, {
      source: source(context.page.entity, context.filter, allowedFields(context.page)),
      resolve(name) {
        const exact = definitions.get(name as any);
        const matches = exact ? [exact] : entities.filter(entity => entityCollectionName(entity) === name);
        // Several logical schemas may share a collection. The caller must then name the logical entity explicitly.
        if (matches.length !== 1) throw new DataPageQueryError('invalid_input');
        return source(matches[0]!);
      },
      field(current, path) {
        const definition = definitions.get(current.entity as any)!;
        attribute(definition, path);
        if (path !== '_id' && !canAttribute(user, 'read', current.entity, path)) throw new DataPageQueryError('forbidden');
      },
      coerce(current, path, value) {
        if (value === null) return null;
        const attr = attribute(definitions.get(current.entity as any)!, path);
        const element = isAttrTypeDef(attr) && attr.type === 'array' ? attr.of : Array.isArray(attr) ? attr[0] : attr;
        const type = isAttrTypeDef(element) ? element.type : typeof element === 'string' ? element : undefined;
        if (attr.enum && !attr.enum.includes(value)) throw new DataPageQueryError('invalid_input');
        if (type === 'objectid') {if (typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value)) throw new DataPageQueryError('invalid_input'); return new Types.ObjectId(value);}
        if (type === 'number') {if (typeof value !== 'number' || !Number.isFinite(value)) throw new DataPageQueryError('invalid_input'); return value;}
        if (type === 'boolean') {if (typeof value !== 'boolean') throw new DataPageQueryError('invalid_input'); return value;}
        if (type === 'date' || type === 'timestamp') {const date = new Date(String(value)); if (!Number.isFinite(date.valueOf())) throw new DataPageQueryError('invalid_input'); return date;}
        return value;
      },
      related(current, target) {
        return collectReferenceFields(definitions.get(current.entity as any)!).some(field => field.referencesEntity === target.entity) || collectReferenceFields(definitions.get(target.entity as any)!).some(field => field.referencesEntity === current.entity);
      },
    });
  } catch (error) {
    if (error instanceof DataPageQueryError) throw new AppError(error.code, error.code === 'forbidden' ? 403 : 400);
    throw error;
  }
  const started = performance.now();
  const model = registry.entity(context.entity);
  const cursor = model.aggregate(plan.rows as PipelineStage[]).option({maxTimeMS: DATA_PAGE_QUERY_LIMITS.timeMs, allowDiskUse: false}).cursor({batchSize: 1});
  const collector = createBoundedDataPageRows(plan.query.limit);
  try {
    for await (const row of cursor) {
      if (!collector.add(row)) break;
    }
  } catch (error) {if ((error as {code?: number})?.code === 50) throw new AppError('query_timeout', 408); throw error;}
  finally {await cursor.close();}
  let counts: any[];
  try {counts = await model.aggregate(plan.count as PipelineStage[]).option({maxTimeMS: Math.max(1, DATA_PAGE_QUERY_LIMITS.timeMs - Math.floor(performance.now() - started)), allowDiskUse: false});}
  catch (error) {if ((error as {code?: number})?.code === 50) throw new AppError('query_timeout', 408); throw error;}
  const total = Number(counts[0]?.total ?? 0);
  const {rows, bytes, truncated} = collector.result;
  return {rows, columns: plan.columns, total, truncated: truncated || plan.columnsTruncated || plan.query.offset + rows.length < total, narrowBy: 'filter_or_projection', metrics: {durationMs: performance.now() - started, bytes}};
}
