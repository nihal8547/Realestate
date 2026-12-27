export type Row = Record<string, any>;
export interface Field { key: string; label: string; type: string; required?: boolean; options?: string[]; ref?: string; help?: string; default?: unknown; createOnly?: boolean }
export interface Column { key: string; label: string; type: string; sub?: string; subType?: string }
export interface Action { key: string; label: string; primary?: boolean; confirm?: string; bulk?: boolean; fields?: Field[] }
export interface Meta {
  key: string; title: string; one: string; name: string; status?: string; columns: Column[]; filters: { key: string; label: string; options: string[] }[]; dateFilter?: { key: string; label: string };
  fields: Field[]; sort: string; deleteText: string; canCreate: boolean; canEdit: boolean; canDelete: boolean; bulkActions: Action[];
}
export interface List { rows: Row[]; total: number; page: number; size: number; cards: { key: string; label: string; note?: string; count: number; sum: number | null }[] }
export interface FileItem { id: number; name: string; kind: string; mime_type: string; size: number; uploaded_by: string | null; created_at: string }
export interface Me { alerts: number | null; name: string; role: string; company: string; currency: string; today: string; pages: string[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly errors: Record<string, string> = {}) { super(message); }
}

const OPEN = ['auth/login', 'portal/login']; // a wrong password is not an ended session
/** A Blob is sent as it is; anything else goes as JSON. */
export async function api<T = Row>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, { method, headers: body instanceof Blob ? { 'content-type': 'application/octet-stream' } : body ? { 'content-type': 'application/json' } : {}, body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError('No connection. Check your internet and try again.', 0);
  }
  if (res.status === 401 && path.startsWith('portal/') && !OPEN.includes(path)) window.dispatchEvent(new Event('portal-signed-out'));
  else if (res.status === 401 && !OPEN.includes(path)) {
    window.location.href = '/login';
    return new Promise(() => {}); // the page is leaving
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.message ?? 'The server did not answer. Try again.', res.status, data.errors);
  return data;
}

export const money = (n: unknown) => Number(n ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: Number(n ?? 0) % 1 ? 2 : 0 });
export const date = (v: string) => new Date(`${v.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function show(v: unknown, type?: string): string {
  if (v === null || v === undefined || v === '') return type === 'money' ? '0' : 'None';
  if (type === 'money') return money(v);
  if (type === 'date') return date(String(v));
  if (type === 'datetime') return new Date(String(v)).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return String(v);
}
