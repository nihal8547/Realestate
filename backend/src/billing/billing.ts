import { BadRequestException } from '@nestjs/common';
import { nextNo, one, type Queryable, type Row } from '../db/db.js';
import type { Ctx } from '../resources/types.js';
import { cancelReminders, queueMessage } from '../whatsapp/outbox.js';
import { post, reverse } from './ledger.js';

export const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const company = async (db: Queryable, id: number) => (await one(db, 'SELECT *, company_today(id) AS today FROM companies WHERE id = $1', [id]))!;

/** VAT applies only when it is switched on in Settings, and only to commercial units. */
export async function totals(db: Queryable, companyId: number, kind: string, unitId: number | null, lines: { amount: number }[]) {
  const c = await company(db, companyId);
  const unit = unitId ? await one(db, 'SELECT p.type FROM units u JOIN properties p ON p.id = u.property_id WHERE u.id = $1', [unitId]) : undefined;
  const subtotal = round2(lines.reduce((s, l) => s + l.amount, 0));
  const vat = c.vat_enabled && kind !== 'Deposit' && unit?.type === 'Commercial' ? round2((subtotal * c.vat_rate) / 100) : 0;
  return { subtotal, vat, total: round2(subtotal + vat) };
}

export interface NewInvoice { kind: string; tenantId: number; leaseId: number | null; unitId: number | null; invoiceDate: string; dueDate: string; lines: { description: string; amount: number }[]; notes?: string | null; state: 'Draft' | 'Pending approval' }

export async function createInvoice(db: Queryable, companyId: number, i: NewInvoice): Promise<number> {
  const t = await totals(db, companyId, i.kind, i.unitId, i.lines);
  const no = await nextNo(db, companyId, 'INV');
  const r = await one(db, `INSERT INTO invoices (company_id, no, kind, tenant_id, lease_id, unit_id, invoice_date, due_date, lines, subtotal, vat, total, notes, state)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [companyId, no, i.kind, i.tenantId, i.leaseId, i.unitId, i.invoiceDate, i.dueDate, JSON.stringify(i.lines), t.subtotal, t.vat, t.total, i.notes ?? null, i.state]);
  return r!.id;
}

const lock = (db: Queryable, table: 'invoices' | 'payments' | 'expenses', id: number, companyId: number) =>
  one(db, `SELECT * FROM ${table} WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE`, [id, companyId]);

/** Approves an invoice, posts it to the accounts and queues it for WhatsApp, all or nothing. */
export async function approveInvoice(db: Queryable, ctx: Ctx, id: number): Promise<string> {
  const i = await lock(db, 'invoices', id, ctx.companyId);
  if (!i || !['Draft', 'Pending approval'].includes(i.state)) throw new BadRequestException('This invoice is no longer waiting for approval.');
  await db.query("UPDATE invoices SET state = 'Approved', approved_by = $2, approved_at = now() WHERE id = $1", [id, ctx.userId]);
  const unit = i.unit_id ? await one(db, 'SELECT p.type FROM units u JOIN properties p ON p.id = u.property_id WHERE u.id = $1', [i.unit_id]) : undefined;
  const income = i.kind === 'Deposit' ? 'deposits' : i.kind === 'Other' ? 'other_income' : unit?.type === 'Commercial' ? 'rent_commercial' : 'rent_residential';
  await post(db, ctx.companyId, i.invoice_date, `Invoice ${i.no}`, 'invoice', id, [
    { account: 'receivable', debit: i.total }, { account: income, credit: i.subtotal }, { account: 'vat', credit: i.vat }]);
  return (await sendInvoice(db, ctx.companyId, id, true)) ? `${i.no} approved. It will go to the tenant on WhatsApp within a minute.` : `${i.no} approved. Automatic WhatsApp sending is off.`;
}

export async function sendInvoice(db: Queryable, companyId: number, id: number, automatic: boolean) {
  const i = (await one(db, 'SELECT * FROM v_invoices WHERE id = $1 AND company_id = $2', [id, companyId]))!;
  const t = (await one(db, 'SELECT * FROM tenants WHERE id = $1', [i.tenant_id]))!;
  const c = await company(db, companyId);
  return queueMessage(db, {
    companyId, automation: automatic ? 'invoice' : undefined, tenantId: t.id, name: t.name, phone: t.phone, type: 'Invoice', ref: i.no,
    body: `Dear ${t.name}, here is invoice ${i.no} for ${c.currency} ${money(i.total)}${i.unit ? `, unit ${i.unit}` : ''}. Due date: ${day(i.due_date)}.\n${c.name}`,
    document: 'invoice', documentId: id, dedupe: automatic ? `invoice:${id}` : undefined,
  });
}

export async function voidInvoice(db: Queryable, ctx: Ctx, id: number) {
  const i = await lock(db, 'invoices', id, ctx.companyId);
  if (!i || i.state !== 'Approved') throw new BadRequestException('Only an approved invoice can be voided.');
  if (await one(db, "SELECT 1 FROM payments WHERE invoice_id = $1 AND state <> 'Void' AND deleted_at IS NULL", [id]))
    throw new BadRequestException('This invoice has a payment. Void or delete the payment first.');
  await db.query("UPDATE invoices SET state = 'Void' WHERE id = $1", [id]);
  await reverse(db, ctx.companyId, 'invoice', id, `Void of invoice ${i.no}`);
  await db.query("UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued' AND document = 'invoice' AND document_id = $1", [id]);
  await cancelReminders(db, id);
}

/** What can still be paid on an invoice, counting payments that wait for approval. */
export async function checkPayable(db: Queryable, ctx: Ctx, invoiceId: number, amount: number, exceptPayment = 0) {
  if (!(amount > 0)) throw new BadRequestException('The amount must be more than zero.');
  const i = await lock(db, 'invoices', invoiceId, ctx.companyId);
  if (!i || i.state !== 'Approved') throw new BadRequestException('A payment can only be recorded on an approved invoice.');
  const p = await one(db, "SELECT coalesce(sum(amount), 0) AS sum FROM payments WHERE invoice_id = $1 AND id <> $2 AND state <> 'Void' AND deleted_at IS NULL", [invoiceId, exceptPayment]);
  const open = round2(i.total - p!.sum);
  if (amount > open) throw new BadRequestException(open > 0 ? `Only ${money(open)} is still open on ${i.no}.` : `${i.no} has nothing left to pay.`);
}

export async function approvePayment(db: Queryable, ctx: Ctx, id: number): Promise<string> {
  const p = await lock(db, 'payments', id, ctx.companyId);
  if (!p || p.state !== 'Pending approval') throw new BadRequestException('This payment is no longer waiting for approval.');
  await lock(db, 'invoices', p.invoice_id, ctx.companyId); // two payments approved together must see each other
  await db.query("UPDATE payments SET state = 'Approved', approved_by = $2, approved_at = now() WHERE id = $1", [id, ctx.userId]);
  await post(db, ctx.companyId, p.date, `Receipt ${p.no}`, 'payment', id, [
    { account: p.mode === 'Cash' ? 'cash' : 'bank', debit: p.amount }, { account: 'receivable', credit: p.amount }]);
  const inv = await one(db, 'SELECT balance FROM v_invoices WHERE id = $1', [p.invoice_id]);
  if (inv!.balance <= 0) await cancelReminders(db, p.invoice_id);
  return (await sendReceipt(db, ctx.companyId, id, true)) ? `${p.no} approved. The receipt will go to the tenant on WhatsApp within a minute.` : `${p.no} approved. Automatic WhatsApp sending is off.`;
}

export async function sendReceipt(db: Queryable, companyId: number, id: number, automatic: boolean) {
  const p = (await one(db, `SELECT p.*, t.name AS tenant_name, t.phone, i.balance FROM v_payments p JOIN v_invoices i ON i.id = p.invoice_id JOIN tenants t ON t.id = p.tenant_id
    WHERE p.id = $1 AND p.company_id = $2`, [id, companyId]))!;
  const c = await company(db, companyId);
  return queueMessage(db, {
    companyId, automation: automatic ? 'receipt' : undefined, tenantId: p.tenant_id, name: p.tenant_name, phone: p.phone, type: 'Payment receipt', ref: p.no,
    body: `Dear ${p.tenant_name}, we received ${c.currency} ${money(p.amount)} for invoice ${p.invoice}. Thank you. Receipt ${p.no} is attached.${p.balance > 0 ? ` Balance left: ${c.currency} ${money(p.balance)}.` : ''}\n${c.name}`,
    document: 'receipt', documentId: id, dedupe: automatic ? `receipt:${id}` : undefined,
  });
}

export async function voidPayment(db: Queryable, ctx: Ctx, id: number) {
  const p = await lock(db, 'payments', id, ctx.companyId);
  if (!p || p.state !== 'Approved') throw new BadRequestException('Only an approved payment can be voided.');
  await db.query("UPDATE payments SET state = 'Void' WHERE id = $1", [id]);
  await reverse(db, ctx.companyId, 'payment', id, `Void of receipt ${p.no}`);
  await db.query("UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued' AND document = 'receipt' AND document_id = $1", [id]);
}

/** Writes an expense to the accounts. Called again after an edit, once the old entries are reversed. */
export async function postExpense(db: Queryable, companyId: number, id: number) {
  const e = (await one(db, 'SELECT * FROM expenses WHERE id = $1', [id]))!;
  await post(db, companyId, e.date, `Expense ${e.no}, ${e.vendor}`, 'expense', id, [{ account: e.account_id, debit: e.amount }, { account: 'payable', credit: e.amount }]);
  if (e.state === 'Paid') await post(db, companyId, e.date, `Payment of ${e.no}, ${e.vendor}`, 'expense', id, [{ account: 'payable', debit: e.amount }, { account: e.paid_from === 'Cash' ? 'cash' : 'bank', credit: e.amount }]);
}

const MONTHS: Record<string, number> = { Monthly: 1, Quarterly: 3, 'Half-yearly': 6, Yearly: 12 };

/** Rent falls due on the start day of the lease, in advance, for every period of the lease. */
export async function activateLease(db: Queryable, ctx: Ctx, lease: Row, signedOn: string) {
  const step = MONTHS[lease.frequency];
  await db.query("UPDATE leases SET state = 'Active', signed_on = $2 WHERE id = $1 AND state = 'Draft'", [lease.id, signedOn]);
  await db.query(`INSERT INTO installments (company_id, lease_id, due_date, amount, period)
    SELECT $1, $2, d::date, $3 * least($4, ceil(extract(year FROM age($6::date + 1, d)) * 12 + extract(month FROM age($6::date + 1, d)) + extract(day FROM age($6::date + 1, d)) / 31.0)),
      to_char(d, 'DD Mon YYYY') || ' to ' || to_char(least($6::date, (d + make_interval(months => $4))::date - 1), 'DD Mon YYYY')
    FROM (SELECT $5::date + make_interval(months => n * $4) AS d FROM generate_series(0, 600) n) s WHERE d <= $6::date`,
    [ctx.companyId, lease.id, lease.rent, step, lease.start_date, lease.end_date]);
  if (lease.deposit > 0) {
    await createInvoice(db, ctx.companyId, {
      kind: 'Deposit', tenantId: lease.tenant_id, leaseId: lease.id, unitId: lease.unit_id, invoiceDate: signedOn, dueDate: lease.start_date > signedOn ? lease.start_date : signedOn,
      lines: [{ description: `Security deposit, lease ${lease.no}`, amount: lease.deposit }], state: 'Pending approval',
    });
  }
}

export async function invoiceInstallment(db: Queryable, companyId: number, id: number): Promise<number> {
  const s = await one(db, 'SELECT * FROM installments WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId]);
  if (!s) throw new BadRequestException('This instalment no longer exists.');
  if (s.invoice_id && (await one(db, "SELECT 1 FROM invoices WHERE id = $1 AND state <> 'Void' AND deleted_at IS NULL", [s.invoice_id]))) throw new BadRequestException('This instalment already has an invoice.');
  const l = (await one(db, 'SELECT * FROM leases WHERE id = $1', [s.lease_id]))!;
  const c = await company(db, companyId);
  const invoice = await createInvoice(db, companyId, {
    kind: 'Rent', tenantId: l.tenant_id, leaseId: l.id, unitId: l.unit_id, invoiceDate: c.today, dueDate: s.due_date,
    lines: [{ description: `Rent, ${s.period}`, amount: s.amount }], state: 'Pending approval',
  });
  await db.query('UPDATE installments SET invoice_id = $2 WHERE id = $1', [id, invoice]);
  return invoice;
}
