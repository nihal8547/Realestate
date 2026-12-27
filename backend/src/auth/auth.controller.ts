import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { one, pool } from '../db/db.js';
import { RESOURCES } from '../resources/definitions.js';
import type { Ctx } from '../resources/types.js';
import { AuthService, COOKIE, Public, readCookie, User } from './auth.js';

@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}
  private readonly cookie = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.COOKIE_SECURE === 'true', path: '/' };

  @Public() @Post('login') @HttpCode(200)
  async login(@Body() body: { email?: unknown; password?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (typeof body?.email !== 'string' || typeof body.password !== 'string' || body.email.length > 200 || body.password.length > 200) throw new BadRequestException('Enter your email and password.');
    const { token, maxAge } = await this.auth.login(body.email.trim(), body.password, req.ip ?? '');
    res.cookie(COOKIE, token, { ...this.cookie, maxAge });
    return { ok: true };
  }

  @Public() @Post('logout') @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readCookie(req));
    res.clearCookie(COOKIE, this.cookie);
    return { ok: true };
  }

  /** Who is signed in, and which pages the menu may show. */
  @Get('me')
  async me(@User() user: Ctx) {
    const c = await one(pool, 'SELECT name, currency, company_today(id) AS today FROM companies WHERE id = $1', [user.companyId]);
    return {
      name: user.name, role: user.role, company: c!.name, currency: c!.currency, today: c!.today,
      pages: [...(user.role === 'Maintenance staff' ? [] : ['dashboard']), ...RESOURCES.filter((r) => r.read.includes(user.role)).map((r) => r.key),
        ...(['Admin', 'Property manager', 'Accountant'].includes(user.role) ? ['reports'] : []), ...(user.role === 'Admin' ? ['settings'] : [])],
    };
  }
}
