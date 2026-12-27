'use client';
import Link from '@/components/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { type Task, useTasks } from '@/components/actions';
import { Files, type FileList_ } from '@/components/files';
import { Icon } from '@/components/icon';
import { Cell, Chip, isNumber, Notice } from '@/components/ui';
import { api, type Action, type Column, type Meta, type Row, show } from '@/lib/api';

interface Detail { record: Row; facts: { label: string; value: unknown; type?: string }[]; sections: { title: string; columns: Column[]; rows: Row[]; resource?: string }[]; document?: string; link?: string; files?: FileList_; activity: Row[] }

export default function DetailPage() {
  const { resource, id } = useParams<{ resource: string; id: string }>();
  const router = useRouter();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [data, setData] = useState<Detail | null>(null);
  const [version, setVersion] = useState(0);
  const [problem, setProblem] = useState('');
  const load = useCallback(() => api<Detail>(`r/${resource}/${id}`).then((d) => { setData(d); setVersion((v) => v + 1); }), [resource, id]);
  useEffect(() => { Promise.all([api<Meta>(`r/${resource}/meta`).then(setMeta), load()]).catch((e) => setProblem(e.message)); }, [resource, load]);
  const { start, dialog, notice } = useTasks(meta, () => { load().catch(() => router.push(`/${resource}`)); }); // a deleted record goes back to the list
  if (problem) return <Notice error>{problem}</Notice>;
  if (!meta || !data) return <p className="loading">Loading…</p>;
  const { record } = data;
  const act = (t: Task) => () => start(t);
  return (
    <>
      <p className="crumb"><Link href={`/${resource}`}>{meta.title}</Link></p>
      <div className="head"><div className="name"><h1>{record[meta.name]}</h1>{meta.status && <Chip value={record[meta.status]} />}</div><div className="buttons">
        {record._actions.map((a: Action) => <button key={a.key} className={`btn ${a.primary ? 'primary' : ''}`} onClick={act({ kind: 'action', row: record, action: a })}>{a.label}</button>)}
        {meta.canEdit && <button className="btn" disabled={Boolean(record._locked)} title={record._locked ?? undefined} onClick={act({ kind: 'edit', row: record })}><Icon name="edit" />Edit</button>}
        {meta.canDelete && <button className="btn danger" onClick={act({ kind: 'delete', row: record })}><Icon name="delete" />{record._voids ? 'Void' : 'Delete'}</button>}
      </div></div>
      {notice}
      <dl className="facts">{data.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{show(f.value, f.type)}</dd></div>)}</dl>
      {data.link && <p><Link className="btn primary" href={data.link}>Open it</Link></p>}
      {data.files && <Files list={data.files} path={`r/${resource}/${id}`} onChange={load} />}
      {data.document && <section><h2>PDF</h2><iframe key={version} title={`${record[meta.name]} PDF`} src={data.document} /><p><a href={data.document} target="_blank">Open in a new tab</a></p></section>}
      {data.sections.map((s) => <section key={s.title}><h2>{s.title}</h2>{s.rows.length ? <div className="scroll"><table><thead><tr>{s.columns.map((c) => <th key={c.key} className={isNumber(c) ? 'num' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>{s.rows.map((r, i) => <tr key={i}>{s.columns.map((c, k) => <td key={c.key} className={isNumber(c) ? 'num' : c.key === 'body' ? 'long' : ''}>{k === 0 && s.resource ? <Link href={`/${s.resource}/${r.id}`}><Cell column={c} row={r} /></Link> : <Cell column={c} row={r} />}</td>)}</tr>)}</tbody></table></div> : <p className="muted">Nothing here yet.</p>}</section>)}
      {data.activity.length > 0 && <section><h2>Activity</h2><ul className="activity">{data.activity.map((a, i) => <li key={i}>{a.what}<span className="sub">{a.who ?? 'System'}, {show(a.created_at, 'datetime')}</span></li>)}</ul></section>}
      {dialog}
    </>
  );
}
