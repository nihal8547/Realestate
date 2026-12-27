'use client';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useHome } from '@/components/portal';
import { Chip, Notice } from '@/components/ui';
import { api, date, money, type Row } from '@/lib/api';
import { prepareFile } from '@/lib/upload';

export default function Bills() {
  const { home, refresh } = useHome();
  const cur = home.company.currency;
  const [d, setD] = useState<{ invoices: Row[]; payments: Row[] } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<{ invoices: Row[]; payments: Row[] }>('portal/bills').then(setD).catch((e) => setNote({ text: e.message, error: true })), []);
  useEffect(() => { setOpen(Number(new URLSearchParams(window.location.search).get('pay')) || null); load(); }, [load]);
  async function send(e: FormEvent<HTMLFormElement>, id: number) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setNote(null);
    try {
      const q = new URLSearchParams(['amount', 'date', 'mode', 'reference'].map((k) => [k, String(f.get(k) ?? '')]));
      const r = await api(`portal/invoices/${id}/slip?${q}`, 'POST', await prepareFile(f.get('slip') as File));
      setNote({ text: r.message }); setOpen(null);
      await Promise.all([load(), refresh()]);
    } catch (x) { setNote({ text: (x as Error).message, error: true }); }
    setBusy(false);
  }
  if (!d) return <><h1>Bills</h1>{note ? <Notice error>{note.text}</Notice> : <p className="loading">Loading…</p>}</>;
  const due = d.invoices.filter((i) => Number(i.balance) > 0), earlier = d.invoices.filter((i) => Number(i.balance) <= 0);
  return (
    <>
      <h1>Bills</h1>
      {note && <Notice error={note.error}>{note.text}</Notice>}
      {!due.length && <p className="muted">There is nothing to pay now.</p>}
      {due.map((i) => {
        const left = Number(i.balance) - Number(i.waiting);
        return (
          <section key={i.id} className="card">
            <div className="head"><h2>{cur} {money(i.balance)}</h2><Chip value={i.status} /></div>
            <span>{i.what}</span><span className="muted">{i.no}, due {date(i.due_date)}. <a href={`/api/portal/invoices/${i.id}/pdf`} target="_blank">See invoice</a></span>
            {Number(i.waiting) > 0 && <span className="muted">The office is checking your slip for {cur} {money(i.waiting)}.</span>}
            {left > 0 && (open !== i.id ? <button className="btn primary" onClick={() => { setOpen(i.id); setNote(null); }}>Send payment slip</button> : (
              <form method="post" className="form" onSubmit={(e) => send(e, i.id)}>
                {home.company.bank_details && <p className="notice pre">{home.company.bank_details}</p>}
                <div className="field"><label htmlFor="amount">Amount paid ({cur})</label><input id="amount" name="amount" type="number" inputMode="decimal" step="0.01" min="0.01" max={left} defaultValue={left} required /></div>
                <div className="field"><label htmlFor="date">Day you paid</label><input id="date" name="date" type="date" max={home.company.today} defaultValue={home.company.today} required /></div>
                <div className="field"><label htmlFor="mode">Paid by</label><select id="mode" name="mode"><option>Bank transfer</option><option>Cheque</option><option>Cash</option></select></div>
                <div className="field"><label htmlFor="reference">Bank reference number</label><input id="reference" name="reference" maxLength={100} /></div>
                <div className="field"><label htmlFor="slip">Payment slip, photo or PDF</label><input id="slip" name="slip" type="file" accept="image/*,application/pdf" required /></div>
                <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button><button type="button" className="btn" disabled={busy} onClick={() => setOpen(null)}>Cancel</button>
              </form>))}
          </section>);
      })}
      {d.payments.length > 0 && <section><h2>Your payments</h2><ul className="rows">{d.payments.map((p) => (
        <li key={p.id}><span><strong>{date(p.date)}</strong><span className="sub">{p.no} for {p.invoice}, {p.mode}</span>{p.reject_reason && <span className="sub">Not accepted: {p.reject_reason}</span>}{p.status === 'Approved' && <a href={`/api/portal/receipts/${p.id}/pdf`} target="_blank">See receipt</a>}</span>
          <span><strong>{cur} {money(p.amount)}</strong><Chip value={p.status} /></span></li>))}</ul></section>}
      {earlier.length > 0 && <section><h2>Earlier bills</h2><ul className="rows">{earlier.map((i) => (
        <li key={i.id}><span><strong>{i.what}</strong><span className="sub">{i.no}, {date(i.due_date)}</span><a href={`/api/portal/invoices/${i.id}/pdf`} target="_blank">See invoice</a></span><span><strong>{cur} {money(i.total)}</strong><Chip value={i.status} /></span></li>))}</ul></section>}
    </>
  );
}
