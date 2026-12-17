import { readPrivateSetting } from '@/server/settings';
import { entities } from '@/server/data-model';
import { requireRightsAdministrator } from '@/server/user-rights';
import { applicationLocale } from '@/i18n/server';
import { StandaloneRightsClient } from './rights-client';
import { connection } from 'next/server';
export default async function RightsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  await requireRightsAdministrator();
  const query = await searchParams;
  return (
    <StandaloneRightsClient
      locale={applicationLocale({
        requested: typeof query.locale === 'string' ? query.locale : undefined,
        preferred: (await readPrivateSetting()).locale,
      })}
      entities={entities}
    />
  );
}
