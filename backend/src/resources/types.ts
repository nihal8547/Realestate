import type { Queryable, Row } from '../db/db.js';

export type Role = 'Admin' | 'Property manager' | 'Leasing agent' | 'Accountant' | 'Maintenance staff';
export interface Ctx { userId: number | null; companyId: number; role: Role; name: string }

export type FieldType = 'text' | 'textarea' | 'email' | 'phone' | 'password' | 'money' | 'percent' | 'date' | 'time' | 'select' | 'ref' | 'bool' | 'lines';
export interface Field {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  ref?: string;
  help?: string;
  default?: unknown;
  /** Shown only when a record is created. */
  createOnly?: boolean;
}
export interface Column { key: string; label: string; type: 'text' | 'money' | 'number' | 'date' | 'datetime' | 'chip'; sub?: string; subType?: 'date'; /** Only these roles see it. */ roles?: Role[] }
export interface Card { key: string; label: string; match?: string[]; sum?: string; note?: string }
export interface Action {
  key: string;
  label: string;
  primary?: boolean;
  roles: Role[];
  when: (row: Row) => boolean;
  fields?: Field[];
  /** Asked before the action runs. */
  confirm?: string;
  bulk?: boolean;
  run: (db: Queryable, ctx: Ctx, row: Row, input: Row) => Promise<Said>;
}
/** What the person is told afterwards. A link is shown with a copy button. */
export type Said = string | { message: string; link?: string };
export interface Section { title: string; columns: Column[]; rows: Row[]; resource?: string }
export interface Resource {
  key: string;
  title: string;
  one: string;
  table: string;
  view: string;
  /** Column used as the record's name in titles and messages. */
  name: string;
  status?: string;
  columns: Column[];
  search: string[];
  filters: { key: string; label: string }[];
  /** Date column behind the From and To filters. */
  dateFilter?: { key: string; label: string };
  cards: Card[];
  fields: Field[];
  sort: string;
  read: Role[];
  write: Role[];
  actions?: Action[];
  noCreate?: boolean;
  noEdit?: boolean;
  noDelete?: boolean;
  deleteText?: string;
  /** Which files can be kept with a record, and who sees and adds them. */
  files?: { kinds: string[]; read: Role[]; write: Role[] };
  /** Extra SQL condition for this user, using $n placeholders starting at the given index. */
  scope?: (ctx: Ctx) => { sql: string; param: unknown } | null;
  /** Reason the record cannot be edited, or null. */
  locked?: (row: Row) => string | null;
  /** Fields that stay editable on a locked-down record. */
  editable?: (row: Row) => string[] | null;
  /** Turns checked input into column values. */
  prepare?: (db: Queryable, ctx: Ctx, input: Row, existing: Row | null) => Promise<Row>;
  created?: (db: Queryable, ctx: Ctx, id: number, input: Row) => Promise<Said | void>;
  updated?: (db: Queryable, ctx: Ctx, before: Row, after: Row) => Promise<void>;
  /** True when Delete must void the record instead. */
  voids?: (row: Row) => boolean;
  void?: (db: Queryable, ctx: Ctx, row: Row) => Promise<void>;
  /** Throws when the record must not be deleted. */
  beforeDelete?: (db: Queryable, ctx: Ctx, row: Row) => Promise<void>;
  /** Throws when the record must not come back from Trash. */
  beforeRestore?: (db: Queryable, ctx: Ctx, row: Row) => Promise<void>;
  detail?: (db: Queryable, ctx: Ctx, row: Row) => Promise<{ facts: { label: string; value: unknown; type?: Column['type'] }[]; sections: Section[]; document?: string; link?: string }>;
}

export const shown = (columns: Column[]) => columns.flatMap((c) => (c.sub ? [c.key, c.sub] : [c.key]));
export const pickKeys = (row: Row, keys: string[]): Row => Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k]]));
