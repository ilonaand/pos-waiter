'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { getSession, signIn } from 'next-auth/react';
import { profileTranslator } from '@gdmn/user-profile';
import Link from 'next/link';
import { useHydrated } from './useHydrated';
import {
  dictionaries,
  errorText,
  selectLocale,
  type Locale,
} from '@/i18n/dictionaries';
export function AuthForm({
  mode,
  initialLocale,
  initialError,
  signupAvailable = true,
}: {
  mode: 'login' | 'signup';
  initialLocale: Locale;
  initialError?: string;
  signupAvailable?: boolean;
}) {
  const [locale, setLocale] = useState(initialLocale);
  const [error, setError] = useState<unknown>(initialError);
  const [busy, setBusy] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const hydrated = useHydrated();
  const [telegram, setTelegram] = useState(false);
  useEffect(
    () =>
      setTelegram(
        new URLSearchParams(window.location.search).get('continue') ===
          'telegram'
      ),
    []
  );
  const text = dictionaries[locale];
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const data = new FormData(event.currentTarget);
    const credentials = {
      email: String(data.get('email')),
      password: String(data.get('password')),
    };
    try {
      if (mode === 'signup') {
        const response = await fetch('/api/signup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(telegram ? { 'x-app-signup-channel': 'telegram' } : {}),
          },
          body: JSON.stringify(credentials),
        });
        const result = await response.json();
        if (!response.ok) {
          setError(result.error);
          return;
        }
      }
      const result = await signIn(pinMode ? 'pin' : 'credentials', {
        ...(pinMode ? { pin: String(data.get('pin')) } : credentials),
        redirect: false,
      });
      if (!result?.ok || result.error) {
        setError(
          result?.error === 'CredentialsSignin'
            ? 'invalid_credentials'
            : result?.error || 'internal_error'
        );
        return;
      }
      // NextAuth can return HTTP 200 with a sign-in URL when CSRF verification failed.
      if (!(await getSession())?.user?.id) {
        setError('session_missing');
        return;
      }
      window.location.assign(telegram ? '/telegram' : '/');
    } catch {
      setError('internal_error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="card auth-card"
      lang={locale}
    >
      <div className="heading-row">
        <h1>{text[mode]}</h1>
        <label className="language">
          {text.language}
          <select
            aria-label={text.language}
            value={locale}
            onChange={(event) => setLocale(selectLocale(event.target.value))}
          >
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
        </label>
      </div>
      {mode === 'signup' && <p className="muted">{text.signupHint}</p>}
      <form
        method="post"
        onSubmit={submit}
      >
        {mode === 'login' && (
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPinMode(!pinMode);
                setError(undefined);
              }}
            >
              {pinMode ? text.password : 'PIN'}
            </button>
          </div>
        )}
        {pinMode ? (
          <label>
            PIN
            <input
              name="pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              disabled={busy || !hydrated}
            />
          </label>
        ) : (
          <>
            <label>
              {text.email}
              <input
                name="email"
                type="email"
                autoComplete="username"
                maxLength={254}
                required
                disabled={busy || !hydrated}
              />
            </label>
            <label>
              {text.password}
              <input
                name="password"
                type="password"
                autoComplete={
                  mode === 'signup' ? 'new-password' : 'current-password'
                }
                required
                disabled={busy || !hydrated}
                aria-describedby={mode === 'signup' ? 'password-hint' : undefined}
              />
            </label>
            {mode === 'signup' && (
              <p
                id="password-hint"
                className="muted"
              >
                {text.passwordHint}
              </p>
            )}
          </>
        )}
        {Boolean(error) && (
          <p
            role="alert"
            className="error"
          >
            {typeof error === 'string' &&
            ['pin_blocked', 'invalid_pin'].includes(error)
              ? profileTranslator(locale)('errors.' + error)
              : errorText(error, locale)}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || !hydrated}
        >
          {busy ? text.busy : text[mode]}
        </button>
      </form>
      {(mode === 'signup' || signupAvailable) && (
        <p>
          {mode === 'login' ? text.needAccount : text.haveAccount}{' '}
          <Link
            href={`/${mode === 'login' ? 'signup' : 'login'}?locale=${locale}${telegram ? '&continue=telegram' : ''}`}
          >
            {mode === 'login' ? text.signup : text.login}
          </Link>
        </p>
      )}
    </section>
  );
}
