'use client';
import { ProfilePage } from '@gdmn/user-profile/react';
import {
  preferenceHref,
  profileTranslator,
  standalonePasswordValid,
} from '@gdmn/user-profile';
import {
  useUserProfile,
  userProfileAdapter,
} from '../_components/UserProfileProvider';
export default function ProfileClient() {
  const { snapshot, setSnapshot, locale, error } = useUserProfile();
  const t = profileTranslator(locale);
  if (!snapshot)
    return <p role="status">{error || t('Profile.pin.loading')}</p>;
  return (
    <ProfilePage
      snapshot={snapshot}
      onSnapshot={setSnapshot}
      adapter={userProfileAdapter}
      t={t}
      locale={locale}
      locales={[
        { value: 'en', label: 'English' },
        { value: 'ru', label: 'Русский' },
      ]}
      validateNewPassword={(value) =>
        standalonePasswordValid(value)
          ? undefined
          : t('errors.invalid_password')
      }
      onPreferencesSaved={(preferences) => {
        window.location.assign(
          preferenceHref(window.location.href, preferences.uiLocale)
        );
      }}
    />
  );
}
