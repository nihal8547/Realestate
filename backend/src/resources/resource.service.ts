import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { one, pool, tx, type Queryable, type Row } from '../db/db.js';
import { RESOURCE } from './definitions.js';
import { normalizePhone } from './phone.js';
import { REFS } from './refs.js';
import { pickKeys, shown, type Action, type Ctx, type Field, type Resource } from './types.js';

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const EMPTY = (v: unknown) => v === undefined || v === null || v === '';
const amount = z.coerce.number().min(0).max(999_999_999).transform((n) => Math.round(n * 100) / 100);
const lines = z.array(z.object({ description: z.string().trim().min(1, 'Each item needs a description.').max(300), amount: z.coerce.number().min(-999_999_999).max(999_999_999).transform((n) => Math.round(n * 100) / 100), maintenance_id: z.number().int().positive().optional() })).min(1, 'Add at least one item.').max(50);

function parse(f: Field, v: unknown): unknown {
  const text = (max: number) => z.string().trim().max(max).parse(v);
  switch (f.type) {
    case 'money': return amount.parse(v);
    case 'percent': return z.coerce.number().min(0).max(100).parse(v);
    case 'date': return z.string().refine(isDate, 'Use a real date.').parse(v);
    case 'time': return z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Use a time such as 14:30.').parse(v);
    case 'select': return z.enum(f.options as [string, ...string[]]).parse(v);
    case 'ref': return z.coerce.number().int().positive().parse(v);
    case 'bool': return v === true || v === 'true';
    case 'email': return z.email('Use a valid email address.').parse(text(200)).toLowerCase();
    case 'phone': return z.string().regex(/^\d{8,15}$/, 'Use a full number with country code, such as +974 5000 0000.').parse(normalizePhone(text(40)));
    case 'password': return z.string().min(10, 'Use at least 10 characters.').max(200).parse(v);
    case 'lines': return lines.parse(v);
    case 'textarea': return text(5000);
    default: return text(300);
  }
}

@Injectable()
export class ResourceService {
  get(key: string, ctx: Ctx, mode: 'read' | 'write' = 'read'): Resource {
    const r = RESOURCE.get(key);
    if (!r) throw new NotFoundException('Page not found.');
    if (!r[mode].includes(ctx.role)) throw new ForbiddenException('Your role cannot do this.');
    return r;
  }

  /** Every query starts here, so no query can reach another company's rows. */
  private base(r: Resource, ctx: Ctx, trash = false) {
    const params: unknown[] = [ctx.companyId];
    let where = `company_id = $1 AND deleted_at IS ${trash ? 'NOT ' : ''}NULL`;
    const scope = r.scope?.(ctx);
    if (scope) { params.push(scope.param); where += ` AND ${scope.sql} $${params.length}`; }
    return { params, where };
  }

  private columns(r: Resource, ctx: Ctx) { return r.columns.filter((c) => !c.roles || c.roles.includes(ctx.role)).map(({ roles: _, ...c }) => c); }

  /** The record's file rules, once it is sure that this user may open the record. */
  async files(key: string, ctx: Ctx, id: number, mode: 'read' | 'write') {
    const r = this.get(key, ctx);
    if (!r.files?.[mode].includes(ctx.role)) throw new ForbiddenException('Your role cannot do this.');
    await this.find(pool, r, ctx, id);
    return r.files;
  }
  note(ctx: Ctx, key: string, id: number, what: string) { return this.log(pool, ctx, RESOURCE.get(key)!, id, what); }

  async meta(key: string, ctx: Ctx) {
    const r = this.get(key, ctx);
    const canWrite = r.write.includes(ctx.role);
    const { params, where } = this.base(r, ctx);
    const filters = await Promise.all(r.filters.map(async (f) => ({
      ...f, options: (await pool.query(`SELECT DISTINCT ${f.key} AS v FROM ${r.view} WHERE ${where} AND ${f.key} IS NOT NULL ORDER BY 1 LIMIT 200`, params)).rows.map((x) => String(x.v)),
    })));
    return {
      key: r.key, title: r.title, one: r.one, name: r.name, status: r.status, columns: this.columns(r, ctx), filters, dateFilter: r.dateFilter, fields: r.fields, sort: r.sort,
      deleteText: r.deleteText ?? 'It moves to Trash and can be restored for 30 days.', canCreate: canWrite && !r.noCreate, canEdit: canWrite && !r.noEdit, canDelete: canWrite && !r.noDelete,
      bulkActions: (r.actions ?? []).filter((a) => a.bulk && a.roles.includes(ctx.role)).map(({ key, label, confirm }) => ({ key, label, confirm })),
    };
  }

  private filtered(r: Resource, ctx: Ctx, q: Record<string, string | undefined>) {
    const { params, where } = this.base(r, ctx, q.trash === '1');
    const parts = [where];
    const add = (v: unknown) => `$${params.push(v)}`;
    for (const word of (q.q ?? '').trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 6)) {
      const p = add(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
      parts.push(`(${r.search.map((c) => `${c}::text ILIKE ${p}`).join(' OR ')})`);
    }
    for (const f of r.filters) if (q[f.key]) parts.push(`${f.key}::text = ${add(q[f.key])}`);
    if (r.dateFilter) {
      if (q.from && isDate(q.from)) parts.push(`${r.dateFilter.key} >= ${add(q.from)}`);
      if (q.to && isDate(q.to)) parts.push(`${r.dateFilter.key} <= ${add(q.to)}`);
    }
    return { params, where: parts.join(' AND ') };
  }

  async list(key: string, ctx: Ctx, q: Record<string, string | undefined>) {
    const r = this.get(key, ctx);
    const { params, where } = this.filtered(r, ctx, q);
    const size = Math.min(100, Math.max(5, Math.floor(Number(q.size)) || 20));
    const page = Math.min(100_000, Math.max(1, Math.floor(Number(q.page)) || 1));
    const sortKey = (q.sort || r.sort).replace(/^-/, '');
    const sort = this.columns(r, ctx).some((c) => c.key === sortKey) || sortKey === r.sort.replace(/^-/, '') ? sortKey : 'id';
    const dir = (q.sort || r.sort).startsWith('-') ? 'DESC' : 'ASC';
    const card = r.cards.find((c) => c.key === q.card);
    // Card totals follow the search and filters, but not the picked card.
    const cardSql = r.cards.flatMap((c, i) => {
      const cond = c.match ? `FILTER (WHERE ${r.status} = ANY(ARRAY[${c.match.map((m) => `'${m}'`).join(',')}]::text[]))` : c.sum ? `FILTER (WHERE ${r.status} NOT IN ('Void', 'Rejected'))` : '';
      return [`count(*) ${cond} AS n${i}`, c.sum ? `coalesce(sum(${c.sum}) ${cond}, 0) AS s${i}` : `NULL AS s${i}`];
    });
    const totals = (await one(pool, `SELECT ${cardSql.join(', ')} FROM ${r.view} WHERE ${where}`, params))!;
    const cards = r.cards.map((c, i) => ({ key: c.key, label: c.label, note: c.note, count: totals[`n${i}`], sum: totals[`s${i}`] }));
    const rowWhere = card?.match ? `${where} AND ${r.status} = ANY($${params.push(card.match)}::text[])` : where;
    const total = (await one(pool, `SELECT count(*)::int AS n FROM ${r.view} WHERE ${rowWhere}`, params))!.n;
    const rows = (await pool.query(`SELECT * FROM ${r.view} WHERE ${rowWhere} ORDER BY ${sort} ${dir} NULLS LAST, id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, params)).rows;
    return { rows: rows.map((row) => this.present(r, ctx, row)), total, page, size, cards };
  }

  /** Tells the screen what may be done with a record, so the screen holds no rules. Only what the page shows or edits is sent. */
  private present(r: Resource, ctx: Ctx, row: Row) {
    const actions = (r.actions ?? []).filter((a) => a.roles.includes(ctx.role) && a.when(row)).map((a) => ({
      key: a.key, label: a.label, primary: a.primary, confirm: a.confirm, bulk: a.bulk,
      fields: a.fields?.map((f) => (typeof f.default === 'string' && f.default.startsWith('=') ? { ...f, default: row[f.default.slice(1)] } : f)),
    }));
    const canEdit = r.write.includes(ctx.role) && !r.noEdit;
    const keys = ['id', r.name, ...(r.status ? [r.status] : []), ...shown(this.columns(r, ctx)), ...(canEdit ? r.fields.map((f) => f.key) : [])];
    return { ...pickKeys(row, keys), _actions: row.deleted_at ? [] : actions, _locked: r.locked?.(row) ?? null, _editable: r.editable?.(row) ?? null, _voids: r.voids?.(row) ?? false };
  }

  private async find(db: Queryable, r: Resource, ctx: Ctx, id: number, trash = false): Promise<Row> {
    const { params, where } = this.base(r, ctx, trash);
    const row = await one(db, `SELECT * FROM ${r.view} WHERE ${where} AND id = $${params.push(id)}`, params);
    if (!row) throw new NotFoundException(`This ${r.one} was not found.`);
    return row;
  }

  async detail(key: string, ctx: Ctx, id: number) {
    const r = this.get(key, ctx);
    const row = await this.find(pool, r, ctx, id);
    const extra = r.detail ? await r.detail(pool, ctx, row) : {
      facts: this.columns(r, ctx).filter((c) => c.type !== 'chip').map((c) => ({ label: c.label, value: row[c.key], type: c.type })), sections: [] };
    const activity = (await pool.query('SELECT a.what, a.created_at, u.name AS who FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.resource = $1 AND a.record_id = $2 ORDER BY a.id DESC LIMIT 50', [r.key, id])).rows;
    const files = r.files?.read.includes(ctx.role) ? {
      kinds: r.files.write.includes(ctx.role) ? r.files.kinds : [], canDelete: r.files.write.includes(ctx.role) && ctx.role !== 'Maintenance staff',
      items: (await pool.query('SELECT id, name, kind, mime_type, size, uploaded_by, created_at FROM files WHERE resource = $1 AND record_id = $2 AND deleted_at IS NULL ORDER BY id', [r.key, id])).rows,
    } : undefined;
    return { record: this.present(r, ctx, row), ...extra, files, sections: extra.sections.filter((s) => !s.resource || RESOURCE.get(s.resource)!.read.includes(ctx.role)), activity };
  }

  async options(ref: string, ctx: Ctx, q: string, id?: number) {
    const def = REFS[ref];
    const allowed = [...RESOURCE.values()].some((r) => (r.write.includes(ctx.role) && r.fields.some((f) => f.ref === ref)) || r.actions?.some((a) => a.roles.includes(ctx.role) && a.fields?.some((f) => f.ref === ref)));
    if (!def || !allowed) throw new ForbiddenException('Your role cannot do this.');
    const params: unknown[] = [ctx.companyId];
    let where = 'company_id = $1';
    if (id) where += ` AND id = $${params.push(id)}`;
    else {
      where += ` AND deleted_at IS NULL${def.where ? ` AND ${def.where}` : ''}`;
      if (q.trim()) where += ` AND concat_ws(' ', ${def.label}, ${def.sub}) ILIKE $${params.push(`%${q.trim().replace(/[\\%_]/g, '\\$&')}%`)}`;
    }
    return (await pool.query(`SELECT id, ${def.label} AS label, ${def.sub} AS sub FROM ${def.from} WHERE ${where} ORDER BY 2 LIMIT 20`, params)).rows;
  }

  /** Checks input against the field list. Anything not in the list is ignored. */
  private async clean(db: Queryable, ctx: Ctx, fields: Field[], body: Row, existing: Row | null): Promise<Row> {
    const out: Row = {};
    const errors: Record<string, string> = {};
    for (const f of fields) {
      if (existing && (f.createOnly || !(f.key in body))) continue;
      const v = body[f.key];
      if (EMPTY(v) || (f.type === 'bool' && v === false)) {
        if (f.type === 'bool') out[f.key] = false;
        else if (f.type === 'password') continue;
        else if (f.required) errors[f.key] = `${f.label} is needed.`;
        else out[f.key] = f.type === 'money' || f.type === 'percent' ? (typeof f.default === 'number' ? f.default : null) : null;
        continue;
      }
      try {
        out[f.key] = parse(f, v);
      } catch (e) {
        errors[f.key] = e instanceof z.ZodError && !e.issues[0].message.startsWith('Invalid') ? e.issues[0].message : `Check ${f.label.toLowerCase()}.`;
        continue;
      }
      if (f.type === 'ref' && out[f.key] !== existing?.[f.key]) {
        const def = REFS[f.ref!];
        const found = await one(db, `SELECT 1 FROM ${def.from} WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL${def.where ? ` AND ${def.where}` : ''}`, [out[f.key], ctx.companyId]);
        if (!found) errors[f.key] = `Pick ${f.label.toLowerCase()} from the list.`;
      }
    }
    if (Object.keys(errors).length) throw new BadRequestException({ message: Object.values(errors)[0], errors });
    return out;
  }

  private async log(db: Queryable, ctx: Ctx, r: Resource, id: number, what: string) {
    await db.query('INSERT INTO activity (company_id, resource, record_id, user_id, what) VALUES ($1,$2,$3,$4,$5)', [ctx.companyId, r.key, id, ctx.userId, what]);
  }

  async create(key: string, ctx: Ctx, body: Row) {
    const r = this.get(key, ctx, 'write');
    if (r.noCreate) throw new ForbiddenException('This cannot be added by hand.');
    return tx(async (db) => {
      const input = await this.clean(db, ctx, r.fields, body, null);
      const values = r.prepare ? await r.prepare(db, ctx, input, null) : input;
      const cols = Object.keys(values);
      const row = await one(db, `INSERT INTO ${r.table} (company_id, ${cols.join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`, [ctx.companyId, ...Object.values(values)]);
      const said = await r.created?.(db, ctx, row!.id, input);
      await this.log(db, ctx, r, row!.id, 'Created');
      return { id: row!.id, message: 'Saved.', ...(typeof said === 'string' ? { message: said } : said) };
    });
  }

  async update(key: string, ctx: Ctx, id: number, body: Row) {
    const r = this.get(key, ctx, 'write');
    if (r.noEdit) throw new ForbiddenException('This cannot be changed.');
    return tx(async (db) => {
      await db.query(`SELECT 1 FROM ${r.table} WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, ctx.companyId]);
      const before = await this.find(db, r, ctx, id);
      const reason = r.locked?.(before);
      if (reason) throw new BadRequestException(reason);
      const only = r.editable?.(before);
      const input = await this.clean(db, ctx, only ? r.fields.filter((f) => only.includes(f.key)) : r.fields, body, before);
      const values = r.prepare ? await r.prepare(db, ctx, input, before) : input;
      const cols = Object.keys(values);
      if (cols.length) {
        await db.query(`UPDATE ${r.table} SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')} WHERE id = $1 AND company_id = $2`, [id, ctx.companyId, ...Object.values(values)]);
        const after = await this.find(db, r, { ...ctx, role: 'Admin' }, id);
        await r.updated?.(db, ctx, before, { ...after, password_changed: 'password_hash' in values });
        const changed = r.fields.filter((f) => f.key in input && String(input[f.key] ?? '') !== String(before[f.key] ?? '')).map((f) => f.label.toLowerCase());
        if (changed.length) await this.log(db, ctx, r, id, `Changed ${changed.join(', ')}`);
      }
      return { id, message: 'Saved.' };
    });
  }

  async remove(key: string, ctx: Ctx, id: number) {
    const r = this.get(key, ctx, 'write');
    if (r.noDelete) throw new ForbiddenException('This cannot be deleted.');
    return tx(async (db) => {
      await db.query(`SELECT 1 FROM ${r.table} WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, ctx.companyId]);
      const row = await this.find(db, r, ctx, id);
      if (r.voids?.(row)) {
        await r.void!(db, ctx, row);
        await this.log(db, ctx, r, id, 'Voided');
        return { message: `${row[r.name]} voided. It stays in the history.` };
      }
      await r.beforeDelete?.(db, ctx, row);
      await db.query(`UPDATE ${r.table} SET deleted_at = now() WHERE id = $1`, [id]);
      await this.log(db, ctx, r, id, 'Moved to Trash');
      return { message: `${row[r.name]} moved to Trash.` };
    });
  }

  async restore(key: string, ctx: Ctx, id: number) {
    const r = this.get(key, ctx, 'write');
    if (r.noDelete) throw new ForbiddenException('This cannot be restored.');
    return tx(async (db) => {
      const row = await this.find(db, r, ctx, id, true);
      await r.beforeRestore?.(db, ctx, row);
      await db.query(`UPDATE ${r.table} SET deleted_at = NULL WHERE id = $1`, [id]);
      await this.log(db, ctx, r, id, 'Restored from Trash');
      return { message: `${row[r.name]} restored.` };
    });
  }

  async act(key: string, ctx: Ctx, id: number, actionKey: string, body: Row) {
    const r = this.get(key, ctx);
    const action = r.actions?.find((a) => a.key === actionKey);
    if (!action) throw new NotFoundException('Unknown action.');
    if (!action.roles.includes(ctx.role)) throw new ForbiddenException('Your role cannot do this.');
    return tx((db) => this.run(db, r, ctx, id, action, body));
  }

  private async run(db: Queryable, r: Resource, ctx: Ctx, id: number, action: Action, body: Row) {
    await db.query(`SELECT 1 FROM ${r.table} WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, ctx.companyId]);
    const row = await this.find(db, r, ctx, id);
    if (!action.when(row)) throw new BadRequestException(`${row[r.name]}: this is no longer possible. Reload the page.`);
    const input = await this.clean(db, ctx, action.fields ?? [], body, null);
    const said = await action.run(db, ctx, row, input);
    await this.log(db, ctx, r, id, action.label);
    return typeof said === 'string' ? { message: said } : said;
  }

  /** Each record is handled on its own, so one problem does not stop the rest. */
  async bulk(key: string, ctx: Ctx, actionKey: string, ids: number[]) {
    const r = this.get(key, ctx);
    if (!r.actions?.find((a) => a.key === actionKey)?.bulk) throw new BadRequestException('This cannot be done for many records at once.');
    let done = 0;
    const problems: string[] = [];
    for (const id of ids) {
      try { await this.act(key, ctx, id, actionKey, {}); done++; } catch (e) {
        if (!(e instanceof BadRequestException || e instanceof NotFoundException)) throw e;
        problems.push(e.message);
      }
    }
    return { message: `${done} done.${problems.length ? ` ${problems.length} not done: ${problems[0]}` : ''}`, done, problems };
  }
}
