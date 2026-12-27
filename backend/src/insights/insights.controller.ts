import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { z } from 'zod';
import { User } from '../auth/auth.js';
import { one, pool } from '../db/db.js';
import { RESOURCE } from '../resources/definitions.js';
import { normalizePhone } from '../resources/phone.js';
import type { Column, Ctx, Role } from '../resources/types.js';
import { AUTOMATIONS } from '../whatsapp/outbox.js';

const only = (u: Ctx, roles: Role[]) => { if (!roles.includes(u.role)) throw new ForbiddenException('Your role cannot do this.'); };
const all = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows;
const text = (max: number) => z.string().trim().max(max);
const isDate = (s?: string): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

interface Report { title: string; note?: string; columns: Column[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> }
const sum = (rows: Record<string, any>[], key: string) => Math.round(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0) * 100) / 100;

@Controller('api')
export class InsightsController {
  @Get('dashboard')
  async dashboard(@User() u: Ctx) {
    only(u, ['Admin', 'Property manager', 'Leasing agent', 'Accountant']);
    const c = [u.companyId];
    const can = (key: string) => RESOURCE.get(key)!.read.includes(u.role);
    const kpis = (await one(pool, `SELECT company_today($1) AS today,
      (SELECT coalesce(sum(balance), 0) FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL) AS to_collect,
      (SELECT coalesce(sum(balance), 0) FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL AND status = 'Overdue') AS overdue,
      (SELECT coalesce(sum(amount), 0) FROM payments WHERE company_id = $1 AND state = 'Approved' AND deleted_at IS NULL AND date_trunc('month', date) = date_trunc('month', company_today($1))) AS collected,
      (SELECT count(*) FROM invoices WHERE company_id = $1 AND state = 'Pending approval' AND deleted_at IS NULL) AS invoices_pending,
      (SELECT count(*) FROM payments WHERE company_id = $1 AND state = 'Pending approval' AND deleted_at IS NULL) AS payments_pending,
      (SELECT count(*) FROM v_units WHERE company_id = $1 AND deleted_at IS NULL) AS units,
      (SELECT count(*) FROM v_units WHERE company_id = $1 AND deleted_at IS NULL AND status = 'Occupied') AS occupied,
      (SELECT count(*) FROM maintenance_requests WHERE company_id = $1 AND deleted_at IS NULL AND status NOT IN ('Completed', 'Cancelled')) AS maintenance,
      (SELECT count(*) FROM maintenance_requests WHERE company_id = $1 AND deleted_at IS NULL AND status NOT IN ('Completed', 'Cancelled') AND priority = 'High') AS maintenance_high,
      (SELECT count(*) FROM v_follow_ups WHERE company_id = $1 AND deleted_at IS NULL AND status IN ('Today', 'Overdue')) AS follow_ups,
      (SELECT count(*) FROM outbox WHERE company_id = $1 AND status = 'Failed') AS failed_messages`, c))!;
    const months = can('invoices') ? await all(`SELECT to_char(m, 'YYYY-MM') AS month,
        coalesce(sum(CASE WHEN a.type = 'Income' THEN l.credit - l.debit END), 0) AS income, coalesce(sum(CASE WHEN a.type = 'Expense' THEN l.debit - l.credit END), 0) AS expenses
      FROM generate_series(date_trunc('month', company_today($1)) - interval '5 months', date_trunc('month', company_today($1)), interval '1 month') m
      LEFT JOIN journal_entries e ON e.company_id = $1 AND e.date >= m AND e.date < m + interval '1 month'
      LEFT JOIN journal_lines l ON l.entry_id = e.id LEFT JOIN accounts a ON a.id = l.account_id GROUP BY m ORDER BY m`, c) : null;
    if (!can('invoices')) for (const k of ['to_collect', 'overdue', 'collected', 'invoices_pending', 'payments_pending']) delete kpis[k];
    return {
      kpis, months,
      overdue: can('invoices') ? await all("SELECT id, no, tenant, unit, due_date, balance FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL AND status = 'Overdue' ORDER BY balance DESC LIMIT 6", c) : null,
      followUps: can('follow-ups') ? await all("SELECT id, enquiry_id, enquiry, task, date, time, status FROM v_follow_ups WHERE company_id = $1 AND deleted_at IS NULL AND NOT done ORDER BY date, time LIMIT 6", c) : null,
      leases: await all("SELECT id, tenant, unit, end_date FROM v_leases WHERE company_id = $1 AND deleted_at IS NULL AND status IN ('Expiring soon', 'Expired') ORDER BY end_date LIMIT 6", c),
    };
  }

  /** The search box at the top of every page. */
  @Get('search')
  async search(@User() u: Ctx, @Query('q') q: unknown) {
    if (typeof q !== 'string' || q.trim().length < 2) return [];
    const like = `%${q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
    const out: unknown[] = [];
    for (const [key, sub] of [['tenants', "coalesce(unit, phone)"], ['units', 'property'], ['invoices', 'tenant'], ['leases', 'tenant'], ['enquiries', 'phone'], ['maintenance', 'title']] as const) {
      const r = RESOURCE.get(key)!;
      if (!r.read.includes(u.role)) continue;
      const params: unknown[] = [u.companyId, like];
      const scope = r.scope?.(u);
      if (scope) params.push(scope.param);
      out.push(...await all(`SELECT '${key}' AS resource, '${r.title}' AS page, id, ${r.name} AS label, ${sub} AS sub FROM ${r.view}
        WHERE company_id = $1 AND deleted_at IS NULL AND concat_ws(' ', ${r.search.join(', ')}) ILIKE $2 ${scope ? `AND ${scope.sql} $3` : ''} ORDER BY id DESC LIMIT 5`, params));
    }
    return out;
  }

  @Get('reports/:name')
  async report(@User() u: Ctx, @Param('name') name: string, @Query('from') f?: string, @Query('to') t?: string): Promise<Report & { from: string; to: string }> {
    only(u, ['Admin', 'Property manager', 'Accountant']);
    const { today } = (await one(pool, 'SELECT company_today($1) AS today', [u.companyId]))!;
    const from = isDate(f) ? f : `${today.slice(0, 4)}-01-01`;
    const to = isDate(t) ? t : today;
    if (from > to) throw new BadRequestException('The start date must be before the end date.');
    return { from, to, ...(await this.build(name, u.companyId, from, to)) };
  }

  private async build(name: string, id: number, from: string, to: string): Promise<Report> {
    if (name === 'profit-and-loss') {
      const rows = await all(`SELECT a.type, a.name, sum(CASE WHEN a.type = 'Income' THEN l.credit - l.debit ELSE l.debit - l.credit END) AS amount
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.date BETWEEN $2 AND $3 AND a.type IN ('Income', 'Expense') GROUP BY a.type, a.name, a.code ORDER BY a.type DESC, a.code`, [id, from, to]);
      const income = sum(rows.filter((r) => r.type === 'Income'), 'amount'), expense = sum(rows.filter((r) => r.type === 'Expense'), 'amount');
      return { title: 'Profit and loss', columns: [{ key: 'type', label: 'Type', type: 'text' }, { key: 'name', label: 'Account', type: 'text' }, { key: 'amount', label: 'Amount', type: 'money' }], rows, totals: { type: 'Net profit', amount: Math.round((income - expense) * 100) / 100 } };
    }
    if (name === 'trial-balance') {
      const rows = await all(`SELECT a.code, a.name, a.type, greatest(sum(l.debit) - sum(l.credit), 0) AS debit, greatest(sum(l.credit) - sum(l.debit), 0) AS credit
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.company_id = $1 AND e.date <= $2 GROUP BY a.id ORDER BY a.code`, [id, to]);
      return { title: 'Trial balance', note: 'Balances up to the end date.', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'name', label: 'Account', type: 'text' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }], rows, totals: { code: 'Total', debit: sum(rows, 'debit'), credit: sum(rows, 'credit') } };
    }
    if (name === 'unpaid-rent') {
      const rows = await all(`SELECT tenant, string_agg(DISTINCT unit, ', ') AS unit, sum(balance) FILTER (WHERE late <= 0) AS not_due, sum(balance) FILTER (WHERE late BETWEEN 1 AND 30) AS d30,
          sum(balance) FILTER (WHERE late BETWEEN 31 AND 60) AS d60, sum(balance) FILTER (WHERE late > 60) AS older, sum(balance) AS total
        FROM (SELECT *, company_today($1) - due_date AS late FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL AND balance > 0) i GROUP BY tenant_id, tenant ORDER BY total DESC`, [id]);
      return { title: 'Unpaid rent by age', note: 'As it stands today.', columns: [{ key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'unit', label: 'Unit', type: 'text' }, { key: 'not_due', label: 'Not due yet', type: 'money' }, { key: 'd30', label: '1 to 30 days', type: 'money' }, { key: 'd60', label: '31 to 60 days', type: 'money' }, { key: 'older', label: 'Over 60 days', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }], rows, totals: { tenant: 'Total', ...Object.fromEntries(['not_due', 'd30', 'd60', 'older', 'total'].map((k) => [k, sum(rows, k)])) } };
    }
    if (name === 'owner-statement') {
      const rows = await all(`SELECT coalesce(o.name, 'No owner') AS owner, p.name AS property, r.rent, x.expenses, round(r.rent * coalesce(o.management_fee, 0) / 100, 2) AS fee,
          r.rent - x.expenses - round(r.rent * coalesce(o.management_fee, 0) / 100, 2) AS payable
        FROM properties p LEFT JOIN owners o ON o.id = p.owner_id
        CROSS JOIN LATERAL (SELECT coalesce(sum(y.amount), 0) AS rent FROM payments y JOIN invoices i ON i.id = y.invoice_id JOIN units u ON u.id = i.unit_id WHERE u.property_id = p.id AND i.kind <> 'Deposit' AND y.state = 'Approved' AND y.date BETWEEN $2 AND $3) r
        CROSS JOIN LATERAL (SELECT coalesce(sum(amount), 0) AS expenses FROM expenses e WHERE e.property_id = p.id AND e.state <> 'Void' AND e.date BETWEEN $2 AND $3) x
        WHERE p.company_id = $1 AND p.deleted_at IS NULL ORDER BY 1, 2`, [id, from, to]);
      return { title: 'Owner statement', note: 'Rent received in the period, less expenses and the management fee. Deposits are left out.', columns: [{ key: 'owner', label: 'Owner', type: 'text' }, { key: 'property', label: 'Property', type: 'text' }, { key: 'rent', label: 'Rent received', type: 'money' }, { key: 'expenses', label: 'Expenses', type: 'money' }, { key: 'fee', label: 'Management fee', type: 'money' }, { key: 'payable', label: 'Due to owner', type: 'money' }], rows, totals: { owner: 'Total', ...Object.fromEntries(['rent', 'expenses', 'fee', 'payable'].map((k) => [k, sum(rows, k)])) } };
    }
    throw new NotFoundException('Unknown report.');
  }

  @Get('settings')
  async settings(@User() u: Ctx) {
    only(u, ['Admin']);
    const c = (await one(pool, 'SELECT name, address, cr_number, office_phone, currency, timezone, vat_enabled, vat_rate, bank_details, whatsapp_instance, auto_approve_rent_invoices, invoice_days_before, automations FROM companies WHERE id = $1', [u.companyId]))!;
    return { ...c, automations: AUTOMATIONS.map((a) => ({ ...a, on: c.automations[a.key] ?? true })), assistantReady: Boolean(process.env.ANTHROPIC_API_KEY) };
  }

  @Patch('settings')
  async save(@User() u: Ctx, @Body() body: unknown) {
    only(u, ['Admin']);
    const parsed = z.object({
      name: text(200).min(1), address: text(500), cr_number: text(100), office_phone: text(40).transform(normalizePhone).refine((p) => p === '' || /^\d{8,15}$/.test(p)),
      vat_enabled: z.boolean(), vat_rate: z.coerce.number().min(0).max(100), bank_details: text(1000), whatsapp_instance: text(100).transform((s) => s || null),
      auto_approve_rent_invoices: z.boolean(), invoice_days_before: z.coerce.number().int().min(0).max(60),
      automations: z.partialRecord(z.enum(AUTOMATIONS.map((a) => a.key) as [string, ...string[]]), z.boolean()),
    }).partial().safeParse(body);
    if (!parsed.success) throw new BadRequestException(`Check the field ${String(parsed.error.issues[0].path[0]).replaceAll('_', ' ')}.`);
    const { automations, ...rest } = parsed.data;
    const cols = Object.keys(rest);
    if (cols.length) await pool.query(`UPDATE companies SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [u.companyId, ...Object.values(rest)]);
    if (automations) await pool.query('UPDATE companies SET automations = automations || $2 WHERE id = $1', [u.companyId, automations]);
    return { message: 'Saved.' };
  }
}
