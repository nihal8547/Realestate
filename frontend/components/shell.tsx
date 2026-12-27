'use client';
import Link from '@/components/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { api, type Me, type Row } from '@/lib/api';
import { Icon } from './icon';

const Context = createContext<Me | null>(null);
export const useMe = () => useContext(Context)!;

const MENU: [string, [string, string][]][] = [
  ['', [['dashboard', 'Dashboard']]],
  ['Property', [['properties', 'Properties'], ['units', 'Units'], ['owners', 'Owners'], ['payouts', 'Owner payouts']]],
  ['Tenancy', [['tenants', 'Tenants'], ['leases', 'Leases'], ['installments', 'Rent schedule']]],
  ['CRM', [['enquiries', 'Enquiries'], ['follow-ups', 'Follow-ups']]],
  ['Billing', [['invoices', 'Invoices'], ['payments', 'Payments received']]],
  ['Accounts', [['expenses', 'Expenses'], ['accounts', 'Chart of accounts'], ['reports', 'Reports']]],
  ['Operations', [['maintenance', 'Maintenance'], ['messages', 'WhatsApp sent'], ['chats', 'WhatsApp received'], ['users', 'Users and roles'], ['settings', 'Settings']]],
];

function Search() {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Row[] | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setFound(null);
    let live = true; // an answer to older text must not replace a newer one
    const t = setTimeout(() => api<Row[]>(`search?q=${encodeURIComponent(q)}`).then((r) => live && setFound(r)).catch(() => live && setFound([])), 220);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  return (
    <div className="search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFound(null); }}>
      <Icon name="search" /><input type="search" aria-label="Search everything" placeholder="Search tenants, units, invoices" value={q} onChange={(e) => setQ(e.target.value)} />
      {found && <ul>{found.length ? found.map((r) => <li key={r.resource + r.id}><Link href={`/${r.resource}/${r.id}`} onClick={() => { setQ(''); setFound(null); }}>{r.label}<span className="sub">{r.page}, {r.sub}</span></Link></li>) : <li className="muted">Nothing found</li>}</ul>}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState('');
  const [menu, setMenu] = useState(false);
  const path = usePathname();
  const router = useRouter();
  useEffect(() => { api<Me>('auth/me').then(setMe).catch((e) => setProblem(e.message)); }, []);
  // The bell is brought up to date when a page opens, at most once a minute.
  const checked = useRef(0);
  useEffect(() => {
    setMenu(false);
    if (!checked.current) { checked.current = Date.now(); return; }
    if (Date.now() - checked.current < 60_000 && !path.startsWith('/alerts')) return;
    checked.current = Date.now();
    api<Me>('auth/me').then(setMe).catch(() => {});
  }, [path]);
  useEffect(() => { if (me && path === '/' && !me.pages.includes('dashboard')) router.replace(`/${me.pages[0]}`); }, [me, path, router]);
  if (!me) return <p className="loading">{problem || 'Loading…'}</p>;
  const current = path === '/' ? 'dashboard' : path.split('/')[1];
  return (
    <Context.Provider value={me}>
      <div className="shell">
        <nav aria-label="Main menu" className={menu ? 'open' : ''}>
          <div className="brand"><Icon name="properties" size={20} />Realestate ERP</div>
          {MENU.map(([group, items]) => {
            const mine = items.filter(([k]) => me.pages.includes(k));
            return mine.length > 0 && <div key={group}>{group && <h2>{group}</h2>}{mine.map(([k, label]) => <Link key={k} href={k === 'dashboard' ? '/' : `/${k}`} aria-current={k === current ? 'page' : undefined}><Icon name={k} />{label}</Link>)}</div>;
          })}
        </nav>
        <div className="page">
          <header className="top">
            <button className="btn icon menu" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="menu" size={18} /></button>
            <Search />
            {me.alerts !== null && <Link className="bell" href="/alerts?card=open" aria-label={`Alerts, ${me.alerts} open`}><Icon name="follow-ups" size={20} />{me.alerts > 0 && <b>{me.alerts > 99 ? '99+' : me.alerts}</b>}</Link>}
            <Link className="who" href="/account" title="Your account"><strong>{me.company}</strong><span className="sub">{me.name}, {me.role}</span></Link>
            <button className="btn" onClick={async () => { await api('auth/logout', 'POST'); window.location.href = '/login'; }}>Sign out</button>
          </header>
          <main>{children}</main>
        </div>
      </div>
    </Context.Provider>
  );
}
