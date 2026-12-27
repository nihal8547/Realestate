// Fills a new company with made-up data, for trying the app. Do not run it on a live database.
import { migrate, one, pool, tx } from '../db/db.js';
import { ResourceService } from '../resources/resource.service.js';
import type { Ctx } from '../resources/types.js';
import { JOBS } from '../whatsapp/jobs.js';
import { createCompany } from './company.js';

const email = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const password = process.env.ADMIN_PASSWORD;
if (!password) throw new Error('Set ADMIN_PASSWORD (at least 10 characters) for the demo admin.');
await migrate();
if (await one(pool, 'SELECT 1 FROM users WHERE email = $1', [email])) throw new Error(`${email} already exists.`);

const { companyId, userId } = await tx((db) => createCompany(db, 'Demo Real Estate', { name: 'Admin', email, password }));
await pool.query("UPDATE companies SET address = 'Doha, Qatar', cr_number = 'DEMO', office_phone = '97450000001', bank_details = E'Demo Bank\\nIBAN: DEMO' WHERE id = $1", [companyId]);
const ctx: Ctx = { userId, companyId, role: 'Admin', name: 'Admin' };
const s = new ResourceService();
const add = async (key: string, body: Record<string, unknown>) => (await s.create(key, ctx, body)).id as number;
const { today } = (await one(pool, 'SELECT company_today($1) AS today', [companyId]))!;
const shift = (months: number, days = 0) => { const d = new Date(`${today.slice(0, 8)}01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + months); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

const agent = await add('users', { name: 'Anas', email: `anas.${companyId}@example.com`, role: 'Leasing agent', password, status: 'Active' });
const fixer = await add('users', { name: 'Joby', email: `joby.${companyId}@example.com`, role: 'Maintenance staff', password, status: 'Active' });
const owners = [await add('owners', { name: 'Khalid Al-Otaibi', phone: '50000201', management_fee: 5 }), await add('owners', { name: 'Gulf Crest Holdings', phone: '50000202', management_fee: 7, agreement_end: shift(1) })];
const props: Record<string, number> = {
  AN: await add('properties', { name: 'Al Noor Residency', type: 'Residential', address: 'Al Mansoura, Doha', owner_id: owners[0] }),
  PP: await add('properties', { name: 'Palm Plaza', type: 'Commercial', address: 'Lusail', owner_id: owners[1] }),
  LH: await add('properties', { name: 'Lusail Heights', type: 'Residential', address: 'Lusail' }),
};
// unit, type, rent, tenant, lease starts this many months ago
const units: [string, string, number, string | null, number][] = [
  ['AN-101', '2 BHK', 3200, 'Fahad Al-Harbi', 10], ['AN-102', '2 BHK', 3200, 'Priya Nair', 11], ['AN-103', '2 BHK', 3400, 'Omar Siddiqui', 6], ['AN-201', '3 BHK', 3500, 'Maria Santos', 4], ['AN-202', '3 BHK', 3500, 'Rahul Menon', 5], ['AN-203', '3 BHK', 3500, null, 0],
  ['PP-G1', 'Shop', 9500, 'Blue Leaf Café', 8], ['PP-G2', 'Shop', 8800, 'Noor Pharmacy', 8], ['PP-101', 'Office', 6200, 'Swift Print Co.', 9], ['PP-102', 'Office', 6000, null, 0],
  ['LH-11', '2 BHK', 4200, 'Abdul Rahman', 3], ['LH-12', '2 BHK', 4200, 'Sara Thomas', 7], ['LH-21', '3 BHK', 4500, null, 0],
];
const tenants: Record<string, { id: number; unit: number }> = {};
for (const [i, [no, type, rent, tenant, ago]] of units.entries()) {
  const unit = await add('units', { property_id: props[no.slice(0, 2)], unit_no: no, type, rent });
  if (!tenant) continue;
  const id = await add('tenants', { name: tenant, phone: `5000${String(101 + i).padStart(4, '0')}` });
  tenants[tenant] = { id, unit };
  const lease = await add('leases', { tenant_id: id, unit_id: unit, start_date: shift(-ago), end_date: shift(12 - ago, -1), rent, frequency: 'Monthly', deposit: rent });
  await s.act('leases', ctx, lease, 'sign', { signed_on: shift(-ago) });
  if (ago > 1 && tenant !== 'Abdul Rahman') await s.act('leases', ctx, lease, 'register', { registered_on: shift(-ago, 20), registration_no: `REG-${1000 + i}` });
}
await JOBS['rent-invoices']((await one(pool, 'SELECT *, company_today(id) AS today FROM companies WHERE id = $1', [companyId]))!);
// Invoice and pay on the due date, so the monthly chart has a history. A few tenants still owe.
const late = ['Priya Nair', 'Swift Print Co.'];
for (const i of (await pool.query('SELECT * FROM v_invoices WHERE company_id = $1 AND due_date <= $2 ORDER BY due_date, id', [companyId, today])).rows) {
  await s.update('invoices', ctx, i.id, { invoice_date: i.due_date });
  await s.act('invoices', ctx, i.id, 'approve', {});
  if (late.includes(i.tenant) && i.due_date >= shift(0)) continue;
  await s.act('invoices', ctx, i.id, 'pay', { date: i.due_date, mode: ['Bank transfer', 'Cash', 'Cheque'][i.id % 3], amount: i.total });
}
const payments = (await pool.query("SELECT id FROM payments WHERE company_id = $1 ORDER BY id", [companyId])).rows;
for (const p of payments.slice(0, -2)) await s.act('payments', ctx, p.id, 'approve', {});
await pool.query("UPDATE outbox SET status = 'Read', created_at = created_at - interval '1 day' WHERE company_id = $1", [companyId]);

const category = Object.fromEntries((await pool.query("SELECT id, name FROM accounts WHERE company_id = $1 AND type = 'Expense'", [companyId])).rows.map((a) => [a.name, a.id]));
for (let m = 5; m >= 0; m--) {
  await add('expenses', { vendor: 'Doha Facility Services', date: shift(-m), account_id: category.Cleaning, property_id: props.AN, amount: 1800, paid_from: 'Bank' });
  await add('expenses', { vendor: 'SafeGuard Security', date: shift(-m), account_id: category.Security, property_id: props.PP, amount: 3200, paid_from: 'Bank' });
  await add('expenses', { vendor: 'CoolAir Technicians', date: shift(-m), account_id: category['Repairs and maintenance'], property_id: props.LH, amount: 700 + m * 350, ...(m ? { paid_from: 'Bank' } : {}) });
}
for (const id of owners) {
  const { due } = (await one(pool, 'SELECT due FROM v_owners WHERE id = $1', [id]))!;
  if (due > 1000) await add('payouts', { owner_id: id, date: today, amount: Math.floor(due / 2000) * 1000, paid_from: 'Bank', reference: 'Demo transfer' });
}
const problem = async (tenant: string, title: string, cat: string, priority: string, extra = {}) => add('maintenance', { title, category: cat, priority, unit_id: tenants[tenant].unit, tenant_id: tenants[tenant].id, status: 'New', ...extra });
await problem('Sara Thomas', 'Kitchen sink leaking', 'Plumbing', 'High');
await problem('Maria Santos', 'AC not cooling', 'Air conditioning', 'High', { vendor: 'CoolAir Technicians', status: 'In progress' });
await problem('Omar Siddiqui', 'Bedroom door lock stuck', 'Carpentry', 'Normal', { assigned_to: fixer });
await problem('Fahad Al-Harbi', 'Bathroom tap dripping', 'Plumbing', 'Low', { assigned_to: fixer, status: 'Completed' });
const people: [string, string, string, number, string][] = [['Layla Hamdan', '3 BHK, Al Mansoura', 'WhatsApp', 3500, 'Negotiation'], ['Joseph Mathew', '2 BHK, Lusail', 'Website', 4200, 'Viewing booked'], ['Rana Trading Est.', 'Office, Lusail', 'Walk-in', 6000, 'Contacted'], ['Bader Al-Shehri', 'Shop, Lusail', 'Phone call', 9000, 'New']];
for (const [i, [name, looking_for, source, budget, stage]] of people.entries()) {
  const id = await add('enquiries', { name, phone: `5000030${i + 1}`, looking_for, source, budget, stage, assigned_to: agent });
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i - 1);
  await add('follow-ups', { enquiry_id: id, task: ['Agree on the rent', 'Show the unit', 'Send unit photos', 'First call'][i], type: ['Phone call', 'Site visit', 'WhatsApp', 'Phone call'][i], date: d.toISOString().slice(0, 10), time: '11:00', assigned_to: agent });
}
console.log(`Demo company is ready. Sign in as ${email}.`);
await pool.end();
