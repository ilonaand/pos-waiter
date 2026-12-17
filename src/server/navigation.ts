import 'server-only';
import { Types } from 'mongoose';
import {
  NavigationPreferencesSchema,
  type ApplicationNavigationItem,
  type ResolvedNavigationItem,
} from '@gdmn/data-ui';
import { applicationNavigation } from '../application-navigation';
import { dataPages } from '../data-pages';
import { applicationLocale } from '../i18n/server';
import { requireCurrentUser } from './identity';
import { requireReadyDatabase } from './database';
import { can, requirePermission } from './permissions';
import { AppError } from './errors';
import manifest from './manifest';
import { selectLocale } from '../i18n/dictionaries';
import { readPrivateSetting } from './settings';
import { validActiveRoute } from '../navigation-active';

export async function readNavigation(requestedLocale?: string) {
  const user = await requireCurrentUser();
  requirePermission(user, 'read', 'starter:UserSetting');
  const db = await requireReadyDatabase();
  const profile = await db.UserSetting.findOne({
    userId: new Types.ObjectId(user.id),
  }).lean();
  const locale = applicationLocale({
    requested: requestedLocale,
    preferred: (await readPrivateSetting()).locale,
  });
  let stored: unknown;
  try {
    stored = profile?.navigationPreferences
      ? JSON.parse(profile.navigationPreferences)
      : undefined;
  } catch {
    stored = undefined;
  }
  const parsed = NavigationPreferencesSchema.safeParse(stored);
  const preferences = parsed.success
    ? parsed.data
    : { collapsed: false, expandedIds: [] };
  let aliasDiagnostics = 0;
  const diagnostic = (
    id: string,
    reason: string,
    code = 'navigation_active_alias_omitted'
  ) => {
    if (aliasDiagnostics++ < 8)
      console.warn(
        code,
        String(id)
          .replace(/[\r\n]/gu, ' ')
          .slice(0, 128),
        reason
      );
  };
  const activeOn = (item: ApplicationNavigationItem) => {
    if (!item.activeOn) return undefined;
    if (!Array.isArray(item.activeOn)) {
      diagnostic(item.id, 'invalid_list');
      return undefined;
    }
    const accepted: string[] = [];
    for (const alias of item.activeOn) {
      if (
        accepted.length >= 8 ||
        !validActiveRoute(alias) ||
        new TextEncoder().encode(JSON.stringify([...accepted, alias])).length >
          2 * 1024
      ) {
        diagnostic(item.id, 'invalid_path_or_limit');
        continue;
      }
      accepted.push(alias);
    }
    return accepted.length ? accepted : undefined;
  };
  const resolve = (
    items: ApplicationNavigationItem[]
  ): ResolvedNavigationItem[] =>
    items.flatMap((item) => {
      if (
        item.permission &&
        !can(user, item.permission.access, item.permission.entity)
      )
        return [];
      const page = item.pageId
        ? dataPages.find((page) => page.id === item.pageId)
        : undefined;
      if (
        item.pageId &&
        (!page ||
          page.entity.namespace === 'starter' ||
          !can(user, 'read', page.entity.namespace + ':' + page.entity.name))
      )
        return [];
      const children = item.children ? resolve(item.children) : undefined;
      if (children && children.length === 0) return [];
      const href = page ? '/data/' + encodeURIComponent(page.id) : item.href;
      // Navigation configuration is application source, but unsafe URLs never become links.
      if (
        href &&
        (!href.startsWith('/') ||
          href.startsWith('//') ||
          /[\\\r\n]/.test(href))
      )
        throw new AppError('invalid_input', 400);
      return [
        {
          id: item.id,
          label:
            item.labels?.[locale] ??
            item.label ??
            page?.titles?.[locale] ??
            page?.title ??
            item.id,
          icon: item.icon,
          href,
          activeOn: activeOn(item),
          children,
        },
      ];
    });
  const items =
    applicationNavigation.items ??
    dataPages.map((page) => ({ id: page.id, pageId: page.id }));
  const resolved = resolve(items);
  if (user.roleKeys?.includes('owner'))
    resolved.push({
      id: 'user-rights',
      label: locale === 'ru' ? 'Права пользователей' : 'User Rights',
      href: '/user-rights',
    });
  const counts = new Map<string, number>();
  const aliases = (rows: ResolvedNavigationItem[]) => {
    for (const row of rows) {
      if (row.children) aliases(row.children);
      else
        for (const alias of row.activeOn ?? [])
          counts.set(alias, (counts.get(alias) ?? 0) + 1);
    }
  };
  aliases(resolved);
  for (const [alias, count] of counts)
    if (count > 1)
      diagnostic(alias, 'ambiguous_alias', 'navigation_active_alias_ambiguous');
  return {
    brand: manifest.name,
    user: user.email,
    locale,
    preferences,
    items: resolved,
  };
}
export async function saveNavigationPreferences(input: unknown) {
  const user = await requireCurrentUser();
  requirePermission(user, 'write', 'starter:UserSetting');
  const parsed = NavigationPreferencesSchema.safeParse(input);
  if (!parsed.success) throw new AppError('invalid_input', 400);
  const db = await requireReadyDatabase();
  const userId = new Types.ObjectId(user.id);
  await db.UserSetting.updateOne(
    { userId },
    {
      $set: { navigationPreferences: JSON.stringify(parsed.data) },
      $setOnInsert: {
        _id: new Types.ObjectId(),
        userId,
        locale: selectLocale(manifest.defaultLocale),
        uiLocale: 'system',
        homeMessage: '',
      },
    },
    { upsert: true, runValidators: true }
  );
  return parsed.data;
}
