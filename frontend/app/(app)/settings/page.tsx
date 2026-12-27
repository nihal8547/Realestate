'use client';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Notice } from '@/components/ui';
import { api, type Row } from '@/lib/api';

type Item = { key: string; label: string; help?: string; type?: 'area' | 'number' | 'time' | 'select' | 'check'; min?: number; max?: number; step?: string; options?: [string | number, string][]; disabled?: boolean };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** One part of the settings with its own Save button. Only its own fields are sent. */
function Part({ title, items, all, onSave, children }: { title: string; items: Item[]; all: Row; onSave: (body: Row) => Promise<boolean>; children?: ReactNode }) {
  const [v, setV] = useState<Row>(() => Object.fromEntries(items.map((i) => [i.key, all[i.key] ?? ''])));
  const set = (k: string, x: unknown) => setV({ ...v, [k]: x });
  const send = (e: FormEvent) => { e.preventDefault(); onSave(Object.fromEntries(items.filter((i) => !i.disabled).map((i) => [i.key, v[i.key]]))); };
  return (
    <form method="post" className="box" onSubmit={send}><h2>{title}</h2>
      {items.some((i) => i.type !== 'check') && <div className="grid">{items.filter((i) => i.type !== 'check').map((i) => {
        const p = { id: i.key, value: v[i.key], disabled: i.disabled, onChange: (e: { target: { value: string } }) => set(i.key, i.type === 'select' && typeof i.options![0][0] === 'number' ? Number(e.target.value) : e.target.value) };
        return <div key={i.key} className="field"><label htmlFor={i.key}>{i.label}</label>
          {i.type === 'area' ? <textarea rows={3} {...p} /> : i.type === 'select' ? <select {...p}>{i.options!.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> : <input type={i.type ?? 'text'} min={i.min} max={i.max} step={i.step} {...p} />}
          {i.help && <span className="sub">{i.help}</span>}</div>;
      })}</div>}
      {items.filter((i) => i.type === 'check').map((i) => <label key={i.key} className="check"><input type="checkbox" checked={Boolean(v[i.key])} onChange={(e) => set(i.key, e.target.checked)} />{i.label}</label>)}
      {children}
      <div><button className="btn primary">Save</button></div>
    </form>
  );
}

function Texts({ list, onSave }: { list: Row[]; onSave: (body: Row) => Promise<boolean> }) {
  const [key, setKey] = useState(list[0].key);
  const [texts, setTexts] = useState<Record<string, string>>(() => Object.fromEntries(list.map((t) => [t.key, t.text])));
  const t = list.find((x) => x.key === key)!;
  return (
    <form method="post" className="box" onSubmit={(e) => { e.preventDefault(); onSave({ texts: { [key]: texts[key] } }); }}><h2>Wording of WhatsApp messages</h2>
      <div className="field"><label htmlFor="which">Message</label><select id="which" value={key} onChange={(e) => setKey(e.target.value)}>{list.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></div>
      <div className="field"><label htmlFor="wording">Text</label><textarea id="wording" rows={5} value={texts[key]} onChange={(e) => setTexts({ ...texts, [key]: e.target.value })} />
        <span className="sub">These are filled in by the system: {t.keys.map((k: string) => `{${k}}`).join(', ')}. You can write in any language.</span></div>
      <div className="buttons"><button className="btn primary">Save</button><button type="button" className="btn" disabled={texts[key] === t.normal} onClick={() => setTexts({ ...texts, [key]: t.normal })}>Use the usual text</button></div>
    </form>
  );
}

export default function Settings() {
  const [s, setS] = useState<Row | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => { api('settings').then(setS).catch((e) => setNote({ text: e.message, error: true })); }, []);
  if (!s) return note ? <Notice error>{note.text}</Notice> : <p className="loading">Loading…</p>;
  const save = async (body: Row) => {
    try { setNote({ text: (await api('settings', 'PATCH', body)).message }); if (!body.texts && !body.automations) setS({ ...s, ...body }); return true; } catch (e) { setNote({ text: (e as Error).message, error: true }); return false; }
  };
  const flip = async (key: string, on: boolean) => { if (await save({ automations: { [key]: on } })) setS({ ...s, automations: s.automations.map((a: Row) => (a.key === key ? { ...a, on } : a)) }); };
  return (
    <>
      <div className="head"><h1>Settings</h1></div>
      {note && <div className="stick"><Notice error={note.error}>{note.text}</Notice></div>}
      <Part title="Company" all={s} onSave={save} items={[
        { key: 'name', label: 'Company name' }, { key: 'cr_number', label: 'CR number' }, { key: 'address', label: 'Address', type: 'area' }, { key: 'bank_details', label: 'How to pay', type: 'area', help: 'Printed on every invoice and shown in the tenant portal, such as the bank name and IBAN.' },
        { key: 'currency', label: 'Currency', type: 'select', options: s.currencies.map((c: string) => [c, c]), disabled: s.currency_fixed, help: s.currency_fixed ? 'Fixed, because there are invoices or expenses in it.' : 'It cannot be changed after the first invoice or expense.' },
        { key: 'financial_year_start', label: 'Financial year starts in', type: 'select', options: MONTHS.map((m, i) => [i + 1, m]), help: 'Reports begin here when no date is picked.' }]} />
      <Part title="Invoices" all={s} onSave={save} items={[
        { key: 'invoice_days_before', label: 'Make rent invoices this many days before the due date', type: 'number', min: 0, max: 60 },
        { key: 'invoice_prefix', label: 'Letters in front of invoice numbers', help: `The next invoices look like ${s.invoice_prefix}-0001. New letters start a new series.` }, { key: 'receipt_prefix', label: 'Letters in front of receipt numbers' },
        { key: 'vat_rate', label: 'VAT rate (%)', type: 'number', min: 0, max: 100, step: '0.01', help: 'Qatar has no VAT yet. When switched on, it is added to commercial units only.' },
        { key: 'vat_enabled', label: 'Add VAT to invoices', type: 'check' }, { key: 'auto_approve_rent_invoices', label: 'Approve monthly rent invoices without a check, and send them at once', type: 'check' }]} />
      <Part title="WhatsApp and reminders" all={s} onSave={save} items={[
        { key: 'office_phone', label: 'Office WhatsApp number', help: 'New requests, slips, enquiries and questions the assistant cannot answer come here.' }, { key: 'whatsapp_instance', label: 'Evolution API instance name', help: 'Messages wait in the queue until this is set.' },
        { key: 'whatsapp_mode', label: 'Connection', type: 'select', options: [['QR code', 'QR code (linked phone)'], ['Cloud API', 'Official WhatsApp Cloud API']] },
        { key: 'send_from', label: 'Send reminders from', type: 'time', help: 'Reminders and lease notices go out after this time, until 20:00.' },
        { key: 'remind_days_before', label: 'First rent reminder, days before the due date', type: 'number', min: 0, max: 30, help: '0 means no early reminder.' }, { key: 'overdue_every_days', label: 'Repeat the overdue reminder every (days)', type: 'number', min: 1, max: 60 }]}>
        {s.whatsapp_mode === 'Cloud API' && <details><summary>Templates to make in WhatsApp Manager ({s.cloudTemplates.length})</summary>
          <p className="muted">Make each one in English (en), with exactly this name and text. Until Meta approves a template, that message fails when the person has not written in the last 24 hours.</p>
          <div className="scroll"><table><thead><tr><th>Name</th><th>Category</th><th>Header</th><th>Text</th></tr></thead><tbody>{s.cloudTemplates.map((t: Row) => <tr key={t.name}><td>{t.name}</td><td>{t.category}</td><td>{t.header}</td><td className="long">{t.body}</td></tr>)}</tbody></table></div></details>}
      </Part>
      <Part title="Tenant portal" all={s} onSave={save} items={[{ key: 'portal_enabled', label: 'Tenants can sign in to the portal with their WhatsApp number', type: 'check' }]}>
        <p className="muted">{s.portal ? <>The address for tenants is <a href={s.portal} target="_blank">{s.portal}</a>. The Send portal link button on a tenant sends it to them.</> : 'Tenants open /portal on this site. Set APP_URL on the server to send them the address on WhatsApp.'}</p>
      </Part>
      <Texts list={s.texts} onSave={save} />
      <section className="box"><h2>WhatsApp automations</h2>
        {!s.assistantReady && <Notice error>The assistant has no Claude API key on the server yet. Until then, people who write get a short “we will reply soon” message.</Notice>}
        {!s.mailReady && <p className="muted">Email is not set up on the server. Alerts stay in the bell and on WhatsApp, and sign-in links are shown to you to pass on.</p>}
        <div className="switches">{s.automations.map((a: Row) => <label key={a.key}><span>{a.label}<span className="sub">{a.when}</span></span><input type="checkbox" role="switch" checked={a.on} onChange={(e) => flip(a.key, e.target.checked)} /></label>)}</div></section>
    </>
  );
}
