import 'server-only';
import {
  mkdir,
  realpath,
  writeFile,
  readFile,
  unlink,
  lstat,
} from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { z } from 'zod';
import {
  recordForm,
  publicPageDefinition,
  resolveFormEntityAttribute,
} from '@gdmn/data-ui';
import {
  ATTACHMENT_LIMITS,
  AttachmentDraftMapSchema,
} from '@gdmn/data-ui/forms/attachment-contract';
import type {
  AttachmentDraftItem,
  AttachmentDraftMap,
  FormComponent,
} from '@gdmn/data-ui/forms/types';
import { resolveDataContext } from './data-relations';
import { sourceDesign } from './form-source';
import {
  requireAttribute,
  canAttribute,
  recordAccessFilter,
} from './permissions';
import { AppError } from './errors';

const id = z.string().regex(/^[a-f0-9]{24}$/i);
const input = z
  .object({
    operation: z.enum(['load', 'commit', 'cancel', 'storage', 'tags']),
    recordId: id.optional(),
    componentId: z.string().min(1).max(160).optional(),
    search: z.string().max(200).optional(),
    value: AttachmentDraftMapSchema.optional(),
    scope: z.unknown().optional(),
  })
  .strict();
interface StoredAttachment {
  _id: Types.ObjectId;
  pageId: string;
  componentId: string;
  ownerId: string;
  recordId?: string;
  pending: boolean;
  createdAt: Date;
  blobKey?: string;
  externalUrl?: string;
  fullName: string;
  mimeType: string;
  size: number;
  kind: AttachmentDraftItem['attachmentKind'];
  tags: string[];
  sortOrder: number;
}
const invalid = () => new AppError('invalid_input', 400);
function requestScope(url: URL) {
  const value = url.searchParams.get('scope');
  if (value === null) return undefined;
  if (Buffer.byteLength(value) > ATTACHMENT_LIMITS.requestBytes)
    throw invalid();
  try {
    return JSON.parse(value);
  } catch {
    throw invalid();
  }
}
const enabledSources = (component: FormComponent) =>
  (component.props.sources as string[] | undefined) ?? [
    'upload',
    'storage',
    'url',
  ];
async function attachmentContext(
  pageId: string,
  scope: unknown,
  write: boolean,
  recordId?: string,
  componentId?: string
) {
  const context = await resolveDataContext(pageId, write, scope);
  const design = (await sourceDesign(context.page)).snapshot.design;
  const form = recordForm(context.page, design);
  const publicEntity = publicPageDefinition(context.page).entity;
  const components = form.components.filter((component) => {
    if (component.type !== 'attachments') return false;
    const field = String(
      component.props.attribute ?? component.props.valueVariable ?? ''
    );
    return (
      !field ||
      (!!resolveFormEntityAttribute(publicEntity, field) &&
        canAttribute(context.user, 'read', context.entity, field))
    );
  });
  const component = componentId
    ? components.find((component) => component.id === componentId)
    : undefined;
  if (componentId && !component) throw new AppError('forbidden', 403);
  for (const declared of component ? [component] : components) {
    if (write && component && declared.props.readOnly === true)
      throw new AppError('forbidden', 403);
    const field = declared.props.attribute ?? declared.props.valueVariable;
    if (field && (!write || component))
      requireAttribute(
        context.user,
        write ? 'write' : 'read',
        context.entity,
        String(field)
      );
  }
  if (recordId) {
    if (write && context.page.operations?.update === false)
      throw new AppError('forbidden', 403);
    if (!id.safeParse(recordId).success) throw invalid();
    const clauses: Record<string, unknown>[] = [
      context.filter,
      recordAccessFilter(context.user, 'read'),
      ...(write ? [recordAccessFilter(context.user, 'write')] : []),
      { _id: new Types.ObjectId(recordId) },
    ];
    // All predicates here are server-owned; caller query parsing belongs to the guarded model.
    const record = await context.db.connection.models[context.entity]!.exists({
      $and: clauses,
    });
    if (!record) throw new AppError('forbidden', 403);
  } else if (write && context.page.operations?.create === false)
    throw new AppError('forbidden', 403);
  return {
    ...context,
    components,
    component,
    collection: context.db.connection.collection<StoredAttachment>(
      '_naytron_record_attachments'
    ),
  };
}
function fileUrl(pageId: string, fileId: string, scope?: unknown) {
  return (
    '/api/data/' +
    encodeURIComponent(pageId) +
    '/attachments?' +
    new URLSearchParams({
      file: fileId,
      ...(scope ? { scope: JSON.stringify(scope) } : {}),
    })
  );
}
function item(
  pageId: string,
  row: StoredAttachment,
  scope?: unknown
): AttachmentDraftItem {
  return {
    localId: String(row._id),
    attachmentKind: row.kind,
    tags: row.tags,
    sortOrder: row.sortOrder,
    source: {
      kind: 'existing',
      fileId: String(row._id),
      fileLinkId: String(row._id),
      url: fileUrl(pageId, String(row._id), scope),
      fullName: row.fullName,
      mimeType: row.mimeType,
      size: row.size,
    },
  };
}
async function storagePath(key: string, create = false) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw invalid();
  const directory = resolve(
    process.env.ATTACHMENTS_DIRECTORY ?? '.naytron/attachments'
  );
  if (create) await mkdir(directory, { recursive: true });
  const root = await realpath(directory),
    path = resolve(root, key),
    within = relative(root, path);
  if (!within || within.startsWith('..') || isAbsolute(within)) throw invalid();
  return path;
}
async function discardBlob(
  context: Pick<Awaited<ReturnType<typeof attachmentContext>>, 'collection'>,
  row: StoredAttachment
) {
  if (
    !row.blobKey ||
    (await context.collection.findOne({ blobKey: row.blobKey }))
  )
    return;
  try {
    const path = await storagePath(row.blobKey);
    if ((await lstat(path)).isSymbolicLink()) throw invalid();
    await unlink(path);
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error;
  }
}
/** Called only after the guarded record deletion actually removed this record. */
export async function removeRecordAttachments(
  pageId: string,
  recordId: string,
  db: Awaited<ReturnType<typeof resolveDataContext>>['db']
) {
  const collection = db.connection.collection<StoredAttachment>(
    '_naytron_record_attachments'
  );
  const rows = await collection
    .find({ pageId, recordId, pending: false })
    .limit(ATTACHMENT_LIMITS.files + 1)
    .toArray();
  if (rows.length > ATTACHMENT_LIMITS.files) throw invalid();
  for (const row of rows) {
    await collection.deleteOne({ _id: row._id, recordId });
    await discardBlob({ collection }, row);
  }
}
async function rowsForRecord(
  pageId: string,
  recordId: string,
  scope?: unknown
) {
  const context = await attachmentContext(pageId, scope, false, recordId);
  const rows = await context.collection
    .find({
      pageId: context.page.id,
      recordId,
      pending: false,
      componentId: { $in: context.components.map((component) => component.id) },
    })
    .limit(ATTACHMENT_LIMITS.files + 1)
    .toArray();
  if (rows.length > ATTACHMENT_LIMITS.files) throw invalid();
  const map: AttachmentDraftMap = {};
  for (const row of rows)
    (map[row.componentId] ??= []).push(item(pageId, row, scope));
  return map;
}
function accepts(
  component: FormComponent,
  row: Pick<StoredAttachment, 'kind' | 'mimeType' | 'fullName'>
) {
  const accept = component.props.accept as
    | { kinds?: string[]; mimeTypes?: string[]; extensions?: string[] }
    | undefined;
  if (accept?.kinds?.length && !accept.kinds.includes(row.kind)) return false;
  const rules = [
    ...(accept?.mimeTypes ?? []),
    ...(accept?.extensions ?? []),
  ].map((rule) => rule.toLowerCase());
  return (
    !rules.length ||
    rules.some((rule) =>
      rule.startsWith('.')
        ? row.fullName.toLowerCase().endsWith(rule)
        : rule.endsWith('/*')
          ? row.mimeType.startsWith(rule.slice(0, -1))
          : row.mimeType === rule
    )
  );
}
function fileKind(name: string, mime: string): StoredAttachment['kind'] {
  return mime.startsWith('image/')
    ? 'image'
    : mime === 'application/pdf' ||
        mime.startsWith('text/') ||
        /\.(docx?|xlsx?|pptx?|json|csv|md|rtf)$/i.test(name)
      ? 'document'
      : 'file';
}
async function accessibleSource(
  pageId: string,
  scope: unknown,
  sourceId: string,
  componentId: string
) {
  const context = await attachmentContext(
    pageId,
    scope,
    false,
    undefined,
    componentId
  );
  const row = await context.collection.findOne({
    _id: new Types.ObjectId(sourceId),
    pageId: context.page.id,
  });
  if (!row) throw new AppError('forbidden', 403);
  if (row.componentId !== componentId) throw new AppError('forbidden', 403);
  if (row.pending) {
    await attachmentContext(pageId, scope, true, undefined, componentId);
    if (
      row.ownerId !== context.user.id ||
      Date.now() - row.createdAt.valueOf() > 86400000
    )
      throw new AppError('forbidden', 403);
  } else
    await attachmentContext(pageId, scope, false, row.recordId, componentId);
  return row;
}
export async function attachmentOperation(pageId: string, raw: unknown) {
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw invalid();
  const value = parsed.data;
  if (value.operation === 'load') {
    if (!value.recordId) throw invalid();
    return rowsForRecord(pageId, value.recordId, value.scope);
  }
  if (value.operation === 'cancel') {
    const page = await resolveDataContext(pageId, true, value.scope);
    const context = {
      ...page,
      collection: page.db.connection.collection<StoredAttachment>(
        '_naytron_record_attachments'
      ),
    };
    const tokens = Object.values(value.value ?? {})
      .flat()
      .flatMap((item) =>
        item.source.kind === 'upload'
          ? [new Types.ObjectId(item.source.tempUploadToken)]
          : []
      );
    const rows = await context.collection
      .find({
        _id: { $in: tokens },
        pageId: context.page.id,
        ownerId: context.user.id,
        pending: true,
      })
      .toArray();
    for (const row of rows) {
      await context.collection.deleteOne({
        _id: row._id,
        pending: true,
        ownerId: context.user.id,
      });
      await discardBlob(context, row);
    }
    return { ok: true };
  }
  if (value.operation === 'storage' || value.operation === 'tags') {
    if (!value.componentId) throw invalid();
    const context = await attachmentContext(
      pageId,
      value.scope,
      false,
      value.recordId,
      value.componentId
    );
    const rows = await context.collection
      .find({
        pageId: context.page.id,
        componentId: value.componentId,
        pending: false,
        ...(value.search
          ? {
              fullName: {
                $regex: value.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                $options: 'i',
              },
            }
          : {}),
      })
      .limit(1000)
      .toArray();
    const allowed: StoredAttachment[] = [];
    for (const row of rows) {
      try {
        await attachmentContext(
          pageId,
          value.scope,
          false,
          row.recordId,
          value.componentId
        );
        allowed.push(row);
      } catch (error) {
        if (!(error instanceof AppError) || error.status !== 403) throw error;
      }
    }
    if (value.operation === 'tags')
      return [...new Set(allowed.flatMap((row) => row.tags))].slice(0, 100);
    const eligible = allowed.filter((row) => accepts(context.component!, row));
    return {
      items: eligible.slice(0, 100).map((row) => ({
        name: row.fullName,
        url: fileUrl(pageId, String(row._id), value.scope),
        storageKey: String(row._id),
        mimeType: row.mimeType,
      })),
      truncated: eligible.length > 100 || rows.length === 1000,
    };
  }
  if (!value.recordId || !value.value) throw invalid();
  const context = await attachmentContext(
    pageId,
    value.scope,
    true,
    value.recordId
  );
  const prior = await rowsForRecord(pageId, value.recordId, value.scope);
  for (const component of context.components) {
    if (
      JSON.stringify(prior[component.id] ?? []) ===
      JSON.stringify(value.value[component.id] ?? [])
    )
      continue;
    if (component.props.readOnly === true) throw new AppError('forbidden', 403);
    const field = component.props.attribute ?? component.props.valueVariable;
    if (field)
      requireAttribute(context.user, 'write', context.entity, String(field));
  }
  const planned: StoredAttachment[] = [];
  for (const [componentId, items] of Object.entries(value.value)) {
    const component = context.components.find(
      (component) => component.id === componentId
    );
    if (!component) throw new AppError('forbidden', 403);
    if (
      items.length >
      (component.props.multiple === false
        ? 1
        : Math.min(
            ATTACHMENT_LIMITS.files,
            Number(component.props.maxCount) || ATTACHMENT_LIMITS.files
          ))
    )
      throw invalid();
    for (const [order, draft] of items.entries()) {
      let row: StoredAttachment;
      const source = draft.source;
      if (source.kind === 'url') {
        if (!enabledSources(component).includes('url'))
          throw new AppError('forbidden', 403);
        row = {
          _id: new Types.ObjectId(
            createHash('sha256')
              .update(value.recordId + componentId + draft.localId + source.url)
              .digest('hex')
              .slice(0, 24)
          ),
          pageId: context.page.id,
          componentId,
          ownerId: context.user.id,
          pending: false,
          createdAt: new Date(),
          externalUrl: source.url,
          fullName: source.fullName,
          mimeType: source.mimeType ?? 'application/octet-stream',
          size: 0,
          kind: fileKind(source.fullName, source.mimeType ?? ''),
          tags: [],
          sortOrder: order,
        };
      } else {
        const sourceId =
          source.kind === 'existing'
            ? source.fileLinkId
            : source.kind === 'upload'
              ? source.tempUploadToken
              : source.storageKey;
        const stored = await accessibleSource(
          pageId,
          value.scope,
          sourceId,
          componentId
        );
        if (
          source.kind === 'upload' &&
          !stored.pending &&
          stored.recordId !== value.recordId
        )
          throw new AppError('forbidden', 403);
        if (source.kind === 'existing' && stored.recordId !== value.recordId)
          throw new AppError('forbidden', 403);
        if (
          source.kind === 'storage' &&
          !(
            (component.props.sources as string[] | undefined) ?? [
              'upload',
              'storage',
              'url',
            ]
          ).includes('storage')
        )
          throw new AppError('forbidden', 403);
        row = { ...stored, componentId, pending: false };
        if (source.kind === 'storage')
          row._id = new Types.ObjectId(
            createHash('sha256')
              .update(value.recordId + componentId + draft.localId + sourceId)
              .digest('hex')
              .slice(0, 24)
          );
      }
      row = {
        ...row,
        recordId: value.recordId,
        tags: draft.tags ?? [],
        sortOrder: order,
      };
      if (!accepts(component, row)) throw invalid();
      planned.push(row);
    }
  }
  if (new Set(planned.map((row) => String(row._id))).size !== planned.length)
    throw invalid();
  // Validate every source before persisting; retries reuse stable link IDs.
  for (const row of planned)
    await context.collection.replaceOne({ _id: row._id }, row, {
      upsert: true,
    });
  const removed = await context.collection
    .find({
      pageId: context.page.id,
      recordId: value.recordId,
      pending: false,
      componentId: { $in: context.components.map((component) => component.id) },
      _id: { $nin: planned.map((row) => row._id) },
    })
    .toArray();
  for (const row of removed) {
    await context.collection.deleteOne({ _id: row._id });
    await discardBlob(context, row);
  }
  return rowsForRecord(pageId, value.recordId, value.scope);
}
export async function uploadRecordAttachment(pageId: string, request: Request) {
  const url = new URL(request.url),
    componentId = url.searchParams.get('componentId') ?? '',
    recordId = url.searchParams.get('recordId') ?? undefined;
  const scope = requestScope(url);
  const context = await attachmentContext(
    pageId,
    scope,
    true,
    recordId,
    componentId
  );
  if (
    (await context.collection.countDocuments({
      pageId: context.page.id,
      ownerId: context.user.id,
      pending: true,
    })) >= ATTACHMENT_LIMITS.files
  )
    throw invalid();
  if (
    !(
      (context.component!.props.sources as string[] | undefined) ?? [
        'upload',
        'storage',
        'url',
      ]
    ).includes('upload')
  )
    throw new AppError('forbidden', 403);
  let fullName: string;
  try {
    fullName = decodeURIComponent(request.headers.get('X-File-Name') ?? '');
  } catch {
    throw invalid();
  }
  if (
    !fullName ||
    Buffer.byteLength(fullName) > ATTACHMENT_LIMITS.nameBytes ||
    /[\x00-\x1f\\/]/.test(fullName)
  )
    throw invalid();
  let mimeType = (
    request.headers.get('content-type') ?? 'application/octet-stream'
  ).toLowerCase();
  if (
    !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mimeType) ||
    mimeType.length > 100 ||
    ['image/svg+xml', 'text/html', 'application/xhtml+xml'].includes(mimeType)
  )
    throw invalid();
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > ATTACHMENT_LIMITS.fileBytes) {
        await reader.cancel();
        throw new AppError('attachment_too_large', 413);
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) throw invalid();
  const bytes = Buffer.concat(chunks);
  if (mimeType.startsWith('image/')) {
    const signatures: Record<string, boolean> = {
      'image/png': bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'image/jpeg': bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
      'image/gif': ['GIF87a', 'GIF89a'].includes(
        bytes.subarray(0, 6).toString()
      ),
      'image/webp':
        bytes.subarray(0, 4).toString() === 'RIFF' &&
        bytes.subarray(8, 12).toString() === 'WEBP',
    };
    if (!signatures[mimeType]) throw invalid();
  }
  const row: StoredAttachment = {
    _id: new Types.ObjectId(),
    pageId: context.page.id,
    componentId,
    ownerId: context.user.id,
    pending: true,
    createdAt: new Date(),
    blobKey: randomBytes(32).toString('hex'),
    fullName,
    mimeType,
    size,
    kind: fileKind(fullName, mimeType),
    tags: [],
    sortOrder: 0,
  };
  if (!accepts(context.component!, row)) throw invalid();
  const path = await storagePath(row.blobKey!, true);
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  try {
    await context.collection.insertOne(row);
  } catch (error) {
    await unlink(path);
    throw error;
  }
  return {
    source: 'upload',
    tempUploadToken: String(row._id),
    url: fileUrl(pageId, String(row._id), scope),
    fullName,
    mimeType,
    size,
  };
}
export async function downloadRecordAttachment(
  pageId: string,
  request: Request
) {
  const url = new URL(request.url),
    file = id.safeParse(url.searchParams.get('file'));
  if (!file.success) throw invalid();
  const scope = requestScope(url);
  const context = await resolveDataContext(pageId, false, scope);
  const row = await context.db.connection
    .collection<StoredAttachment>('_naytron_record_attachments')
    .findOne({ _id: new Types.ObjectId(file.data), pageId: context.page.id });
  if (!row) throw new AppError('forbidden', 403);
  await accessibleSource(pageId, scope, file.data, row.componentId);
  if (row.externalUrl)
    return new Response(null, {
      status: 302,
      headers: { Location: row.externalUrl, 'Cache-Control': 'no-store' },
    });
  const path = await storagePath(row.blobKey!);
  if ((await lstat(path)).isSymbolicLink()) throw invalid();
  const bytes = await readFile(path);
  if (bytes.length > ATTACHMENT_LIMITS.fileBytes) throw invalid();
  const inline = [
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
  ].includes(row.mimeType);
  return new Response(bytes, {
    headers: {
      'Content-Type': inline ? row.mimeType : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.fullName)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, no-store',
    },
  });
}
