import manifest from './manifest';
import { AppError } from './errors';
export function applicationConfig() {
  let origin: URL;
  try {
    origin = new URL(
      process.env.APPLICATION_ORIGIN ?? process.env.NEXTAUTH_URL ?? ''
    );
  } catch {
    throw new AppError('configuration', 503);
  }
  const secret = process.env.NEXTAUTH_SECRET;
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !secret ||
    Buffer.byteLength(secret) < 32
  ) {
    throw new AppError('configuration', 503);
  }
  return {
    applicationId: manifest.applicationId,
    origin: origin.origin,
    secret,
  };
}
export function databaseConfig() {
  const uri = process.env.MONGODB_URI;
  const database = process.env.MONGODB_DATABASE;
  if (
    !uri ||
    !/^mongodb(?:\+srv)?:\/\//u.test(uri) ||
    !database ||
    !/^[A-Za-z0-9_-]{1,63}$/u.test(database)
  ) {
    throw new AppError('configuration', 503);
  }
  return { uri, database };
}
export function requireSameOrigin(request: Request) {
  // Origin is mandatory for mutations; never derive the trusted origin from Host.
  if (request.headers.get('origin') !== applicationConfig().origin)
    throw new AppError('foreign_origin', 403);
}
export function safeRedirect(url: string) {
  const { origin } = applicationConfig();
  try {
    const target = new URL(url, origin);
    return target.origin === origin ? target.href : origin;
  } catch {
    return origin;
  }
}
