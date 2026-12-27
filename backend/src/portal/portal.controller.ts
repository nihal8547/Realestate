import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, NotFoundException, Param, ParseIntPipe, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { raise } from '../alerts.js';
import { Portal, PORTAL_COOKIE, Public, readCookie, SignedTenant, type Tenant } from '../auth/auth.js';
import { sha, sign } from '../auth/hash.js';
import { checkPayable, documentNo, money } from '../billing/billing.js';
import { one, pool, tx, type Row } from '../db/db.js';
import { pdf, readUpload, saveFile, sendFile } from '../documents/files.js';
import { invoicePdf, receiptPdf } from '../documents/pdf.js';
import { Limit, tooMany } from '../limits.js';
import { MAINTENANCE_CATEGORIES } from '../resources/definitions.js';
import { normalizePhone } from '../resources/phone.js';
import { addRequest } from '../resources/requests.js';
import { nudge } from '../whatsapp/nudge.js';
import { queueMessage } from '../whatsapp/outbox.js';

const DAYS = 30;
const CODE_MINUTES = 10;
const TRIES = 5;
export const MASK = '••••••';
const all = async (sql: string, params: unknown[]) => (await pool.query(sql, params)).rows;
const phoneOf = (v: unknown) => {
  const phone = typeof v === 'string' ? normalizePhone(v.slice(0, 40)) : '';
  if (!/^\d{8,15}$/.test(phone)) throw new BadRequestException('Enter your WhatsApp number with the country code, such as +974 5000 0000.');
  return phone;
};

/**
 * The tenant portal. Who the tenant is comes only from their session, never from the request,
 * so changing a number in an address or a body cannot open another tenant's records.
 */
@Portal()
@Controller('api/portal')
export class PortalController {
  private readonly codes = [new Limit(3, 900), new Limit(20, 900)];
  private readonly logins = [new Limit(10, 900), new Limit(40, 900)];
  private readonly uploads = [new Limit(20, 600), new Limit(40, 86_400)]; // the second keeps one tenant from filling the disk
  private readonly requests = new Limit(10, 86_400);
  private readonly cookie = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.COOKIE_SECURE === 'true', path: '/api/portal' };

  /** Sends a code on WhatsApp. A number we do not know gets the same answer, at the same speed. */
  @Public() @Post('code') @HttpCode(200)
  code(@Body() body: { phone?: unknown }, @Req() req: Request) {
    const phone = phoneOf(body?.phone);
    if (![phone, req.ip ?? ''].map((k, i) => this.codes[i].add(k)).every(Boolean)) throw new HttpException('Too many codes were asked for. Wait 15 minutes.', 429);
    void this.sendCodes(phone).catch((e) => console.error('Sign-in code failed:', e instanceof Error ? e.message : e));
    return { message: 'If this number belongs to a tenant, a code is on its way on WhatsApp.' };
  }

  private async sendCodes(phone: string) {
    const tenants = await all('SELECT t.id, t.name, t.company_id, c.name AS company FROM tenants t JOIN companies c ON c.id = t.company_id WHERE t.phone = $1 AND t.deleted_at IS NULL AND c.portal_enabled AND c.whatsapp_instance IS NOT NULL', [phone]);
    for (const t of tenants) {
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      await tx(async (db) => {
        await db.query('DELETE FROM tenant_codes WHERE tenant_id = $1', [t.id]);
        await db.query('INSERT INTO tenant_codes (tenant_id, code_hash, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3::int))', [t.id, sign('code', `${t.id}:${code}`), CODE_MINUTES]);
        await db.query("UPDATE outbox SET status = 'Cancelled', secret_body = NULL WHERE tenant_id = $1 AND status = 'Queued' AND secret_body IS NOT NULL", [t.id]);
        await queueMessage(db, { companyId: t.company_id, tenantId: t.id, name: t.name, phone, type: 'Sign-in code', template: 'erp_code', expires: CODE_MINUTES, secret: code,
          body: `${MASK} is your sign-in code for ${t.company}. It works for ${CODE_MINUTES} minutes. Do not give it to anyone.` });
      });
    }
    if (tenants.length) nudge();
  }

  @Public() @Post('login') @HttpCode(200)
  async login(@Body() body: { phone?: unknown; code?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const phone = phoneOf(body?.phone);
    const code = typeof body.code === 'string' ? body.code.replace(/\s/g, '') : '';
    if (![phone, req.ip ?? ''].map((k, i) => this.logins[i].add(k)).every(Boolean)) throw new HttpException('Too many wrong tries. Wait 15 minutes.', 429);
    // The try is counted in the same step that reads the code, so many guesses at once are all counted.
    const open = (await pool.query(`UPDATE tenant_codes k SET tries = tries + 1 FROM tenants t WHERE t.id = k.tenant_id AND t.phone = $1 AND t.deleted_at IS NULL AND k.expires_at > now() AND k.tries < $2 RETURNING k.id, k.tenant_id, k.code_hash`, [phone, TRIES])).rows;
    const hit = /^\d{6}$/.test(code) && open.find((k) => k.code_hash === sign('code', `${k.tenant_id}:${code}`));
    const used = hit && (await pool.query('DELETE FROM tenant_codes WHERE id = $1 RETURNING id', [hit.id])).rowCount; // works once
    if (!hit || !used) throw new UnauthorizedException('This code is wrong or too old.');
    const token = randomBytes(32).toString('base64url');
    await pool.query('INSERT INTO tenant_sessions VALUES ($1, $2, now() + make_interval(days => $3::int))', [sha(token), hit.tenant_id, DAYS]);
    res.cookie(PORTAL_COOKIE, token, { ...this.cookie, maxAge: DAYS * 86_400_000 });
    return { ok: true };
  }

  @Public() @Post('logout') @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = readCookie(req, PORTAL_COOKIE);
    if (token) await pool.query('DELETE FROM tenant_sessions WHERE token_hash = $1', [sha(token)]);
    res.clearCookie(PORTAL_COOKIE, this.cookie);
    return { ok: true };
  }

  @Get('home')
  async home(@SignedTenant() t: Tenant) {
    const own = [t.id, t.companyId];
    const c = await one(pool, 'SELECT name, currency, office_phone, bank_details, company_today(id) AS today FROM companies WHERE id = $1', [t.companyId]);
    const sums = await one(pool, "SELECT coalesce(sum(balance), 0) AS balance, coalesce(sum(balance) FILTER (WHERE status = 'Overdue'), 0) AS overdue FROM v_invoices WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL", own);
    return {
      name: t.name, company: c, ...sums, categories: MAINTENANCE_CATEGORIES,
      leases: await all("SELECT unit_id, unit, property, rent, frequency, start_date, end_date, status FROM v_leases WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND state = 'Active' ORDER BY start_date", own),
      next: (await one(pool, 'SELECT id, no, due_date, balance, status FROM v_invoices WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND balance > 0 ORDER BY due_date, id LIMIT 1', own)) ?? null,
      openRequests: (await one(pool, "SELECT count(*)::int AS n FROM maintenance_requests WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND status NOT IN ('Completed', 'Cancelled')", own))!.n,
    };
  }

  @Get('bills')
  async bills(@SignedTenant() t: Tenant) {
    const own = [t.id, t.companyId];
    return {
      invoices: await all(`SELECT i.id, i.no, i.unit, i.invoice_date, i.due_date, i.total, i.balance, i.status, i.lines -> 0 ->> 'description' AS what,
          (SELECT coalesce(sum(amount), 0) FROM payments p WHERE p.invoice_id = i.id AND p.state = 'Pending approval' AND p.deleted_at IS NULL) AS waiting
        FROM v_invoices i WHERE i.tenant_id = $1 AND i.company_id = $2 AND i.deleted_at IS NULL AND i.state = 'Approved' ORDER BY (i.balance > 0) DESC, i.due_date DESC, i.id DESC LIMIT 100`, own),
      payments: await all("SELECT id, no, invoice, date, mode, amount, status, reject_reason FROM v_payments WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND state <> 'Void' ORDER BY date DESC, id DESC LIMIT 100", own),
    };
  }

  @Get('invoices/:id/pdf')
  async invoice(@SignedTenant() t: Tenant, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    if (!(await one(pool, "SELECT 1 FROM invoices WHERE id = $1 AND tenant_id = $2 AND company_id = $3 AND state = 'Approved' AND deleted_at IS NULL", [id, t.id, t.companyId]))) throw new NotFoundException('Invoice not found.');
    pdf(res, await invoicePdf(pool, t.companyId, id));
  }
  @Get('receipts/:id/pdf')
  async receipt(@SignedTenant() t: Tenant, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    if (!(await one(pool, "SELECT 1 FROM v_payments WHERE id = $1 AND tenant_id = $2 AND company_id = $3 AND state = 'Approved' AND deleted_at IS NULL", [id, t.id, t.companyId]))) throw new NotFoundException('Receipt not found.');
    pdf(res, await receiptPdf(pool, t.companyId, id));
  }

  /** A transfer slip becomes a payment that waits for the office. The file is the body, the details are in the address. */
  @Post('invoices/:id/slip')
  async slip(@SignedTenant() t: Tenant, @Param('id', ParseIntPipe) id: number, @Query() q: Record<string, unknown>, @Req() req: Request) {
    const { today, currency } = (await one(pool, 'SELECT company_today(id) AS today, currency FROM companies WHERE id = $1', [t.companyId]))!;
    const p = z.object({ amount: z.coerce.number().positive().max(999_999_999).transform((n) => Math.round(n * 100) / 100), date: z.iso.date().refine((d) => d <= today && d > '2000-01-01'), mode: z.enum(['Bank transfer', 'Cheque', 'Cash']), reference: z.string().trim().max(100).optional() }).safeParse(q);
    if (!p.success) throw new BadRequestException(({ amount: 'Check the amount.', date: 'Check the day you paid.', mode: 'Pick how you paid.' } as Record<string, string>)[String(p.error.issues[0].path[0])] ?? 'Check the reference.');
    const i = await one(pool, "SELECT no FROM invoices WHERE id = $1 AND tenant_id = $2 AND company_id = $3 AND state = 'Approved' AND deleted_at IS NULL", [id, t.id, t.companyId]);
    if (!i) throw new NotFoundException('Invoice not found.');
    if (!this.uploads.map((l) => l.add(String(t.id))).every(Boolean)) throw tooMany();
    const data = await readUpload(req);
    await tx(async (db) => {
      await checkPayable(db, { companyId: t.companyId, userId: null, role: 'Admin', name: 'Portal' }, id, p.data.amount);
      const no = await documentNo(db, t.companyId, 'receipt');
      const row = (await one(db, "INSERT INTO payments (company_id, no, invoice_id, date, mode, amount, reference, source) VALUES ($1,$2,$3,$4,$5,$6,$7,'Portal') RETURNING id", [t.companyId, no, id, p.data.date, p.data.mode, p.data.amount, p.data.reference || null]))!;
      await saveFile(db, { companyId: t.companyId, resource: 'payments', recordId: row.id, kind: 'Payment slip', by: 'Tenant, portal', data });
      await db.query("INSERT INTO activity (company_id, resource, record_id, what) VALUES ($1, 'payments', $2, 'Slip sent by the tenant in the portal')", [t.companyId, row.id]);
      await raise(db, t.companyId, { key: `slip:${row.id}`, title: `Payment slip from ${t.name}`, body: `${currency} ${money(p.data.amount)} for invoice ${i.no}. Check it and approve or reject ${no}.`, link: `/payments/${row.id}`, whatsapp: true });
    });
    return { message: 'Thank you. The office will check your slip and send the receipt on WhatsApp.' };
  }

  @Get('requests')
  async list(@SignedTenant() t: Tenant) {
    return all(`SELECT m.id, m.no, m.title, m.description, m.category, m.status, m.reported, m.visit_time, m.unit,
        ARRAY(SELECT f.id FROM files f WHERE f.resource = 'maintenance' AND f.record_id = m.id AND f.kind = 'Photo' AND f.uploaded_by LIKE 'Tenant,%' AND f.deleted_at IS NULL ORDER BY f.id)::int[] AS photos
      FROM v_maintenance m WHERE m.tenant_id = $1 AND m.company_id = $2 AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 50`, [t.id, t.companyId]);
  }

  @Post('requests')
  async request(@SignedTenant() t: Tenant, @Body() body: unknown) {
    const p = z.object({ title: z.string().trim().min(3, 'Write the problem in a few words.').max(120), description: z.string().trim().max(2000).optional(), category: z.enum(MAINTENANCE_CATEGORIES as [string, ...string[]], 'Pick a category.'), visit_time: z.string().trim().max(200).optional(), unit_id: z.number().int().positive().nullish(), urgent: z.boolean().optional() }).safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues[0].message.startsWith('Invalid') ? 'Check what you filled in.' : p.error.issues[0].message);
    const units: Row[] = await all("SELECT DISTINCT unit_id FROM leases WHERE tenant_id = $1 AND company_id = $2 AND state = 'Active' AND deleted_at IS NULL", [t.id, t.companyId]);
    const unit = units.length === 1 ? units[0] : units.find((u) => u.unit_id === p.data.unit_id);
    if (!unit && units.length) throw new BadRequestException('Pick the unit that has the problem.');
    if (!this.requests.add(String(t.id))) throw new HttpException('You have sent many requests today. Please call the office.', 429);
    const { id, no } = await tx((db) => addRequest(db, { companyId: t.companyId, tenant: t, unitId: unit?.unit_id ?? null, title: p.data.title, details: p.data.description || null, category: p.data.category, priority: p.data.urgent ? 'High' : 'Normal', visit: p.data.visit_time || null, source: 'Portal' }));
    return { id, message: `Your request ${no} is with the office.` };
  }

  @Post('requests/:id/photo')
  async photo(@SignedTenant() t: Tenant, @Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    const m = await one(pool, "SELECT (SELECT count(*)::int FROM files WHERE resource = 'maintenance' AND record_id = m.id) AS n FROM maintenance_requests m WHERE id = $1 AND tenant_id = $2 AND company_id = $3 AND deleted_at IS NULL AND status NOT IN ('Completed', 'Cancelled')", [id, t.id, t.companyId]);
    if (!m) throw new NotFoundException('Request not found.');
    if (m.n >= 5) throw new BadRequestException('This request already has 5 photos.');
    if (!this.uploads.map((l) => l.add(String(t.id))).every(Boolean)) throw tooMany();
    await saveFile(pool, { companyId: t.companyId, resource: 'maintenance', recordId: id, kind: 'Photo', by: 'Tenant, portal', data: await readUpload(req), imagesOnly: true });
    return { message: 'Photo added.' };
  }

  @Get('photos/:id')
  async file(@SignedTenant() t: Tenant, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const f = await one(pool, `SELECT f.* FROM files f JOIN maintenance_requests m ON m.id = f.record_id WHERE f.id = $1 AND f.resource = 'maintenance' AND f.kind = 'Photo' AND f.uploaded_by LIKE 'Tenant,%' AND f.deleted_at IS NULL
      AND m.tenant_id = $2 AND m.company_id = $3 AND m.deleted_at IS NULL`, [id, t.id, t.companyId]);
    if (!f) throw new NotFoundException('Photo not found.');
    sendFile(res, f);
  }
}
