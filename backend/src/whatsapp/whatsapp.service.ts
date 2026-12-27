import { BadRequestException, Injectable } from '@nestjs/common';
import { raise } from '../alerts.js';
import { answer, tellOffice } from '../agent/agent.js';
import { invoicePdf, receiptPdf } from '../documents/pdf.js';
import { one, pool, type Row } from '../db/db.js';
import { sign } from '../auth/hash.js';
import { appUrl } from './templates.js';

/** A ready request for Evolution API. n8n only has to post it. */
export interface Outgoing { id: number; path: string; body: Record<string, unknown> }

const MAX_ATTEMPTS = 4;
const HOURLY_ANSWERS = Number(process.env.ASSISTANT_HOURLY_LIMIT) || 300;
/** Meta's codes for 'slow down' and 'try again'. */
const META_WAIT = [130429, 131056, 131000];
const RANK = ['Sending', 'Sent', 'Delivered', 'Read'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

@Injectable()
export class WhatsappService {
  private readonly chats = new Map<string, Promise<unknown>>();

  /** Hands waiting messages to n8n. A claimed message is never handed out twice. */
  async claim(limit = 10, ids?: number[]): Promise<Outgoing[]> {
    // A message n8n took but never reported on may have been sent, so it is not sent again by itself.
    await this.failed((await pool.query("UPDATE outbox SET status = 'Failed', secret_body = NULL, last_error = 'No answer from n8n. Check WhatsApp before sending again.' WHERE status = 'Sending' AND claimed_at < now() - interval '15 minutes' RETURNING *")).rows);
    await pool.query("UPDATE outbox SET status = 'Cancelled', secret_body = NULL, last_error = 'Too old to send.' WHERE status = 'Queued' AND expires_at < now()");
    const rows = (await pool.query(`UPDATE outbox o SET status = 'Sending', claimed_at = now(), attempts = attempts + 1 FROM companies c
      WHERE c.id = o.company_id AND o.id IN (
        SELECT q.id FROM outbox q JOIN companies k ON k.id = q.company_id WHERE q.status = 'Queued' AND q.next_attempt_at <= now() AND k.whatsapp_instance IS NOT NULL
        AND ($2::bigint[] IS NULL OR q.id = ANY($2)) ORDER BY q.secret_body IS NULL, q.id LIMIT $1 FOR UPDATE OF q SKIP LOCKED)
      RETURNING o.*, c.whatsapp_instance, c.whatsapp_mode`, [limit, ids ?? null])).rows.sort((a, b) => Number(!a.secret_body) - Number(!b.secret_body) || a.id - b.id);
    const out: Outgoing[] = [];
    for (const m of rows) {
      try {
        out.push(await this.request(m));
      } catch (e) {
        await this.failed((await pool.query("UPDATE outbox SET status = 'Failed', secret_body = NULL, last_error = $2 WHERE id = $1 RETURNING *", [m.id, e instanceof Error ? e.message : 'Could not build the message.'])).rows);
      }
    }
    return out;
  }

  private async request(m: Row): Promise<Outgoing> {
    const instance = encodeURIComponent(m.whatsapp_instance);
    if (m.whatsapp_mode === 'Cloud API' && !(await this.mayWriteFreely(m))) return this.template(m, instance);
    if (m.secret_body) return { id: m.id, path: `message/sendText/${instance}`, body: { number: m.phone, text: m.body.replace('••••••', m.secret_body) } };
    if (!m.document) return { id: m.id, path: `message/sendText/${instance}`, body: { number: m.phone, text: m.body } };
    const file = await this.file(m);
    return { id: m.id, path: `message/sendMedia/${instance}`, body: { number: m.phone, mediatype: 'document', mimetype: 'application/pdf', fileName: file.name, caption: m.body, media: file.data.toString('base64') } };
  }

  private async file(m: Row) {
    const file = await (m.document === 'invoice' ? invoicePdf : receiptPdf)(pool, m.company_id, m.document_id);
    if (file.state !== 'Approved') throw new Error('The document is no longer approved.');
    if (file.tenantId !== m.tenant_id) throw new Error('The document now belongs to another tenant.');
    return file;
  }

  /** The Cloud API takes free text only within 24 hours of the person's last message. */
  private async mayWriteFreely(m: Row) {
    return !m.secret_body && Boolean(await one(pool, "SELECT 1 FROM inbound_messages WHERE company_id = $1 AND phone = $2 AND created_at > now() - interval '23 hours 30 minutes' LIMIT 1", [m.company_id, m.phone]));
  }

  private async template(m: Row, instance: string): Promise<Outgoing> {
    if (!m.template) throw new Error('This person did not write in the last 24 hours, so WhatsApp takes only approved templates. This message has none.');
    const text = (v: string) => ({ type: 'text', text: v });
    const components: unknown[] = [];
    if (m.document) {
      if (!appUrl()) throw new Error('Set APP_URL on the server, so that WhatsApp can fetch the PDF.');
      const file = await this.file(m);
      const until = Math.floor(Date.now() / 1000) + 86_400;
      components.push({ type: 'header', parameters: [{ type: 'document', document: { link: `${appUrl()}/api/share/${m.id}/${until}/${sign('share', `${m.id}:${until}`)}`, filename: file.name } }] });
    }
    if (m.secret_body) components.push({ type: 'body', parameters: [text(m.secret_body)] }, { type: 'button', sub_type: 'url', index: '0', parameters: [text(m.secret_body)] });
    else components.push({ type: 'body', parameters: (m.params ?? []).map(text) });
    return { id: m.id, path: `message/sendTemplate/${instance}`, body: { number: m.phone, name: m.template, language: 'en', components } };
  }

  /** Many failures become one alert that counts them. */
  private async failed(rows: Row[]) {
    for (const m of rows) await raise(pool, m.company_id, { key: 'whatsapp-failed', title: 'WhatsApp messages could not be sent', body: `${m.type}${m.ref ? ` ${m.ref}` : ''} to ${m.to_name ?? `+${m.phone}`}: ${m.last_error}`, link: '/messages?card=failed', whatsapp: true });
  }

  /** n8n passes on what Evolution API answered: an HTTP status and body, or a connection error. */
  async result(id: number, r: Row) {
    const status = Number(r.statusCode) || 0;
    // With the Cloud API, Evolution API answers 201 even when Meta refused, and puts Meta's error in the body.
    const refused = !r.body?.key?.id && (r.body?.error_data || typeof r.body?.message === 'string') ? r.body : null;
    if (status >= 200 && status < 300 && !refused) {
      await pool.query("UPDATE outbox SET status = 'Sent', external_id = $2, last_error = NULL, secret_body = NULL WHERE id = $1 AND status IN ('Sending', 'Failed')", [id, r.body?.key?.id ?? null]);
      return { status: 'Sent' };
    }
    const detail = refused?.error_data?.details ?? r.body?.response?.message ?? r.body?.message ?? r.error?.message ?? r.error ?? 'Evolution API did not answer.';
    const error = `${status || 'No connection'}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 500);
    // Tried again only when the message certainly did not go out, or the server asked to wait.
    const retry = status >= 500 || status === 429 || (refused && META_WAIT.includes(Number(refused.code))) || (!status && /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|refused/i.test(error));
    const row = await one(pool, `UPDATE outbox SET status = CASE WHEN $3 AND attempts < ${MAX_ATTEMPTS} THEN 'Queued' ELSE 'Failed' END, last_error = $2, next_attempt_at = now() + make_interval(mins => (attempts * attempts * 2)::int),
      secret_body = CASE WHEN $3 AND attempts < ${MAX_ATTEMPTS} THEN secret_body END
      WHERE id = $1 AND status = 'Sending' RETURNING *`, [id, error, Boolean(retry)]);
    if (row?.status === 'Failed') await this.failed([row]);
    return { status: retry ? 'Will try again' : 'Failed' };
  }

  /** One entry point for every Evolution API webhook event. Returns the replies to send now. */
  async webhook(event: Row): Promise<{ messages: Outgoing[] }> {
    if (typeof event?.event !== 'string' || typeof event.instance !== 'string') throw new BadRequestException('This is not an Evolution API event.');
    const c = await one(pool, "SELECT id, coalesce((automations ->> 'assistant')::boolean, true) AS assistant FROM companies WHERE whatsapp_instance = $1", [event.instance]);
    if (!c) return { messages: [] };
    const name = event.event.toLowerCase().replaceAll('_', '.');
    const items: Row[] = (Array.isArray(event.data) ? event.data : [event.data]).filter(Boolean);
    if (name === 'messages.update') {
      for (const d of items) await this.delivery(c.id, d);
      return { messages: [] };
    }
    if (name !== 'messages.upsert') return { messages: [] };
    const messages: Outgoing[] = [];
    for (const d of items) messages.push(...await this.incoming(c.id, c.assistant, d));
    return { messages };
  }

  private async delivery(companyId: number, d: Row) {
    const status = ({ DELIVERY_ACK: 'Delivered', DELIVERED: 'Delivered', READ: 'Read', PLAYED: 'Read' } as Record<string, string>)[d.status];
    const externalId = d.keyId ?? d.key?.id;
    // The Cloud API can take a message and report later that it could not be delivered.
    if (d.status === 'FAILED' && externalId) return this.failed((await pool.query("UPDATE outbox SET status = 'Failed', last_error = 'WhatsApp could not deliver this message.' WHERE company_id = $1 AND external_id = $2 AND status IN ('Sending', 'Sent') RETURNING *", [companyId, externalId])).rows);
    if (!status || !externalId) return;
    await pool.query('UPDATE outbox SET status = $3 WHERE company_id = $1 AND external_id = $2 AND status = ANY($4)', [companyId, externalId, status, RANK.slice(0, RANK.indexOf(status))]);
  }

  private async incoming(companyId: number, assistant: boolean, d: Row): Promise<Outgoing[]> {
    const key = d.key ?? {};
    if (key.fromMe || !key.id) return [];
    // WhatsApp may hide the number behind an @lid address; the real one is then in the second field.
    const jid = [key.remoteJid, key.remoteJidAlt, key.senderPn].find((j) => typeof j === 'string' && j.endsWith('@s.whatsapp.net'));
    if (!jid || String(key.remoteJid).endsWith('@g.us')) return [];
    const phone = jid.split('@')[0].split(':')[0];
    const msg = d.message ?? {};
    const text = String(msg.conversation ?? msg.extendedTextMessage?.text ?? msg.imageMessage?.caption ?? msg.documentMessage?.caption ?? msg.videoMessage?.caption ?? '').trim().slice(0, 4000);
    const mimeType = String(msg.imageMessage?.mimetype ?? '').split(';')[0];
    const data = msg.imageMessage && typeof msg.base64 === 'string' && IMAGE_TYPES.includes(mimeType) ? Buffer.from(msg.base64, 'base64') : null;
    const image = data && data.length <= 4_000_000 ? { mimeType, data } : null;
    if (msg.reactionMessage || msg.protocolMessage) return [];
    const body = text || (msg.imageMessage ? '[Photo]' : `[${String(d.messageType ?? 'message').replace(/Message$/, '')}, no text]`);

    const tenant = (await one(pool, 'SELECT id, name FROM tenants WHERE company_id = $1 AND phone = $2 AND deleted_at IS NULL', [companyId, phone])) ?? null;
    const name = typeof d.pushName === 'string' ? d.pushName.slice(0, 200) : null;
    const saved = await one(pool, `INSERT INTO inbound_messages (company_id, tenant_id, phone, name, body, external_id) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (company_id, external_id) DO NOTHING RETURNING id`, [companyId, tenant?.id ?? null, phone, name, body, String(key.id)]);
    if (!saved || !assistant) return [];
    // Old messages that arrive after the phone was offline are kept but not answered.
    if (d.messageTimestamp && Date.now() / 1000 - Number(d.messageTimestamp) > 1800) return [];
    const recent = await one(pool, "SELECT count(*)::int AS n FROM inbound_messages WHERE company_id = $1 AND phone = $2 AND created_at > now() - interval '1 hour'", [companyId, phone]);
    if (recent!.n > 30) return [];
    // Every answer costs money, so a flood from many numbers stops here and the office takes over.
    const hour = await one(pool, "SELECT count(*)::int AS n, to_char(now(), 'YYYYMMDDHH24') AS hour FROM inbound_messages WHERE company_id = $1 AND created_at > now() - interval '1 hour'", [companyId]);
    if (hour!.n > HOURLY_ANSWERS) {
      await tellOffice(companyId, `More than ${HOURLY_ANSWERS} WhatsApp messages came in one hour. The assistant has paused and new messages wait in WhatsApp received.`, undefined, `assistant-paused:${hour!.hour}`);
      return [];
    }

    return this.inOrder(`${companyId}:${phone}`, async () => {
      const reply = !text && !image
        ? { text: 'Sorry, I can only read text messages and photos. Please type your message.', documentMessages: [] }
        : await answer({ companyId, phone, name, tenant, image });
      const row = await one(pool, `INSERT INTO outbox (company_id, tenant_id, to_name, phone, type, body) VALUES ($1,$2,$3,$4,'Chat reply',$5) RETURNING id`, [companyId, tenant?.id ?? null, tenant?.name ?? name, phone, reply.text]);
      const claimed = await this.claim(20, [row!.id, ...reply.documentMessages]);
      return claimed.sort((a, b) => Number(b.id === row!.id) - Number(a.id === row!.id)); // text first, then PDFs
    });
  }

  /** Two quick messages from one person are answered one after the other. */
  private async inOrder<T>(chat: string, work: () => Promise<T>): Promise<T> {
    const run = (this.chats.get(chat) ?? Promise.resolve()).then(work, work);
    const settled = run.catch(() => undefined);
    this.chats.set(chat, settled);
    try { return await run; } finally { if (this.chats.get(chat) === settled) this.chats.delete(chat); }
  }
}
