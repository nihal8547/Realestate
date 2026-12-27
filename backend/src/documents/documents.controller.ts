import { Controller, ForbiddenException, Get, NotFoundException, Param, ParseIntPipe, Res } from '@nestjs/common';
import type { Response } from 'express';
import { User } from '../auth/auth.js';
import { one, pool } from '../db/db.js';
import { ResourceService } from '../resources/resource.service.js';
import type { Ctx } from '../resources/types.js';
import { invoicePdf, receiptPdf } from './pdf.js';

@Controller('api')
export class DocumentsController {
  constructor(private readonly resources: ResourceService) {}

  @Get('documents/:kind/:id')
  async document(@User() u: Ctx, @Param('kind') kind: string, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    if (kind !== 'invoice' && kind !== 'receipt') throw new NotFoundException('Document not found.');
    this.resources.get(kind === 'invoice' ? 'invoices' : 'payments', u);
    const f = await (kind === 'invoice' ? invoicePdf : receiptPdf)(pool, u.companyId, id);
    res.type('application/pdf').set('Content-Disposition', `inline; filename="${f.name}"`).send(f.data);
  }

  /** Photos tenants send with a maintenance request. */
  @Get('files/:id')
  async file(@User() u: Ctx, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const f = await one(pool, 'SELECT f.*, m.assigned_to FROM files f JOIN maintenance_requests m ON m.id = f.maintenance_id WHERE f.id = $1 AND f.company_id = $2', [id, u.companyId]);
    if (!f) throw new NotFoundException('File not found.');
    if (u.role === 'Maintenance staff' && f.assigned_to !== u.userId) throw new ForbiddenException('This request is not assigned to you.');
    res.type(f.mime_type).set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'private, max-age=86400').send(f.data);
  }
}
