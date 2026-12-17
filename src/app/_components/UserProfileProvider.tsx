'use client';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { InterfaceProvider } from '@gdmn/data-ui/chrome/InterfaceProvider';
import {
  profileTranslator,
  selectSystemLocale,
  type ProfileSnapshot,
  type ThemePreference,
  type UserProfileAdapter,
} from '@gdmn/user-profile';
import { selectLocale } from '@/i18n/dictionaries';

async function request<T>(action?: string, input?: unknown): Promise<T> {
  const response = await fetch(
    '/api/me/profile',
    action
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, ...(input as object) }),
        }
      : { cache: 'no-store' }
  );
  const data = await response.json();
  if (!response.ok) throw Error(data.error ?? 'internal_error');
  return data;
}
export const userProfileAdapter: UserProfileAdapter = {
  load: () => request(),
  saveInfo: (input) => request('saveInfo', input),
  changePassword: async (input) => {
    await request('changePassword', input);
  },
  setPin: (input) => request('setPin', input),
  removePin: (input) => request('removePin', input),
  savePreferences: (input) => request('savePreferences', input),
};
const ProfileContext = createContext<{
  snapshot?: ProfileSnapshot;
  setSnapshot: (value: ProfileSnapshot) => void;
  error: string;
  locale: 'en' | 'ru';
}>({ setSnapshot: () => {}, error: '', locale: 'en' });
export const useUserProfile = () => useContext(ProfileContext);
function AuthenticatedProfileProvider({
  children,
  defaultLocale,
  initialTheme,
}: {
  children: ReactNode;
  defaultLocale: 'en' | 'ru';
  initialTheme: ThemePreference;
}) {
  const path = usePathname();
  const query = useSearchParams();
  const anonymous = ['/login', '/signup', '/setup'].some(
    (route) => path === route || path.startsWith(route + '/')
  );
  const [snapshot, setSnapshot] = useState<ProfileSnapshot>();
  const [error, setError] = useState('');
  const [systemLocale, setSystemLocale] = useState(defaultLocale);
  useEffect(() => {
    setSystemLocale(
      selectLocale(
        selectSystemLocale(navigator.languages, ['en', 'ru'], defaultLocale)
      )
    );
  }, [defaultLocale]);
  useEffect(() => {
    if (anonymous) return;
    let active = true;
    void userProfileAdapter
      .load()
      .then((value) => {
        if (active) setSnapshot(value);
      })
      .catch((failure) => {
        if (active) setError(failure.message);
      });
    return () => {
      active = false;
    };
  }, [anonymous]);
  const preference = anonymous ? undefined : snapshot?.preferences;
  const locale = selectLocale(
    query.get('locale'),
    selectLocale(preference?.uiLocale, systemLocale)
  );
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <ProfileContext.Provider
      value={{
        snapshot: anonymous ? undefined : snapshot,
        setSnapshot,
        error: error ? profileTranslator(locale)('errors.' + error) : '',
        locale,
      }}
    >
      <InterfaceProvider mode={preference?.theme ?? initialTheme}>
        {children}
      </InterfaceProvider>
    </ProfileContext.Provider>
  );
}

export function UserProfileProvider(props: {
  children: ReactNode;
  defaultLocale: 'en' | 'ru';
  initialTheme: ThemePreference;
}) {
  const path = usePathname();
  const anonymous = ['/login', '/signup', '/setup'].some(
    (route) => path === route || path.startsWith(route + '/')
  );
  return (
    <AuthenticatedProfileProvider
      key={anonymous ? 'anonymous' : 'authenticated'}
      {...props}
    />
  );
}
