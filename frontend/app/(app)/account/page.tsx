'use client';
import { type FormEvent, useState } from 'react';
import { useMe } from '@/components/shell';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';

export default function Account() {
  const me = useMe();
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    if (f.get('password') !== f.get('again')) return setNote({ text: 'The two passwords are not the same.', error: true });
    setBusy(true); setNote(null);
    try { setNote({ text: (await api('auth/password', 'POST', { current: f.get('current'), password: f.get('password') })).message }); form.reset(); } catch (x) { setNote({ text: (x as Error).message, error: true }); }
    setBusy(false);
  }
  return (
    <>
      <div className="head"><h1>Your account</h1></div>
      <dl className="facts"><div><dt>Name</dt><dd>{me.name}</dd></div><div><dt>Role</dt><dd>{me.role}</dd></div><div><dt>Company</dt><dd>{me.company}</dd></div></dl>
      {note && <Notice error={note.error}>{note.text}</Notice>}
      <form method="post" className="box narrow" onSubmit={send}>
        <h2>Change password</h2>
        <div className="field"><label htmlFor="current">Current password</label><input id="current" name="current" type="password" autoComplete="current-password" required /></div>
        <div className="field"><label htmlFor="password">New password</label><input id="password" name="password" type="password" minLength={10} autoComplete="new-password" required /><span className="sub">At least 10 characters.</span></div>
        <div className="field"><label htmlFor="again">New password again</label><input id="again" name="again" type="password" autoComplete="new-password" required /></div>
        <div><button className="btn primary" disabled={busy}>Change password</button></div>
      </form>
    </>
  );
}
