'use client';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { api, ApiError, type Field, money, type Row } from '@/lib/api';
import { Icon } from './icon';
import { useMe } from './shell';
import { Dialog, Notice } from './ui';

/** A pick list that searches on the server as you type. */
function RefPicker({ field, value, onChange, id }: { field: Field; value: number | null; onChange: (v: number | null) => void; id: string }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  useEffect(() => {
    if (value) api<Row[]>(`options/${field.ref}?id=${value}`).then((r) => setText(r[0]?.label ?? '')).catch(() => {});
  }, []); // the first value only; later values are set by picking
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => api<Row[]>(`options/${field.ref}?q=${encodeURIComponent(value ? '' : text)}`).then((r) => { if (live) { setItems(r); setActive(0); } }).catch(() => live && setItems([])), 180);
    return () => { live = false; clearTimeout(t); };
  }, [open, text, value, field.ref]);
  const pick = (r: Row) => { onChange(r.id); setText(r.label); setOpen(false); };
  return (
    <div className="picker">
      <input id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-activedescendant={open && items[active] ? `${id}-${active}` : undefined} autoComplete="off" placeholder="Type to search" value={text}
        onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); if (!value) setText(''); }}
        onChange={(e) => { setText(e.target.value); onChange(null); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, items.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && open && items[active]) { e.preventDefault(); pick(items[active]); }
        }} />
      {open && <ul id={`${id}-list`} role="listbox">{items.length ? items.map((r, i) => (
        <li key={r.id} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(r); }}>{r.label}<span className="sub">{r.sub}</span></li>
      )) : <li className="muted">Nothing found</li>}</ul>}
    </div>
  );
}

type Item = { description: string; amount: string | number };
function Lines({ value, onChange }: { value: Item[]; onChange: (v: Item[]) => void }) {
  const set = (i: number, patch: Partial<Item>) => onChange(value.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <div className="items">
      {value.map((l, i) => (
        <div key={i}>
          <input aria-label={`Item ${i + 1} description`} placeholder="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
          <input aria-label={`Item ${i + 1} amount`} placeholder="Amount" type="number" step="0.01" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} />
          <button type="button" className="btn icon" aria-label={`Remove item ${i + 1}`} disabled={value.length === 1} onClick={() => onChange(value.filter((_, k) => k !== i))}><Icon name="close" /></button>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => onChange([...value, { description: '', amount: '' }])}><Icon name="plus" />Add item</button>
      <strong>Total {money(value.reduce((s, l) => s + (Number(l.amount) || 0), 0))}</strong>
    </div>
  );
}

const TYPES: Record<string, string> = { money: 'number', percent: 'number', date: 'date', time: 'time', email: 'email', phone: 'tel', password: 'password' };

/** Draws any form from the field list the server sends. The server does all the checking. */
export function FormDialog({ title, fields, record, intro, submit = 'Save', onSubmit, onClose }: {
  title: string; fields: Field[]; record?: Row; intro?: string; submit?: string; onSubmit: (values: Row) => Promise<void>; onClose: () => void;
}) {
  const me = useMe();
  const uid = useId();
  const [values, setValues] = useState<Row>(() => Object.fromEntries(fields.map((f) => {
    const v = record?.[f.key] ?? (record ? undefined : f.default ?? (f.type === 'date' && f.required ? me.today : undefined));
    return [f.key, f.type === 'lines' ? v ?? [{ description: '', amount: '' }] : f.type === 'bool' ? Boolean(v) : f.type === 'phone' && v ? `+${v}` : v ?? (f.type === 'ref' ? null : '')];
  })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setValues((old) => ({ ...old, [k]: v }));
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setProblem(''); setErrors({});
    try { await onSubmit(values); } catch (x) {
      const err = x as ApiError;
      setErrors(err.errors ?? {});
      setProblem(err.message);
      setBusy(false);
    }
  }
  return (
    <Dialog title={title} side={fields.length > 0} onClose={onClose}>
      <form method="post" onSubmit={send} noValidate>
        <div className="fields">
          {intro && <p className="muted">{intro}</p>}
          {fields.map((f) => {
            const id = `${uid}-${f.key}`;
            const common = { id, 'aria-invalid': Boolean(errors[f.key]), 'aria-describedby': f.help || errors[f.key] ? `${id}-note` : undefined };
            return (
              <div key={f.key} className={`field ${f.type}`}>
                <label htmlFor={id}>{f.label}{f.required ? '' : f.type === 'bool' ? '' : <span className="muted"> (optional)</span>}</label>
                {f.type === 'ref' ? <RefPicker id={id} field={f} value={values[f.key]} onChange={(v) => set(f.key, v)} />
                  : f.type === 'lines' ? <Lines value={values[f.key]} onChange={(v) => set(f.key, v)} />
                    : f.type === 'bool' ? <input {...common} type="checkbox" checked={values[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
                      : f.type === 'textarea' ? <textarea {...common} rows={3} value={values[f.key]} onChange={(e) => set(f.key, e.target.value)} />
                        : f.type === 'select' ? <select {...common} value={values[f.key]} onChange={(e) => set(f.key, e.target.value)}>{(!f.required || !values[f.key]) && <option value="">Not set</option>}{f.options!.map((o) => <option key={o}>{o}</option>)}</select>
                          : <input {...common} type={TYPES[f.type] ?? 'text'} step={f.type === 'money' || f.type === 'percent' ? '0.01' : undefined} min={f.type === 'money' ? 0 : undefined} autoComplete={f.type === 'password' ? 'new-password' : 'off'} value={values[f.key]} onChange={(e) => set(f.key, e.target.value)} />}
                {(errors[f.key] || f.help) && <span id={`${id}-note`} className={errors[f.key] ? 'error' : 'sub'}>{errors[f.key] || f.help}</span>}
              </div>
            );
          })}
          {problem && !Object.keys(errors).length && <Notice error>{problem}</Notice>}
        </div>
        <footer><button className="btn primary" disabled={busy}>{busy ? 'Working…' : submit}</button><button type="button" className="btn" onClick={onClose}>Cancel</button></footer>
      </form>
    </Dialog>
  );
}
