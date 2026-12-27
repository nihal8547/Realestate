import { BadRequestException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, ParseIntPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { Public, User } from '../auth/auth.js';
import { sign } from '../auth/hash.js';
import { one, pool } from '../db/db.js';
import { Limit, tooMany } from '../limits.js';
import { ResourceService } from '../resources/resource.service.js';
import type { Ctx } from '../resources/types.js';
import { pdf, readUpload, saveFile, sendFile } from './files.js';
import { invoicePdf, receiptPdf } from './pdf.js';

const uploads = new Limit(120, 600);

@Controller('api')
export class DocumentsController {
  constructor(private readonly resources: ResourceService) {}

  @Get('documents/:kind/:id')
  async document(@User() u: Ctx, @Param('kind') kind: string, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    if (kind !== 'invoice' && kind !== 'receipt') throw new NotFoundException('Document not found.');
    this.resources.get(kind === 'invoice' ? 'invoices' : 'payments', u);
    pdf(res, await (kind === 'invoice' ? invoicePdf : receiptPdf)(pool, u.companyId, id));
  }

  @Post('r/:key/:id/files')
  async add(@User() u: Ctx, @Param('key') key: string, @Param('id', ParseIntPipe) id: number, @Query('name') name: unknown, @Query('kind') kind: unknown, @Req() req: Request) {
    const files = await this.resources.files(key, u, id, 'write');
    if (typeof kind !== 'string' || !files.kinds.includes(kind)) throw new BadRequestException('Pick what kind of file this is.');
    if (!uploads.add(String(u.userId))) throw tooMany();
    const data = await readUpload(req);
    const file = await saveFile(pool, { companyId: u.companyId, resource: key, recordId: id, kind, name: typeof name === 'string' ? name : undefined, by: u.name, data });
    await this.resources.note(u, key, id, `Added file: ${kind}`);
    return { id: file, message: 'File added.' };
  }

  /** Whoever may see the record's files may open one. The record is looked up first, inside the user's own company. */
  @Get('files/:id')
  async file(@User() u: Ctx, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const f = await one(pool, 'SELECT * FROM files WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, u.companyId]);
    if (!f) throw new NotFoundException('File not found.');
    await this.resources.files(f.resource, u, f.record_id, 'read');
    sendFile(res, f);
  }

  @Delete('files/:id')
  async remove(@User() u: Ctx, @Param('id', ParseIntPipe) id: number) {
    const f = await one(pool, 'SELECT resource, record_id, kind FROM files WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, u.companyId]);
    if (!f) throw new NotFoundException('File not found.');
    await this.resources.files(f.resource, u, f.record_id, 'write');
    if (u.role === 'Maintenance staff') throw new ForbiddenException('Only the office can delete files.');
    await pool.query('UPDATE files SET deleted_at = now() WHERE id = $1', [id]);
    await this.resources.note(u, f.resource, f.record_id, `Deleted file: ${f.kind}`);
    return { message: 'File deleted.' };
  }

  /** WhatsApp's Cloud API fetches a PDF from here. The link is signed, for one document and one day. */
  @Public() @Get('share/:message/:until/:sign')
  async share(@Param('message', ParseIntPipe) message: number, @Param('until', ParseIntPipe) until: number, @Param('sign') given: string, @Res() res: Response) {
    const right = Buffer.from(sign('share', `${message}:${until}`)), got = Buffer.from(given);
    if (right.length !== got.length || !timingSafeEqual(right, got) || until < Date.now() / 1000) throw new NotFoundException('This link does not work any more.');
    const m = await one(pool, 'SELECT company_id, tenant_id, document, document_id FROM outbox WHERE id = $1 AND document IS NOT NULL', [message]);
    if (!m) throw new NotFoundException('This link does not work any more.');
    const f = await (m.document === 'invoice' ? invoicePdf : receiptPdf)(pool, m.company_id, m.document_id);
    if (f.state !== 'Approved' || f.tenantId !== m.tenant_id) throw new NotFoundException('This link does not work any more.');
    pdf(res, f);
  }
}
