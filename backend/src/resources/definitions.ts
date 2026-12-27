import { BadRequestException } from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import { activateLease, approveInvoice, approvePayment, checkPayable, day, invoiceInstallment, money, postExpense, sendInvoice, sendReceipt, totals, voidInvoice, voidPayment } from '../billing/billing.js';
import { post, reverse } from '../billing/ledger.js';
import { nextNo, one, type Queryable, type Row } from '../db/db.js';
import { queueMessage } from '../whatsapp/outbox.js';
import { pickKeys, shown, type Column, type Resource, type Role, type Section } from './types.js';

const ALL: Role[] = ['Admin', 'Property manager', 'Leasing agent', 'Accountant', 'Maintenance staff'];
const OFFICE: Role[] = ['Admin', 'Property manager', 'Leasing agent', 'Accountant'];
const MANAGE: Role[] = ['Admin', 'Property manager'];
const LEASING: Role[] = ['Admin', 'Property manager', 'Leasing agent'];
const MONEY: Role[] = ['Admin', 'Property manager', 'Accountant'];
const APPROVE: Role[] = ['Admin', 'Accountant'];

const UNIT_TYPES = ['Studio', '1 BHK', '2 BHK', '3 BHK', 'Villa', 'Shop', 'Office', 'Warehouse'];
const MODES = ['Bank transfer', 'Cash', 'Cheque', 'Card'];
export const MAINTENANCE_CATEGORIES = ['Plumbing', 'Electrical', 'Air conditioning', 'Carpentry', 'Painting', 'Appliances', 'Lift', 'Pest control', 'Other'];

async function refuse(db: Queryable, sql: string, id: number, message: string) {
  if (await one(db, sql, [id])) throw new BadRequestException(message);
}
const table = async (db: Queryable, title: string, resource: string | undefined, columns: Column[], sql: string, params: unknown[]): Promise<Section> =>
  ({ title, resource, columns, rows: (await db.query(sql, params)).rows.map((r) => pickKeys(r, ['id', ...shown(columns)])) });

const INVOICE_COLS: Column[] = [
  { key: 'no', label: 'Invoice', type: 'text' }, { key: 'due_date', label: 'Due date', type: 'date' },
  { key: 'total', label: 'Total', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }, { key: 'status', label: 'Status', type: 'chip' }];
const PAYMENT_COLS: Column[] = [
  { key: 'no', label: 'Receipt', type: 'text' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'mode', label: 'Paid by', type: 'text' },
  { key: 'amount', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status', type: 'chip' }];
const UNIT_COLS: Column[] = [
  { key: 'unit_no', label: 'Unit', type: 'text' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'rent', label: 'Rent / month', type: 'money' },
  { key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'status', label: 'Status', type: 'chip' }];
const LEASE_COLS: Column[] = [
  { key: 'no', label: 'Lease', type: 'text' }, { key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'unit', label: 'Unit', type: 'text' },
  { key: 'start_date', label: 'Starts', type: 'date' }, { key: 'end_date', label: 'Ends', type: 'date' }, { key: 'status', label: 'Status', type: 'chip' }];
const MAINT_COLS: Column[] = [
  { key: 'no', label: 'Request', type: 'text' }, { key: 'title', label: 'Problem', type: 'text' }, { key: 'reported', label: 'Reported', type: 'date' }, { key: 'status', label: 'Status', type: 'chip' }];

export async function notifyMaintenance(db: Queryable, companyId: number, id: number, status: string) {
  const m = (await one(db, 'SELECT m.no, m.title, m.tenant_id, t.name, t.phone, c.name AS company FROM maintenance_requests m JOIN companies c ON c.id = m.company_id LEFT JOIN tenants t ON t.id = m.tenant_id WHERE m.id = $1', [id]))!;
  const text = status === 'New' ? `we have received your maintenance request ${m.no}: ${m.title}. We will keep you updated here.` : `your maintenance request ${m.no} (${m.title}) is now: ${status}.`;
  await queueMessage(db, { companyId, automation: 'maintenance', tenantId: m.tenant_id, name: m.name, phone: m.phone, type: 'Maintenance update', ref: m.no, body: `Dear ${m.name}, ${text}\n${m.company}` });
}

export const RESOURCES: Resource[] = [
  {
    key: 'properties', title: 'Properties', one: 'property', table: 'properties', view: 'v_properties', name: 'name', status: 'status',
    columns: [
      { key: 'name', label: 'Property', type: 'text', sub: 'address' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'owner', label: 'Owner', type: 'text' },
      { key: 'units', label: 'Units', type: 'number' }, { key: 'occupied', label: 'Occupied', type: 'number' }, { key: 'rent', label: 'Rent / month', type: 'money' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['name', 'address', 'owner'], filters: [{ key: 'type', label: 'Type' }, { key: 'owner', label: 'Owner' }], sort: 'name',
    cards: [{ key: 'all', label: 'All properties' }, { key: 'vacancy', label: 'Has vacancy', match: ['Has vacancy'] }, { key: 'full', label: 'Full', match: ['Full'] }, { key: 'setup', label: 'Being set up', match: ['Being set up'] }],
    fields: [{ key: 'name', label: 'Property name', type: 'text', required: true }, { key: 'type', label: 'Type', type: 'select', options: ['Residential', 'Commercial'], required: true, default: 'Residential' }, { key: 'address', label: 'Address', type: 'textarea' }, { key: 'owner_id', label: 'Owner', type: 'ref', ref: 'owner' }],
    read: OFFICE, write: MANAGE,
    beforeDelete: (db, _c, r) => refuse(db, 'SELECT 1 FROM units WHERE property_id = $1 AND deleted_at IS NULL', r.id, 'This property still has units. Delete its units first.'),
    detail: async (db, _c, r) => ({
      facts: [{ label: 'Type', value: r.type }, { label: 'Address', value: r.address }, { label: 'Owner', value: r.owner }, { label: 'Occupied', value: `${r.occupied} of ${r.units}` }, { label: 'Rent a month', value: r.rent, type: 'money' }],
      sections: [await table(db, 'Units', 'units', UNIT_COLS, 'SELECT * FROM v_units WHERE property_id = $1 AND deleted_at IS NULL ORDER BY unit_no LIMIT 200', [r.id])],
    }),
  },
  {
    key: 'units', title: 'Units', one: 'unit', table: 'units', view: 'v_units', name: 'unit_no', status: 'status',
    columns: [{ key: 'unit_no', label: 'Unit', type: 'text', sub: 'property' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'rent', label: 'Rent / month', type: 'money' }, { key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'lease_end', label: 'Lease ends', type: 'date' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['unit_no', 'property', 'tenant'], filters: [{ key: 'property', label: 'Property' }, { key: 'type', label: 'Type' }], sort: 'unit_no',
    cards: [{ key: 'all', label: 'All units' }, { key: 'occupied', label: 'Occupied', match: ['Occupied'] }, { key: 'vacant', label: 'Vacant', match: ['Vacant'] }, { key: 'repair', label: 'Under repair', match: ['Under repair'] }],
    fields: [{ key: 'property_id', label: 'Property', type: 'ref', ref: 'property', required: true }, { key: 'unit_no', label: 'Unit number', type: 'text', required: true }, { key: 'type', label: 'Type', type: 'select', options: UNIT_TYPES, required: true, default: '2 BHK' }, { key: 'rent', label: 'Rent per month', type: 'money', required: true }, { key: 'under_repair', label: 'Under repair, cannot be let', type: 'bool' }, { key: 'notes', label: 'Notes', type: 'textarea' }],
    read: OFFICE, write: MANAGE,
    beforeDelete: (db, _c, r) => refuse(db, "SELECT 1 FROM leases WHERE unit_id = $1 AND state <> 'Ended' AND deleted_at IS NULL", r.id, 'This unit has a lease. End or delete the lease first.'),
    detail: async (db, _c, r) => ({
      facts: [{ label: 'Property', value: r.property }, { label: 'Type', value: r.type }, { label: 'Rent a month', value: r.rent, type: 'money' }, { label: 'Tenant', value: r.tenant }, { label: 'Notes', value: r.notes }],
      sections: [await table(db, 'Leases', 'leases', LEASE_COLS, 'SELECT * FROM v_leases WHERE unit_id = $1 AND deleted_at IS NULL ORDER BY start_date DESC', [r.id]), await table(db, 'Maintenance', 'maintenance', MAINT_COLS, 'SELECT * FROM v_maintenance WHERE unit_id = $1 AND deleted_at IS NULL ORDER BY id DESC LIMIT 50', [r.id])],
    }),
  },
  {
    key: 'owners', title: 'Property owners', one: 'owner', table: 'owners', view: 'v_owners', name: 'name', status: 'status',
    columns: [{ key: 'name', label: 'Owner', type: 'text', sub: 'phone' }, { key: 'properties', label: 'Properties', type: 'text' }, { key: 'management_fee', label: 'Fee (%)', type: 'number' }, { key: 'agreement_end', label: 'Agreement ends', type: 'date' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['name', 'phone', 'email', 'properties'], filters: [{ key: 'management_fee', label: 'Fee (%)' }], sort: 'name',
    cards: [{ key: 'all', label: 'All owners' }, { key: 'active', label: 'Active', match: ['Active'] }, { key: 'due', label: 'Agreement due', match: ['Agreement due'], note: 'Within 30 days' }],
    fields: [{ key: 'name', label: 'Owner name', type: 'text', required: true }, { key: 'phone', label: 'WhatsApp number', type: 'phone' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'management_fee', label: 'Management fee (% of rent)', type: 'percent', default: 5 }, { key: 'agreement_end', label: 'Agreement ends', type: 'date' }],
    read: OFFICE, write: MANAGE,
    beforeDelete: (db, _c, r) => refuse(db, 'SELECT 1 FROM properties WHERE owner_id = $1 AND deleted_at IS NULL', r.id, 'This owner still has properties. Move them to another owner first.'),
  },
  {
    key: 'tenants', title: 'Tenants', one: 'tenant', table: 'tenants', view: 'v_tenants', name: 'name', status: 'status',
    columns: [{ key: 'name', label: 'Tenant', type: 'text', sub: 'phone' }, { key: 'unit', label: 'Unit', type: 'text', sub: 'property' }, { key: 'rent', label: 'Rent / month', type: 'money' }, { key: 'balance', label: 'Balance due', type: 'money' }, { key: 'lease_end', label: 'Lease ends', type: 'date' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['name', 'phone', 'email', 'unit', 'property', 'id_number'], filters: [{ key: 'property', label: 'Property' }, { key: 'status', label: 'Status' }], sort: 'name',
    cards: [{ key: 'all', label: 'All tenants' }, { key: 'active', label: 'Active', match: ['Active'] }, { key: 'overdue', label: 'Payment overdue', match: ['Payment overdue'], sum: 'balance' }, { key: 'leaving', label: 'Leaving soon', match: ['Leaving soon'], note: 'Within 90 days' }, { key: 'none', label: 'No lease', match: ['No lease'] }],
    fields: [{ key: 'name', label: 'Full name', type: 'text', required: true }, { key: 'phone', label: 'WhatsApp number', type: 'phone', required: true, help: 'The WhatsApp assistant knows the tenant by this number.' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'id_number', label: 'QID or CR number', type: 'text' }, { key: 'notes', label: 'Notes', type: 'textarea' }],
    read: OFFICE, write: LEASING,
    beforeDelete: async (db, _c, r) => {
      await refuse(db, "SELECT 1 FROM leases WHERE tenant_id = $1 AND state <> 'Ended' AND deleted_at IS NULL", r.id, 'This tenant has a lease. End or delete the lease first.');
      if (r.balance > 0) throw new BadRequestException(`This tenant still owes ${money(r.balance)}. Settle it first.`);
    },
    detail: async (db, _c, r) => ({
      facts: [{ label: 'WhatsApp', value: `+${r.phone}` }, { label: 'Email', value: r.email }, { label: 'Unit', value: r.unit && `${r.unit}, ${r.property}` }, { label: 'Rent a month', value: r.rent, type: 'money' }, { label: 'Balance due', value: r.balance, type: 'money' }, { label: 'QID or CR', value: r.id_number }],
      sections: [
        await table(db, 'Invoices', 'invoices', INVOICE_COLS, 'SELECT * FROM v_invoices WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY due_date DESC, id DESC LIMIT 50', [r.id]),
        await table(db, 'Payments', 'payments', PAYMENT_COLS, 'SELECT * FROM v_payments WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY date DESC, id DESC LIMIT 50', [r.id]),
        await table(db, 'Leases', 'leases', LEASE_COLS, 'SELECT * FROM v_leases WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY start_date DESC', [r.id]),
        await table(db, 'Maintenance', 'maintenance', MAINT_COLS, 'SELECT * FROM v_maintenance WHERE tenant_id = $1 AND deleted_at IS NULL ORDER BY id DESC LIMIT 50', [r.id]),
        await table(db, 'WhatsApp', undefined, [{ key: 'who', label: 'From', type: 'text' }, { key: 'body', label: 'Message', type: 'text' }, { key: 'created_at', label: 'When', type: 'datetime' }],
          `SELECT * FROM (SELECT 'Tenant' AS who, body, created_at FROM inbound_messages WHERE tenant_id = $1 UNION ALL SELECT 'Us', body, created_at FROM outbox WHERE tenant_id = $1) m ORDER BY created_at DESC LIMIT 50`, [r.id])],
    }),
  },
  {
    key: 'leases', title: 'Leases', one: 'lease', table: 'leases', view: 'v_leases', name: 'no', status: 'status',
    columns: [{ key: 'no', label: 'Lease', type: 'text' }, { key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'unit', label: 'Unit', type: 'text', sub: 'property' }, { key: 'start_date', label: 'Starts', type: 'date' }, { key: 'end_date', label: 'Ends', type: 'date' }, { key: 'rent', label: 'Rent / month', type: 'money' }, { key: 'registration', label: 'Registration', type: 'chip', sub: 'register_by', subType: 'date' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['no', 'tenant', 'unit', 'property', 'registration_no'], filters: [{ key: 'property', label: 'Property' }, { key: 'registration', label: 'Registration' }], dateFilter: { key: 'end_date', label: 'Ends' }, sort: 'end_date',
    cards: [{ key: 'all', label: 'All leases' }, { key: 'active', label: 'Active', match: ['Active'] }, { key: 'expiring', label: 'Expiring soon', match: ['Expiring soon'], note: 'Within 90 days' }, { key: 'expired', label: 'Expired', match: ['Expired'], note: 'Renew or end' }, { key: 'draft', label: 'Draft', match: ['Draft'], note: 'Waiting for signature' }],
    fields: [
      { key: 'tenant_id', label: 'Tenant', type: 'ref', ref: 'tenant', required: true }, { key: 'unit_id', label: 'Unit', type: 'ref', ref: 'unit', required: true },
      { key: 'start_date', label: 'Start date', type: 'date', required: true }, { key: 'end_date', label: 'End date', type: 'date', required: true },
      { key: 'rent', label: 'Rent per month', type: 'money', required: true }, { key: 'frequency', label: 'Rent is paid', type: 'select', options: ['Monthly', 'Quarterly', 'Half-yearly', 'Yearly'], required: true, default: 'Monthly' },
      { key: 'deposit', label: 'Security deposit', type: 'money', default: 0 }, { key: 'registered_on', label: 'Registered on', type: 'date' }, { key: 'registration_no', label: 'Registration number', type: 'text' }],
    read: OFFICE, write: LEASING, deleteText: 'Only a draft lease can be deleted. A signed lease is ended instead, so its rent history stays.',
    editable: (r) => (r.state === 'Draft' ? null : ['registered_on', 'registration_no']),
    prepare: async (db, ctx, input, existing) => {
      const start = input.start_date ?? existing?.start_date, end = input.end_date ?? existing?.end_date;
      if (end <= start) throw new BadRequestException('The end date must be after the start date.');
      return existing ? input : { ...input, no: await nextNo(db, ctx.companyId, 'LS') };
    },
    beforeDelete: async (_d, _c, r) => { if (r.state !== 'Draft') throw new BadRequestException('A signed lease cannot be deleted. Use End lease instead.'); },
    actions: [
      { key: 'sign', label: 'Mark as signed', primary: true, roles: LEASING, when: (r) => r.state === 'Draft', fields: [{ key: 'signed_on', label: 'Signed on', type: 'date', required: true }],
        confirm: 'The lease becomes active, the rent schedule is created and a deposit invoice waits for approval.',
        run: async (db, ctx, r, input) => { await activateLease(db, ctx, r, input.signed_on); return `${r.no} is active. The rent schedule is ready.`; } },
      { key: 'register', label: 'Mark as registered', roles: LEASING, when: (r) => r.state === 'Active' && !r.registered_on, fields: [{ key: 'registered_on', label: 'Registered on', type: 'date', required: true }, { key: 'registration_no', label: 'Registration number', type: 'text' }],
        run: async (db, _c, r, i) => { await db.query('UPDATE leases SET registered_on = $2, registration_no = $3 WHERE id = $1', [r.id, i.registered_on, i.registration_no]); return `${r.no} marked as registered.`; } },
      { key: 'end', label: 'End lease', roles: MANAGE, when: (r) => r.state === 'Active', confirm: 'Rent that is not invoiced yet is removed from the schedule after this date.',
        fields: [{ key: 'end_date', label: 'Last day', type: 'date', required: true }, { key: 'refund', label: 'Deposit paid back from the bank', type: 'money', default: 0 }],
        run: async (db, ctx, r, i) => {
          if (i.end_date <= r.start_date) throw new BadRequestException('The last day must be after the start date.');
          if (i.refund > 0) {
            const held = await one(db, "SELECT coalesce(sum(paid), 0) AS paid FROM v_invoices WHERE lease_id = $1 AND kind = 'Deposit' AND state = 'Approved'", [r.id]);
            if (i.refund > held!.paid) throw new BadRequestException(`Only ${money(held!.paid)} of the deposit was received.`);
            await post(db, ctx.companyId, i.end_date, `Deposit refund, lease ${r.no}`, 'lease', r.id, [{ account: 'deposits', debit: i.refund }, { account: 'bank', credit: i.refund }]);
          }
          await db.query("UPDATE leases SET state = 'Ended', end_date = $2 WHERE id = $1", [r.id, i.end_date]);
          await db.query('UPDATE installments SET deleted_at = now() WHERE lease_id = $1 AND due_date > $2 AND invoice_id IS NULL AND deleted_at IS NULL', [r.id, i.end_date]);
          return `${r.no} ended on ${day(i.end_date)}.`;
        } }],
    detail: async (db, _c, r) => ({
      facts: [{ label: 'Tenant', value: r.tenant }, { label: 'Unit', value: `${r.unit}, ${r.property}` }, { label: 'Period', value: `${day(r.start_date)} to ${day(r.end_date)}` }, { label: 'Rent a month', value: r.rent, type: 'money' }, { label: 'Paid', value: r.frequency }, { label: 'Deposit', value: r.deposit, type: 'money' }, { label: 'Signed on', value: r.signed_on, type: 'date' }, { label: 'Registration', value: r.registered_on ? `${day(r.registered_on)}${r.registration_no ? `, ${r.registration_no}` : ''}` : r.register_by ? `Before ${day(r.register_by)}` : 'Not signed yet' }],
      sections: [await table(db, 'Rent schedule', 'installments', [{ key: 'due_date', label: 'Due date', type: 'date' }, { key: 'period', label: 'Period', type: 'text' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'invoice', label: 'Invoice', type: 'text' }, { key: 'status', label: 'Status', type: 'chip' }], 'SELECT * FROM v_installments WHERE lease_id = $1 AND deleted_at IS NULL ORDER BY due_date', [r.id])],
    }),
  },
  {
    key: 'installments', title: 'Rent schedule', one: 'rent instalment', table: 'installments', view: 'v_installments', name: 'period', status: 'status', noCreate: true,
    columns: [{ key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'unit', label: 'Unit', type: 'text', sub: 'property' }, { key: 'period', label: 'Period', type: 'text' }, { key: 'due_date', label: 'Due date', type: 'date' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'invoice', label: 'Invoice', type: 'text' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['tenant', 'unit', 'property', 'invoice'], filters: [{ key: 'property', label: 'Property' }], dateFilter: { key: 'due_date', label: 'Due' }, sort: 'due_date',
    cards: [{ key: 'all', label: 'All instalments', sum: 'amount' }, { key: 'overdue', label: 'Overdue', match: ['Overdue'], sum: 'amount' }, { key: 'pending', label: 'Pending approval', match: ['Pending approval'], sum: 'amount' }, { key: 'upcoming', label: 'Upcoming', match: ['Upcoming', 'Sent'], sum: 'amount' }, { key: 'paid', label: 'Paid', match: ['Paid'], sum: 'amount' }],
    fields: [{ key: 'due_date', label: 'Due date', type: 'date', required: true }, { key: 'amount', label: 'Amount', type: 'money', required: true }],
    read: MONEY, write: MONEY, locked: (r) => (r.invoice_id && r.status !== 'Invoice void' ? 'This instalment already has an invoice. Change the invoice instead.' : null),
    beforeDelete: async (_d, _c, r) => { if (r.invoice_id) throw new BadRequestException('This instalment has an invoice, so it stays in the schedule.'); },
    actions: [{ key: 'invoice', label: 'Create invoice', roles: MONEY, bulk: true, when: (r) => ['Upcoming', 'Invoice void'].includes(r.status), run: async (db, ctx, r) => { await invoiceInstallment(db, ctx.companyId, r.id); return 'Invoice created. It waits for approval.'; } }],
  },
  {
    key: 'enquiries', title: 'Enquiries', one: 'enquiry', table: 'enquiries', view: 'v_enquiries', name: 'name', status: 'stage',
    columns: [{ key: 'name', label: 'Name', type: 'text', sub: 'phone' }, { key: 'looking_for', label: 'Looking for', type: 'text' }, { key: 'source', label: 'Source', type: 'text' }, { key: 'budget', label: 'Budget', type: 'money' }, { key: 'assignee', label: 'Assigned to', type: 'text' }, { key: 'next_follow_up', label: 'Next follow-up', type: 'date' }, { key: 'stage', label: 'Stage', type: 'chip' }],
    search: ['name', 'phone', 'looking_for', 'notes'], filters: [{ key: 'source', label: 'Source' }, { key: 'assignee', label: 'Assigned to' }], sort: '-id',
    cards: [{ key: 'all', label: 'All enquiries' }, ...['New', 'Contacted', 'Viewing booked', 'Negotiation', 'Won', 'Lost'].map((s) => ({ key: s, label: s, match: [s] }))],
    fields: [{ key: 'name', label: 'Name', type: 'text', required: true }, { key: 'phone', label: 'WhatsApp number', type: 'phone', required: true }, { key: 'looking_for', label: 'Looking for', type: 'text' }, { key: 'source', label: 'Source', type: 'select', options: ['WhatsApp', 'Website', 'Phone call', 'Walk-in', 'Referral', 'Property portal'], required: true, default: 'Phone call' }, { key: 'budget', label: 'Budget', type: 'money' }, { key: 'assigned_to', label: 'Assigned to', type: 'ref', ref: 'user' }, { key: 'stage', label: 'Stage', type: 'select', options: ['New', 'Contacted', 'Viewing booked', 'Negotiation', 'Won', 'Lost'], required: true, default: 'New' }, { key: 'notes', label: 'Notes', type: 'textarea' }],
    read: LEASING, write: LEASING,
    actions: [{ key: 'convert', label: 'Make tenant', primary: true, roles: LEASING, when: (r) => !r.tenant_id && r.stage !== 'Lost', confirm: 'A tenant is created with this name and number, and the enquiry is marked as won.',
      run: async (db, ctx, r) => {
        const t = await one(db, 'INSERT INTO tenants (company_id, name, phone) VALUES ($1,$2,$3) RETURNING id', [ctx.companyId, r.name, r.phone]);
        await db.query("UPDATE enquiries SET stage = 'Won', tenant_id = $2 WHERE id = $1", [r.id, t!.id]);
        return `${r.name} is now a tenant. Create the lease next.`;
      } }],
    detail: async (db, _c, r) => ({
      facts: [{ label: 'WhatsApp', value: `+${r.phone}` }, { label: 'Looking for', value: r.looking_for }, { label: 'Budget', value: r.budget, type: 'money' }, { label: 'Source', value: r.source }, { label: 'Assigned to', value: r.assignee }, { label: 'Notes', value: r.notes }],
      sections: [await table(db, 'Follow-ups', 'follow-ups', [{ key: 'task', label: 'What to do', type: 'text' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'status', label: 'Status', type: 'chip' }], 'SELECT * FROM v_follow_ups WHERE enquiry_id = $1 AND deleted_at IS NULL ORDER BY date DESC', [r.id])],
    }),
  },
  {
    key: 'follow-ups', title: 'Follow-ups', one: 'follow-up', table: 'follow_ups', view: 'v_follow_ups', name: 'task', status: 'status',
    columns: [{ key: 'enquiry', label: 'Enquiry', type: 'text' }, { key: 'task', label: 'What to do', type: 'text' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'date', label: 'Date', type: 'date', sub: 'time' }, { key: 'assignee', label: 'Assigned to', type: 'text' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['enquiry', 'task'], filters: [{ key: 'type', label: 'Type' }, { key: 'assignee', label: 'Assigned to' }], dateFilter: { key: 'date', label: 'Date' }, sort: 'date',
    cards: [{ key: 'all', label: 'All follow-ups' }, ...['Today', 'Overdue', 'Upcoming', 'Done'].map((s) => ({ key: s, label: s, match: [s] }))],
    fields: [{ key: 'enquiry_id', label: 'Enquiry', type: 'ref', ref: 'enquiry', required: true }, { key: 'task', label: 'What to do', type: 'text', required: true }, { key: 'type', label: 'Type', type: 'select', options: ['Phone call', 'WhatsApp', 'Site visit', 'Office meeting'], required: true, default: 'Phone call' }, { key: 'date', label: 'Date', type: 'date', required: true }, { key: 'time', label: 'Time', type: 'time' }, { key: 'assigned_to', label: 'Assigned to', type: 'ref', ref: 'user' }, { key: 'done', label: 'Done', type: 'bool' }],
    read: LEASING, write: LEASING,
    actions: [{ key: 'done', label: 'Mark done', roles: LEASING, bulk: true, when: (r) => !r.done, run: async (db, _c, r) => { await db.query('UPDATE follow_ups SET done = true WHERE id = $1', [r.id]); return 'Follow-up done.'; } }],
  },
  {
    key: 'invoices', title: 'Invoices', one: 'invoice', table: 'invoices', view: 'v_invoices', name: 'no', status: 'status',
    columns: [{ key: 'no', label: 'Invoice', type: 'text', sub: 'invoice_date', subType: 'date' }, { key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'unit', label: 'Unit', type: 'text', sub: 'property' }, { key: 'due_date', label: 'Due date', type: 'date' }, { key: 'total', label: 'Total', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['no', 'tenant', 'unit', 'property'], filters: [{ key: 'property', label: 'Property' }, { key: 'kind', label: 'Kind' }], dateFilter: { key: 'due_date', label: 'Due' }, sort: '-id',
    cards: [{ key: 'all', label: 'All invoices', sum: 'total' }, { key: 'pending', label: 'Pending approval', match: ['Pending approval'], sum: 'total' }, { key: 'overdue', label: 'Overdue', match: ['Overdue'], sum: 'balance' }, { key: 'open', label: 'Sent', match: ['Sent', 'Partially paid'], sum: 'balance' }, { key: 'paid', label: 'Paid', match: ['Paid'], sum: 'total' }, { key: 'draft', label: 'Draft', match: ['Draft'], sum: 'total' }],
    fields: [
      { key: 'tenant_id', label: 'Tenant', type: 'ref', ref: 'tenant', required: true }, { key: 'unit_id', label: 'Unit', type: 'ref', ref: 'unit' },
      { key: 'kind', label: 'Kind', type: 'select', options: ['Rent', 'Other'], required: true, default: 'Rent' },
      { key: 'invoice_date', label: 'Invoice date', type: 'date', required: true }, { key: 'due_date', label: 'Due date', type: 'date', required: true },
      { key: 'lines', label: 'Items', type: 'lines', required: true }, { key: 'notes', label: 'Note on the invoice', type: 'textarea' }],
    read: MONEY, write: MONEY, voids: (r) => r.state === 'Approved', void: (db, ctx, r) => voidInvoice(db, ctx, r.id),
    locked: (r) => (r.state === 'Void' ? 'A void invoice cannot be changed.' : null),
    editable: (r) => (r.state === 'Approved' ? ['due_date', 'notes'] : r.kind === 'Deposit' ? ['invoice_date', 'due_date', 'lines', 'notes'] : null),
    prepare: async (db, ctx, input, existing) => {
      const out: Row = { ...input };
      if (input.lines || 'unit_id' in input || input.kind) {
        const lines = input.lines ?? existing!.lines;
        Object.assign(out, await totals(db, ctx.companyId, input.kind ?? existing!.kind, 'unit_id' in input ? input.unit_id : existing?.unit_id ?? null, lines), { lines: JSON.stringify(lines) });
        if (out.total <= 0) throw new BadRequestException('The invoice total must be more than zero.');
      }
      if (!existing) Object.assign(out, { no: await nextNo(db, ctx.companyId, 'INV'), state: 'Pending approval' });
      return out;
    },
    beforeDelete: async (_d, _c, r) => { if (r.state === 'Void') throw new BadRequestException('A void invoice stays in the history.'); },
    beforeRestore: async (db, _c, r) => {
      if (r.kind === 'Rent' && r.lease_id && !(await one(db, 'SELECT 1 FROM installments WHERE invoice_id = $1', [r.id]))) throw new BadRequestException('A newer invoice was made for this rent, so this one cannot come back.');
    },
    actions: [
      { key: 'approve', label: 'Approve and send', primary: true, roles: APPROVE, bulk: true, when: (r) => ['Draft', 'Pending approval'].includes(r.state), confirm: 'The invoice goes into the accounts and is sent to the tenant on WhatsApp.', run: (db, ctx, r) => approveInvoice(db, ctx, r.id) },
      { key: 'pay', label: 'Record payment', primary: true, roles: MONEY, when: (r) => r.balance > 0, fields: [{ key: 'date', label: 'Date', type: 'date', required: true }, { key: 'mode', label: 'Paid by', type: 'select', options: MODES, required: true, default: 'Bank transfer' }, { key: 'amount', label: 'Amount', type: 'money', required: true, default: '=balance' }, { key: 'reference', label: 'Reference or cheque number', type: 'text' }],
        run: async (db, ctx, r, i) => {
          await checkPayable(db, ctx, r.id, i.amount);
          const no = await nextNo(db, ctx.companyId, 'RCP');
          await db.query('INSERT INTO payments (company_id, no, invoice_id, date, mode, amount, reference) VALUES ($1,$2,$3,$4,$5,$6,$7)', [ctx.companyId, no, r.id, i.date, i.mode, i.amount, i.reference]);
          return `Payment ${no} recorded. The receipt goes out once it is approved.`;
        } },
      { key: 'send', label: 'Send again', roles: MONEY, when: (r) => r.state === 'Approved', run: async (db, ctx, r) => { await sendInvoice(db, ctx.companyId, r.id, false); return `${r.no} is queued for WhatsApp.`; } }],
    detail: async (db, _c, r) => ({
      facts: [{ label: 'Tenant', value: r.tenant }, { label: 'Unit', value: r.unit && `${r.unit}, ${r.property}` }, { label: 'Due date', value: r.due_date, type: 'date' }, { label: 'Total', value: r.total, type: 'money' }, { label: 'Paid', value: r.paid, type: 'money' }, { label: 'Balance', value: r.balance, type: 'money' }],
      document: `/api/documents/invoice/${r.id}`,
      sections: [await table(db, 'Payments', 'payments', PAYMENT_COLS, 'SELECT * FROM v_payments WHERE invoice_id = $1 AND deleted_at IS NULL ORDER BY id', [r.id])],
    }),
  },
  {
    key: 'payments', title: 'Payments received', one: 'payment', table: 'payments', view: 'v_payments', name: 'no', status: 'status',
    columns: [{ key: 'no', label: 'Receipt', type: 'text', sub: 'date', subType: 'date' }, { key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'invoice', label: 'Invoice', type: 'text' }, { key: 'mode', label: 'Paid by', type: 'text', sub: 'reference' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'slip', label: 'Receipt on WhatsApp', type: 'chip' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['no', 'tenant', 'invoice', 'reference'], filters: [{ key: 'mode', label: 'Paid by' }, { key: 'slip', label: 'Receipt on WhatsApp' }], dateFilter: { key: 'date', label: 'Date' }, sort: '-id',
    cards: [{ key: 'all', label: 'All payments', sum: 'amount' }, { key: 'pending', label: 'Pending approval', match: ['Pending approval'], sum: 'amount' }, { key: 'approved', label: 'Approved', match: ['Approved'], sum: 'amount' }, { key: 'void', label: 'Void', match: ['Void'], sum: 'amount' }],
    fields: [{ key: 'invoice_id', label: 'Invoice', type: 'ref', ref: 'open_invoice', required: true, createOnly: true }, { key: 'date', label: 'Date', type: 'date', required: true }, { key: 'mode', label: 'Paid by', type: 'select', options: MODES, required: true, default: 'Bank transfer', help: 'Approve a cheque only after the bank has cleared it.' }, { key: 'amount', label: 'Amount', type: 'money', required: true }, { key: 'reference', label: 'Reference or cheque number', type: 'text' }],
    read: MONEY, write: MONEY, voids: (r) => r.state === 'Approved', void: (db, ctx, r) => voidPayment(db, ctx, r.id),
    locked: (r) => (r.state === 'Void' ? 'A void payment cannot be changed.' : null), editable: (r) => (r.state === 'Approved' ? ['reference'] : null),
    prepare: async (db, ctx, input, existing) => {
      if (!existing || 'amount' in input) await checkPayable(db, ctx, existing?.invoice_id ?? input.invoice_id, input.amount ?? existing!.amount, existing?.id);
      return existing ? input : { ...input, no: await nextNo(db, ctx.companyId, 'RCP') };
    },
    beforeDelete: async (_d, _c, r) => { if (r.state === 'Void') throw new BadRequestException('A void payment stays in the history.'); },
    beforeRestore: (db, ctx, r) => checkPayable(db, ctx, r.invoice_id, r.amount),
    actions: [
      { key: 'approve', label: 'Approve and send receipt', primary: true, roles: APPROVE, bulk: true, when: (r) => r.state === 'Pending approval', confirm: 'The money is added to the accounts and the receipt is sent to the tenant on WhatsApp.', run: (db, ctx, r) => approvePayment(db, ctx, r.id) },
      { key: 'send', label: 'Send receipt again', roles: MONEY, when: (r) => r.state === 'Approved', run: async (db, ctx, r) => { await sendReceipt(db, ctx.companyId, r.id, false); return `Receipt ${r.no} is queued for WhatsApp.`; } }],
    detail: async (_d, _c, r) => ({
      facts: [{ label: 'Tenant', value: r.tenant }, { label: 'Invoice', value: r.invoice }, { label: 'Date', value: r.date, type: 'date' }, { label: 'Paid by', value: r.mode }, { label: 'Reference', value: r.reference }, { label: 'Amount', value: r.amount, type: 'money' }],
      document: r.state === 'Approved' ? `/api/documents/receipt/${r.id}` : undefined, sections: [],
    }),
  },
  {
    key: 'expenses', title: 'Expenses', one: 'expense', table: 'expenses', view: 'v_expenses', name: 'no', status: 'status',
    columns: [{ key: 'no', label: 'Expense', type: 'text', sub: 'date', subType: 'date' }, { key: 'vendor', label: 'Vendor', type: 'text' }, { key: 'category', label: 'Category', type: 'text' }, { key: 'property', label: 'Property', type: 'text' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['no', 'vendor', 'description', 'property'], filters: [{ key: 'category', label: 'Category' }, { key: 'property', label: 'Property' }], dateFilter: { key: 'date', label: 'Date' }, sort: '-id',
    cards: [{ key: 'all', label: 'All expenses', sum: 'amount' }, { key: 'unpaid', label: 'Unpaid', match: ['Unpaid'], sum: 'amount' }, { key: 'paid', label: 'Paid', match: ['Paid'], sum: 'amount' }],
    fields: [{ key: 'vendor', label: 'Vendor', type: 'text', required: true }, { key: 'date', label: 'Date', type: 'date', required: true }, { key: 'account_id', label: 'Category', type: 'ref', ref: 'expense_account', required: true }, { key: 'property_id', label: 'Property', type: 'ref', ref: 'property' }, { key: 'maintenance_id', label: 'Maintenance request', type: 'ref', ref: 'maintenance' }, { key: 'amount', label: 'Amount', type: 'money', required: true }, { key: 'paid_from', label: 'Already paid from', type: 'select', options: ['Bank', 'Cash'], help: 'Leave empty if the bill is not paid yet.' }, { key: 'description', label: 'Description', type: 'textarea' }],
    read: MONEY, write: MONEY, voids: (r) => r.state !== 'Void', locked: (r) => (r.state === 'Void' ? 'A void expense cannot be changed.' : null),
    prepare: async (db, ctx, input, existing) => {
      const paid = 'paid_from' in input ? input.paid_from : existing?.paid_from;
      return { ...input, state: paid ? 'Paid' : 'Unpaid', ...(existing ? {} : { no: await nextNo(db, ctx.companyId, 'EXP') }) };
    },
    created: (db, ctx, id) => postExpense(db, ctx.companyId, id),
    updated: async (db, ctx, _b, a) => { await reverse(db, ctx.companyId, 'expense', a.id, `Change of expense ${a.no}`); await postExpense(db, ctx.companyId, a.id); },
    void: async (db, ctx, r) => { await db.query("UPDATE expenses SET state = 'Void' WHERE id = $1", [r.id]); await reverse(db, ctx.companyId, 'expense', r.id, `Void of expense ${r.no}`); },
    beforeDelete: async () => { throw new BadRequestException('A void expense stays in the history.'); },
    actions: [{ key: 'pay', label: 'Mark as paid', primary: true, roles: MONEY, when: (r) => r.state === 'Unpaid', fields: [{ key: 'date', label: 'Paid on', type: 'date', required: true }, { key: 'paid_from', label: 'Paid from', type: 'select', options: ['Bank', 'Cash'], required: true, default: 'Bank' }],
      run: async (db, ctx, r, i) => {
        await db.query("UPDATE expenses SET state = 'Paid', paid_from = $2 WHERE id = $1", [r.id, i.paid_from]);
        await post(db, ctx.companyId, i.date, `Payment of ${r.no}, ${r.vendor}`, 'expense', r.id, [{ account: 'payable', debit: r.amount }, { account: i.paid_from === 'Cash' ? 'cash' : 'bank', credit: r.amount }]);
        return `${r.no} marked as paid.`;
      } }],
  },
  {
    key: 'accounts', title: 'Chart of accounts', one: 'account', table: 'accounts', view: 'v_accounts', name: 'name', status: 'type',
    columns: [{ key: 'name', label: 'Account', type: 'text' }, { key: 'code', label: 'Code', type: 'text' }, { key: 'type', label: 'Type', type: 'chip' }, { key: 'balance', label: 'Balance', type: 'money' }],
    search: ['name', 'code'], filters: [{ key: 'type', label: 'Type' }], sort: 'code',
    cards: [{ key: 'all', label: 'All accounts' }, { key: 'asset', label: 'Assets', match: ['Asset'], sum: 'balance' }, { key: 'liability', label: 'Liabilities', match: ['Liability'], sum: 'balance' }, { key: 'equity', label: 'Equity', match: ['Equity'], sum: 'balance' }, { key: 'income', label: 'Income', match: ['Income'], sum: 'balance' }, { key: 'expense', label: 'Expenses', match: ['Expense'], sum: 'balance' }],
    fields: [{ key: 'code', label: 'Code', type: 'text', required: true }, { key: 'name', label: 'Account name', type: 'text', required: true }, { key: 'type', label: 'Type', type: 'select', options: ['Asset', 'Liability', 'Equity', 'Income', 'Expense'], required: true, default: 'Expense', createOnly: true }],
    read: APPROVE, write: APPROVE, deleteText: 'An account with transactions cannot be deleted.',
    beforeDelete: async (db, _c, r) => {
      if (r.system_key) throw new BadRequestException('The system posts to this account by itself, so it cannot be deleted.');
      await refuse(db, 'SELECT 1 FROM journal_lines WHERE account_id = $1', r.id, 'This account has transactions, so it cannot be deleted.');
      await refuse(db, 'SELECT 1 FROM expenses WHERE account_id = $1', r.id, 'This account is used by expenses, so it cannot be deleted.');
    },
    detail: async (db, _c, r) => ({
      facts: [{ label: 'Code', value: r.code }, { label: 'Type', value: r.type }, { label: 'Balance', value: r.balance, type: 'money' }],
      sections: [await table(db, 'Last 200 transactions', undefined, [{ key: 'date', label: 'Date', type: 'date' }, { key: 'memo', label: 'What', type: 'text' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }], 'SELECT l.id, e.date, e.memo, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = $1 ORDER BY e.date DESC, l.id DESC LIMIT 200', [r.id])],
    }),
  },
  {
    key: 'maintenance', title: 'Maintenance requests', one: 'request', table: 'maintenance_requests', view: 'v_maintenance', name: 'no', status: 'status',
    columns: [{ key: 'title', label: 'Request', type: 'text', sub: 'no' }, { key: 'unit', label: 'Unit', type: 'text', sub: 'tenant' }, { key: 'category', label: 'Category', type: 'text' }, { key: 'priority', label: 'Priority', type: 'chip' }, { key: 'reported', label: 'Reported', type: 'date', sub: 'source' }, { key: 'assignee', label: 'Assigned to', type: 'text' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['no', 'title', 'description', 'unit', 'tenant', 'assignee'], filters: [{ key: 'category', label: 'Category' }, { key: 'priority', label: 'Priority' }, { key: 'source', label: 'Source' }], dateFilter: { key: 'reported', label: 'Reported' }, sort: '-id',
    cards: [{ key: 'all', label: 'All requests' }, ...['New', 'Assigned', 'In progress', 'Waiting for parts', 'Completed'].map((s) => ({ key: s, label: s, match: [s] }))],
    fields: [{ key: 'title', label: 'Problem', type: 'text', required: true }, { key: 'description', label: 'Details', type: 'textarea' }, { key: 'unit_id', label: 'Unit', type: 'ref', ref: 'unit' }, { key: 'tenant_id', label: 'Tenant', type: 'ref', ref: 'tenant' }, { key: 'category', label: 'Category', type: 'select', options: MAINTENANCE_CATEGORIES, required: true, default: 'Other' }, { key: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Normal', 'High'], required: true, default: 'Normal' }, { key: 'assigned_to', label: 'Assigned to', type: 'ref', ref: 'user' }, { key: 'vendor', label: 'Outside vendor', type: 'text' }, { key: 'status', label: 'Status', type: 'select', options: ['New', 'Assigned', 'In progress', 'Waiting for parts', 'Completed', 'Cancelled'], required: true, default: 'New' }],
    read: ALL, write: MANAGE, scope: (ctx) => (ctx.role === 'Maintenance staff' ? { sql: 'assigned_to =', param: ctx.userId } : null),
    prepare: async (db, ctx, input, existing) => {
      const out = { ...input };
      if ((input.assigned_to || input.vendor) && (input.status ?? existing?.status) === 'New') out.status = 'Assigned';
      return existing ? out : { ...out, no: await nextNo(db, ctx.companyId, 'MR') };
    },
    created: (db, ctx, id) => notifyMaintenance(db, ctx.companyId, id, 'New'),
    updated: async (db, ctx, b, a) => { if (b.status !== a.status) await notifyMaintenance(db, ctx.companyId, a.id, a.status); },
    actions: ['Assigned', 'In progress', 'Waiting for parts', 'Completed'].map((s) => ({
      key: s.toLowerCase().replaceAll(' ', '-'), label: s, primary: s === 'Completed', roles: [...MANAGE, 'Maintenance staff'] as Role[], when: (r: Row) => r.status !== s && !['Completed', 'Cancelled'].includes(r.status),
      run: async (db: Queryable, ctx, r: Row) => { await db.query('UPDATE maintenance_requests SET status = $2 WHERE id = $1', [r.id, s]); await notifyMaintenance(db, ctx.companyId, r.id, s); return `${r.no} is now: ${s}.`; },
    })),
    detail: async (db, _c, r) => ({
      facts: [{ label: 'Problem', value: r.title }, { label: 'Details', value: r.description }, { label: 'Unit', value: r.unit && `${r.unit}, ${r.property}` }, { label: 'Tenant', value: r.tenant }, { label: 'Category', value: r.category }, { label: 'Priority', value: r.priority }, { label: 'Assigned to', value: r.assignee }, { label: 'Came from', value: r.source }],
      images: (await db.query('SELECT id FROM files WHERE maintenance_id = $1 ORDER BY id', [r.id])).rows.map((f) => f.id), sections: [],
    }),
  },
  {
    key: 'messages', title: 'WhatsApp messages', one: 'message', table: 'outbox', view: 'v_messages', name: 'name', status: 'status', noCreate: true, noEdit: true, noDelete: true,
    columns: [{ key: 'name', label: 'Sent to', type: 'text', sub: 'phone' }, { key: 'type', label: 'Message', type: 'text', sub: 'last_error' }, { key: 'ref', label: 'Record', type: 'text' }, { key: 'created_at', label: 'Created', type: 'datetime' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['name', 'phone', 'ref', 'body'], filters: [{ key: 'type', label: 'Message' }], sort: '-id',
    cards: [{ key: 'all', label: 'All messages' }, { key: 'queued', label: 'Queued', match: ['Queued', 'Sending'] }, { key: 'sent', label: 'Sent', match: ['Sent', 'Delivered', 'Read'] }, { key: 'failed', label: 'Failed', match: ['Failed'], note: 'Send again' }],
    fields: [], read: OFFICE, write: MANAGE,
    actions: [
      { key: 'retry', label: 'Send again', primary: true, roles: MONEY, bulk: true, when: (r) => ['Failed', 'Cancelled'].includes(r.status), run: async (db, _c, r) => { await db.query("UPDATE outbox SET status = 'Queued', attempts = 0, next_attempt_at = now(), last_error = NULL WHERE id = $1", [r.id]); return 'Message queued again.'; } },
      { key: 'cancel', label: 'Cancel', roles: MONEY, bulk: true, when: (r) => r.status === 'Queued', run: async (db, _c, r) => { await db.query("UPDATE outbox SET status = 'Cancelled' WHERE id = $1 AND status = 'Queued'", [r.id]); return 'Message cancelled.'; } }],
    detail: async (_d, _c, r) => ({ facts: [{ label: 'To', value: `+${r.phone}` }, { label: 'Message', value: r.body }, { label: 'Attempts', value: r.attempts }, { label: 'Problem', value: r.last_error }], sections: [] }),
  },
  {
    key: 'chats', title: 'WhatsApp received', one: 'received message', table: 'inbound_messages', view: 'v_chats', name: 'sender', status: 'status', noCreate: true, noEdit: true, noDelete: true,
    columns: [{ key: 'sender', label: 'From', type: 'text', sub: 'phone' }, { key: 'body', label: 'Message', type: 'text' }, { key: 'created_at', label: 'When', type: 'datetime' }, { key: 'status', label: 'Contact', type: 'chip' }],
    search: ['sender', 'phone', 'body'], filters: [], sort: '-id',
    cards: [{ key: 'all', label: 'All received' }, { key: 'tenant', label: 'From tenants', match: ['Tenant'] }, { key: 'new', label: 'From new contacts', match: ['New contact'] }],
    fields: [], read: OFFICE, write: [],
    detail: async (db, ctx, r) => ({
      facts: [{ label: 'WhatsApp', value: `+${r.phone}` }],
      sections: [await table(db, 'Conversation, newest first', undefined, [{ key: 'who', label: 'From', type: 'text' }, { key: 'body', label: 'Message', type: 'text' }, { key: 'created_at', label: 'When', type: 'datetime' }],
        `SELECT * FROM (SELECT 'Contact' AS who, body, created_at FROM inbound_messages WHERE company_id = $1 AND phone = $2 UNION ALL SELECT 'Us', body, created_at FROM outbox WHERE company_id = $1 AND phone = $2) m ORDER BY created_at DESC LIMIT 100`, [ctx.companyId, r.phone])],
    }),
  },
  {
    key: 'users', title: 'Users and roles', one: 'user', table: 'users', view: 'v_users', name: 'name', status: 'status',
    columns: [{ key: 'name', label: 'User', type: 'text', sub: 'email' }, { key: 'role', label: 'Role', type: 'text' }, { key: 'phone', label: 'Phone', type: 'text' }, { key: 'last_login_at', label: 'Last sign-in', type: 'datetime' }, { key: 'status', label: 'Status', type: 'chip' }],
    search: ['name', 'email', 'phone'], filters: [{ key: 'role', label: 'Role' }], sort: 'name',
    cards: [{ key: 'all', label: 'All users' }, { key: 'active', label: 'Active', match: ['Active'] }, { key: 'blocked', label: 'Blocked', match: ['Blocked'] }],
    fields: [{ key: 'name', label: 'Name', type: 'text', required: true }, { key: 'email', label: 'Email', type: 'email', required: true }, { key: 'phone', label: 'Phone', type: 'phone' }, { key: 'role', label: 'Role', type: 'select', options: ALL, required: true, default: 'Leasing agent' }, { key: 'password', label: 'Password', type: 'password', help: 'At least 10 characters. Leave empty to keep the current one.' }, { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Blocked'], required: true, default: 'Active' }],
    read: ['Admin'], write: ['Admin'],
    prepare: async (db, ctx, { password, ...rest }, existing) => {
      if (!existing && !password) throw new BadRequestException('Give the new user a password.');
      if (existing?.id === ctx.userId && ((rest.role && rest.role !== 'Admin') || rest.status === 'Blocked')) throw new BadRequestException('You cannot take away your own access.');
      return password ? { ...rest, password_hash: await hash(password) } : rest;
    },
    updated: async (db, _c, b, a) => { if (a.status === 'Blocked' || a.role !== b.role || a.password_changed) await db.query('DELETE FROM sessions WHERE user_id = $1', [a.id]); },
    beforeDelete: async (db, ctx, r) => { if (r.id === ctx.userId) throw new BadRequestException('You cannot delete yourself.'); await db.query('DELETE FROM sessions WHERE user_id = $1', [r.id]); },
  },
];
export const RESOURCE = new Map(RESOURCES.map((r) => [r.key, r]));
