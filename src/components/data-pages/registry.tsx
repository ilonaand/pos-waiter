'use client';
import type { ComponentType } from 'react';
import type { DataPageDefinition } from '@gdmn/data-ui';

export type ApplicationDataPageProps = {
  definition: DataPageDefinition;
  locale: string;
  initialRecordId?: string;
};

/** Application-owned components bind ordinary browser callbacks to standard pages. */
export const dataPageComponents: Record<
  string,
  ComponentType<ApplicationDataPageProps>
> = {};
