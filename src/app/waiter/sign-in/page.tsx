'use client';

import { useState, type FormEvent } from 'react';
import { signIn } from 'next-auth/react';
import { command } from '../client';
import '../waiter.css';

export default function WaiterSignIn() {
  const [method, setMethod] = useState<'account' | 'pin' | 'register'>('account');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = { email: String(form.get('email') ?? ''), password: String(form.get('password') ?? '') };
    setBusy(true);
    setError('');
    try {
      if (method === 'register') await command('register', credentials);
      const result = await signIn(method === 'pin' ? 'pin' : 'credentials', { redirect: false, callbackUrl: window.location.origin + '/waiter', ...(method === 'pin' ? { pin: String(form.get('pin')) } : credentials) });
      if (!result?.ok || result.error) throw new Error(method === 'pin' ? 'Не удалось войти по ПИН-коду. Проверьте код или повторите позже.' : 'Не удалось войти. Проверьте почту и пароль.');
      window.location.assign('/waiter');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось войти.'); }
    finally { setBusy(false); }
  }
  return <main className="waiter-app waiter-login" lang="ru"><section className="w-panel">
    <p className="w-eyebrow">РЕСТОРАН · СЕРВИС</p><h1>Рабочее место официанта</h1>
    <div className="w-switch"><button type="button" aria-pressed={method === 'account'} onClick={() => { setMethod('account'); setError(''); }}>Учётная запись</button><button type="button" aria-pressed={method === 'pin'} onClick={() => { setMethod('pin'); setError(''); }}>По ПИН-коду</button></div>
    <form key={method} onSubmit={submit}>
      {method === 'pin' ? <label>ПИН-код<input name="pin" type="password" inputMode="numeric" pattern="[0-9]{6}" required maxLength={6} autoComplete="off" /></label> : <>
        <label>Электронная почта<input name="email" required type="email" autoComplete="username" /></label>
        <label>Пароль<input name="password" required type="password" minLength={method === 'register' ? 12 : undefined} autoComplete={method === 'register' ? 'new-password' : 'current-password'} /></label></>}
      {method === 'register' && <p className="w-muted">Пароль — не менее 12 символов.</p>}
      {error && <p className="w-error" role="alert">{error}</p>}
      <button type="submit" className="w-primary" disabled={busy}>{method === 'register' ? 'Зарегистрироваться' : 'Войти'}</button>
    </form>
    <button type="button" className="w-link" onClick={() => { setMethod(method === 'register' ? 'account' : 'register'); setError(''); }}>{method === 'register' ? 'Вернуться ко входу' : 'Создать учётную запись'}</button>
  </section></main>;
}
