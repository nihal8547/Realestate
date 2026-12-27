'use client';
import { type FormEvent, useState } from 'react';
import { Icon } from '@/components/icon';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';

export default function Login() {
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setProblem('');
    try { await api('auth/login', 'POST', Object.fromEntries(new FormData(e.currentTarget))); window.location.href = '/'; } catch (x) { setProblem((x as Error).message); setBusy(false); }
  }
  return (
    <main className="login"><form method="post" onSubmit={send}>
      <h1><Icon name="properties" size={24} />Realestate ERP</h1>
      <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required /></div>
      <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>
      {problem && <Notice error>{problem}</Notice>}
      <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <a href="/forgot">Forgot your password?</a>
    </form></main>
  );
}
