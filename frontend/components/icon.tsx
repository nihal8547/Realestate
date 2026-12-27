const PATHS: Record<string, string> = {
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4', dashboard: 'M3 11l9-7 9 7v9H3z', properties: 'M5 21V4h14v17M9 8h2M13 8h2M9 12h2M13 12h2M10 21v-4h4v4',
  units: 'M6 21V3h12v18M3 21h18M14 12h1', owners: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-5 4-7 8-7s8 2 8 7', tenants: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2 20c0-4 3-6 7-6s7 2 7 6M16 4a3.5 3.5 0 010 7M18 14c3 1 4 3 4 6',
  leases: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7', installments: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4', enquiries: 'M4 5h16v12H9l-5 4z', 'follow-ups': 'M6 17V11a6 6 0 0112 0v6l2 2H4zM10 21h4',
  invoices: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6', payments: 'M3 6h18v12H3zM3 10h18', expenses: 'M5 7h14l-1 14H6zM9 7a3 3 0 016 0', accounts: 'M4 20h16M6 16v-5M11 16V6M16 16V9', reports: 'M4 4v16h16M8 15l4-5 3 3 5-7',
  maintenance: 'M14 6a4 4 0 005 5l-9 9-4-4 9-9zM5 19l1-1', messages: 'M4 12l16-8-6 16-3-7z', chats: 'M4 5h16v12H9l-5 4zM8 9h8M8 13h5', users: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z',
  payouts: 'M3 8h18v11H3zM7 8V5h10v3M12 11v5M9.5 13.5h5', alerts: 'M6 17V11a6 6 0 0112 0v6l2 2H4zM10 21h4', home: 'M3 11l9-7 9 7v9h-6v-6H9v6H3z',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4', plus: 'M12 5v14M5 12h14', edit: 'M4 20l1-5L16 4l4 4L9 19z', delete: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', close: 'M6 6l12 12M18 6L6 18', menu: 'M4 7h16M4 12h16M4 17h16', restore: 'M4 12a8 8 0 108-8H6M9 1L6 4l3 3',
};
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={PATHS[name] ?? PATHS.leases} /></svg>;
}
