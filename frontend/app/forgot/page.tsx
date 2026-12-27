'use client';
import { type FormEvent, useState } from 'react';
import { Icon } from '@/components/icon';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';

export default function Forgot() {
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try { setNote({ text: (await api('auth/forgot', 'POST', Object.fromEntries(new FormData(e.currentTarget)))).message }); } catch (x) { setNote({ text: (x as Error).message, error: true }); setBusy(false); }
  }
  return (
    <main className="login"><form method="post" onSubmit={send}>
      <h1><Icon name="properties" size={24} />Forgot password</h1>
      <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required /></div>
      {note && <Notice error={note.error}>{note.text}</Notice>}
      <button className="btn primary" disabled={busy}>Send me a link</button>
      <a href="/login">Back to sign in</a>
    </form></main>
  );
}
