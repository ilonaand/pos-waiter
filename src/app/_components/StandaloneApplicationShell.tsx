'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  applicationPresentation,
  type ApplicationNavigationConfiguration,
  type NavigationPreferences,
  type ResolvedNavigationItem,
} from '@gdmn/data-ui';
import {
  ApplicationShell,
  ApplicationNavigation,
  NavigationItems,
  type NavigationItem,
} from '@gdmn/data-ui/shell';
import { icons, TableIcon } from '@gdmn/data-ui/chrome/svg';
import { errorText } from '@/i18n/dictionaries';
import { selectedNavigationId } from '@/navigation-active';
import { SessionFooter } from './SessionFooter';
import { useUserProfile } from './UserProfileProvider';

interface NavigationState {
  brand: string;
  user: string;
  locale: 'en' | 'ru';
  preferences: NavigationPreferences;
  items: ResolvedNavigationItem[];
}
const labels = {
  en: {
    label: 'Main navigation',
    filter: 'Filter menu',
    clearFilter: 'Clear filter',
    search: 'Search menu',
    expand: 'Expand menu',
    collapse: 'Collapse menu',
    close: 'Close menu',
    open: 'Open menu',
  },
  ru: {
    label: 'Главная навигация',
    filter: 'Фильтр меню',
    clearFilter: 'Очистить фильтр',
    search: 'Поиск по меню',
    expand: 'Развернуть меню',
    collapse: 'Свернуть меню',
    close: 'Закрыть меню',
    open: 'Открыть меню',
  },
};
export function StandaloneApplicationShell({
  children,
  presentation,
}: {
  children: ReactNode;
  presentation: Pick<
    ApplicationNavigationConfiguration,
    'presentation' | 'routes'
  >;
}) {
  const profile = useUserProfile();
  const pathname = usePathname();
  const query = useSearchParams();
  const requestedLocale = profile.locale;
  const dedicated = ['/login', '/signup', '/setup'].some(
    (path) => pathname === path || pathname.startsWith(path + '/')
  );
  const custom =
    !['/', '/profile', '/user-rights'].includes(pathname) &&
    applicationPresentation(pathname, presentation) === 'custom';
  const [state, setState] = useState<NavigationState>();
  const [error, setError] = useState('');
  const saveQueue = useRef(Promise.resolve());
  useEffect(() => {
    if (dedicated || custom) return;
    const controller = new AbortController();
    void fetch(
      '/api/navigation' +
        (requestedLocale
          ? '?locale=' + encodeURIComponent(requestedLocale)
          : ''),
      { signal: controller.signal }
    )
      .then(async (response) => {
        if (!response.ok) {
          if (response.status === 401) return;
          throw Error((await response.json()).error ?? 'internal_error');
        }
        return response.json() as Promise<NavigationState>;
      })
      .then((result) => {
        if (result && !controller.signal.aborted) {
          setState(result);
          setError('');
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error ? failure.message : 'internal_error'
          );
      });
    return () => controller.abort();
  }, [dedicated, custom, requestedLocale]);
  if (dedicated) return <main className="shell">{children}</main>;
  if (custom)
    return (
      <div className="standalone-custom-screen">
        <div
          className="standalone-custom-account"
          aria-label={profile.locale === 'ru' ? 'Аккаунт' : 'Account'}
        >
          <SessionFooter
            collapsed={false}
            locale={profile.locale}
          />
        </div>
        <div className="standalone-custom-content">{children}</div>
      </div>
    );
  const locale = profile.locale;
  const preferences = state?.preferences ?? {
    collapsed: false,
    expandedIds: [],
  };
  const save = (next: NavigationPreferences) => {
    setState((previous) =>
      previous ? { ...previous, preferences: next } : previous
    );
    saveQueue.current = saveQueue.current
      .catch(() => {})
      .then(async () => {
        const response = await fetch('/api/navigation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(next),
        });
        if (!response.ok)
          throw Error((await response.json()).error ?? 'internal_error');
      })
      .catch((failure) =>
        setError(failure instanceof Error ? failure.message : 'internal_error')
      );
  };
  const selectedId = selectedNavigationId(state?.items ?? [], pathname, query);
  const menu = (items: ResolvedNavigationItem[]): NavigationItem[] =>
    items.map((item) => {
      if (item.children)
        return {
          type: 'folder',
          id: item.id,
          label: item.label,
          items: menu(item.children),
        };
      const url = new URL(item.href ?? '/', 'http://application.invalid');
      url.searchParams.set('locale', locale);
      const Icon = item.icon ? icons[item.icon] : undefined;
      return {
        type: 'link',
        id: item.id,
        label: item.label,
        path: url.pathname + url.search,
        icon: Icon ? <Icon size={16} /> : <TableIcon size={16} />,
        selected: item.id === selectedId,
      };
    });
  return (
    <ApplicationShell
      navigation={
        <ApplicationNavigation
          brand={state?.brand ?? ''}
          collapsed={preferences.collapsed}
          onCollapsedChange={(collapsed) => save({ ...preferences, collapsed })}
          routeKey={pathname + '?' + query.toString()}
          labels={labels[locale]}
          renderMenu={(props) => (
            <NavigationItems
              {...props}
              items={menu(state?.items ?? [])}
              expandedIds={preferences.expandedIds}
              onExpandedChange={(expandedIds) =>
                save({ ...preferences, expandedIds })
              }
              renderLink={(item, content) => (
                <Link
                  href={item.path}
                  className="no-underline w-full min-w-0 flex-1"
                >
                  {content}
                </Link>
              )}
            />
          )}
          renderFooter={(collapsed) => (
            <SessionFooter
              collapsed={collapsed}
              locale={locale}
              user={state?.user}
            />
          )}
        />
      }
      sectionClassName="min-w-0 min-h-0 w-full flex-1 flex flex-col overflow-auto"
    >
      {error && <p role="alert">{errorText(error, locale)}</p>}
      {pathname.startsWith('/data/') ||
      pathname === '/user-rights' ||
      pathname === '/profile' ? (
        children
      ) : (
        <div className="shell">{children}</div>
      )}
    </ApplicationShell>
  );
}
