import { Controller, ForbiddenException, Get, HttpCode, NotFoundException, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Public } from '../auth/auth.js';

/**
 * The public door for Meta's Cloud API. Evolution API does not check who calls its own webhook, so anyone could pretend
 * to be a tenant there. Here Meta's signature is checked first, and only then is the event passed to Evolution API.
 */
@Public()
@Controller('api/whatsapp/meta')
export class MetaController {
  @Get()
  verify(@Query() q: Record<string, unknown>, @Res() res: Response) {
    const token = process.env.META_VERIFY_TOKEN;
    if (!token || q['hub.verify_token'] !== token) throw new ForbiddenException('Wrong verify token.');
    res.type('text/plain').send(String(q['hub.challenge'] ?? '').slice(0, 200));
  }

  @Post() @HttpCode(200)
  async event(@Req() req: Request) {
    const secret = process.env.META_APP_SECRET, target = process.env.EVOLUTION_URL;
    if (!secret || !target) throw new NotFoundException('The Cloud API is not set up.');
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const right = Buffer.from(`sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`), got = Buffer.from(String(req.headers['x-hub-signature-256'] ?? ''));
    if (right.length !== got.length || !timingSafeEqual(right, got)) throw new ForbiddenException('Wrong signature.');
    const r = await fetch(`${target}/webhook/meta`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: new Uint8Array(raw), signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`Evolution API answered ${r.status} to a Meta event.`); // Meta tries again later
    return { ok: true };
  }
}
