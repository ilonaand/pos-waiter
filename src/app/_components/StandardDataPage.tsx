'use client';
import { useSearchParams } from 'next/navigation';
import { createContext, useContext, useMemo, useState } from 'react';
import { DataPage, type DataPageProps } from '@gdmn/data-ui/react';
import type { DataPageDefinition, DataCommand } from '@gdmn/data-ui';
import '@gdmn/data-ui/styles.css';
import { httpDataPageAdapter } from '@gdmn/data-ui';
import { entityClientLifecycle } from '../../entity-method-runtime/client';
import { StandaloneDataAssistant } from './StandaloneDataAssistant';
import {
  compiledFormServices,
  type FormActions,
} from '@gdmn/data-ui/forms/compiled-actions';

/** Route state survives application wrappers; embedded pages inherit only their own scope. */
const RouteContext = createContext<{
  definition: DataPageDefinition;
  locale: string;
  initialRecordId?: string;
} | null>(null);
export const StandardDataPageScope = RouteContext.Provider;

export function StandardDataPage({
  definition,
  locale,
  commands,
  initialRecordId,
  renderRecordActions,
  recordPresentation,
  formActions,
}: {
  definition: DataPageDefinition;
  locale?: string;
  commands?: DataCommand[];
  initialRecordId?: string;
  renderRecordActions?: DataPageProps['renderRecordActions'];
  recordPresentation?: DataPageProps['recordPresentation'];
  formActions?: FormActions;
}) {
  const search = useSearchParams();
  const route = useContext(RouteContext);
  const current = route?.definition.id === definition.id ? route : null;
  const [notice, setNotice] = useState('');
  const formServices = useMemo(
    () => ({
      compileUtilityCssUrl: '/api/forms/compile-utility-css',
      ...compiledFormServices(formActions, {
        locale: locale ?? current?.locale,
        notify: (value) => setNotice(value.message),
      }),
    }),
    [formActions, locale, current?.locale]
  );
  const adapter = useMemo(
    () =>
      httpDataPageAdapter<string | null>(
        '/api/data/' + encodeURIComponent(definition.id)
      ),
    [definition.id]
  );
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      <DataPage
        renderAssistant={binding => <StandaloneDataAssistant binding={binding} pageId={definition.id} />}
        formServices={formServices}
        routeState={
          current && definition.detail
            ? {
                masterId: search.get('master') ?? undefined,
                detailViewId: search.get('detail') ?? undefined,
              }
            : undefined
        }
        onRouteStateChange={
          current && definition.detail
            ? (state) => {
                const url = new URL(window.location.href);
                for (const [key, value] of [
                  ['master', state.masterId],
                  ['detail', state.detailViewId],
                ]) {
                  if (value) url.searchParams.set(key!, value);
                  else url.searchParams.delete(key!);
                }
                window.history.pushState(null, '', url);
              }
            : undefined
        }
        definition={definition}
        adapter={adapter}
        locale={locale ?? current?.locale}
        commands={commands}
        lifecycleFor={(page) => {
          const lifecycle = entityClientLifecycle({
            entityName: `${page.entity.namespace}:${page.entity.name}`,
            locale: locale ?? current?.locale ?? 'en',
            notify: (value) => setNotice(value.message),
          });
          return {
            ...lifecycle,
            beforeSubmit: (...args) => {
              setNotice('');
              return lifecycle.beforeSubmit(...args);
            },
          };
        }}
        initialRecordId={initialRecordId ?? current?.initialRecordId}
        renderRecordActions={renderRecordActions}
        recordPresentation={recordPresentation}
      />
    </>
  );
}
