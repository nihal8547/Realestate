import { Body, Controller, HttpCode, NotFoundException, Param, ParseIntPipe, Post } from '@nestjs/common';
import { raise } from '../alerts.js';
import { Automation } from '../auth/auth.js';
import { pool } from '../db/db.js';
import { JOBS, runJob } from './jobs.js';
import { WhatsappService } from './whatsapp.service.js';

/** The only routes n8n uses. They need the x-automation-key header. */
@Automation()
@Controller('automation')
export class AutomationController {
  constructor(private readonly whatsapp: WhatsappService) {}

  @Post('outbox/claim') @HttpCode(200) async claim() { return { messages: await this.whatsapp.claim() }; }
  @Post('outbox/:id/result') @HttpCode(200) result(@Param('id', ParseIntPipe) id: number, @Body() body: Record<string, unknown>) { return this.whatsapp.result(id, body ?? {}); }
  @Post('whatsapp/webhook') @HttpCode(200) webhook(@Body() body: Record<string, unknown>) { return this.whatsapp.webhook(body); }
  /** n8n's error workflow reports here when another workflow stops with an error. */
  @Post('alert') @HttpCode(200)
  async alert(@Body() body: Record<string, unknown>) {
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    const workflow = text(body?.workflow, 200) || 'A workflow';
    const companies = (await pool.query('SELECT id FROM companies WHERE whatsapp_instance IS NOT NULL')).rows;
    for (const c of companies) await raise(pool, c.id, { key: `n8n:${workflow}`, title: 'An n8n workflow stopped with an error', body: `${workflow}: ${text(body?.message, 500) || 'No details.'}`, whatsapp: true });
    return { ok: true };
  }
  @Post('jobs/:name') @HttpCode(200)
  job(@Param('name') name: string) {
    if (!Object.hasOwn(JOBS, name)) throw new NotFoundException('Unknown job.');
    return runJob(name);
  }
}
