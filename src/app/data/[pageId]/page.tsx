import { redirect, notFound } from 'next/navigation';
import { pageContext } from '@/server/data-pages';
import { publicError } from '@/server/errors';
import { applicationLocale } from '@/i18n/server';
import { errorText } from '@/i18n/dictionaries';
import { readPrivateSetting } from '@/server/settings';
import { publicPageDefinition } from '@gdmn/data-ui';
import { ApplicationDataPage } from '../../_components/ApplicationDataPage';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ locale?: string; record?: string }>;
}) {
  const query = await searchParams;
  const errorLocale = applicationLocale({ requested: query.locale });
  try {
    const { page } = await pageContext((await params).pageId);
    const preference = await readPrivateSetting();
    const locale = applicationLocale({
      requested: query.locale,
      preferred: preference.locale,
    });
    return (
      <ApplicationDataPage
        definition={JSON.parse(JSON.stringify(publicPageDefinition(page)))}
        locale={locale}
        initialRecordId={query.record}
      />
    );
  } catch (error) {
    const failure = publicError(error);
    if (failure.status === 401) redirect('/login');
    if (failure.status === 400) notFound();
    return <p role="alert">{errorText(failure.code, errorLocale)}</p>;
  }
}
