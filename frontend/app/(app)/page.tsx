'use client';
import Link from '@/components/link';
import { useEffect, useState } from 'react';
import { useMe } from '@/components/shell';
import { Chip, Notice } from '@/components/ui';
import { api, date, money, type Row } from '@/lib/api';

const monthName = (m: string, style: 'short' | 'long' = 'short') => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: style, timeZone: 'UTC' });
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10);
/** The last 24 months, newest first. */
const lastMonths = (today: string, picked: string) => [...new Set([...Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - i, 1)).toISOString().slice(0, 7)), picked])];

function Chart({ months, currency }: { months: Row[]; currency: string }) {
  const [on, setOn] = useState(months.length - 1);
  useEffect(() => setOn(months.length - 1), [months]);
  const top = Math.max(1000, ...months.flatMap((m) => [m.income, m.expenses]));
  const unit = 10 ** Math.floor(Math.log10(top));
  const max = [1, 2, 3, 4, 5, 6, 8, 10].map((n) => n * unit).find((n) => n >= top)!;
  const m = months[on];
  return (
    <section className="box wide"><div className="head"><h2>Income and expenses ({currency})</h2><span className="legend"><i className="income" />Income<i className="expenses" />Expenses</span></div>
      <p aria-live="polite"><strong>{monthName(m.month, 'long')}</strong>: income {money(m.income)}, expenses {money(m.expenses)}, profit {money(m.income - m.expenses)}</p>
      <div className="chart"><div className="axis"><span>{money(max)}</span><span>{money(max / 2)}</span><span>0</span></div>
        {months.map((x, i) => <button key={x.month} aria-label={`${monthName(x.month, 'long')}: income ${money(x.income)}, expenses ${money(x.expenses)}`} aria-pressed={i === on} onMouseEnter={() => setOn(i)} onFocus={() => setOn(i)} onClick={() => setOn(i)}>
          <span className="bars"><i className="income" style={{ height: `${(Math.max(0, x.income) / max) * 100}%` }} /><i className="expenses" style={{ height: `${(Math.max(0, x.expenses) / max) * 100}%` }} /></span>{monthName(x.month)}</button>)}</div></section>
  );
}

export default function Dashboard() {
  const me = useMe();
  const [d, setD] = useState<Row | null>(null);
  const [problem, setProblem] = useState('');
  const [month, setMonth] = useState('');
  const mine = me.pages.includes('dashboard');
  useEffect(() => {
    if (!mine) return;
    let live = true;
    api(`dashboard${month && `?month=${month}`}`).then((r) => { if (live) setD(r); }).catch((e) => live && setProblem(e.message));
    return () => { live = false; };
  }, [mine, month]);
  if (problem) return <Notice error>{problem}</Notice>;
  if (!d) return <p className="loading">Loading…</p>;
  const k = d.kpis, m = (n: number) => `${me.currency} ${money(n)}`;
  const tiles: [string, string, string, string][] = [
    ...(d.months ? [['Rent to collect', m(k.to_collect), `${m(k.overdue)} overdue`, '/invoices?card=overdue'], [`Collected in ${monthName(d.month, 'long')}`, m(k.collected), 'Approved payments', `/payments?card=approved&from=${d.month}-01&to=${lastDay(d.month)}`],
      ['Waiting for approval', String(k.invoices_pending + k.payments_pending), `${k.invoices_pending} invoices, ${k.payments_pending} payments`, k.invoices_pending ? '/invoices?card=pending' : '/payments?card=pending']] as [string, string, string, string][] : []),
    ['Units occupied', `${k.occupied} of ${k.units}`, `${k.units - k.occupied} empty`, '/units'], ['Open maintenance', String(k.maintenance), `${k.maintenance_high} high priority`, '/maintenance'],
    ...(d.followUps ? [['Follow-ups to do', String(k.follow_ups), 'Today and overdue', '/follow-ups']] as [string, string, string, string][] : []),
  ];
  return (
    <>
      <div className="head"><h1>Dashboard</h1><div className="buttons"><span className="muted">{date(k.today)}</span>{d.months && <select className="month" aria-label="Month" value={d.month} onChange={(e) => setMonth(e.target.value)}>{lastMonths(k.today, d.month).map((x) => <option key={x} value={x}>{monthName(x, 'long')} {x.slice(0, 4)}</option>)}</select>}</div></div>
      {k.failed_messages > 0 && <Notice error>{k.failed_messages} WhatsApp {k.failed_messages === 1 ? 'message' : 'messages'} could not be sent. <Link href="/messages?card=failed">See them</Link></Notice>}
      <div className="cards">{tiles.map(([label, value, note, href]) => <Link key={label} href={href}><span>{label}</span><strong>{value}</strong><span className="sub">{note}</span></Link>)}</div>
      <div className="boxes">
        {d.months && <Chart months={d.months} currency={me.currency} />}
        {d.overdue && <section className="box"><div className="head"><h2>Overdue rent</h2><Link href="/invoices?card=overdue">All overdue</Link></div>{d.overdue.length ? <table><tbody>{d.overdue.map((r: Row) => <tr key={r.id}><td><Link href={`/invoices/${r.id}`}>{r.tenant}</Link><span className="sub">{r.unit}, due {date(r.due_date)}</span></td><td className="num">{money(r.balance)}</td></tr>)}</tbody></table> : <p className="muted">Nobody is late.</p>}</section>}
        {d.followUps && <section className="box"><div className="head"><h2>Follow-ups</h2><Link href="/follow-ups">All follow-ups</Link></div>{d.followUps.length ? <table><tbody>{d.followUps.map((r: Row) => <tr key={r.id}><td><Link href={`/enquiries/${r.enquiry_id}`}>{r.enquiry}</Link><span className="sub">{r.task}, {date(r.date)}{r.time ? ` ${r.time.slice(0, 5)}` : ''}</span></td><td className="num"><Chip value={r.status} /></td></tr>)}</tbody></table> : <p className="muted">Nothing planned.</p>}</section>}
        <section className="box"><div className="head"><h2>Leases ending soon</h2><Link href="/leases?card=expiring">All ending soon</Link></div>{d.leases.length ? <table><tbody>{d.leases.map((r: Row) => <tr key={r.id}><td><Link href={`/leases/${r.id}`}>{r.tenant}</Link><span className="sub">{r.unit}</span></td><td className="num">{date(r.end_date)}</td></tr>)}</tbody></table> : <p className="muted">No lease ends in the next 90 days.</p>}</section>
      </div>
    </>
  );
}
