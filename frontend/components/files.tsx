'use client';
import { useState } from 'react';
import { api, type FileItem, show } from '@/lib/api';
import { prepareFile } from '@/lib/upload';
import { Icon } from './icon';
import { Dialog, Notice } from './ui';

export interface FileList_ { kinds: string[]; canDelete: boolean; items: FileItem[] }
const size = (n: number) => (n < 1_000_000 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`);

/** The files kept with one record. The server decides who sees, adds and deletes them. */
export function Files({ list, path, onChange }: { list: FileList_; path: string; onChange: () => Promise<unknown> }) {
  const [kind, setKind] = useState(list.kinds[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [gone, setGone] = useState<FileItem | null>(null);
  const run = async (work: () => Promise<{ message?: string }>) => {
    setBusy(true); setNote(null);
    try { setNote({ text: (await work()).message ?? '' }); await onChange(); } catch (e) { setNote({ text: (e as Error).message, error: true }); }
    setBusy(false);
  };
  return (
    <section><div className="head"><h2>Files</h2>
      {list.kinds.length > 0 && <div className="buttons">
        <select className="kind" aria-label="Kind of file" value={kind} onChange={(e) => setKind(e.target.value)}>{list.kinds.map((k) => <option key={k}>{k}</option>)}</select>
        <label className={`btn ${busy ? 'busy' : ''}`}><Icon name="plus" />{busy ? 'Sending…' : 'Add file'}<input type="file" className="hidden" accept="application/pdf,image/*" disabled={busy}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(async () => api(`${path}/files?${new URLSearchParams({ kind, name: f.name })}`, 'POST', await prepareFile(f))); }} /></label></div>}</div>
      {note && <Notice error={note.error}>{note.text}</Notice>}
      {list.items.length ? <ul className="files">{list.items.map((f) => (
        <li key={f.id}><a href={`/api/files/${f.id}`} target="_blank">{f.mime_type.startsWith('image/') ? <img src={`/api/files/${f.id}`} alt={f.name} loading="lazy" /> : <span className="paper"><Icon name="leases" size={30} />PDF</span>}</a>
          <span><strong>{f.kind}</strong><span className="sub">{f.name}, {size(f.size)}</span><span className="sub">{f.uploaded_by ?? 'System'}, {show(f.created_at, 'datetime')}</span></span>
          {list.canDelete && <button className="btn icon danger" aria-label={`Delete ${f.name}`} disabled={busy} onClick={() => setGone(f)}><Icon name="delete" /></button>}</li>))}</ul>
        : <p className="muted">No files yet. PDF and photos up to 8 MB.</p>}
      {gone && <Dialog title={`Delete ${gone.name}?`} onClose={() => setGone(null)}><p className="fields">The file is removed from this record. This cannot be undone here.</p>
        <footer><button className="btn primary" onClick={() => { const f = gone; setGone(null); run(() => api(`files/${f.id}`, 'DELETE')); }}>Delete</button><button className="btn" onClick={() => setGone(null)}>Cancel</button></footer></Dialog>}
    </section>
  );
}
