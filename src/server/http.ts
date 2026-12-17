import 'server-only';
import { publicError, AppError } from './errors';
export async function api(
  operation: () => Promise<unknown>,
  status = 200,
  request?: Request
) {
  try {
    const result = await operation();
    return result instanceof Response
      ? result
      : Response.json(result, {
          status,
          headers: { 'Cache-Control': 'no-store' },
        });
  } catch (error) {
    const failure = publicError(error, request);
    return Response.json(
      { error: failure.code },
      { status: failure.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
export async function readBody(
  request: Request,
  maxBytes = 4096,
  limitForBody?: (body: unknown) => number
) {
  // Bound by bytes even when Content-Length is absent or dishonest.
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('invalid_input', 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AppError('invalid_input', 400);
      }
      chunks.push(value);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (limitForBody && size > limitForBody(body))
      throw new AppError('invalid_input', 400);
    return body;
  } catch {
    throw new AppError('invalid_input', 400);
  } finally {
    reader.releaseLock();
  }
}
