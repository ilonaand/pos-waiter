import { Suspense, type ReactNode } from 'react';
import { StandaloneApplicationShell } from './_components/StandaloneApplicationShell';
import { applicationNavigation } from '@/application-navigation';
import { UserProfileProvider } from './_components/UserProfileProvider';
import { resolveTheme, systemThemeScript } from '@gdmn/data-ui/chrome/documentTheme';
import { readStandaloneTheme } from '@/server/user-profile';
import '@gdmn/data-ui/styles.css';
import './globals.css';
import '@gdmn/user-profile/styles.css';
import { defaultLocale } from '@/i18n/server';
export const dynamic = 'force-dynamic';

export default async function Layout({ children }: { children: ReactNode }) {
  const theme = await readStandaloneTheme().catch(() => 'system' as const);
  const scheme = resolveTheme(theme, false);
  return (
    <html
      lang={defaultLocale()}
      className={scheme}
      data-theme={theme}
      data-mantine-color-scheme={scheme}
      suppressHydrationWarning={theme === 'system'}
    >
      {theme === 'system' && (
        <head><script dangerouslySetInnerHTML={{ __html: systemThemeScript('light') }} /></head>
      )}
      <body>
        <Suspense fallback={null}>
          <UserProfileProvider
            defaultLocale={defaultLocale()}
            initialTheme={theme}
          >
            <StandaloneApplicationShell
              presentation={{
                presentation: applicationNavigation.presentation,
                routes: applicationNavigation.routes,
              }}
            >
              {children}
            </StandaloneApplicationShell>
          </UserProfileProvider>
        </Suspense>
      </body>
    </html>
  );
}
