'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, type Row } from '@/lib/api';
import { Icon } from './icon';
import { Notice } from './ui';

export interface Home {
  name: string; company: { name: string; currency: string; office_phone: string | null; bank_details: string | null; today: string }; balance: number; overdue: number; categories: string[]; openRequests: number;
  leases: Row[]; next: Row | null;
}
const HomeContext = createContext<{ home: Home; refresh: () => Promise<void> } | null>(null);
export const useHome = () => useContext(HomeContext)!;

const TABS = [['/portal', 'Home', 'home'], ['/portal/bills', 'Bills', 'invoices'], ['/portal/requests', 'Requests', 'maintenance']];

/** The frame of the tenant portal. It has nothing to do with the staff session. */
export function PortalShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [home, setHome] = useState<Home | null>(null);
  const [problem, setProblem] = useState('');
  const refresh = useCallback(() => api<Home>('portal/home').then((h) => { setHome(h); setProblem(''); }).catch((e) => setProblem(e.message)), []);
  useEffect(() => {
    const out = () => router.replace('/portal/login');
    window.addEventListener('portal-signed-out', out);
    refresh();
    return () => window.removeEventListener('portal-signed-out', out);
  }, [refresh, router]);
  const leave = async () => { await api('portal/logout', 'POST').catch(() => {}); router.replace('/portal/login'); };
  const on = path.startsWith('/portal/new') ? '/portal/requests' : path;
  if (!home) return <div className="portal"><main>{problem ? <><Notice error>{problem}</Notice><button className="btn" onClick={refresh}>Try again</button></> : <p className="loading">Loading…</p>}</main></div>;
  return (
    <HomeContext.Provider value={{ home, refresh }}>
      <div className="portal">
        <header><strong>{home.company.name}</strong><button className="btn" onClick={leave}>Sign out</button></header>
        <main>{children}</main>
        <nav aria-label="Main menu">{TABS.map(([href, label, icon]) => <Link key={href} href={href} aria-current={on === href ? 'page' : undefined}><Icon name={icon} size={20} />{label}</Link>)}</nav>
      </div>
    </HomeContext.Provider>
  );
}
