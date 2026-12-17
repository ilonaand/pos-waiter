import Link from 'next/link';
import type { ResolvedNavigationItem } from '@gdmn/data-ui';
import { dictionaries, type Locale } from '@/i18n/dictionaries';
import { homeLocaleHref } from '@/home-navigation';

export function ApplicationHome({
  brand,
  items,
  locale,
}: {
  brand: string;
  items: ResolvedNavigationItem[];
  locale: Locale;
}) {
  const links = (rows: ResolvedNavigationItem[]) => (
    <ul className="application-home-links">
      {rows.map((item) => (
        <li key={item.id}>
          {item.children ? (
            <>
              <h2>{item.label}</h2>
              {links(item.children)}
            </>
          ) : (
            <Link href={homeLocaleHref(item.href!, locale)}>{item.label}</Link>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <section
      className="card"
      lang={locale}
      data-application-home
    >
      <h1>{brand}</h1>
      {items.length ? (
        <>
          <p>{dictionaries[locale].choosePage}</p>
          {links(items)}
        </>
      ) : (
        <p>{dictionaries[locale].noScreens}</p>
      )}
    </section>
  );
}
