import { redirect } from 'next/navigation';
import Link from 'next/link';
import { readNavigation } from '@/server/navigation';
import {
  applicationHomeItems,
  homeDestinations,
  homeLocaleHref,
} from '@/home-navigation';
import { publicError } from '@/server/errors';
import { dictionaries, errorText } from '@/i18n/dictionaries';
import { applicationLocale } from '@/i18n/server';
import { ApplicationHome } from './_components/ApplicationHome';
import { startupDecision } from '@/server/default-screen';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ locale?: string; home?: string }>;
}) {
  const params = await searchParams;
  let fallback = applicationLocale({ requested: params.locale });
  let navigation: Awaited<ReturnType<typeof readNavigation>> | undefined;
  let decision: Awaited<ReturnType<typeof startupDecision>> | undefined;
  let startupError: unknown;
  try {
    navigation = await readNavigation(params.locale);
    fallback = navigation.locale;
    decision = await startupDecision(fallback);
  } catch (error) {
    startupError = error;
  }
  if (startupError) {
    const failure = publicError(startupError);
    if (failure.status === 401) redirect(`/login?locale=${fallback}`);
    const text = dictionaries[fallback];
    return (
      <section
        className="card"
        lang={fallback}
      >
        <h1>{text.setupTitle}</h1>
        <p
          role="alert"
          className="error"
        >
          {errorText(failure.code, fallback)}
        </p>
        <Link href={`/?locale=${fallback}`}>{text.retry}</Link>
      </section>
    );
  }
  if (decision?.kind === 'resolved') {
    redirect(homeLocaleHref(decision.screen.href, fallback));
  }
  if (decision?.kind === 'choose')
    return (
      <section
        className="card"
        lang={fallback}
      >
        <h1>{dictionaries[fallback].chooseStartup}</h1>
        <ul>
          {decision.candidates.map((screen) => (
            <li key={screen.stableRef}>
              <Link href={homeLocaleHref(screen.href, fallback)}>
                {screen.label}
              </Link>
              {' · '}
              {screen.viaRoleName}
            </li>
          ))}
        </ul>
      </section>
    );
  const items = applicationHomeItems(navigation!.items);
  const destinations = homeDestinations(items);
  if (destinations.length === 1)
    redirect(homeLocaleHref(destinations[0]!.href!, fallback));
  return (
    <ApplicationHome
      brand={navigation!.brand}
      items={items}
      locale={fallback}
    />
  );
}
