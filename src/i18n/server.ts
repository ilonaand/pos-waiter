import 'server-only';
import manifest from '../server/manifest';
import { selectLocale } from './dictionaries';
export function defaultLocale() {
  return selectLocale(manifest.defaultLocale);
}
/** Explicit page selection, then profile preference, then the application default. */
export function applicationLocale({
  requested,
  preferred,
  system,
}: { requested?: unknown; preferred?: unknown; system?: unknown } = {}) {
  return selectLocale(
    requested,
    selectLocale(preferred, selectLocale(system, defaultLocale()))
  );
}
