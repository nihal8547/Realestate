'use client';
import { type FormEvent, useEffect, useState } from 'react';
import { Notice } from '@/components/ui';
import { api, type Row } from '@/lib/api';

const TEXT: [string, string, string?][] = [['name', 'Company name'], ['cr_number', 'CR number'], ['address', 'Address'], ['office_phone', 'Office WhatsApp number', 'New requests, enquiries and questions the assistant cannot answer come here.'], ['bank_details', 'How to pay', 'Printed on every invoice, such as the bank name and IBAN.'], ['whatsapp_instance', 'Evolution API instance name', 'Messages wait in the queue until this is set.']];

export default function Settings() {
  const [s, setS] = useState<Row | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => { api('settings').then(setS).catch((e) => setNote({ text: e.message, error: true })); }, []);
  if (!s) return note ? <Notice error>{note.text}</Notice> : <p className="loading">Loading…</p>;
  const set = (k: string, v: unknown) => setS({ ...s, [k]: v });
  const save = async (body: Row) => { try { setNote({ text: (await api('settings', 'PATCH', body)).message }); return true; } catch (e) { setNote({ text: (e as Error).message, error: true }); return false; } };
  const send = (e: FormEvent) => {
    e.preventDefault();
    save({ ...Object.fromEntries(TEXT.map(([k]) => [k, s[k] ?? ''])), vat_enabled: s.vat_enabled, vat_rate: s.vat_rate, auto_approve_rent_invoices: s.auto_approve_rent_invoices, invoice_days_before: s.invoice_days_before });
  };
  const flip = async (key: string, on: boolean) => { if (await save({ automations: { [key]: on } })) set('automations', s.automations.map((a: Row) => (a.key === key ? { ...a, on } : a))); };
  return (
    <>
      <div className="head"><h1>Settings</h1></div>
      {note && <Notice error={note.error}>{note.text}</Notice>}
      <form className="box settings" onSubmit={send}>
        <h2>Company and billing</h2>
        <div className="grid">
          {TEXT.map(([k, label, help]) => <div key={k} className="field"><label htmlFor={k}>{label}</label>{['address', 'bank_details'].includes(k) ? <textarea id={k} rows={3} value={s[k] ?? ''} onChange={(e) => set(k, e.target.value)} /> : <input id={k} value={s[k] ?? ''} onChange={(e) => set(k, e.target.value)} />}{help && <span className="sub">{help}</span>}</div>)}
          <div className="field"><label htmlFor="days">Make rent invoices this many days before the due date</label><input id="days" type="number" min={0} max={60} value={s.invoice_days_before} onChange={(e) => set('invoice_days_before', e.target.value)} /></div>
          <div className="field"><label htmlFor="rate">VAT rate (%)</label><input id="rate" type="number" min={0} max={100} step="0.01" value={s.vat_rate} onChange={(e) => set('vat_rate', e.target.value)} /><span className="sub">Qatar has no VAT yet. When switched on, it is added to commercial units only.</span></div>
        </div>
        <label className="check"><input type="checkbox" checked={s.vat_enabled} onChange={(e) => set('vat_enabled', e.target.checked)} />Add VAT to invoices</label>
        <label className="check"><input type="checkbox" checked={s.auto_approve_rent_invoices} onChange={(e) => set('auto_approve_rent_invoices', e.target.checked)} />Approve monthly rent invoices without a check, and send them at once</label>
        <div><button className="btn primary">Save</button></div>
      </form>
      <section className="box"><h2>WhatsApp automations</h2>
        {!s.assistantReady && <Notice error>The assistant has no Claude API key on the server yet. Until then, people who write get a short “we will reply soon” message.</Notice>}
        <div className="switches">{s.automations.map((a: Row) => <label key={a.key}><span>{a.label}<span className="sub">{a.when}</span></span><input type="checkbox" role="switch" checked={a.on} onChange={(e) => flip(a.key, e.target.checked)} /></label>)}</div></section>
    </>
  );
}
