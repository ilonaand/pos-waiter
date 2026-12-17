import 'server-only';
import type { z } from 'zod';
import type { JsonEndpoint } from '../json-endpoint';
import { api, readBody } from './http';
import { parseInput } from './validation';

/** Export as POST from an owned Next route. The handler still owns authorization. */
export function jsonEndpoint<S extends z.ZodType>(
  endpoint: JsonEndpoint<S>,
  handler: (values: z.output<NoInfer<S>>, request: Request) => Promise<unknown>,
  options: { maxBytes?: number; status?: number } = {}
) {
  return (request: Request) =>
    api(async () => {
      const values = parseInput(
        endpoint.input,
        await readBody(request, options.maxBytes)
      );
      // parseInput validated this exact schema; retain its generic output type at the boundary.
      return handler(values as z.output<S>, request);
    }, options.status, request);
}
