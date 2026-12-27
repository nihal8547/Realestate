'use client';
import Link from 'next/link';
import { Icon } from '@/components/icon';
import { useHome } from '@/components/portal';
import { Chip } from '@/components/ui';
import { date, money } from '@/lib/api';

export default function PortalHome() {
  const { home: h } = useHome();
  const cur = h.company.currency;
  return (
    <>
      <h1>Hello, {h.name.split(' ')[0]}</h1>
      {h.next ? <section className="card due"><span className="muted">{h.next.status === 'Overdue' ? 'Overdue since' : 'Next payment, due'} {date(h.next.due_date)}</span><span className="big">{cur} {money(h.next.balance)}</span>
        {Number(h.balance) > Number(h.next.balance) && <span className="muted">{cur} {money(h.balance)} to pay in all{Number(h.overdue) > 0 && `, ${cur} ${money(h.overdue)} of it overdue`}</span>}
        <Link className="btn primary" href={`/portal/bills?pay=${h.next.id}`}>Send payment slip</Link></section>
        : <section className="card due"><span className="big">All paid</span><span className="muted">There is nothing to pay now.</span></section>}
      {h.leases.map((l) => <section key={l.unit_id} className="card"><div className="head"><h2>Your home</h2><Chip value={l.status} /></div><span>{l.unit}, {l.property}</span><span className="muted">{cur} {money(l.rent)}, {String(l.frequency).toLowerCase()}. Lease ends {date(l.end_date)}.</span></section>)}
      <section className="card"><div className="head"><h2>Maintenance</h2><span className="muted">{h.openRequests} open</span></div>
        <Link className="btn" href="/portal/new"><Icon name="maintenance" />Request maintenance</Link></section>
      {h.company.office_phone && <a className="btn" href={`tel:+${h.company.office_phone}`}>Call the office, +{h.company.office_phone}</a>}
    </>
  );
}
