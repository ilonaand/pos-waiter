import manifest from '@/server/manifest';
import { notFound } from 'next/navigation';
import { AuthForm } from '../_components/AuthForm';
import { selectLocale } from '@/i18n/dictionaries';
import { defaultLocale } from '@/i18n/server';
export default async function Signup({
  searchParams,
}: {
  searchParams: Promise<{ locale?: string; continue?: string }>;
}) {
  if (manifest.accounts?.signup === 'admin-only') notFound();
  const params = await searchParams;
  if (
    params.continue === 'telegram' &&
    manifest.integrations?.telegram?.registration !== 'allow-signup'
  )
    notFound();
  return (
    <AuthForm
      mode="signup"
      initialLocale={selectLocale(params.locale, defaultLocale())}
    />
  );
}
