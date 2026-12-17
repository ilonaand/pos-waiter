import 'server-only';
import type { NextAuthOptions } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { authenticate, authenticatePin } from './accounts';
import { applicationConfig, safeRedirect } from './config';
import { publicError } from './errors';
export function authOptions(): NextAuthOptions {
  const config = applicationConfig();
  return {
    secret: config.secret,
    session: { strategy: 'jwt' },
    useSecureCookies: config.origin.startsWith('https:'),
    ...(config.origin.startsWith('https:') && {
      cookies: {
        sessionToken: {
          name: '__Host-naytron-app.session-token',
          options: { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' },
        },
      },
    }),
    pages: { signIn: '/login', error: '/login' },
    providers: [
      Credentials({
        id: 'pin',
        name: 'PIN',
        credentials: { pin: {} },
        async authorize(credentials) {
          try {
            return await authenticatePin(credentials?.pin);
          } catch (error) {
            throw new Error(publicError(error).code);
          }
        },
      }),
      Credentials({
        name: 'Credentials',
        credentials: { email: {}, password: {} },
        async authorize(credentials) {
          try {
            return await authenticate({
              email: credentials?.email,
              password: credentials?.password,
            });
          } catch (error) {
            throw new Error(publicError(error).code);
          }
        },
      }),
    ],
    callbacks: {
      async jwt({ token, user }) {
        if (user) {
          token.sub = user.id;
          token.applicationId = config.applicationId;
        }
        return token;
      },
      async session({ session, token }) {
        if (token.applicationId !== config.applicationId || !token.sub)
          return { ...session, user: undefined };
        return {
          expires: session.expires,
          user: { id: token.sub, email: token.email },
        };
      },
      async redirect({ url }) {
        return safeRedirect(url);
      },
    },
    // Library diagnostics can include raw provider errors. Emit only a fixed code.
    logger: {
      error() {
        console.error('authentication_failed');
      },
      warn() {},
      debug() {},
    },
  };
}
