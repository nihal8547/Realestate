'use client';
import { useEffect, useState } from 'react';
import { Cell, isNumber, Notice } from '@/components/ui';
import { api, type Column, type Row } from '@/lib/api';

const REPORTS = [['profit-and-loss', 'Profit and loss'], ['owner-statement', 'Owner statement'], ['unpaid-rent', 'Unpaid rent by age'], ['trial-balance', 'Trial balance']];
type Report = { title: string; note?: string; from: string; to: string; columns: Column[]; rows: Row[]; totals?: Row; choices: Record<string, { id: number; name: string }[]> };

/** A leading = + - @ would run as a formula in Excel, so such text gets a quote mark in front. */
const csv = (v: unknown) => { const s = typeof v === 'number' ? String(v) : String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&"); return `"${s.replaceAll('"', '""')}"`; };
function download(r: Report) {
  const lines = [r.columns.map((c) => csv(c.label)), ...[...r.rows, ...(r.totals ? [r.totals] : [])].map((x) => r.columns.map((c) => csv(x[c.key])))].map((l) => l.join(','));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv' }));
  a.download = `${r.title} ${r.from} to ${r.to}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function Reports() {
  const [name, setName] = useState(REPORTS[0][0]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [r, setR] = useState<Report | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    api<Report>(`reports/${name}?${new URLSearchParams({ ...(from && { from }), ...(to && { to }), ...Object.fromEntries(Object.entries(picked).filter(([, v]) => v)) })}`).then((x) => { if (live) { setR(x); setProblem(''); } }).catch((e) => live && setProblem(e.message));
    return () => { live = false; };
  }, [name, from, to, picked]);
  return (
    <>
      <div className="head"><h1>Reports</h1><div className="buttons"><button className="btn" onClick={() => window.print()}>Print</button><button className="btn primary" disabled={!r} onClick={() => r && download(r)}>Download for Excel</button></div></div>
      <div className="tabs">{REPORTS.map(([k, label]) => <button key={k} aria-pressed={k === name} onClick={() => { setName(k); setPicked({}); }}>{label}</button>)}</div>
      <div className="filters"><label className="range">From<input type="date" value={from || r?.from || ''} onChange={(e) => setFrom(e.target.value)} /></label><label className="range">To<input type="date" value={to || r?.to || ''} onChange={(e) => setTo(e.target.value)} /></label>
        {r && Object.entries(r.choices).map(([k, list]) => <select key={k} aria-label={k} value={picked[k] ?? ''} onChange={(e) => setPicked({ ...picked, [k]: e.target.value })}><option value="">{k === 'owner' ? 'All owners' : 'All properties'}</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>)}</div>
      {problem && <Notice error>{problem}</Notice>}
      {r && <section><h2>{r.title}</h2>{r.note && <p className="muted">{r.note}</p>}<div className="scroll"><table><thead><tr>{r.columns.map((c) => <th key={c.key} className={isNumber(c) ? 'num' : ''}>{c.label}</th>)}</tr></thead>
        <tbody>{r.rows.map((x, i) => <tr key={i}>{r.columns.map((c) => <td key={c.key} className={isNumber(c) ? 'num' : ''}><Cell column={c} row={x} /></td>)}</tr>)}</tbody>
        {r.totals && <tfoot><tr>{r.columns.map((c) => <td key={c.key} className={isNumber(c) ? 'num' : ''}>{c.key in r.totals! ? <Cell column={c} row={r.totals!} /> : null}</td>)}</tr></tfoot>}</table>{r.rows.length === 0 && <p className="empty">No entries in this period.</p>}</div></section>}
    </>
  );
}
