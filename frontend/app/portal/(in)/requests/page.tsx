'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { Chip, Notice } from '@/components/ui';
import { api, date, type Row } from '@/lib/api';
import { prepareFile } from '@/lib/upload';

const STEPS = ['New', 'Assigned', 'In progress', 'Completed'];
const LABELS = ['Request sent', 'Technician assigned', 'Work in progress', 'Completed'];
const closed = (s: string) => s === 'Completed' || s === 'Cancelled';

export default function Requests() {
  const [list, setList] = useState<Row[] | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Row[]>('portal/requests').then(setList).catch((e) => setNote({ text: e.message, error: true })), []);
  useEffect(() => { load(); }, [load]);
  const add = async (id: number, file: File) => {
    setBusy(true); setNote(null);
    try { setNote({ text: (await api(`portal/requests/${id}/photo`, 'POST', await prepareFile(file))).message }); await load(); } catch (e) { setNote({ text: (e as Error).message, error: true }); }
    setBusy(false);
  };
  return (
    <>
      <h1>Your requests</h1>
      {note && <Notice error={note.error}>{note.text}</Notice>}
      {!list ? !note && <p className="loading">Loading…</p> : !list.length && <p className="muted">You have not sent any requests yet.</p>}
      <Link className="btn primary" href="/portal/new"><Icon name="plus" />New request</Link>
      {list?.map((m) => {
        const at = STEPS.indexOf(m.status === 'Waiting for parts' ? 'In progress' : m.status);
        return (
          <section key={m.id} className="card">
            <div className="head"><h2>{m.title}</h2><Chip value={m.status} /></div>
            <span className="muted">{m.no}, {m.category}{m.unit && `, ${m.unit}`}, {date(m.reported)}</span>
            {m.description && <p className="pre">{m.description}</p>}{m.visit_time && <span className="muted">Best time to visit: {m.visit_time}</span>}
            {!closed(m.status) && <ol className="steps">{LABELS.map((l, i) => <li key={l} className={i <= at ? 'done' : undefined} aria-current={i === at ? 'step' : undefined}>{l}</li>)}</ol>}
            {m.photos.length > 0 && <div className="thumbs">{m.photos.map((p: number) => <a key={p} href={`/api/portal/photos/${p}`} target="_blank"><img src={`/api/portal/photos/${p}`} alt={`Photo for ${m.title}`} loading="lazy" /></a>)}</div>}
            {!closed(m.status) && m.photos.length < 5 && <label className={`btn ${busy ? 'busy' : ''}`}><Icon name="plus" />Add photo<input type="file" className="hidden" accept="image/*" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) add(m.id, f); }} /></label>}
          </section>);
      })}
    </>
  );
}
