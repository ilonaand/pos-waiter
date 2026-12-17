import manifest from '@/server/manifest';
import { AuthForm } from '../_components/AuthForm';
import { selectLocale } from '@/i18n/dictionaries';
import { defaultLocale } from '@/i18n/server';
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ locale?: string; error?: string; continue?: string }>;
}) {
  const params = await searchParams;
  return (
    <AuthForm
      mode="login"
      signupAvailable={
        manifest.accounts?.signup !== 'admin-only' &&
        (params.continue !== 'telegram' ||
          manifest.integrations?.telegram?.registration === 'allow-signup')
      }
      initialLocale={selectLocale(params.locale, defaultLocale())}
      initialError={params.error}
    />
  );
}
