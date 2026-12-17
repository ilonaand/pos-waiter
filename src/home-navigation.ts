import type { ResolvedNavigationItem } from '@gdmn/data-ui';
import { validActiveRoute } from './navigation-active';

/** Infrastructure destinations never become an automatic application home. */
export function isApplicationDestination(href: string): boolean {
  if (!href.startsWith('/') || href.startsWith('//') || /[\\\r\n]/u.test(href))
    return false;
  const path = href.split(/[?#]/u)[0]!;
  return (
    validActiveRoute(path) &&
    path !== '/' &&
    !['/api', '/login', '/signup', '/setup', '/profile', '/user-rights'].some(
      (system) => path === system || path.startsWith(system + '/')
    )
  );
}

/** Input has already been filtered by the runtime's access checks. */
export function applicationHomeItems(
  items: ResolvedNavigationItem[]
): ResolvedNavigationItem[] {
  const seen = new Set<string>();
  const visit = (rows: ResolvedNavigationItem[]): ResolvedNavigationItem[] =>
    rows.flatMap((item) => {
      if (item.children) {
        const children = visit(item.children);
        return children.length ? [{ ...item, href: undefined, children }] : [];
      }
      if (!item.href || !isApplicationDestination(item.href)) return [];
      const url = new URL(item.href, 'http://application.invalid');
      url.searchParams.delete('locale');
      url.searchParams.sort();
      const key = decodeURI(url.pathname).replace(/\/$/u, '') + url.search;
      if (seen.has(key)) return [];
      seen.add(key);
      return [item];
    });
  return visit(items);
}

export function homeDestinations(
  items: ResolvedNavigationItem[]
): ResolvedNavigationItem[] {
  return items.flatMap((item) =>
    item.children ? homeDestinations(item.children) : [item]
  );
}

export function applicationStartHref(
  reference: string | undefined,
  screens: { stableRef: string; href: string }[]
): string | undefined {
  if (!reference) return undefined;
  const match = screens.find(
    (screen) =>
      screen.stableRef === reference && isApplicationDestination(screen.href)
  );
  if (!match) console.warn('application_start_screen_unavailable');
  return match?.href;
}

export function homeLocaleHref(href: string, locale: string) {
  const url = new URL(href, 'http://application.invalid');
  url.searchParams.set('locale', locale);
  return url.pathname + url.search + url.hash;
}
