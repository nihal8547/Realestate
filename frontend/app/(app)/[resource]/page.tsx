'use client';
import Link from '@/components/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTasks } from '@/components/actions';
import { Icon } from '@/components/icon';
import { useMe } from '@/components/shell';
import { Cell, isNumber, Notice } from '@/components/ui';
import { api, type List, type Meta, money } from '@/lib/api';

/** One page for every list. Search, filters, cards, sorting and paging are all done by the server; the address bar holds the choices. */
function ListPage() {
  const { resource } = useParams<{ resource: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const me = useMe();
  const query = params.toString();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [list, setList] = useState<List | null>(null);
  const [problem, setProblem] = useState('');
  const [text, setText] = useState(params.get('q') ?? '');
  const [picked, setPicked] = useState<number[]>([]);
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    try { const l = await api<List>(`r/${resource}?${query}`); if (mine === request.current) { setList(l); setProblem(''); } } catch (e) { if (mine === request.current) setProblem((e as Error).message); }
  }, [resource, query]);
  const loadMeta = useCallback(() => api<Meta>(`r/${resource}/meta`).then(setMeta).catch((e) => setProblem(e.message)), [resource]);
  useEffect(() => { loadMeta(); }, [loadMeta]);
  useEffect(() => { setPicked([]); load(); }, [load]);

  const go = useCallback((change: Record<string, string>) => {
    const p = new URLSearchParams(query);
    if (!('page' in change)) p.delete('page');
    for (const [k, v] of Object.entries(change)) if (v) p.set(k, v); else p.delete(k);
    router.replace(`/${resource}?${p}`, { scroll: false });
  }, [query, resource, router]);
  // The address bar can change by itself, such as from the menu. The box then follows it, not the other way round.
  const q = params.get('q') ?? '';
  const sent = useRef(q);
  useEffect(() => { if (q !== sent.current) { sent.current = q; setText(q); } }, [q]);
  useEffect(() => {
    if (text === sent.current) return;
    const t = setTimeout(() => { sent.current = text; go({ q: text }); }, 250);
    return () => clearTimeout(t);
  }, [text, go]);

  const { start, dialog, note } = useTasks(meta, () => { setPicked([]); load(); loadMeta(); });
  if (problem && !list) return <Notice error>{problem}</Notice>;
  if (!meta || !list) return <p className="loading">Loading…</p>;

  const trash = params.get('trash') === '1';
  const sort = params.get('sort') ?? meta.sort;
  const pages = Math.max(1, Math.ceil(list.total / list.size));
  const bulk = trash ? [] : meta.bulkActions;
  const filtered = [...params.keys()].some((k) => !['page', 'sort', 'trash'].includes(k));
  const restore = async (id: number) => { try { await api(`r/${resource}/${id}/restore`, 'POST'); load(); } catch (e) { setProblem((e as Error).message); } };

  return (
    <>
      <div className="head"><h1>{trash ? `Trash: ${meta.title}` : meta.title}</h1><div className="buttons">
        {meta.canDelete && <button className="btn" onClick={() => router.push(trash ? `/${resource}` : `/${resource}?trash=1`)}>{trash ? 'Back to list' : 'Trash'}</button>}
        {meta.canCreate && !trash && <button className="btn primary" onClick={() => start({ kind: 'new' })}><Icon name="plus" />New {meta.one}</button>}
      </div></div>
      {note && <Notice error={note.error}>{note.text}</Notice>}{problem && <Notice error>{problem}</Notice>}
      {!trash && <div className="cards">{list.cards.map((c) => {
        const on = (params.get('card') ?? 'all') === c.key;
        return <button key={c.key} aria-pressed={on} onClick={() => go({ card: c.key === 'all' ? '' : c.key })}><span>{c.label}</span><strong>{c.sum === null ? c.count : `${me.currency} ${money(c.sum)}`}</strong><span className="sub">{c.sum === null ? c.note ?? '' : `${c.count} ${c.count === 1 ? 'record' : 'records'}`}</span></button>;
      })}</div>}
      <div className="filters">
        <label className="search"><Icon name="search" /><input type="search" aria-label={`Search ${meta.title.toLowerCase()}`} placeholder={`Search ${meta.title.toLowerCase()}`} value={text} onChange={(e) => setText(e.target.value)} /></label>
        {meta.filters.map((f) => <select key={f.key} aria-label={f.label} value={params.get(f.key) ?? ''} onChange={(e) => go({ [f.key]: e.target.value })}><option value="">{f.label}: all</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select>)}
        {meta.dateFilter && ['from', 'to'].map((k) => <label key={k} className="range">{meta.dateFilter!.label} {k}<input type="date" value={params.get(k) ?? ''} onChange={(e) => go({ [k]: e.target.value })} /></label>)}
        {filtered && <button className="btn" onClick={() => { setText(''); router.replace(`/${resource}${trash ? '?trash=1' : ''}`); }}>Clear</button>}
      </div>
      {picked.length > 0 && <div className="bulk"><span>{picked.length} selected</span>{bulk.map((a) => <button key={a.key} className="btn primary" onClick={() => start({ kind: 'bulk', action: a, ids: picked })}>{a.label}</button>)}<button className="btn" onClick={() => setPicked([])}>Clear selection</button></div>}
      <div className="scroll"><table>
        <thead><tr>
          {bulk.length > 0 && <th className="tick"><input type="checkbox" aria-label="Select all on this page" checked={list.rows.length > 0 && picked.length === list.rows.length} onChange={(e) => setPicked(e.target.checked ? list.rows.map((r) => r.id) : [])} /></th>}
          {meta.columns.map((c) => { const key = sort.replace(/^-/, ''); return <th key={c.key} className={isNumber(c) ? 'num' : ''} aria-sort={key === c.key ? (sort.startsWith('-') ? 'descending' : 'ascending') : undefined}><button onClick={() => go({ sort: sort === c.key ? `-${c.key}` : c.key })}>{c.label}{key === c.key ? (sort.startsWith('-') ? ' ↓' : ' ↑') : ''}</button></th>; })}
          <th className="do"><span className="hidden">Actions</span></th>
        </tr></thead>
        <tbody>{list.rows.map((r) => (
          <tr key={r.id}>
            {bulk.length > 0 && <td className="tick"><input type="checkbox" aria-label={`Select ${r[meta.name]}`} checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((i) => i !== r.id))} /></td>}
            {meta.columns.map((c, i) => <td key={c.key} className={isNumber(c) ? 'num' : ''}>{i === 0 && !trash ? <Link href={`/${resource}/${r.id}`}><Cell column={c} row={r} /></Link> : <Cell column={c} row={r} />}</td>)}
            <td className="do"><div>
              {trash ? <button className="btn" onClick={() => restore(r.id)}><Icon name="restore" />Restore</button> : <>
                {r._actions.filter((a: any) => a.primary).slice(0, 1).map((a: any) => <button key={a.key} className="btn small" onClick={() => start({ kind: 'action', row: r, action: a })}>{a.label}</button>)}
                {meta.canEdit && <button className="btn icon" aria-label={`Edit ${r[meta.name]}`} title={r._locked ?? 'Edit'} disabled={Boolean(r._locked)} onClick={() => start({ kind: 'edit', row: r })}><Icon name="edit" /></button>}
                {meta.canDelete && <button className="btn icon danger" aria-label={`${r._voids ? 'Void' : 'Delete'} ${r[meta.name]}`} title={r._voids ? 'Void' : 'Delete'} onClick={() => start({ kind: 'delete', row: r })}><Icon name="delete" /></button>}
              </>}
            </div></td>
          </tr>
        ))}</tbody>
      </table>{list.rows.length === 0 && <p className="empty">{trash ? 'Trash is empty.' : filtered ? 'Nothing matches. Clear the filters to see everything.' : `No records yet.`}</p>}</div>
      <div className="pager"><span>{list.total ? `${(list.page - 1) * list.size + 1} to ${Math.min(list.total, list.page * list.size)} of ${list.total}` : '0 records'}</span>
        <button className="btn" disabled={list.page <= 1} onClick={() => go({ page: String(list.page - 1) })}>Previous</button><button className="btn" disabled={list.page >= pages} onClick={() => go({ page: String(list.page + 1) })}>Next</button></div>
      {dialog}
    </>
  );
}
export default function Page() {
  const { resource } = useParams<{ resource: string }>();
  return <Suspense><ListPage key={resource} /></Suspense>;
}
