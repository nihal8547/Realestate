'use client';
import { type FormEvent, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';

/** The token stands behind the # of the link. It is taken out of the address bar at once. */
export default function SetPassword() {
  const [token, setToken] = useState('');
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const t = window.location.hash.slice(1);
    if (t) { setToken(t); window.history.replaceState(null, '', window.location.pathname); }
  }, []);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get('password') !== f.get('again')) return setNote({ text: 'The two passwords are not the same.', error: true });
    setBusy(true); setNote(null);
    try { setNote({ text: (await api('auth/set-password', 'POST', { token, password: f.get('password') })).message }); setDone(true); } catch (x) { setNote({ text: (x as Error).message, error: true }); setBusy(false); }
  }
  return (
    <main className="login"><form method="post" onSubmit={send}>
      <h1><Icon name="properties" size={24} />Choose a password</h1>
      {!done && <><div className="field"><label htmlFor="password">New password</label><input id="password" name="password" type="password" minLength={10} autoComplete="new-password" required /><span className="sub">At least 10 characters.</span></div>
        <div className="field"><label htmlFor="again">New password again</label><input id="again" name="again" type="password" autoComplete="new-password" required /></div></>}
      {note && <Notice error={note.error}>{note.text}</Notice>}
      {done ? <a className="btn primary" href="/login">Sign in</a> : <button className="btn primary" disabled={busy}>Save password</button>}
    </form></main>
  );
}
