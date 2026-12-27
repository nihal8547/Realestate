import { randomBytes } from 'node:crypto';
import { one, type Queryable, type Row } from '../db/db.js';
import { mailReady, sendMail } from '../mail.js';
import { appUrl } from '../whatsapp/templates.js';
import { sha } from './hash.js';

/** A link to choose a password. It works once. The token is behind a #, so it never reaches a server log. */
export async function passwordLink(db: Queryable, user: Row, hours: number): Promise<{ sent: boolean; link: string }> {
  const token = randomBytes(32).toString('base64url');
  await db.query('DELETE FROM user_tokens WHERE user_id = $1', [user.id]);
  await db.query('INSERT INTO user_tokens VALUES ($1, $2, now() + make_interval(hours => $3::int))', [sha(token), user.id, hours]);
  const link = `/set-password#${token}`;
  if (!mailReady() || !appUrl()) return { sent: false, link };
  const c = await one(db, 'SELECT name FROM companies WHERE id = $1', [user.company_id]);
  try {
    await sendMail(user.email, `Your sign-in for ${c!.name}`, `Dear ${user.name},\n\nChoose your password here:\n${appUrl()}${link}\n\nThe link works once, for ${hours} ${hours === 1 ? 'hour' : 'hours'}. If you did not expect this email, you can ignore it.\n\n${c!.name}`);
    return { sent: true, link };
  } catch (e) {
    console.error('Email failed:', e instanceof Error ? e.message : e);
    return { sent: false, link };
  }
}

/** For the Admin, who passes the link on by hand when there is no email. */
export async function invite(db: Queryable, user: Row) {
  const { sent, link } = await passwordLink(db, user, 72);
  return sent ? { message: `A sign-in link was emailed to ${user.email}.` } : { message: `Send this link to ${user.name}. It works once, for 3 days.`, link };
}
