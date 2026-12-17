import type { ResolvedNavigationItem } from '@gdmn/data-ui';

/** Active aliases are presentation metadata, never route registrations. */
export function validActiveRoute(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    new TextEncoder().encode(value).length > 256 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\?#\[\]\s*{}()]/u.test(value) ||
    /%(?:2e|2f|5c)/iu.test(value)
  )
    return false;
  try {
    const url = new URL(value, 'http://application.invalid');
    return (
      url.origin === 'http://application.invalid' &&
      decodeURI(url.pathname) === decodeURI(value)
    );
  } catch {
    return false;
  }
}

export function selectedNavigationId(
  items: ResolvedNavigationItem[],
  pathname: string,
  query: Pick<URLSearchParams, 'get'>
): string | undefined {
  const links = (rows: ResolvedNavigationItem[]): ResolvedNavigationItem[] =>
    rows.flatMap((item) => (item.children ? links(item.children) : [item]));
  const visible = links(items);
  const exact = visible.find((item) => {
    const url = new URL(item.href ?? '/', 'http://application.invalid');
    return (
      pathname === url.pathname &&
      [...url.searchParams].every(
        ([key, value]) => key === 'locale' || query.get(key) === value
      )
    );
  });
  const normalized = (value: string) => {
    try { return decodeURI(value); } catch { return value; }
  };
  return (
    exact?.id ?? visible.find((item) =>
      item.activeOn?.some((alias) => normalized(alias) === normalized(pathname))
    )?.id
  );
}
