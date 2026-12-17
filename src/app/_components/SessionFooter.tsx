'use client';
import Link from 'next/link';
import { signOut } from 'next-auth/react';
import { UserAccountBar } from '@gdmn/user-profile/react';
import { profileTranslator, signOutOnCurrentHost } from '@gdmn/user-profile';
import { useUserProfile } from './UserProfileProvider';
export function SessionFooter({
  collapsed,
  locale,
  user,
}: {
  collapsed: boolean;
  locale: 'en' | 'ru';
  user?: string;
}) {
  const { snapshot } = useUserProfile();
  const t = profileTranslator(locale);
  return (
    <UserAccountBar
      collapsed={collapsed}
      userName={snapshot?.user.name || snapshot?.user.email || user || ''}
      profileLabel={t('Profile.page.title')}
      signOutLabel={t('Common.navigation.signOut')}
      renderProfileLink={(children, props) => (
        <Link
          {...props}
          href={'/profile?locale=' + locale}
        >
          {children}
        </Link>
      )}
      onSignOut={() => signOutOnCurrentHost(signOut, '/login?locale=' + locale)}
    />
  );
}
