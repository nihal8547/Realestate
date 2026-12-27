import Anthropic from '@anthropic-ai/sdk';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { company, sendInvoice, sendReceipt } from '../billing/billing.js';
import { nextNo, one, pool, tx, type Row } from '../db/db.js';
import { MAINTENANCE_CATEGORIES } from '../resources/definitions.js';
import { queueMessage } from '../whatsapp/outbox.js';

export interface Incoming { companyId: number; phone: string; name: string | null; tenant: Row | null; image: { mimeType: string; data: Buffer } | null }
export interface Answer { text: string; documentMessages: number[] }

const FALLBACK = 'Thank you for your message. Our office has received it and will reply to you soon.';
export const MODEL = process.env.AGENT_MODEL || 'claude-opus-5-6';

const json = (v: unknown) => JSON.stringify(v);

export async function tellOffice(companyId: number, body: string, ref?: string, dedupe?: string) {
  const c = await company(pool, companyId);
  await queueMessage(pool, { companyId, name: 'Office', phone: c.office_phone, type: 'Office alert', ref, body, dedupe });
}

function officeTool(m: Incoming) {
  return betaZodTool({
    name: 'tell_office',
    description: 'Pass a question or request to the office staff, who will reply to the person themselves. Use it for anything the other tools cannot answer or do, such as rent changes, complaints, lease renewal or moving out, and when the person asks for a human.',
    inputSchema: z.object({ summary: z.string().max(1000).describe('What the person needs, in English, in one to three sentences') }),
    run: async ({ summary }) => {
      await tellOffice(m.companyId, `${m.tenant?.name ?? m.name ?? 'New contact'} (+${m.phone}) needs a reply on WhatsApp:\n${summary}`);
      return 'The office has been told.';
    },
  });
}

/**
 * The tools never take a tenant id or phone number. Whose data is read is fixed here, from the
 * number the message came from, so no wording in a chat can reach another tenant's records.
 */
function tenantTools(m: Incoming, tenant: Row, documents: number[]) {
  const id = tenant.id as number;
  const own = (sql: string, params: unknown[] = []) => pool.query(sql, [id, m.companyId, ...params]);
  return [
    betaZodTool({
      name: 'get_my_account',
      description: "The tenant's leases, unit, rent, lease dates and total balance due.",
      inputSchema: z.object({}),
      run: async () => json({
        name: tenant.name,
        leases: (await own("SELECT no, unit, property, rent AS rent_per_month, frequency AS rent_is_paid, start_date, end_date, status FROM v_leases WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND state <> 'Draft' ORDER BY start_date DESC LIMIT 10")).rows,
        balance_due: (await own('SELECT coalesce(sum(balance), 0) AS b FROM v_invoices WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL')).rows[0].b,
      }),
    }),
    betaZodTool({
      name: 'list_my_invoices',
      description: "The tenant's latest approved invoices with due date, total, balance and status.",
      inputSchema: z.object({ only_unpaid: z.boolean().optional() }),
      run: async ({ only_unpaid }) => json((await own(`SELECT no, kind, unit, invoice_date, due_date, total, balance, status FROM v_invoices WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND state = 'Approved' ${only_unpaid ? 'AND balance > 0' : ''} ORDER BY due_date DESC, id DESC LIMIT 15`)).rows),
    }),
    betaZodTool({
      name: 'send_invoice_pdf',
      description: 'Send one invoice to the tenant as a PDF in this chat. When they do not say which one, send the latest invoice.',
      inputSchema: z.object({ invoice_no: z.string().describe('Invoice number from list_my_invoices, such as INV-0012') }),
      run: async ({ invoice_no }) => {
        const i = (await own("SELECT id FROM v_invoices WHERE tenant_id = $1 AND company_id = $2 AND no = $3 AND state = 'Approved' AND deleted_at IS NULL", [invoice_no])).rows[0];
        if (!i) return 'This tenant has no approved invoice with that number.';
        documents.push((await sendInvoice(pool, m.companyId, i.id, false))!);
        return 'The PDF will arrive right after your reply.';
      },
    }),
    betaZodTool({
      name: 'list_my_payments',
      description: "The tenant's latest approved payments with receipt numbers.",
      inputSchema: z.object({}),
      run: async () => json((await own("SELECT no AS receipt_no, invoice, date, mode AS paid_by, amount FROM v_payments WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL AND state = 'Approved' ORDER BY date DESC, id DESC LIMIT 15")).rows),
    }),
    betaZodTool({
      name: 'send_receipt_pdf',
      description: 'Send one payment receipt to the tenant as a PDF in this chat.',
      inputSchema: z.object({ receipt_no: z.string().describe('Receipt number from list_my_payments, such as RCP-0007') }),
      run: async ({ receipt_no }) => {
        const p = (await own("SELECT id FROM v_payments WHERE tenant_id = $1 AND company_id = $2 AND no = $3 AND state = 'Approved' AND deleted_at IS NULL", [receipt_no])).rows[0];
        if (!p) return 'This tenant has no approved payment with that number.';
        documents.push((await sendReceipt(pool, m.companyId, p.id, false))!);
        return 'The PDF will arrive right after your reply.';
      },
    }),
    betaZodTool({
      name: 'create_maintenance_request',
      description: 'Add a maintenance request to the system for a problem in the home or shop. Call it as soon as the problem is clear. Check list_my_maintenance_requests first, so the same problem is not added twice.',
      inputSchema: z.object({
        title: z.string().max(120).describe('The problem in a few English words, such as "Kitchen sink leaking"'),
        details: z.string().max(2000).describe('Everything the tenant said about it, in English'),
        category: z.enum(MAINTENANCE_CATEGORIES as [string, ...string[]]),
        priority: z.enum(['Low', 'Normal', 'High']).describe('High for danger, flooding, no power, no water, or no cooling'),
        unit: z.string().optional().describe('Unit number, only when the tenant rents more than one'),
      }),
      run: async (r) => {
        const units = (await own("SELECT unit_id, unit FROM v_leases WHERE tenant_id = $1 AND company_id = $2 AND state = 'Active' AND deleted_at IS NULL")).rows;
        const unit = units.length === 1 ? units[0] : units.find((u) => u.unit.toLowerCase() === r.unit?.trim().toLowerCase());
        if (!unit && units.length > 1) return `Ask which unit has the problem: ${units.map((u) => u.unit).join(', ')}.`;
        const no = await tx(async (db) => {
          const no = await nextNo(db, m.companyId, 'MR');
          const row = await one(db, `INSERT INTO maintenance_requests (company_id, no, title, description, category, priority, unit_id, tenant_id, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'WhatsApp') RETURNING id`,
            [m.companyId, no, r.title, r.details, r.category, r.priority, unit?.unit_id ?? null, id]);
          if (m.image) await db.query('INSERT INTO files (company_id, maintenance_id, mime_type, data) VALUES ($1,$2,$3,$4)', [m.companyId, row!.id, m.image.mimeType, m.image.data]);
          await db.query("INSERT INTO activity (company_id, resource, record_id, what) VALUES ($1, 'maintenance', $2, 'Added from WhatsApp')", [m.companyId, row!.id]);
          return no;
        });
        await tellOffice(m.companyId, `New maintenance request ${no}, priority ${r.priority}\n${r.title}${unit ? `, unit ${unit.unit}` : ''}, ${tenant.name}`, no);
        return `Added as ${no}.`;
      },
    }),
    betaZodTool({
      name: 'list_my_maintenance_requests',
      description: "The tenant's latest maintenance requests and their status.",
      inputSchema: z.object({}),
      run: async () => json((await own('SELECT no, title, category, status, reported FROM v_maintenance WHERE tenant_id = $1 AND company_id = $2 AND deleted_at IS NULL ORDER BY id DESC LIMIT 10')).rows),
    }),
    officeTool(m),
  ];
}

function newContactTools(m: Incoming) {
  return [
    betaZodTool({
      name: 'list_vacant_units',
      description: 'Units that can be rented now, with type, property, address and monthly rent.',
      inputSchema: z.object({}),
      run: async () => json((await pool.query("SELECT u.type, u.property, p.address, u.rent AS rent_per_month FROM v_units u JOIN properties p ON p.id = u.property_id WHERE u.company_id = $1 AND u.deleted_at IS NULL AND u.status = 'Vacant' ORDER BY u.rent LIMIT 30", [m.companyId])).rows),
    }),
    betaZodTool({
      name: 'save_enquiry',
      description: 'Save or update what this person is looking for, so a leasing agent can follow up. Call it once you know what they want to rent.',
      inputSchema: z.object({ name: z.string().max(200), looking_for: z.string().max(300).describe('In English, such as "2 BHK in Lusail"'), budget: z.number().min(0).max(9_999_999).optional(), notes: z.string().max(1000).optional() }),
      run: async (e) => {
        const old = await one(pool, "SELECT id FROM enquiries WHERE company_id = $1 AND phone = $2 AND stage NOT IN ('Won', 'Lost') AND deleted_at IS NULL ORDER BY id DESC LIMIT 1", [m.companyId, m.phone]);
        if (old) await pool.query('UPDATE enquiries SET name = $2, looking_for = $3, budget = coalesce($4, budget), notes = coalesce($5, notes) WHERE id = $1', [old.id, e.name, e.looking_for, e.budget ?? null, e.notes ?? null]);
        else {
          await pool.query("INSERT INTO enquiries (company_id, name, phone, looking_for, budget, notes, source) VALUES ($1,$2,$3,$4,$5,$6,'WhatsApp')", [m.companyId, e.name, m.phone, e.looking_for, e.budget ?? null, e.notes ?? null]);
          await tellOffice(m.companyId, `New enquiry on WhatsApp from ${e.name} (+${m.phone}): ${e.looking_for}`);
        }
        return 'Saved.';
      },
    }),
    officeTool(m),
  ];
}

const system = (c: Row, tenant: boolean) => `You are the WhatsApp assistant of ${c.name}, a real estate company. You are chatting with ${tenant ? 'one of its tenants' : 'a new contact who is not a registered tenant'}.

Reply in the language the person writes in, including Malayalam, Arabic, Hindi and English, and in the same script. Write like a short, friendly WhatsApp message: one to four sentences, plain text, no headings or tables. Amounts are in ${c.currency}.

${tenant
    ? 'Look up invoices, payments, the lease and maintenance requests with the tools, and state only what they return. When the tenant asks for an invoice or a receipt, send the PDF. When they report a problem in the unit, add a maintenance request and tell them its number.'
    : 'Help them find a unit to rent and save their enquiry. You have no access to tenant accounts in this chat. If they say they are already a tenant or ask for an invoice, tell them to write from their registered number, and pass it to the office.'}

You cannot record payments, change rent, agree to discounts or promise repair times. Pass those to the office. If someone says they have paid, thank them and tell the office so it can be checked.`;

async function history(m: Incoming): Promise<Anthropic.Beta.Messages.BetaMessageParam[]> {
  const rows = (await pool.query(`SELECT * FROM (
      SELECT 'user' AS role, body, created_at FROM inbound_messages WHERE company_id = $1 AND phone = $2
      UNION ALL SELECT 'assistant', body || CASE WHEN document IS NULL THEN '' ELSE ' [PDF sent: ' || ref || ']' END, created_at FROM outbox WHERE company_id = $1 AND phone = $2 AND status IN ('Sending', 'Sent', 'Delivered', 'Read')
    ) x WHERE created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 16`, [m.companyId, m.phone])).rows.reverse();
  while (rows[0]?.role === 'assistant') rows.shift();
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [];
  for (const r of rows) {
    const last = messages.at(-1);
    if (last?.role === r.role) last!.content += `\n${r.body}`;
    else messages.push({ role: r.role, content: r.body });
  }
  const last = messages.at(-1);
  if (m.image && last?.role === 'user') {
    last.content = [{ type: 'image', source: { type: 'base64', media_type: m.image.mimeType as 'image/jpeg', data: m.image.data.toString('base64') } }, { type: 'text', text: last.content as string }];
  }
  return messages;
}

export async function answer(m: Incoming): Promise<Answer> {
  const documents: number[] = [];
  try {
    const client = new Anthropic({ timeout: 90_000, maxRetries: 1 });
    const c = await company(pool, m.companyId);
    const final = await client.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 16000,
      max_iterations: 10,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: system(c, Boolean(m.tenant)),
      tools: m.tenant ? tenantTools(m, m.tenant, documents) : newContactTools(m),
      messages: await history(m),
    });
    const text = final.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
    if (final.stop_reason === 'end_turn' && text) return { text, documentMessages: documents };
    console.error(`Assistant stopped early: ${final.stop_reason}`);
  } catch (e) {
    console.error('Assistant failed:', e instanceof Error ? e.message : e);
  }
  await tellOffice(m.companyId, `${m.tenant?.name ?? m.name ?? 'New contact'} (+${m.phone}) wrote on WhatsApp and the assistant could not answer. Please reply.`);
  return { text: FALLBACK, documentMessages: documents };
}
