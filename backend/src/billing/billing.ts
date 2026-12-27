import { BadRequestException } from '@nestjs/common';
import { nextNo, one, type Queryable, type Row } from '../db/db.js';
import type { Ctx } from '../resources/types.js';
import { cancelReminders, queueMessage } from '../whatsapp/outbox.js';
import { write } from '../whatsapp/templates.js';
import { post, reverse, type Line } from './ledger.js';

export const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const company = async (db: Queryable, id: number) => (await one(db, 'SELECT *, company_today(id) AS today FROM companies WHERE id = $1', [id]))!;

export const documentNo = async (db: Queryable, companyId: number, kind: 'invoice' | 'receipt') => nextNo(db, companyId, (await company(db, companyId))[`${kind}_prefix`]);
const placeOf = (db: Queryable, unitId: number | null) => (unitId ? one(db, 'SELECT p.id AS property_id, p.type, p.owner_id, o.management_fee FROM units u JOIN properties p ON p.id = u.property_id LEFT JOIN owners o ON o.id = p.owner_id WHERE u.id = $1', [unitId]) : undefined);
const repairs = (i: Row) => round2((i.lines as Item[]).reduce((s, l) => s + (l.maintenance_id ? l.amount : 0), 0));
const balanceLeft = (currency: string, balance: number) => (balance > 0 ? `Balance left: ${currency} ${money(balance)}.` : 'It is fully paid.');

/** VAT applies only when it is switched on in Settings, and only to commercial units. */
export async function totals(db: Queryable, companyId: number, kind: string, unitId: number | null, lines: { amount: number }[]) {
  const c = await company(db, companyId);
  const unit = unitId ? await one(db, 'SELECT p.type FROM units u JOIN properties p ON p.id = u.property_id WHERE u.id = $1', [unitId]) : undefined;
  const subtotal = round2(lines.reduce((s, l) => s + l.amount, 0));
  const vat = c.vat_enabled && kind !== 'Deposit' && unit?.type === 'Commercial' ? round2((subtotal * c.vat_rate) / 100) : 0;
  return { subtotal, vat, total: round2(subtotal + vat) };
}

/** One item on an invoice. maintenance_id marks a repair that is charged to the tenant. */
export interface Item { description: string; amount: number; maintenance_id?: number }
export interface NewInvoice { kind: string; tenantId: number; leaseId: number | null; unitId: number | null; invoiceDate: string; dueDate: string; lines: Item[]; notes?: string | null; state: 'Draft' | 'Pending approval' }

export async function createInvoice(db: Queryable, companyId: number, i: NewInvoice): Promise<number> {
  const t = await totals(db, companyId, i.kind, i.unitId, i.lines);
  const no = await documentNo(db, companyId, 'invoice');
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
  const place = await placeOf(db, i.unit_id);
  // Rent and repairs of a managed property belong to its owner. The company earns only the fee, once the tenant pays.
  const owner = ['Rent', 'Maintenance'].includes(i.kind) ? place?.owner_id ?? null : null;
  await db.query("UPDATE invoices SET state = 'Approved', approved_by = $2, approved_at = now(), owner_id = $3, fee_percent = $4 WHERE id = $1", [id, ctx.userId, owner, owner && i.kind === 'Rent' ? place!.management_fee : 0]);
  const other = i.kind === 'Rent' ? repairs(i) : 0;
  const income: Line[] = owner ? [{ account: 'owner_uncollected', credit: i.subtotal, owner }]
    : i.kind === 'Rent' ? [{ account: place?.type === 'Commercial' ? 'rent_commercial' : 'rent_residential', credit: round2(i.subtotal - other) }, { account: 'other_income', credit: other }]
      : [{ account: i.kind === 'Deposit' ? 'deposits' : 'other_income', credit: i.subtotal }];
  await post(db, ctx.companyId, i.invoice_date, `Invoice ${i.no}`, 'invoice', id, [{ account: 'receivable', debit: i.total }, ...income, { account: 'vat', credit: i.vat }], place?.property_id);
  return (await sendInvoice(db, ctx.companyId, id, true)) ? `${i.no} approved. It will go to the tenant on WhatsApp within a minute.` : `${i.no} approved. Automatic WhatsApp sending is off.`;
}

export async function sendInvoice(db: Queryable, companyId: number, id: number, automatic: boolean) {
  const i = (await one(db, 'SELECT * FROM v_invoices WHERE id = $1 AND company_id = $2', [id, companyId]))!;
  const t = (await one(db, 'SELECT * FROM tenants WHERE id = $1', [i.tenant_id]))!;
  const c = await company(db, companyId);
  return queueMessage(db, {
    companyId, automation: automatic ? 'invoice' : undefined, tenantId: t.id, name: t.name, phone: t.phone, type: 'Invoice', ref: i.no,
    ...write(c, 'invoice', { tenant: t.name, number: i.no, amount: `${c.currency} ${money(i.total)}`, unit: i.unit ? `unit ${i.unit}` : '', due_date: day(i.due_date) }),
    document: 'invoice', documentId: id, dedupe: automatic ? `invoice:${id}` : undefined,
  });
}

export async function voidInvoice(db: Queryable, ctx: Ctx, id: number) {
  const i = await lock(db, 'invoices', id, ctx.companyId);
  if (!i || i.state !== 'Approved') throw new BadRequestException('Only an approved invoice can be voided.');
  if (await one(db, "SELECT 1 FROM payments WHERE invoice_id = $1 AND state NOT IN ('Void', 'Rejected') AND deleted_at IS NULL", [id]))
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
  const p = await one(db, "SELECT coalesce(sum(amount), 0) AS sum FROM payments WHERE invoice_id = $1 AND id <> $2 AND state NOT IN ('Void', 'Rejected') AND deleted_at IS NULL", [invoiceId, exceptPayment]);
  const open = round2(i.total - p!.sum);
  if (amount > open) throw new BadRequestException(open > 0 ? `Only ${money(open)} is still open on ${i.no}.` : `${i.no} has nothing left to pay.`);
}

export async function approvePayment(db: Queryable, ctx: Ctx, id: number): Promise<string> {
  const p = await lock(db, 'payments', id, ctx.companyId);
  if (!p || p.state !== 'Pending approval') throw new BadRequestException('This payment is no longer waiting for approval.');
  const i = (await lock(db, 'invoices', p.invoice_id, ctx.companyId))!; // two payments approved together must see each other
  const share = await ownerShare(db, i, p.amount);
  await db.query("UPDATE payments SET state = 'Approved', approved_by = $2, approved_at = now(), owner_amount = $3, fee_amount = $4 WHERE id = $1", [id, ctx.userId, share.owner, share.fee]);
  const place = await placeOf(db, i.unit_id);
  const owner = i.owner_id;
  await post(db, ctx.companyId, p.date, `Receipt ${p.no}`, 'payment', id, [
    { account: p.mode === 'Cash' ? 'cash' : 'bank', debit: p.amount }, { account: 'receivable', credit: p.amount },
    { account: 'owner_uncollected', debit: share.owner, owner }, { account: 'owner_payable', credit: share.owner, owner, part: 'Rent' },
    { account: 'owner_payable', debit: share.fee, owner, part: 'Fee' }, { account: 'fee_income', credit: share.fee }], place?.property_id);
  const inv = await one(db, 'SELECT balance FROM v_invoices WHERE id = $1', [p.invoice_id]);
  if (inv!.balance <= 0) await cancelReminders(db, p.invoice_id);
  return (await sendReceipt(db, ctx.companyId, id, true)) ? `${p.no} approved. The receipt will go to the tenant on WhatsApp within a minute.` : `${p.no} approved. Automatic WhatsApp sending is off.`;
}

/** How much of this payment is the owner's, and the fee on it. Counted over all payments, so rounding never adds up. */
async function ownerShare(db: Queryable, i: Row, amount: number) {
  if (!i.owner_id) return { owner: 0, fee: 0 };
  const before = (await one(db, "SELECT coalesce(sum(amount), 0) AS paid, coalesce(sum(owner_amount), 0) AS owner, coalesce(sum(fee_amount), 0) AS fee FROM payments WHERE invoice_id = $1 AND state = 'Approved' AND deleted_at IS NULL", [i.id]))!;
  const paid = (before.paid + amount) / i.total;
  return { owner: round2(round2(i.subtotal * paid) - before.owner), fee: round2(round2(((i.subtotal - repairs(i)) * paid * i.fee_percent) / 100) - before.fee) };
}

/** The receipt, and after it the invoice with the payment on it. */
export async function sendReceipt(db: Queryable, companyId: number, id: number, automatic: boolean) {
  const p = (await one(db, `SELECT p.*, t.name AS tenant_name, t.phone, i.balance FROM v_payments p JOIN v_invoices i ON i.id = p.invoice_id JOIN tenants t ON t.id = p.tenant_id
    WHERE p.id = $1 AND p.company_id = $2`, [id, companyId]))!;
  const c = await company(db, companyId);
  const to = { companyId, automation: automatic ? 'receipt' as const : undefined, tenantId: p.tenant_id, name: p.tenant_name, phone: p.phone };
  const amount = `${c.currency} ${money(p.amount)}`;
  const sent = await queueMessage(db, {
    ...to, type: 'Payment receipt', ref: p.no, document: 'receipt', documentId: id, dedupe: automatic ? `receipt:${id}` : undefined,
    ...write(c, 'receipt', { tenant: p.tenant_name, amount, invoice: p.invoice, number: p.no, balance: p.balance > 0 ? balanceLeft(c.currency, p.balance) : '' }),
  });
  if (automatic) await queueMessage(db, { ...to, type: 'Updated invoice', ref: p.invoice, document: 'invoice', documentId: p.invoice_id, dedupe: `paid:${id}`, ...write(c, 'paid_invoice', { tenant: p.tenant_name, number: p.invoice, balance: balanceLeft(c.currency, p.balance) }) });
  return sent;
}

/** A slip that turned out wrong. The tenant is told when it came from the portal. */
export async function rejectPayment(db: Queryable, ctx: Ctx, id: number, reason: string) {
  const p = await lock(db, 'payments', id, ctx.companyId);
  if (!p || p.state !== 'Pending approval') throw new BadRequestException('This payment is no longer waiting for approval.');
  await db.query("UPDATE payments SET state = 'Rejected', reject_reason = $2 WHERE id = $1", [id, reason]);
  if (p.source !== 'Portal') return;
  const t = (await one(db, 'SELECT i.no, t.id, t.name, t.phone FROM invoices i JOIN tenants t ON t.id = i.tenant_id WHERE i.id = $1', [p.invoice_id]))!;
  const c = await company(db, ctx.companyId);
  await queueMessage(db, { companyId: ctx.companyId, tenantId: t.id, name: t.name, phone: t.phone, type: 'Payment not accepted', ref: p.no, ...write(c, 'payment_rejected', { tenant: t.name, amount: `${c.currency} ${money(p.amount)}`, invoice: t.no, reason }) });
}

export async function voidPayment(db: Queryable, ctx: Ctx, id: number) {
  const p = await lock(db, 'payments', id, ctx.companyId);
  if (!p || p.state !== 'Approved') throw new BadRequestException('Only an approved payment can be voided.');
  await db.query("UPDATE payments SET state = 'Void' WHERE id = $1", [id]);
  await reverse(db, ctx.companyId, 'payment', id, `Void of receipt ${p.no}`);
  await db.query("UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued' AND ((document = 'receipt' AND document_id = $1) OR (company_id = $2 AND dedupe_key = 'paid:' || $1))", [id, ctx.companyId]);
}

/** Writes an expense to the accounts. Called again after an edit, once the old entries are reversed. */
export async function postExpense(db: Queryable, companyId: number, id: number) {
  const e = (await one(db, 'SELECT * FROM expenses WHERE id = $1', [id]))!;
  // A cost of a managed property is taken from what the owner gets, so it is not a cost of the company.
  const cost: Line = e.owner_id ? { account: 'owner_payable', debit: e.amount, owner: e.owner_id, part: 'Expense' } : { account: e.account_id, debit: e.amount };
  await post(db, companyId, e.date, `Expense ${e.no}, ${e.vendor}`, 'expense', id, [cost, { account: 'payable', credit: e.amount }], e.property_id);
  if (e.state === 'Paid') await payExpense(db, companyId, e, e.date, e.paid_from);
}
export const payExpense = (db: Queryable, companyId: number, e: Row, date: string, from: string) =>
  post(db, companyId, date, `Payment of ${e.no}, ${e.vendor}`, 'expense', e.id, [{ account: 'payable', debit: e.amount }, { account: from === 'Cash' ? 'cash' : 'bank', credit: e.amount }], e.property_id);

/** The owner who bears an expense, or null when the company does. */
export const expenseOwner = async (db: Queryable, propertyId: number | null, ownCost: boolean) =>
  (propertyId && !ownCost ? (await one(db, 'SELECT owner_id FROM properties WHERE id = $1', [propertyId]))?.owner_id ?? null : null);

/** The bill for a repair. It waits as Unpaid in Expenses. */
export async function addRepairCost(db: Queryable, ctx: Ctx, m: Row, amount: number, vendor: string | null) {
  const c = await company(db, ctx.companyId);
  const place = await placeOf(db, m.unit_id);
  const property = place?.property_id ?? null;
  const no = await nextNo(db, ctx.companyId, 'EXP');
  const e = await one(db, `INSERT INTO expenses (company_id, no, date, vendor, account_id, property_id, owner_id, maintenance_id, amount, description)
    SELECT $1,$2,$3,$4,id,$5,$6,$7,$8,$9 FROM accounts WHERE company_id = $1 AND system_key = 'repairs' RETURNING id`,
    [ctx.companyId, no, c.today, vendor || (m.assignee !== 'Not assigned' && m.assignee) || 'Repair', property, await expenseOwner(db, property, false), m.id, amount, `${m.no}: ${m.title}`]);
  await postExpense(db, ctx.companyId, e!.id);
  await db.query("INSERT INTO activity (company_id, resource, record_id, user_id, what) VALUES ($1, 'expenses', $2, $3, $4)", [ctx.companyId, e!.id, ctx.userId, `Created from ${m.no}`]);
  return no;
}

/** A repair may be charged to its own tenant only, and only once. */
export async function checkCharges(db: Queryable, companyId: number, tenantId: number, lines: Item[], exceptInvoice = 0) {
  const ids = lines.flatMap((l) => (l.maintenance_id ? [l.maintenance_id] : []));
  if (new Set(ids).size !== ids.length) throw new BadRequestException('The same repair is on this invoice twice.');
  for (const id of ids) {
    const m = await one(db, 'SELECT no FROM maintenance_requests WHERE id = $1 AND company_id = $2 AND tenant_id = $3 FOR UPDATE', [id, companyId, tenantId]);
    if (!m) throw new BadRequestException('This invoice charges a repair of another tenant. Remove that item first.');
    const used = await one(db, `SELECT i.no FROM invoices i, jsonb_array_elements(i.lines) l WHERE i.tenant_id = $1 AND i.id <> $2 AND i.state <> 'Void' AND i.deleted_at IS NULL AND (l ->> 'maintenance_id')::bigint = $3`, [tenantId, exceptInvoice, id]);
    if (used) throw new BadRequestException(`Repair ${m.no} is already charged on ${used.no}.`);
  }
}

/** Repairs that wait to go on the tenant's next rent invoice. */
async function waitingCharges(db: Queryable, companyId: number, tenantId: number, unitId: number): Promise<Item[]> {
  await db.query('SELECT 1 FROM maintenance_requests WHERE company_id = $1 AND tenant_id = $2 AND charge_amount IS NOT NULL FOR UPDATE', [companyId, tenantId]);
  return (await db.query('SELECT id, no, title, charge_amount, charge_text FROM v_maintenance WHERE company_id = $1 AND tenant_id = $2 AND (unit_id = $3 OR unit_id IS NULL) AND charge_amount IS NOT NULL AND charged = 0 AND deleted_at IS NULL ORDER BY id LIMIT 40', [companyId, tenantId, unitId])).rows
    .map((m) => ({ description: m.charge_text || `Repair ${m.no}: ${m.title}`, amount: m.charge_amount, maintenance_id: m.id }));
}

/** What the company owes an owner right now. The owner row is locked, so two payouts cannot both use the same money. */
export async function checkOwnerDue(db: Queryable, companyId: number, ownerId: number, amount: number) {
  if (!(amount > 0)) throw new BadRequestException('The amount must be more than zero.');
  await db.query('SELECT 1 FROM owners WHERE id = $1 AND company_id = $2 FOR UPDATE', [ownerId, companyId]);
  const o = (await one(db, 'SELECT name, due FROM v_owners WHERE id = $1 AND company_id = $2', [ownerId, companyId]))!;
  if (amount > round2(o.due)) throw new BadRequestException(o.due > 0 ? `Only ${money(o.due)} is due to ${o.name}.` : `Nothing is due to ${o.name} now.`);
}
export async function payOwner(db: Queryable, ctx: Ctx, id: number) {
  const p = (await one(db, 'SELECT * FROM v_owner_payouts WHERE id = $1', [id]))!;
  await post(db, ctx.companyId, p.date, `Payout ${p.no}, ${p.owner}`, 'owner_payout', id, [{ account: 'owner_payable', debit: p.amount, owner: p.owner_id, part: 'Payout' }, { account: p.paid_from === 'Cash' ? 'cash' : 'bank', credit: p.amount }]);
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
    lines: [{ description: `Rent, ${s.period}`, amount: s.amount }, ...await waitingCharges(db, companyId, l.tenant_id, l.unit_id)], state: 'Pending approval',
  });
  await db.query('UPDATE installments SET invoice_id = $2 WHERE id = $1', [id, invoice]);
  return invoice;
}
