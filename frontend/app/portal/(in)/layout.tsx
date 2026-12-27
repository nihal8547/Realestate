import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PortalShell } from '@/components/portal';

export const metadata: Metadata = { title: 'Tenant portal' };
export default function Layout({ children }: { children: ReactNode }) { return <PortalShell>{children}</PortalShell>; }
