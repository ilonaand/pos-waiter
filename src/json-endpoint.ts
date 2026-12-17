import type { z } from 'zod';

export type JsonEndpoint<S extends z.ZodType> = { path: string; input: S };

/** Keep an application's request schema in a client-safe shared module. */
export function defineJsonEndpoint<S extends z.ZodType>(
  endpoint: JsonEndpoint<S>
) {
  return endpoint;
}

export class JsonEndpointError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(code);
  }
}

/** Responses remain unknown until the application's caller validates them. */
export async function callJsonEndpoint<S extends z.ZodType>(
  endpoint: JsonEndpoint<S>,
  values: z.input<NoInfer<S>>,
  options: { signal?: AbortSignal } = {}
): Promise<unknown> {
  if (!endpoint.input.safeParse(values).success) {
    // Preserve an observable cause when application code catches the rejection.
    // No input values or error prose cross this local browser diagnostic seam.
    if (typeof window !== 'undefined' && endpoint.path.length <= 160 &&
        /^\/(?!\/)[^\s?#]*$/u.test(endpoint.path)) {
      try {
        window.dispatchEvent(new CustomEvent('naytron:json-endpoint-error', {
          detail: { path: endpoint.path, method: 'POST', code: 'invalid_input' },
        }));
      } catch { /* Observation cannot change the input-validation contract. */ }
    }
    throw new JsonEndpointError('invalid_input', 400);
  }
  const response = await fetch(endpoint.path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Send input, not transformed output: the server applies the schema exactly once.
    body: JSON.stringify(values),
    signal: options.signal,
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new JsonEndpointError(
      'internal_error',
      response.ok ? 502 : response.status
    );
  }
  if (!response.ok) {
    const code =
      result &&
      typeof result === 'object' &&
      'error' in result &&
      typeof result.error === 'string' &&
      /^[a-z][a-z0-9_]{0,95}$/u.test(result.error)
        ? result.error
        : 'internal_error';
    throw new JsonEndpointError(code, response.status);
  }
  return result;
}
