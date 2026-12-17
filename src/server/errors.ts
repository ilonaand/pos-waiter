import { boundedAccessRefusal, runtimeDiagnostic } from './diagnostics';
import { errorCauses } from './error-causes';
export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number
  ) {
    super(code);
    if (
      !/^[a-z][a-z0-9_]{0,95}$/u.test(code) ||
      !Number.isInteger(status) ||
      status < 400 ||
      status > 599
    )
      throw new TypeError('Invalid public application error');
  }
}
export type AccessRefusalDetail = {
  kind: 'entity' | 'attribute' | 'operator' | 'attribute_unknown' | 'record';
  entity?: string;
  access?: 'read' | 'write' | 'reference' | 'execute';
  field?: string;
  key?: string;
};
/** Only verification diagnostics expose the denied check; HTTP responses stay forbidden. */
export class AccessRefusal extends AppError {
  readonly accessRefusal?: AccessRefusalDetail;
  constructor(detail: AccessRefusalDetail) {
    super('forbidden', 403);
    this.name = 'AccessRefusal';
    // Malformed metadata must not change the authorization refusal into a server error.
    this.accessRefusal = boundedAccessRefusal(detail);
  }
}
/** Internal write metadata is logged only by the verification diagnostic path. */
export class DataWriteRefusal extends AppError {
  readonly writeRefusal: { field: string; operation: 'create' | 'update'; kind: 'field_access' | 'operation_field' | 'public_value' };
  constructor(field: string, operation: 'create' | 'update', kind: DataWriteRefusal['writeRefusal']['kind']) {
    super('forbidden', 403);
    this.name = 'DataWriteRefusal';
    this.writeRefusal = { field, operation, kind };
  }
}
export function publicError(error: unknown, request?: Request): AppError {
  runtimeDiagnostic(error, request);
  const causes = errorCauses(error);
  for (const cause of causes) {
    if (cause instanceof AppError) return cause;
  }
  for (const cause of causes) {
    const record = cause as { code?: unknown; name?: unknown };
    if (
      record.code === 11000 ||
      record.code === 121 ||
      record.name === 'MutationRuleError' ||
      record.name === 'ValidationError' ||
      record.name === 'CastError'
    ) {
      return new AppError('database_conflict', 409);
    }
    if (
      record.name === 'MongoServerSelectionError' ||
      record.name === 'MongoNetworkError'
    ) {
      return new AppError('database_unavailable', 503);
    }
  }
  return new AppError('internal_error', 500);
}
