'use client';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useHome } from '@/components/portal';
import { Notice } from '@/components/ui';
import { api } from '@/lib/api';
import { prepareFile } from '@/lib/upload';

export default function NewRequest() {
  const { home, refresh } = useHome();
  const [category, setCategory] = useState('');
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!category) return setNote({ text: 'Pick what needs fixing.', error: true });
    const f = new FormData(e.currentTarget);
    const photos = (f.getAll('photos') as File[]).filter((x) => x.size > 0).slice(0, 5);
    const text = (k: string) => String(f.get(k) ?? '').trim();
    setBusy(true); setNote(null);
    try {
      const r = await api('portal/requests', 'POST', { title: text('title'), description: text('description'), category, visit_time: text('visit_time'), urgent: f.get('urgent') === 'on', ...(f.get('unit_id') && { unit_id: Number(f.get('unit_id')) }) });
      // The request is saved by now, so a photo that fails must not make the tenant send it again.
      let missed = 0;
      for (const p of photos) await prepareFile(p).then((b) => api(`portal/requests/${r.id}/photo`, 'POST', b)).catch(() => { missed++; });
      setNote({ text: `${r.message}${missed ? ` ${missed} of ${photos.length} photos could not be sent. You can add them on the Requests page.` : ''} You get each update on WhatsApp.` });
      setDone(true); refresh();
    } catch (x) { setNote({ text: (x as Error).message, error: true }); }
    setBusy(false);
  }
  if (done) return <><h1>Request sent</h1><Notice>{note?.text}</Notice><Link className="btn primary" href="/portal/requests">See your requests</Link></>;
  return (
    <>
      <h1>Request maintenance</h1>
      <form method="post" className="form" onSubmit={send}>
        <fieldset><legend>What needs fixing?</legend><div className="pick">{home.categories.map((c) => <button key={c} type="button" className="btn" aria-pressed={category === c} onClick={() => setCategory(c)}>{c}</button>)}</div></fieldset>
        {home.leases.length > 1 && <div className="field"><label htmlFor="unit_id">Unit</label><select id="unit_id" name="unit_id">{home.leases.map((l) => <option key={l.unit_id} value={l.unit_id}>{l.unit}, {l.property}</option>)}</select></div>}
        <div className="field"><label htmlFor="title">The problem in a few words</label><input id="title" name="title" minLength={3} maxLength={120} placeholder="AC not cooling" required /></div>
        <div className="field"><label htmlFor="description">More details</label><textarea id="description" name="description" rows={4} maxLength={2000} /></div>
        <div className="field"><label htmlFor="photos">Photos, up to 5</label><input id="photos" name="photos" type="file" accept="image/*" multiple /></div>
        <div className="field"><label htmlFor="visit_time">Best time to visit</label><select id="visit_time" name="visit_time"><option value="">Any time</option><option>Morning</option><option>Afternoon</option><option>After 17:00</option></select></div>
        <label className="check"><input type="checkbox" name="urgent" />It is urgent, such as a water leak or no power</label>
        {note && <Notice error={note.error}>{note.text}</Notice>}
        <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
      </form>
    </>
  );
}
