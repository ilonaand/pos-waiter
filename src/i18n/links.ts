/** Preserve the current location when a code page changes its selected locale. */
export function applicationLocaleHref(current: URL, locale: string): string {
  const target = new URL(current.href);
  target.searchParams.set('locale', locale);
  return `${target.pathname}${target.search}${target.hash}`;
}
