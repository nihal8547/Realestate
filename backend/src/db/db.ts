import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v); // keep 'YYYY-MM-DD', no time zone shifts
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

export type Row = Record<string, any>;
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');
export const pool = new pg.Pool({
  connectionString, max: 10,
  // One slow or stuck query must not hold up everyone else.
  connectionTimeoutMillis: 5_000, statement_timeout: 15_000, idle_in_transaction_session_timeout: 30_000,
});
pool.on('error', (e) => console.error('Idle database connection failed:', e.message));

export async function tx<T>(work: (db: Queryable) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function one(db: Queryable, sql: string, params: unknown[] = []): Promise<Row | undefined> {
  return (await db.query(sql, params)).rows[0];
}

/** Next number in a company's own series, such as INV-0001. */
export async function nextNo(db: Queryable, companyId: number, prefix: string): Promise<string> {
  const r = await one(db, `INSERT INTO counters VALUES ($1, $2, 1)
    ON CONFLICT (company_id, prefix) DO UPDATE SET value = counters.value + 1 RETURNING value`, [companyId, prefix]);
  return `${prefix}-${String(r!.value).padStart(4, '0')}`;
}

export async function migrate(): Promise<string[]> {
  const dir = fileURLToPath(new URL('../../migrations/', import.meta.url));
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const applied: string[] = [];
  for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    await tx(async (db) => {
      await db.query('SET LOCAL statement_timeout = 0');
      await db.query(await readFile(dir + name, 'utf8'));
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    });
    applied.push(name);
  }
  return applied;
}
