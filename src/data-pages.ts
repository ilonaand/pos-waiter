import type { DataPageDefinition } from '@gdmn/data-ui';

/** Application-owned registrations. Import entities from your owned or dependency modules.
 * Pages are opt-in: authentication infrastructure is never exposed as a data page.
 * Custom browser handlers belong in the client component; server operations belong
 * in ordinary endpoints. Neither uses Naytron workers.
 */
export const dataPages: DataPageDefinition[] = [];
