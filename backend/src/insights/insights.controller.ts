import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { z } from 'zod';
import { User } from '../auth/auth.js';
import { one, pool } from '../db/db.js';
import { RESOURCE } from '../resources/definitions.js';
import { normalizePhone } from '../resources/phone.js';
import type { Column, Ctx, Role } from '../resources/types.js';
import { mailReady } from '../mail.js';
import { AUTOMATIONS } from '../whatsapp/outbox.js';
import { appUrl, CLOUD_TEMPLATES, TEXTS, type TextKey, unknownPlaceholders } from '../whatsapp/templates.js';

const only = (u: Ctx, roles: Role[]) => { if (!roles.includes(u.role)) throw new ForbiddenException('Your role cannot do this.'); };
const all = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows;
/** Money is kept with two decimals, so currencies with three are not offered. */
const CURRENCIES = ['QAR', 'AED', 'SAR', 'INR', 'USD', 'EUR', 'GBP'] as const;
const prefix = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/);
const text = (max: number) => z.string().trim().max(max);
const isDate = (s?: string): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

interface Report { title: string; note?: string; columns: Column[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> }
const sum = (rows: Record<string, any>[], key: string) => Math.round(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0) * 100) / 100;

@Controller('api')
export class InsightsController {
  @Get('dashboard')
  async dashboard(@User() u: Ctx, @Query('month') m?: string) {
    only(u, ['Admin', 'Property manager', 'Leasing agent', 'Accountant']);
    const c = [u.companyId];
    const { today } = (await one(pool, 'SELECT company_today($1) AS today', c))!;
    const month = typeof m === 'string' && isDate(`${m}-01`) && m >= '2000-01' ? `${m}-01` : `${today.slice(0, 7)}-01`;
    const can = (key: string) => RESOURCE.get(key)!.read.includes(u.role);
    const kpis = (await one(pool, `SELECT company_today($1) AS today,
      (SELECT coalesce(sum(balance), 0) FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL) AS to_collect,
      (SELECT coalesce(sum(balance), 0) FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL AND status = 'Overdue') AS overdue,
      (SELECT coalesce(sum(amount), 0) FROM payments WHERE company_id = $1 AND state = 'Approved' AND deleted_at IS NULL AND date >= $2::date AND date < $2::date + interval '1 month') AS collected,
      (SELECT count(*) FROM invoices WHERE company_id = $1 AND state = 'Pending approval' AND deleted_at IS NULL) AS invoices_pending,
      (SELECT count(*) FROM payments WHERE company_id = $1 AND state = 'Pending approval' AND deleted_at IS NULL) AS payments_pending,
      (SELECT count(*) FROM v_units WHERE company_id = $1 AND deleted_at IS NULL) AS units,
      (SELECT count(*) FROM v_units WHERE company_id = $1 AND deleted_at IS NULL AND status = 'Occupied') AS occupied,
      (SELECT count(*) FROM maintenance_requests WHERE company_id = $1 AND deleted_at IS NULL AND status NOT IN ('Completed', 'Cancelled')) AS maintenance,
      (SELECT count(*) FROM maintenance_requests WHERE company_id = $1 AND deleted_at IS NULL AND status NOT IN ('Completed', 'Cancelled') AND priority = 'High') AS maintenance_high,
      (SELECT count(*) FROM v_follow_ups WHERE company_id = $1 AND deleted_at IS NULL AND status IN ('Today', 'Overdue')) AS follow_ups,
      (SELECT count(*) FROM outbox WHERE company_id = $1 AND status = 'Failed') AS failed_messages`, [u.companyId, month]))!;
    const months = can('invoices') ? await all(`SELECT to_char(m, 'YYYY-MM') AS month,
        coalesce(sum(CASE WHEN a.type = 'Income' THEN l.credit - l.debit END), 0) AS income, coalesce(sum(CASE WHEN a.type = 'Expense' THEN l.debit - l.credit END), 0) AS expenses
      FROM generate_series($2::date - interval '5 months', $2::date, interval '1 month') m
      LEFT JOIN journal_entries e ON e.company_id = $1 AND e.date >= m AND e.date < m + interval '1 month'
      LEFT JOIN journal_lines l ON l.entry_id = e.id LEFT JOIN accounts a ON a.id = l.account_id GROUP BY m ORDER BY m`, [u.companyId, month]) : null;
    if (!can('invoices')) for (const k of ['to_collect', 'overdue', 'collected', 'invoices_pending', 'payments_pending']) delete kpis[k];
    return {
      month: month.slice(0, 7), kpis, months,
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
  async report(@User() u: Ctx, @Param('name') name: string, @Query('from') f?: string, @Query('to') t?: string, @Query('property') p?: string, @Query('owner') o?: string): Promise<Report & { from: string; to: string; choices: Record<string, { id: number; name: string }[]> }> {
    only(u, ['Admin', 'Property manager', 'Accountant']);
    const { today, start } = (await one(pool, 'SELECT company_today($1) AS today, financial_year_start AS start FROM companies WHERE id = $1', [u.companyId]))!;
    const from = isDate(f) ? f : `${Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < start ? 1 : 0)}-${String(start).padStart(2, '0')}-01`;
    const to = isDate(t) ? t : today;
    if (from > to) throw new BadRequestException('The start date must be before the end date.');
    const pick = (v: unknown) => (typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : null);
    const report = await this.build(name, u.companyId, from, to, pick(p), pick(o));
    // The trial balance is for the whole company, so it has no filter.
    const choices: Record<string, { id: number; name: string }[]> = {};
    if (name !== 'trial-balance') choices.property = await all('SELECT id, name FROM properties WHERE company_id = $1 AND deleted_at IS NULL ORDER BY name LIMIT 500', [u.companyId]) as never;
    if (name === 'owner-statement') choices.owner = await all('SELECT id, name FROM owners WHERE company_id = $1 AND deleted_at IS NULL ORDER BY name LIMIT 500', [u.companyId]) as never;
    return { from, to, choices, ...report };
  }

  private async build(name: string, id: number, from: string, to: string, property: number | null, owner: number | null): Promise<Report> {
    if (name === 'profit-and-loss') {
      const rows = await all(`SELECT a.type, a.name, sum(CASE WHEN a.type = 'Income' THEN l.credit - l.debit ELSE l.debit - l.credit END) AS amount
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.date BETWEEN $2 AND $3 AND a.type IN ('Income', 'Expense') AND ($4::bigint IS NULL OR e.property_id = $4) GROUP BY a.type, a.name, a.code HAVING sum(l.debit - l.credit) <> 0 ORDER BY a.type DESC, a.code`, [id, from, to, property]);
      const income = sum(rows.filter((r) => r.type === 'Income'), 'amount'), expense = sum(rows.filter((r) => r.type === 'Expense'), 'amount');
      return { title: 'Profit and loss', note: 'Rent of managed properties belongs to their owners, so only the management fee is counted here.', columns: [{ key: 'type', label: 'Type', type: 'text' }, { key: 'name', label: 'Account', type: 'text' }, { key: 'amount', label: 'Amount', type: 'money' }], rows, totals: { type: 'Net profit', amount: Math.round((income - expense) * 100) / 100 } };
    }
    if (name === 'trial-balance') {
      const rows = await all(`SELECT a.code, a.name, a.type, greatest(sum(l.debit) - sum(l.credit), 0) AS debit, greatest(sum(l.credit) - sum(l.debit), 0) AS credit
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.company_id = $1 AND e.date <= $2 GROUP BY a.id ORDER BY a.code`, [id, to]);
      return { title: 'Trial balance', note: 'Balances up to the end date.', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'name', label: 'Account', type: 'text' }, { key: 'type', label: 'Type', type: 'text' }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }], rows, totals: { code: 'Total', debit: sum(rows, 'debit'), credit: sum(rows, 'credit') } };
    }
    if (name === 'unpaid-rent') {
      const rows = await all(`SELECT tenant, string_agg(DISTINCT unit, ', ') AS unit, sum(balance) FILTER (WHERE late <= 0) AS not_due, sum(balance) FILTER (WHERE late BETWEEN 1 AND 30) AS d30,
          sum(balance) FILTER (WHERE late BETWEEN 31 AND 60) AS d60, sum(balance) FILTER (WHERE late > 60) AS older, sum(balance) AS total
        FROM (SELECT *, company_today($1) - due_date AS late FROM v_invoices WHERE company_id = $1 AND deleted_at IS NULL AND balance > 0 AND ($2::bigint IS NULL OR property_id = $2)) i GROUP BY tenant_id, tenant ORDER BY total DESC`, [id, property]);
      return { title: 'Unpaid rent by age', note: 'As it stands today.', columns: [{ key: 'tenant', label: 'Tenant', type: 'text' }, { key: 'unit', label: 'Unit', type: 'text' }, { key: 'not_due', label: 'Not due yet', type: 'money' }, { key: 'd30', label: '1 to 30 days', type: 'money' }, { key: 'd60', label: '31 to 60 days', type: 'money' }, { key: 'older', label: 'Over 60 days', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }], rows, totals: { tenant: 'Total', ...Object.fromEntries(['not_due', 'd30', 'd60', 'older', 'total'].map((k) => [k, sum(rows, k)])) } };
    }
    if (name === 'owner-statement') {
      const part = (p: string, sign: string) => `coalesce(sum(${sign}) FILTER (WHERE e.date >= $2 AND l.part = '${p}'), 0)`;
      const rows = await all(`SELECT o.name AS owner, coalesce(p.name, 'Payouts') AS property, coalesce(sum(l.credit - l.debit) FILTER (WHERE e.date < $2), 0) AS opening,
          ${part('Rent', 'l.credit - l.debit')} AS rent, ${part('Expense', 'l.debit - l.credit')} AS expenses, ${part('Fee', 'l.debit - l.credit')} AS fee, ${part('Payout', 'l.debit - l.credit')} AS paid, sum(l.credit - l.debit) AS closing
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id JOIN owners o ON o.id = l.owner_id LEFT JOIN properties p ON p.id = e.property_id
        WHERE e.company_id = $1 AND a.system_key = 'owner_payable' AND e.date <= $3 AND ($4::bigint IS NULL OR e.property_id = $4) AND ($5::bigint IS NULL OR l.owner_id = $5)
        GROUP BY o.id, o.name, p.id, p.name ORDER BY o.name, o.id, p.name NULLS LAST`, [id, from, to, property, owner]);
      const cols = ['opening', 'rent', 'expenses', 'fee', 'paid', 'closing'];
      return { title: 'Owner statement', note: 'Rent and repairs the tenants paid, less expenses, the management fee and payouts. Deposits are left out. Due at the end is what you still owe the owner.', columns: [{ key: 'owner', label: 'Owner', type: 'text' }, { key: 'property', label: 'Property', type: 'text' }, { key: 'opening', label: 'Due at the start', type: 'money' }, { key: 'rent', label: 'Received', type: 'money' }, { key: 'expenses', label: 'Expenses', type: 'money' }, { key: 'fee', label: 'Management fee', type: 'money' }, { key: 'paid', label: 'Paid to owner', type: 'money' }, { key: 'closing', label: 'Due at the end', type: 'money' }], rows, totals: { owner: 'Total', ...Object.fromEntries(cols.map((k) => [k, sum(rows, k)])) } };
    }
    throw new NotFoundException('Unknown report.');
  }

  @Get('settings')
  async settings(@User() u: Ctx) {
    only(u, ['Admin']);
    const c = (await one(pool, 'SELECT name, address, cr_number, office_phone, currency, timezone, vat_enabled, vat_rate, bank_details, whatsapp_instance, auto_approve_rent_invoices, invoice_days_before, automations, message_templates, remind_days_before, overdue_every_days, send_from, financial_year_start, invoice_prefix, receipt_prefix, portal_enabled, whatsapp_mode, (EXISTS (SELECT 1 FROM invoices WHERE company_id = companies.id) OR EXISTS (SELECT 1 FROM expenses WHERE company_id = companies.id)) AS currency_fixed FROM companies WHERE id = $1', [u.companyId]))!;
    const { message_templates: own, ...rest } = c;
    return { ...rest, send_from: c.send_from.slice(0, 5), currencies: CURRENCIES, portal: appUrl() ? `${appUrl()}/portal` : null, mailReady: mailReady(), cloudTemplates: CLOUD_TEMPLATES,
      texts: Object.entries(TEXTS).map(([key, t]) => ({ key, label: t.label, text: own[key] ?? t.text, normal: t.text, keys: t.keys })), automations: AUTOMATIONS.map((a) => ({ ...a, on: c.automations[a.key] ?? true })), assistantReady: Boolean(process.env.ANTHROPIC_API_KEY) };
  }

  @Patch('settings')
  async save(@User() u: Ctx, @Body() body: unknown) {
    only(u, ['Admin']);
    const parsed = z.object({
      name: text(200).min(1), address: text(500), cr_number: text(100), office_phone: text(40).transform(normalizePhone).refine((p) => p === '' || /^\d{8,15}$/.test(p)),
      vat_enabled: z.boolean(), vat_rate: z.coerce.number().min(0).max(100), bank_details: text(1000), whatsapp_instance: text(100).transform((s) => s || null),
      auto_approve_rent_invoices: z.boolean(), invoice_days_before: z.coerce.number().int().min(0).max(60),
      remind_days_before: z.coerce.number().int().min(0).max(30), overdue_every_days: z.coerce.number().int().min(1).max(60), send_from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), financial_year_start: z.coerce.number().int().min(1).max(12),
      invoice_prefix: prefix, receipt_prefix: prefix, portal_enabled: z.boolean(), whatsapp_mode: z.enum(['QR code', 'Cloud API']), currency: z.enum(CURRENCIES),
      texts: z.partialRecord(z.enum(Object.keys(TEXTS) as [TextKey, ...TextKey[]]), text(1000)),
      automations: z.partialRecord(z.enum(AUTOMATIONS.map((a) => a.key) as [string, ...string[]]), z.boolean()),
    }).partial().safeParse(body);
    if (!parsed.success) throw new BadRequestException(`Check the field ${String(parsed.error.issues[0].path[0]).replaceAll('_', ' ')}.`);
    const { automations, texts, ...rest } = parsed.data;
    if (rest.currency) {
      const now = await one(pool, 'SELECT currency, EXISTS (SELECT 1 FROM invoices WHERE company_id = c.id) OR EXISTS (SELECT 1 FROM expenses WHERE company_id = c.id) AS used FROM companies c WHERE id = $1', [u.companyId]);
      if (now!.used && now!.currency !== rest.currency) throw new BadRequestException('The currency cannot be changed once there are invoices or expenses.');
    }
    if (rest.invoice_prefix && rest.invoice_prefix === rest.receipt_prefix) throw new BadRequestException('Invoices and receipts need different letters in front of the number.');
    for (const [key, value] of Object.entries(texts ?? {})) {
      const wrong = unknownPlaceholders(key as TextKey, value);
      if (wrong.length) throw new BadRequestException(`{${wrong[0]}} cannot be used in "${TEXTS[key as TextKey].label}".`);
    }
    const cols = Object.keys(rest);
    if (cols.length) await pool.query(`UPDATE companies SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [u.companyId, ...Object.values(rest)]);
    // An empty text, or the usual one, goes back to the usual wording.
    for (const [key, value] of Object.entries(texts ?? {})) await pool.query("UPDATE companies SET message_templates = CASE WHEN $3 = '' THEN message_templates - $2 ELSE message_templates || jsonb_build_object($2::text, $3::text) END WHERE id = $1", [u.companyId, key, value === TEXTS[key as TextKey].text ? '' : value]);
    if (automations) await pool.query('UPDATE companies SET automations = automations || $2 WHERE id = $1', [u.companyId, automations]);
    return { message: 'Saved.' };
  }
}
