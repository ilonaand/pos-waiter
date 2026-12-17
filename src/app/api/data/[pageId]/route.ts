import { changeDataLinks, relationOptions } from '@/server/data-relations';
import { api, readBody } from '@/server/http';
import { requireSameOrigin } from '@/server/config';
import {
  dataPageState,
  listDataRecords,
  saveDataRecord,
  removeDataRecord,
  saveGridPreferences,
  savePageDesign,
  referenceRecords,
  getDataRecord,
} from '@/server/data-pages';
import { AppError } from '@/server/errors';
import type { DataPageHandlers } from '@gdmn/data-ui';
import { formSourceRequestLimit } from '@gdmn/data-ui/server/form-source';
import {queryDataPage} from '@/server/data-page-query';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ pageId: string }> };
export async function GET(request: Request, context: Context) {
  return api(async () => dataPageState((await context.params).pageId), 200, request);
}
export async function POST(request: Request, context: Context) {
  return api(async () => {
    requireSameOrigin(request);
    const id = (await context.params).pageId;
    const body = (await readBody(request, formSourceRequestLimit, (value) =>
      value &&
      typeof value === 'object' &&
      'operation' in value &&
      value.operation === 'design'
        ? formSourceRequestLimit
        : 65536
    )) as {
      operation?: string;
      value?: unknown;
      scope?: unknown;
    };
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (key) => !['operation', 'value', 'scope'].includes(key)
      )
    )
      throw new AppError('invalid_input', 400);
    const handlers = {
      query: value => queryDataPage(id, value, body.scope),
      state: () => dataPageState(id, body.scope),
      link: (value) => changeDataLinks(id, value, body.scope, true),
      unlink: (value) => changeDataLinks(id, value, body.scope, false),
      linkOptions: (value) => relationOptions(id, value, body.scope),
      get: (value) => getDataRecord(id, value, body.scope),
      references: (value) => referenceRecords(id, value, body.scope),
      list: (value) => listDataRecords(id, value, body.scope),
      save: (value) => saveDataRecord(id, value, body.scope),
      remove: (value) => removeDataRecord(id, value, body.scope),
      preferences: (value) => saveGridPreferences(id, value, body.scope),
      design: (value) => savePageDesign(id, value, body.scope),
    } satisfies Required<DataPageHandlers<string | null>>;
    if (
      typeof body.operation !== 'string' ||
      !Object.hasOwn(handlers, body.operation)
    )
      throw new AppError('invalid_input', 400);
    return handlers[body.operation as keyof typeof handlers](body.value);
  }, 200, request);
}
