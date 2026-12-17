'use client';
import { dataPageComponents } from '@/components/data-pages/registry';
import type { DataPageDefinition } from '@gdmn/data-ui';
import { StandardDataPage, StandardDataPageScope } from './StandardDataPage';

export function ApplicationDataPage(props: {
  definition: DataPageDefinition;
  locale: string;
  initialRecordId?: string;
}) {
  const Component = dataPageComponents[props.definition.id] ?? StandardDataPage;
  return (
    <StandardDataPageScope value={props}>
      <Component {...props} />
    </StandardDataPageScope>
  );
}
