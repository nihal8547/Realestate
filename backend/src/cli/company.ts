import { hash } from '@node-rs/argon2';
import { DEFAULT_ACCOUNTS } from '../billing/ledger.js';
import { one, type Queryable } from '../db/db.js';

export async function createCompany(db: Queryable, name: string, admin: { name: string; email: string; password: string }) {
  if (admin.password.length < 10) throw new Error('The password must have at least 10 characters.');
  const c = await one(db, 'INSERT INTO companies (name) VALUES ($1) RETURNING id', [name]);
  for (const [code, account, type, key] of DEFAULT_ACCOUNTS) await db.query('INSERT INTO accounts (company_id, code, name, type, system_key) VALUES ($1,$2,$3,$4,$5)', [c!.id, code, account, type, key]);
  const u = await one(db, "INSERT INTO users (company_id, name, email, role, password_hash) VALUES ($1,$2,$3,'Admin',$4) RETURNING id", [c!.id, admin.name, admin.email.toLowerCase(), await hash(admin.password)]);
  return { companyId: c!.id as number, userId: u!.id as number };
}
