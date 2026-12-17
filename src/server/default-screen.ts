import 'server-only';
import {
  defaultScreenDecision,
  type ScreenCatalogEntry,
} from '@gdmn/user-rights';
import { applicationNavigation } from '../application-navigation';
import { dataPages } from '../data-pages';
import { can, type CurrentUser } from './permissions';
import { requireCurrentUser, currentUserFromRoles } from './identity';
import { requireReadyDatabase } from './database';
import { AppError } from './errors';
import { selectLocale } from '../i18n/dictionaries';
import type { ApplicationNavigationItem } from '@gdmn/data-ui';
import {
  applicationStartHref,
  isApplicationDestination,
} from '../home-navigation';

export function screenCatalog(
  user: CurrentUser,
  requestedLocale?: string
): ScreenCatalogEntry[] {
  const locale = selectLocale(requestedLocale),
    screens: ScreenCatalogEntry[] = [];
  const add = (entry: ScreenCatalogEntry) => {
    if (!screens.some((screen) => screen.stableRef === entry.stableRef))
      screens.push(entry);
    if (screens.length > 256) throw new AppError('rights_snapshot_limit', 413);
  };
  for (const page of dataPages) {
    const entity = page.entity.namespace + ':' + page.entity.name;
    if (page.entity.namespace === 'starter' || !can(user, 'read', entity))
      continue;
    const entry = {
      href: '/data/' + encodeURIComponent(page.id),
      label: page.titles?.[locale] ?? page.title ?? page.id,
    };
    add({ ...entry, stableRef: 'page:' + page.id, kind: 'page' });
    add({ ...entry, stableRef: 'entity:' + entity, kind: 'entity' });
  }
  const walk = (items: ApplicationNavigationItem[]) => {
    for (const item of items) {
      if (
        item.permission &&
        !can(user, item.permission.access, item.permission.entity)
      )
        continue;
      if (
        item.pageId &&
        !screens.some((screen) => screen.stableRef === 'page:' + item.pageId)
      )
        continue;
      if (item.children) walk(item.children);
      const path = item.href;
      if (path && !isApplicationDestination(path)) continue;
      if (
        path &&
        path.startsWith('/') &&
        !path.startsWith('//') &&
        !/[\\\r\n?#]/u.test(path) &&
        !item.pageId
      )
        add({
          stableRef: 'route:' + path,
          href: path,
          label: item.labels?.[locale] ?? item.label ?? item.id,
          kind: 'page',
        });
    }
  };
  walk(applicationNavigation.items ?? []);
  if (user.roleKeys?.includes('owner'))
    add({
      stableRef: 'route:/user-rights',
      href: '/user-rights',
      label: locale === 'ru' ? 'Права пользователей' : 'User Rights',
      kind: 'system',
    });
  return screens;
}
export async function startupDecision(locale?: string) {
  const actor = await requireCurrentUser(),
    db = await requireReadyDatabase();
  const user = await db.User.findById(actor.id)
    .select('_id email roleIds defaultScreen')
    .lean();
  if (!user) throw new AppError('unauthenticated', 401);
  const roles = await db.Role.find({ _id: { $in: user.roleIds } }).lean();
  // Assignment order is the existing precedence contract, not database result order.
  const ordered = user.roleIds.flatMap((id) => {
    const role = roles.find((value) => String(value._id) === String(id));
    return role
      ? [{ name: role.name ?? role.key, defaultScreen: role.defaultScreen }]
      : [];
  });
  const screens = screenCatalog(actor, locale);
  const decision = defaultScreenDecision(user.defaultScreen, ordered, screens);
  if (decision.kind !== 'none') return decision;
  const href = applicationStartHref(applicationNavigation.startScreen, screens);
  const screen = screens.find((entry) => entry.href === href);
  return screen ? { kind: 'resolved' as const, screen } : decision;
}
export async function validateDefaultScreen(
  kind: 'role' | 'user',
  id: string,
  value: string | null
) {
  if (value === null) return;
  const actor = await requireCurrentUser(),
    db = await requireReadyDatabase();
  if (!screenCatalog(actor).some((screen) => screen.stableRef === value))
    throw new AppError('invalid_input', 400);
  if (kind === 'role') {
    const role = await db.Role.findById(id).lean();
    if (!role) throw new AppError('invalid_input', 404);
    const user = currentUserFromRoles({ id: actor.id, email: actor.email }, [
      role,
    ]);
    if (!screenCatalog(user).some((screen) => screen.stableRef === value))
      throw new AppError('forbidden', 403);
  } else {
    const target = await db.User.findById(id)
      .select('_id email roleIds')
      .lean();
    if (!target) throw new AppError('invalid_input', 404);
    const roles = await db.Role.find({ _id: { $in: target.roleIds } }).lean();
    const user = currentUserFromRoles(
      { id: String(target._id), email: target.email },
      roles
    );
    if (!screenCatalog(user).some((screen) => screen.stableRef === value))
      throw new AppError('forbidden', 403);
  }
}
