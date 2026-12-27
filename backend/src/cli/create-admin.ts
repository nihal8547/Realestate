// Creates a company with its chart of accounts and first admin user.
import { migrate, pool, tx } from '../db/db.js';
import { createCompany } from './company.js';

const { COMPANY_NAME, ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!COMPANY_NAME || !ADMIN_NAME || !ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('Set COMPANY_NAME, ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD.');
await migrate();
await tx((db) => createCompany(db, COMPANY_NAME, { name: ADMIN_NAME, email: ADMIN_EMAIL, password: ADMIN_PASSWORD }));
console.log(`${COMPANY_NAME} is ready. Sign in as ${ADMIN_EMAIL}.`);
await pool.end();
