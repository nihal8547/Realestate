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
  ['2300', 'Payable to owners', 'Liability', 'owner_payable'],
  ['2310', 'Owner rent not yet collected', 'Liability', 'owner_uncollected'],
  ['3010', "Owner's capital", 'Equity', 'capital'],
  ['4010', 'Residential rent', 'Income', 'rent_residential'],
  ['4020', 'Commercial rent', 'Income', 'rent_commercial'],
  ['4030', 'Management fee income', 'Income', 'fee_income'],
  ['4090', 'Other income', 'Income', 'other_income'],
  ['5010', 'Repairs and maintenance', 'Expense', 'repairs'],
  ['5020', 'Utilities', 'Expense', null],
  ['5030', 'Cleaning', 'Expense', null],
  ['5040', 'Security', 'Expense', null],
  ['5090', 'Other expenses', 'Expense', null],
];

/** What a line on the owners' account is for. The owner statement is built from these. */
export type Part = 'Rent' | 'Fee' | 'Expense' | 'Payout';
export interface Line { account: string | number; debit?: number; credit?: number; owner?: number | null; part?: Part }

export async function post(db: Queryable, companyId: number, date: string, memo: string, sourceType: string, sourceId: number, lines: Line[], propertyId: number | null = null) {
  const entry = await one(db, 'INSERT INTO journal_entries (company_id, date, memo, source_type, source_id, property_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [companyId, date, memo, sourceType, sourceId, propertyId]);
  for (const l of lines) {
    const amount = Math.round(((l.debit ?? 0) - (l.credit ?? 0)) * 100) / 100;
    if (!amount) continue;
    const r = await db.query(
      `INSERT INTO journal_lines (entry_id, account_id, debit, credit, owner_id, part)
       SELECT $1, id, $3, $4, $6, $7 FROM accounts WHERE company_id = $2 AND ${typeof l.account === 'number' ? 'id' : 'system_key'} = $5`,
      [entry!.id, companyId, Math.max(amount, 0), Math.max(-amount, 0), l.account, l.owner ?? null, l.part ?? null]);
    if (r.rowCount !== 1) throw new BadRequestException(`Account ${l.account} is missing from the chart of accounts.`);
  }
}

/** Undoes every open entry of a record with an opposite entry, so history stays. */
export async function reverse(db: Queryable, companyId: number, sourceType: string, sourceId: number, memo: string) {
  const entries = await db.query('UPDATE journal_entries SET reversed = true WHERE company_id = $1 AND source_type = $2 AND source_id = $3 AND NOT reversed RETURNING id, property_id', [companyId, sourceType, sourceId]);
  for (const { id, property_id } of entries.rows) {
    const e = await one(db, `INSERT INTO journal_entries (company_id, date, memo, source_type, source_id, property_id, reversed)
      VALUES ($1, company_today($1), $2, $3, $4, $5, true) RETURNING id`, [companyId, memo, sourceType, sourceId, property_id]);
    await db.query('INSERT INTO journal_lines (entry_id, account_id, debit, credit, owner_id, part) SELECT $1, account_id, credit, debit, owner_id, part FROM journal_lines WHERE entry_id = $2', [e!.id, id]);
  }
}
