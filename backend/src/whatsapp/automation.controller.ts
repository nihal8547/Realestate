import { Body, Controller, HttpCode, NotFoundException, Param, ParseIntPipe, Post } from '@nestjs/common';
import { Automation } from '../auth/auth.js';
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
  @Post('jobs/:name') @HttpCode(200)
  job(@Param('name') name: string) {
    if (!Object.hasOwn(JOBS, name)) throw new NotFoundException('Unknown job.');
    return runJob(name);
  }
}
