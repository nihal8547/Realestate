import { raise } from '../alerts.js';
import { nextNo, one, type Queryable } from '../db/db.js';

export interface NewRequest { companyId: number; tenant: { id: number; name: string }; unitId: number | null; title: string; details: string | null; category: string; priority: string; visit?: string | null; source: 'WhatsApp' | 'Portal' }

/** A request the tenant made by themselves. The office sees it in the bell and on WhatsApp. */
export async function addRequest(db: Queryable, r: NewRequest) {
  const no = await nextNo(db, r.companyId, 'MR');
  const row = (await one(db, `INSERT INTO maintenance_requests (company_id, no, title, description, category, priority, unit_id, tenant_id, visit_time, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [r.companyId, no, r.title, r.details, r.category, r.priority, r.unitId, r.tenant.id, r.visit ?? null, r.source]))!;
  await db.query("INSERT INTO activity (company_id, resource, record_id, what) VALUES ($1, 'maintenance', $2, $3)", [r.companyId, row.id, `Added from ${r.source === 'Portal' ? 'the tenant portal' : 'WhatsApp'}`]);
  const unit = r.unitId ? await one(db, 'SELECT unit_no FROM units WHERE id = $1', [r.unitId]) : undefined;
  await raise(db, r.companyId, { key: `request:${row.id}`, title: `New maintenance request ${no}, priority ${r.priority}`, body: `${r.title}${unit ? `, unit ${unit.unit_no}` : ''}, ${r.tenant.name}`, link: `/maintenance/${row.id}`, whatsapp: true });
  return { id: row.id as number, no };
}
