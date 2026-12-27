import { BadRequestException, HttpException, PayloadTooLargeException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { one, type Queryable, type Row } from '../db/db.js';

export const MAX_FILE = 8 * 1024 * 1024;
const MAX_FILES = 40;

/** Reads an upload that is sent as it is, not as a form. Stops as soon as it is too large. */
export async function readUpload(req: Request): Promise<Buffer> {
  if (Number(req.headers['content-length']) > MAX_FILE) throw new PayloadTooLargeException('The file is too large. The limit is 8 MB.');
  if (req.readableEnded) throw new BadRequestException('Send the file itself, as a PDF or a photo.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_FILE) throw new PayloadTooLargeException('The file is too large. The limit is 8 MB.');
    chunks.push(chunk);
  }
  if (!size) throw new BadRequestException('The file is empty.');
  return Buffer.concat(chunks);
}

/** The type comes from the content itself. What the sender calls it is not trusted. */
export function fileType(b: Buffer): { mime: string; ext: string } | null {
  const hex = b.subarray(0, 12).toString('hex');
  if (hex.startsWith('255044462d')) return { mime: 'application/pdf', ext: 'pdf' };
  if (hex.startsWith('ffd8ff')) return { mime: 'image/jpeg', ext: 'jpg' };
  if (hex.startsWith('89504e470d0a1a0a')) return { mime: 'image/png', ext: 'png' };
  if (hex.startsWith('52494646') && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

export interface NewFile { companyId: number; resource: string; recordId: number; kind: string; name?: string; by: string; data: Buffer; imagesOnly?: boolean }
export async function saveFile(db: Queryable, f: NewFile): Promise<number> {
  const type = fileType(f.data);
  if (!type || (f.imagesOnly && !type.mime.startsWith('image/'))) throw new BadRequestException(f.imagesOnly ? 'Send a photo in JPG, PNG or WebP format.' : 'Only PDF, JPG, PNG and WebP files can be added.');
  const { n } = (await one(db, 'SELECT count(*)::int AS n FROM files WHERE resource = $1 AND record_id = $2 AND deleted_at IS NULL', [f.resource, f.recordId]))!;
  if (n >= MAX_FILES) throw new HttpException('This record already has 40 files. Delete one first.', 400);
  const base = (f.name ?? '').replace(/\.[^.]*$/, '').replace(/[\u0000-\u001f\u007f"\\/<>:|?*\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || f.kind;
  const row = await one(db, 'INSERT INTO files (company_id, resource, record_id, kind, name, mime_type, size, uploaded_by, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
    [f.companyId, f.resource, f.recordId, f.kind, `${base}.${type.ext}`, type.mime, f.data.length, f.by, f.data]);
  return row!.id;
}

export function sendFile(res: Response, f: Row) {
  res.type(f.mime_type).set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}` }).send(f.data);
}
export const pdf = (res: Response, f: { name: string; data: Buffer }) => res.type('application/pdf').set('Content-Disposition', `inline; filename="${f.name}"`).send(f.data);
