import { errorCauses } from './error-causes';
import type { AccessRefusalDetail } from './errors';

export function boundedAccessRefusal(value: unknown): AccessRefusalDetail | undefined {
  if (!value || typeof value !== 'object') return;
  const detail = value as AccessRefusalDetail;
  if (!['entity', 'attribute', 'operator', 'attribute_unknown', 'record'].includes(detail.kind) ||
      detail.access !== undefined && !['read', 'write', 'reference', 'execute'].includes(detail.access)) return;
  for (const field of [detail.entity, detail.field, detail.key])
    if (field !== undefined && (typeof field !== 'string' || !field ||
        Buffer.byteLength(field) > 120 || /[\u0000-\u001f\u007f-\u009f]/u.test(field))) return;
  return { kind: detail.kind,
    ...(detail.entity !== undefined ? { entity: detail.entity } : {}),
    ...(detail.access !== undefined ? { access: detail.access } : {}),
    ...(detail.field !== undefined ? { field: detail.field } : {}),
    ...(detail.key !== undefined ? { key: detail.key } : {}),
  };
}

/** Verification-only exception metadata. No messages, request bodies, cookies or record values. */
function validationFields(error: { name?: unknown; code?: unknown; errInfo?: unknown; errors?: unknown }) {
  if (error.name === 'ValidationError' && error.errors && typeof error.errors === 'object') {
    const fields: { field: string; expectedTypes: string[]; kind: string }[] = [];
    for (const [key, item] of Object.entries(error.errors).slice(0, 16)) {
      if (!item || typeof item !== 'object') continue;
      const value = item as { path?: unknown; kind?: unknown };
      const field = typeof value.path === 'string' ? value.path : key;
      if (!field || Buffer.byteLength(field) > 120 || /[\u0000-\u001f\u007f]/u.test(field) ||
        typeof value.kind !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/u.test(value.kind)) continue;
      fields.push({ field, expectedTypes: [], kind: value.kind });
      if (fields.length >= 4) break;
    }
    return fields;
  }
  if (error.code !== 121 || !error.errInfo || typeof error.errInfo !== 'object') return [];
  const details = (error.errInfo as { details?: unknown }).details;
  const found: { field: string; expectedTypes: string[] }[] = [];
  let visited = 0;
  const visit = (node: unknown, path: string, depth: number): void => {
    if (depth > 8 || visited++ >= 64 || found.length >= 4) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 16)) visit(item, path, depth + 1);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const rule = node as { propertyName?: unknown; operatorName?: unknown;
      specifiedAs?: { bsonType?: unknown }; schemaRulesNotSatisfied?: unknown;
      propertiesNotSatisfied?: unknown; details?: unknown };
    const name = typeof rule.propertyName === 'string' &&
      Buffer.byteLength(rule.propertyName) <= 120 &&
      /^[^\u0000-\u001f\u007f]{1,80}$/u.test(rule.propertyName)
      ? rule.propertyName : undefined;
    const field = name ? (path ? `${path}.${name}` : name) : path;
    if (field && Buffer.byteLength(field) <= 120 &&
        rule.operatorName === 'bsonType') {
      const types = Array.isArray(rule.specifiedAs?.bsonType)
        ? rule.specifiedAs.bsonType : [rule.specifiedAs?.bsonType];
      const expectedTypes = types.filter((type): type is string =>
        typeof type === 'string' && /^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(type)).slice(0, 4);
      if (expectedTypes.length && !found.some((item) => item.field === field))
        found.push({ field, expectedTypes });
    }
    for (const child of [rule.schemaRulesNotSatisfied,
      rule.propertiesNotSatisfied, rule.details])
      if (child !== undefined) visit(child, field, depth + 1);
  };
  visit(details, '', 0);
  return found;
}

export function runtimeDiagnostic(error: unknown, request?: Request) {
  if (
    process.env.NAYTRON_VERIFICATION !== '1' ||
    !error ||
    typeof error !== 'object'
  )
    return;
  const causes = errorCauses(error) as {name?: unknown; code?: unknown; stack?: unknown; errInfo?: unknown; errors?: unknown; writeRefusal?: unknown; accessRefusal?: unknown}[];
  const value = causes.find((cause) => cause.code === 121 || cause.code === 11000 ||
    ['ValidationError', 'CastError', 'MongoServerSelectionError', 'MongoNetworkError'].includes(String(cause.name)))
    ?? causes.at(-1)!;
  const name =
    typeof value.name === 'string' && /^[A-Za-z0-9_$]{1,80}$/.test(value.name)
      ? value.name
      : 'Error';
  const code =
    (typeof value.code === 'number' && Number.isFinite(value.code)) ||
    (typeof value.code === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value.code))
      ? value.code
      : undefined;
  const frames = causes.flatMap((cause) =>
    typeof cause.stack === 'string'
      ? cause.stack
          .slice(0, 8192)
          .split('\n')
          .slice(1)
          .map((line) => line.trim())
          .filter((line) => /^at /.test(line))
          .slice(0, 8)
          .map((line) =>
            line
              .replaceAll(process.cwd(), '<application>')
              .replace(/https?:\/\/[^\s)]+/g, '<url>')
              .slice(0, 500)
          )
      : []).filter((frame, index, all) => all.indexOf(frame) === index).slice(0, 8);
  const requestId = request?.headers.get('x-naytron-verification-request');
  const correlation =
    requestId && /^[A-Za-z0-9_./-]{1,96}$/u.test(requestId)
      ? requestId
      : undefined;
  let route: string | undefined;
  if (request) {
    try {
      const pathname = new URL(request.url).pathname;
      if (pathname.length <= 160 && /^\/(?!\/)[^\s?#]*$/u.test(pathname))
        route = pathname;
    } catch {
      /* An invalid request URL is omitted from diagnostic metadata. */
    }
  }
  const validation = validationFields(value);
  const accessRefusal = boundedAccessRefusal(causes.find(cause => cause.name === 'AccessRefusal')?.accessRefusal);
  const refusal = causes.find(cause => cause.name === 'DataWriteRefusal')?.writeRefusal as
    { field?: unknown; operation?: unknown; kind?: unknown } | undefined;
  const writeRefusal = refusal && typeof refusal.field === 'string' &&
    Buffer.byteLength(refusal.field) <= 120 && /^[^\u0000-\u001f\u007f]{1,120}$/u.test(refusal.field) &&
    ['create', 'update'].includes(String(refusal.operation)) &&
    ['field_access', 'operation_field', 'public_value'].includes(String(refusal.kind))
    ? { field: refusal.field, operation: refusal.operation, kind: refusal.kind } : undefined;
  console.error(
    'NAYTRON_RUNTIME_DIAGNOSTIC ' +
      JSON.stringify({ name, code, frames, request: correlation, route,
        ...(accessRefusal ? { accessRefusal } : {}),
        ...(writeRefusal ? { writeRefusal } : {}),
        ...(validation.length ? { validation } : {}) })
  );
}
