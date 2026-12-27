import { mailReady, sendMail } from './mail.js';
import { one, pool, type Queryable } from './db/db.js';
import { queueMessage } from './whatsapp/outbox.js';
import { appUrl, writeOffice } from './whatsapp/templates.js';

export interface NewAlert { key: string; title: string; body: string; link?: string; /** Also tell the office on WhatsApp the first time. */ whatsapp?: boolean }

/** Shows something in the bell. While the same alert is open, only its count goes up, so a long failure is one alert. */
export async function raise(db: Queryable, companyId: number, a: NewAlert) {
  const row = await one(db, `INSERT INTO alerts (company_id, key, title, body, link) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (company_id, key) WHERE state = 'Open' DO UPDATE SET times = alerts.times + 1, body = excluded.body, link = excluded.link, last_at = now()
    RETURNING times`, [companyId, a.key, a.title, a.body.slice(0, 1000), a.link ?? null]);
  if (row!.times > 1 || !a.whatsapp) return;
  const c = await one(db, 'SELECT office_phone FROM companies WHERE id = $1', [companyId]);
  await queueMessage(db, { companyId, name: 'Office', phone: c!.office_phone, type: 'Office alert', ...writeOffice(`${a.title}\n${a.body}`) });
}

/** The backend checks by itself, because n8n cannot report that n8n is not running. */
export async function watch() {
  const stuck = (await pool.query(`SELECT o.company_id, count(*)::int AS n FROM outbox o JOIN companies c ON c.id = o.company_id
    WHERE o.status = 'Queued' AND c.whatsapp_instance IS NOT NULL AND o.next_attempt_at < now() - interval '15 minutes' GROUP BY 1`)).rows;
  for (const s of stuck) {
    const open = await one(pool, "SELECT 1 FROM alerts WHERE company_id = $1 AND key = 'stuck' AND state = 'Open'", [s.company_id]);
    if (!open) await raise(pool, s.company_id, { key: 'stuck', title: 'WhatsApp messages are not going out', body: `${s.n} messages have waited more than 15 minutes. Check that n8n is running and that workflow 1 is on.`, link: '/messages?card=queued' });
  }
  await pool.query(`UPDATE alerts a SET state = 'Done' WHERE key = 'stuck' AND state = 'Open' AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.company_id = a.company_id AND o.status = 'Queued' AND o.next_attempt_at < now() - interval '15 minutes')`);
  await pool.query('DELETE FROM tenant_codes WHERE expires_at < now()');
  await pool.query('DELETE FROM user_tokens WHERE expires_at < now()');
  await pool.query('DELETE FROM tenant_sessions WHERE expires_at < now()');
  if (!mailReady()) return;
  const fresh = (await pool.query('UPDATE alerts SET emailed = true WHERE id IN (SELECT id FROM alerts WHERE NOT emailed ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *')).rows;
  for (const a of fresh) {
    const admins = (await pool.query("SELECT email FROM users WHERE company_id = $1 AND role = 'Admin' AND status = 'Active' AND deleted_at IS NULL", [a.company_id])).rows;
    try { for (const { email } of admins) await sendMail(email, a.title, `${a.body}${a.link && appUrl() ? `\n\n${appUrl()}${a.link}` : ''}`); } catch (e) {
      console.error('Alert email failed:', e instanceof Error ? e.message : e);
      if (Date.now() - new Date(a.created_at).getTime() < 3_600_000) await pool.query('UPDATE alerts SET emailed = false WHERE id = $1', [a.id]);
    }
  }
}
