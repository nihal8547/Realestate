import { one, type Queryable } from '../db/db.js';
import type { Written } from './templates.js';

/** Messages the office can switch on and off in Settings. */
export const AUTOMATIONS = [
  { key: 'invoice', label: 'Approved invoice', when: 'As soon as an invoice is approved, with the PDF' },
  { key: 'receipt', label: 'Receipt and updated invoice', when: 'As soon as a payment is approved, with both PDFs' },
  { key: 'rent_before', label: 'Rent reminder', when: 'Before the due date' },
  { key: 'rent_due', label: 'Rent due today', when: 'On the due date' },
  { key: 'rent_overdue', label: 'Overdue reminder', when: 'Again and again until paid' },
  { key: 'maintenance', label: 'Maintenance update', when: 'When a request is received or its status changes' },
  { key: 'lease_expiry', label: 'Lease expiry notice', when: '60 and 30 days before the lease ends' },
  { key: 'registration', label: 'Lease registration alert', when: 'To the office, 30 and 7 days before the limit' },
  { key: 'assistant', label: 'WhatsApp assistant', when: 'Answers tenants and new contacts, adds maintenance requests' },
] as const;
export type AutomationKey = (typeof AUTOMATIONS)[number]['key'];

export interface NewMessage extends Partial<Omit<Written, 'body'>> {
  companyId: number;
  automation?: AutomationKey;
  tenantId?: number | null;
  name?: string | null;
  phone: string | null | undefined;
  type: string;
  ref?: string;
  body: string;
  /** The real text when it must not be read in the ERP, such as a sign-in code. It is wiped once sent. */
  secret?: string;
  /** Not sent any more after this many minutes. */
  expires?: number;
  document?: 'invoice' | 'receipt';
  documentId?: number;
  /** The same key is never queued twice. */
  dedupe?: string;
}

/** Puts a message in the queue. Returns its id, or null when it was switched off or already queued. */
export async function queueMessage(db: Queryable, m: NewMessage): Promise<number | null> {
  if (!m.phone) return null;
  const row = await one(db, `INSERT INTO outbox (company_id, tenant_id, to_name, phone, type, ref, body, document, document_id, dedupe_key, template, params, secret_body, expires_at)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$12,$13,$14, now() + make_interval(mins => $15::int) FROM companies
    WHERE id = $1 AND ($11::text IS NULL OR coalesce((automations ->> $11)::boolean, true))
    ON CONFLICT (company_id, dedupe_key) DO NOTHING RETURNING id`,
    [m.companyId, m.tenantId ?? null, m.name ?? null, m.phone, m.type, m.ref ?? null, m.body, m.document ?? null, m.documentId ?? null, m.dedupe ?? null, m.automation ?? null,
      m.template ?? null, m.params ? JSON.stringify(m.params) : null, m.secret ?? null, m.expires ?? null]);
  return row?.id ?? null;
}

export async function cancelReminders(db: Queryable, invoiceId: number) {
  await db.query(`UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued' AND dedupe_key LIKE $1`, [`rent:${invoiceId}:%`]);
}
