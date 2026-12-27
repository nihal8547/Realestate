'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Icon } from '@/components/icon';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';

export default function PortalLogin() {
  const router = useRouter();
  const [phone, setPhone] = useState('');
  const [sent, setSent] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => { setBusy(true); setNote(null); try { await work(); } catch (e) { setNote({ text: (e as Error).message, error: true }); } setBusy(false); };
  const ask = () => run(async () => { const r = await api('portal/code', 'POST', { phone }); setSent(true); setNote({ text: r.message }); });
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = new FormData(e.currentTarget).get('code');
    if (!sent) ask(); else run(async () => { await api('portal/login', 'POST', { phone, code }); router.replace('/portal'); });
  }
  return (
    <div className="portal"><main className="signin"><form method="post" className="card" onSubmit={send}>
      <h1><Icon name="home" size={24} /> Tenant portal</h1>
      {!sent ? <div key="phone" className="field"><label htmlFor="phone">Your WhatsApp number</label><input id="phone" type="tel" autoComplete="tel" placeholder="+974 5000 0000" value={phone} onChange={(e) => setPhone(e.target.value)} required /><span className="sub">We send you a code on WhatsApp.</span></div>
        : <div key="code" className="field"><label htmlFor="code">Code from WhatsApp</label><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus required /></div>}
      {note && <Notice error={note.error}>{note.text}</Notice>}
      <button className="btn primary" disabled={busy}>{sent ? 'Sign in' : 'Send me a code'}</button>
      {sent && <div className="buttons"><button type="button" className="btn" disabled={busy} onClick={ask}>Send a new code</button><button type="button" className="btn" onClick={() => { setSent(false); setNote(null); }}>Change number</button></div>}
    </form></main></div>
  );
}
