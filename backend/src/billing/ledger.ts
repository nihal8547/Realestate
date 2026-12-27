import { BadRequestException } from '@nestjs/common';
import { one, type Queryable } from '../db/db.js';

/** Accounts the system posts to by itself. They cannot be deleted. */
export const DEFAULT_ACCOUNTS: [code: string, name: string, type: string, key: string | null][] = [
  ['1010', 'Bank account', 'Asset', 'bank'],
  ['1020', 'Cash in hand', 'Asset', 'cash'],
  ['1100', 'Rent receivable', 'Asset', 'receivable'],
  ['2010', 'Vendor bills to pay', 'Liability', 'payable'],
  ['2100', 'VAT payable', 'Liability', 'vat'],
  ['2200', 'Security deposits held', 'Liability', 'deposits'],
  ['3010', "Owner's capital", 'Equity', 'capital'],
  ['4010', 'Residential rent', 'Income', 'rent_residential'],
  ['4020', 'Commercial rent', 'Income', 'rent_commercial'],
  ['4090', 'Other income', 'Income', 'other_income'],
  ['5010', 'Repairs and maintenance', 'Expense', null],
  ['5020', 'Utilities', 'Expense', null],
  ['5030', 'Cleaning', 'Expense', null],
  ['5040', 'Security', 'Expense', null],
  ['5090', 'Other expenses', 'Expense', null],
];

export interface Line { account: string | number; debit?: number; credit?: number }

export async function post(db: Queryable, companyId: number, date: string, memo: string, sourceType: string, sourceId: number, lines: Line[]) {
  const entry = await one(db, 'INSERT INTO journal_entries (company_id, date, memo, source_type, source_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [companyId, date, memo, sourceType, sourceId]);
  for (const l of lines) {
    if (!l.debit && !l.credit) continue;
    const r = await db.query(
      `INSERT INTO journal_lines (entry_id, account_id, debit, credit)
       SELECT $1, id, $3, $4 FROM accounts WHERE company_id = $2 AND ${typeof l.account === 'number' ? 'id' : 'system_key'} = $5`,
      [entry!.id, companyId, l.debit ?? 0, l.credit ?? 0, l.account]);
    if (r.rowCount !== 1) throw new BadRequestException(`Account ${l.account} is missing from the chart of accounts.`);
  }
}

/** Undoes every open entry of a record with an opposite entry, so history stays. */
export async function reverse(db: Queryable, companyId: number, sourceType: string, sourceId: number, memo: string) {
  const entries = await db.query('UPDATE journal_entries SET reversed = true WHERE company_id = $1 AND source_type = $2 AND source_id = $3 AND NOT reversed RETURNING id', [companyId, sourceType, sourceId]);
  for (const { id } of entries.rows) {
    const e = await one(db, `INSERT INTO journal_entries (company_id, date, memo, source_type, source_id, reversed)
      VALUES ($1, company_today($1), $2, $3, $4, true) RETURNING id`, [companyId, memo, sourceType, sourceId]);
    await db.query('INSERT INTO journal_lines (entry_id, account_id, debit, credit) SELECT $1, account_id, credit, debit FROM journal_lines WHERE entry_id = $2', [e!.id, id]);
  }
}
