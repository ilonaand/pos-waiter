import 'server-only';
import type { DataRecord } from '@gdmn/data-ui';
import type { pageContext } from './data-pages';

export interface DataPageServerExtensions {
  /** Receives shape/permission/reference-checked input. Normalize and initialize before model.save()
   * performs full schema validation. The runtime only reads the saved public record afterwards. */
  create?(
    context: Awaited<ReturnType<typeof pageContext>>,
    values: Readonly<DataRecord>
  ): Promise<{ id: string }>;
}

/** Application-owned registrations, keyed by the existing data-page ID. */
export const dataPageServerExtensions: Record<
  string,
  DataPageServerExtensions
> = {};
