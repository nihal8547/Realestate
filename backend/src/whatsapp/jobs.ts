import { approveInvoice, day, invoiceInstallment, money } from '../billing/billing.js';
import { pool, tx, type Row } from '../db/db.js';
import { RESOURCES } from '../resources/definitions.js';
import { queueMessage } from './outbox.js';
import { write, writeOffice } from './templates.js';

/** Every job can run many times a day, or after days offline, without sending anything twice. */
export const JOBS: Record<string, (c: Row) => Promise<number>> = {
  /** Makes rent invoices for instalments that fall due soon. They wait for approval unless Settings says otherwise. */
  'rent-invoices': async (c) => {
    const due = (await pool.query(`SELECT s.id FROM installments s JOIN leases l ON l.id = s.lease_id
      WHERE s.company_id = $1 AND s.deleted_at IS NULL AND s.invoice_id IS NULL AND l.state = 'Active' AND l.deleted_at IS NULL AND s.due_date <= $2::date + $3::int ORDER BY s.due_date`, [c.id, c.today, c.invoice_days_before])).rows;
    let n = 0;
    for (const { id } of due) {
      try {
        await tx(async (db) => {
          const invoice = await invoiceInstallment(db, c.id, id);
          if (c.auto_approve_rent_invoices) await approveInvoice(db, { userId: null, companyId: c.id, role: 'Admin', name: 'System' }, invoice);
        });
        n++;
      } catch (e) { console.error(`Instalment ${id}:`, e instanceof Error ? e.message : e); }
    }
    return n;
  },

  /** May run every hour. Settings say from what time, how early and how often. */
  'rent-reminders': async (c) => {
    if (c.clock < c.send_from) return 0;
    const open = (await pool.query(`SELECT i.id, i.no, i.due_date, i.balance, i.unit, t.id AS tenant_id, t.name, t.phone, $2::date - i.due_date AS late,
        (SELECT max(o.created_at) FROM outbox o WHERE o.company_id = i.company_id AND o.ref = i.no AND o.type = 'Rent overdue') > now() - make_interval(days => $4::int) + interval '12 hours' AS told
      FROM v_invoices i JOIN tenants t ON t.id = i.tenant_id WHERE i.company_id = $1 AND i.deleted_at IS NULL AND i.balance > 0 AND i.due_date <= $2::date + $3::int`, [c.id, c.today, c.remind_days_before, c.overdue_every_days])).rows;
    let n = 0;
    for (const i of open) {
      const [key, type, stage] = i.late < 0 ? ['rent_before', 'Rent reminder', 'before'] as const : i.late === 0 ? ['rent_due', 'Rent due today', 'due'] as const : ['rent_overdue', 'Rent overdue', `late:${c.today}`] as const;
      if (i.late > 0 && i.told) continue;
      if (await queueMessage(pool, { companyId: c.id, automation: key, tenantId: i.tenant_id, name: i.name, phone: i.phone, type, ref: i.no, dedupe: `rent:${i.id}:${stage}`,
        ...write(c, key, { tenant: i.name, amount: `${c.currency} ${money(i.balance)}`, number: i.no, unit: i.unit ? `unit ${i.unit}` : '', due_date: day(i.due_date) }) })) n++;
    }
    return n;
  },

  'lease-alerts': async (c) => {
    if (c.clock < c.send_from) return 0;
    let n = 0;
    const ending = (await pool.query(`SELECT l.id, l.no, l.unit, l.property, l.end_date, l.end_date - $2::date AS days, t.id AS tenant_id, t.name, t.phone FROM v_leases l JOIN tenants t ON t.id = l.tenant_id
      WHERE l.company_id = $1 AND l.state = 'Active' AND l.deleted_at IS NULL AND l.end_date - $2::date BETWEEN 0 AND 60`, [c.id, c.today])).rows;
    for (const l of ending) {
      if (await queueMessage(pool, { companyId: c.id, automation: 'lease_expiry', tenantId: l.tenant_id, name: l.name, phone: l.phone, type: 'Lease expiry notice', ref: l.no, dedupe: `expiry:${l.id}:${l.days <= 30 ? 30 : 60}`,
        ...write(c, 'lease_expiry', { tenant: l.name, unit: `unit ${l.unit}`, property: l.property, end_date: day(l.end_date) }) })) n++;
    }
    const unregistered = (await pool.query(`SELECT id, no, tenant, unit, register_by, register_by - $2::date AS days FROM v_leases
      WHERE company_id = $1 AND state = 'Active' AND deleted_at IS NULL AND registered_on IS NULL AND register_by - $2::date BETWEEN 0 AND 30`, [c.id, c.today])).rows;
    for (const l of unregistered) {
      if (await queueMessage(pool, { companyId: c.id, automation: 'registration', name: 'Office', phone: c.office_phone, type: 'Lease registration alert', ref: l.no, dedupe: `registration:${l.id}:${l.days <= 7 ? 7 : 30}`,
        ...writeOffice(`Lease ${l.no} (${l.tenant}, unit ${l.unit}) is not registered yet. The last day is ${day(l.register_by)}.`) })) n++;
    }
    return n;
  },

  /** Removes records that have been in Trash for 30 days, unless another record still needs them. */
  'empty-trash': async (c) => {
    let n = 0;
    for (const r of RESOURCES.filter((x) => !x.noDelete)) {
      const old = (await pool.query(`SELECT id FROM ${r.table} WHERE company_id = $1 AND deleted_at < now() - interval '30 days'`, [c.id])).rows;
      for (const { id } of old) {
        try { await pool.query(`DELETE FROM ${r.table} WHERE id = $1`, [id]); n++; } catch (e: any) { if (e.code !== '23503') throw e; }
      }
    }
    await pool.query("DELETE FROM files WHERE company_id = $1 AND deleted_at < now() - interval '30 days'", [c.id]);
    for (const r of RESOURCES.filter((x) => x.files)) await pool.query(`DELETE FROM files f WHERE f.company_id = $1 AND f.resource = $2 AND NOT EXISTS (SELECT 1 FROM ${r.table} x WHERE x.id = f.record_id)`, [c.id, r.key]);
    return n;
  },
};

export async function runJob(name: string) {
  const companies = (await pool.query('SELECT *, company_today(id) AS today, (now() AT TIME ZONE timezone)::time AS clock FROM companies ORDER BY id')).rows;
  let count = 0;
  for (const c of companies) count += await JOBS[name](c);
  return { job: name, count };
}
