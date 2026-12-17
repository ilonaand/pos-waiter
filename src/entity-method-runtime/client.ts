'use client';
import {
  invokeEntityMethod,
  initializeRecord,
  onFieldChange,
  beforeSubmit,
  type EntityMethod,
  type ClientMethodContext,
  type MethodOutput,
  type MethodOutcome,
  type EnvironmentContext,
  type MethodRecord as DataRecord,
} from '@gdmn/db-er/methods';
import type { z } from 'zod';
import { entityMethods } from '../generated/entity-methods.client';

export function invokeClientMethod<
  M extends EntityMethod<z.ZodType, z.ZodType, 'client'>,
>(
  method: M,
  input: z.input<M['input']>,
  context: ClientMethodContext,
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
function completed<T>(
  outcome: MethodOutcome<T>,
  context: ClientMethodContext
): T {
  if (outcome.status === 'cancel') {
    if (outcome.message)
      context.notify({ level: 'info', message: outcome.message });
    throw new Error('method_cancelled');
  }
  return outcome.value;
}
export function entityClientLifecycle(context: ClientMethodContext) {
  return {
    validateAfterBeforeSubmit: true,
    initializeRecord: async (defaults: DataRecord) =>
      completed(
        await invokeClientMethod(
          initializeRecord,
          { defaults },
          context,
          defaults
        ),
        context
      ),
    beforeSubmit: async (
      newRecord: DataRecord,
      oldRecord: DataRecord | null = null,
      signal?: AbortSignal
    ) =>
      completed(
        await invokeClientMethod(
          beforeSubmit,
          { oldRecord, newRecord },
          { ...context, signal },
          newRecord
        ),
        context
      ),
    onFieldChange: async (
      field: string,
      value: unknown,
      newRecord: DataRecord,
      oldRecord: DataRecord = {},
      signal?: AbortSignal
    ) =>
      completed(
        await invokeClientMethod(
          onFieldChange,
          { oldRecord, newRecord, field, value },
          { ...context, signal },
          newRecord
        ),
        context
      ),
  };
}
