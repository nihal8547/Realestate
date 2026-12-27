import type { Row } from '../db/db.js';

/**
 * Every fixed message to a tenant. The office can change `text` in Settings.
 * `cloud` is the wording to register with Meta when the official Cloud API is used. It cannot be changed in the ERP,
 * because WhatsApp sends it only exactly as Meta approved it.
 */
export const TEXTS = {
  invoice: { label: 'Invoice', text: 'Dear {tenant}, here is invoice {number} for {amount}, {unit}. Due date: {due_date}.\n{company}', keys: ['tenant', 'number', 'amount', 'unit', 'due_date', 'company', 'portal'],
    cloud: 'Dear {tenant}, here is invoice {number} for {amount} from {company}. The due date is {due_date}.' },
  receipt: { label: 'Payment receipt', text: 'Dear {tenant}, we received {amount} for invoice {invoice}. Thank you. Receipt {number} is attached. {balance}\n{company}', keys: ['tenant', 'amount', 'invoice', 'number', 'balance', 'company', 'portal'],
    cloud: 'Dear {tenant}, {company} received {amount} for invoice {invoice}. Thank you. Receipt {number} is attached.' },
  paid_invoice: { label: 'Invoice after a payment', text: 'Invoice {number} is updated with your payment. {balance}\n{company}', keys: ['tenant', 'number', 'balance', 'company', 'portal'],
    cloud: 'Dear {tenant}, invoice {number} from {company} is updated with your payment. It is attached.' },
  payment_rejected: { label: 'Payment slip not accepted', text: 'Dear {tenant}, we could not accept your payment of {amount} for invoice {invoice}. Reason: {reason}\n{company}', keys: ['tenant', 'amount', 'invoice', 'reason', 'company', 'portal'],
    cloud: 'Dear {tenant}, {company} could not accept your payment of {amount} for invoice {invoice}. Reason: {reason}. Please contact the office.' },
  rent_before: { label: 'Reminder before the due date', text: 'Dear {tenant}, {amount} for invoice {number}, {unit} is due on {due_date}.\n{company}', keys: ['tenant', 'amount', 'number', 'unit', 'due_date', 'company', 'portal'],
    cloud: 'Dear {tenant}, {amount} for invoice {number} from {company} is due on {due_date}. Please pay on time.' },
  rent_due: { label: 'Reminder on the due date', text: 'Dear {tenant}, {amount} for invoice {number}, {unit} is due today.\n{company}', keys: ['tenant', 'amount', 'number', 'unit', 'due_date', 'company', 'portal'],
    cloud: 'Dear {tenant}, {amount} for invoice {number} from {company} is due today. Please pay today.' },
  rent_overdue: { label: 'Overdue reminder', text: 'Dear {tenant}, {amount} for invoice {number}, {unit} was due on {due_date} and is still open. If you have already paid, please send us the slip.\n{company}', keys: ['tenant', 'amount', 'number', 'unit', 'due_date', 'company', 'portal'],
    cloud: 'Dear {tenant}, {amount} for invoice {number} from {company} was due on {due_date} and is still open. If you have already paid, please send us the slip.' },
  maintenance_new: { label: 'Maintenance request received', text: 'Dear {tenant}, we have received your maintenance request {number}: {problem}. We will keep you updated here.\n{company}', keys: ['tenant', 'number', 'problem', 'company', 'portal'],
    cloud: 'Dear {tenant}, {company} has received your maintenance request {number}: {problem}. We will keep you updated here.' },
  maintenance: { label: 'Maintenance update', text: 'Dear {tenant}, your maintenance request {number} ({problem}) is now: {status}.\n{company}', keys: ['tenant', 'number', 'problem', 'status', 'company', 'portal'],
    cloud: 'Dear {tenant}, your maintenance request {number} with {company} is now: {status}. Reply here if you have a question.' },
  lease_expiry: { label: 'Lease expiry notice', text: 'Dear {tenant}, your lease for {unit}, {property} ends on {end_date}. Please tell us if you would like to renew.\n{company}', keys: ['tenant', 'unit', 'property', 'end_date', 'company', 'portal'],
    cloud: 'Dear {tenant}, your lease for {unit} with {company} ends on {end_date}. Please tell us if you would like to renew.' },
  portal_link: { label: 'Portal link', text: 'Dear {tenant}, you can see your invoices, send payment slips and report problems here: {portal}\nSign in with this WhatsApp number.\n{company}', keys: ['tenant', 'portal', 'company'],
    cloud: 'Dear {tenant}, you can see your invoices from {company} and report problems at {portal} with this WhatsApp number.' },
} as const satisfies Record<string, { label: string; text: string; keys: string[]; cloud: string }>;
export type TextKey = keyof typeof TEXTS;

const OFFICE = 'New from the ERP: {text} Open the ERP to see more.';
const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
/** An empty value also takes away the comma or space in front of it. */
const fill = (text: string, values: Record<string, string>) => text.replace(/(,? ?)\{(\w+)\}/g, (_, gap, key) => (values[key] ? gap + values[key] : ''));

export const unknownPlaceholders = (key: TextKey, text: string) => names(text).filter((n) => !(TEXTS[key].keys as readonly string[]).includes(n));

export interface Written { body: string; template: string; params: string[] }
/** Meta refuses empty values, line breaks and long gaps inside a template. */
const clean = (v: string | undefined) => v?.replace(/\s+/g, ' ').trim().slice(0, 900) || '-';

/** Writes a message in the company's own words, and keeps the values for a Cloud API template. */
export function write(c: Row, key: TextKey, values: Record<string, string>): Written {
  const all = { ...values, company: c.name, portal: portalUrl() };
  return { body: fill(c.message_templates?.[key] || TEXTS[key].text, all), template: `erp_${key}`, params: names(TEXTS[key].cloud).map((n) => clean((all as Record<string, string>)[n])) };
}
export const writeOffice = (text: string): Written => ({ body: text, template: 'erp_office', params: [clean(text)] });

/** Where people outside the office reach this site, without a slash at the end. Empty when it is not set. */
export const appUrl = () => (process.env.APP_URL ?? '').replace(/\/+$/, '');
export const portalUrl = () => (appUrl() ? `${appUrl()}/portal` : '');

const numbered = (text: string) => { let n = 0; return text.replace(/\{\w+\}/g, () => `{{${++n}}}`); };
/** What has to be made in WhatsApp Manager before the Cloud API can write first. */
export const CLOUD_TEMPLATES = [
  ...Object.entries(TEXTS).map(([key, t]) => ({ name: `erp_${key}`, category: 'Utility', header: ['invoice', 'receipt', 'paid_invoice'].includes(key) ? 'Document' : 'None', body: numbered(t.cloud) })),
  { name: 'erp_office', category: 'Utility', header: 'None', body: numbered(OFFICE) },
  { name: 'erp_code', category: 'Authentication', header: 'None', body: 'Made by Meta. Choose the "Copy code" button.' },
];
