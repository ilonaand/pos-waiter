'use client';
import { useMemo, useState } from 'react';
import { UserRightsScreen } from '@gdmn/user-rights/react';
import type { RightsAdminAdapter } from '@gdmn/user-rights';
import { UiLocalizationProvider } from '@gdmn/data-ui/localization';
import type { Entity } from '@gdmn/db-er';
import { errorText } from '@/i18n/dictionaries';
import '@gdmn/user-rights/styles.css';
import { StandaloneRightsAssistant } from './rights-assistant';
export function StandaloneRightsClient({
  locale,
  entities,
}: {
  locale: string;
  entities: Entity[];
}) {
  const [notice, setNotice] = useState('');
  const adapter = useMemo<RightsAdminAdapter>(() => {
    async function request(body?: unknown) {
      const response = await fetch(
        '/api/user-rights?locale=' + encodeURIComponent(locale),
        body
          ? {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : { cache: 'no-store' }
      );
      const result = await response.json();
      if (!response.ok)
        throw Error(
          errorText(result.error, locale.startsWith('ru') ? 'ru' : 'en')
        );
      return result;
    }
    return {
      createRole: async (value) =>
        (await request({ operation: 'createRole', value })).role,
      saveRoleMetadata: async (id, value) =>
        (await request({ operation: 'roleMetadata', id, value })).role,
      deleteRole: async (id) => {
        await request({ operation: 'deleteRole', id });
      },
      load: () => request(),
      saveRolePermissions: async (id, permissions) =>
        (await request({ operation: 'rolePermissions', id, permissions })).role,
      saveUserRoles: async (id, roleIds) =>
        (await request({ operation: 'userRoles', id, roleIds })).user,
      saveRoleDefaultScreen: async (id, value) =>
        (await request({ operation: 'roleDefaultScreen', id, value })).role,
      saveUserDefaultScreen: async (id, value) =>
        (await request({ operation: 'userDefaultScreen', id, value })).user,
    };
  }, [locale]);
  const entityNames = useMemo(
    () =>
      entities.map((entity) => ({
        name: entity.namespace + ':' + entity.name,
      })),
    [entities]
  );
  const getEntity = useMemo(
    () => async (name: string) =>
      entities.find(
        (entity) => entity.namespace + ':' + entity.name === name
      ) ?? null,
    [entities]
  );
  return (
    <UiLocalizationProvider locale={locale}>
      {notice && <p role="status">{notice}</p>}
      <UserRightsScreen
        adapter={adapter}
        entityNames={entityNames}
        getEntity={getEntity}
        renderAssistant={(context) => (
          <StandaloneRightsAssistant
            context={context}
            adapter={adapter}
          />
        )}
        capabilities={{ feedback: { success: setNotice, error: setNotice } }}
      />
    </UiLocalizationProvider>
  );
}
