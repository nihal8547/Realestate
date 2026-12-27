import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { one, pool } from '../db/db.js';
import { RESOURCE, RESOURCES } from '../resources/definitions.js';
import type { Ctx } from '../resources/types.js';
import { AuthService, COOKIE, Public, readCookie, User } from './auth.js';

function goodPassword(v: unknown): string {
  if (typeof v !== 'string' || v.length < 10 || v.length > 200) throw new BadRequestException('Use a password with at least 10 characters.');
  return v;
}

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

  @Public() @Post('forgot') @HttpCode(200)
  forgot(@Body() body: { email?: unknown }, @Req() req: Request) {
    if (typeof body?.email !== 'string' || !body.email.trim() || body.email.length > 200) throw new BadRequestException('Enter your email.');
    this.auth.forgot(body.email.trim(), req.ip ?? '');
    return { message: 'If this email has an account, a link is on its way. If no email comes in a few minutes, ask your Admin for a sign-in link.' };
  }

  @Public() @Post('set-password') @HttpCode(200)
  async setPassword(@Body() body: { token?: unknown; password?: unknown }, @Req() req: Request) {
    if (typeof body?.token !== 'string' || body.token.length > 100) throw new BadRequestException('This link is not complete. Open it again from the message.');
    await this.auth.setPassword(body.token, goodPassword(body.password), req.ip ?? '');
    return { message: 'Your password is saved. You can sign in now.' };
  }

  @Post('password') @HttpCode(200)
  async password(@User() user: Ctx, @Body() body: { current?: unknown; password?: unknown }, @Req() req: Request) {
    if (typeof body?.current !== 'string' || body.current.length > 200) throw new BadRequestException('Enter your current password.');
    await this.auth.changePassword(user.userId!, body.current, goodPassword(body.password), readCookie(req));
    return { message: 'Your password is changed. Your other devices are signed out.' };
  }

  /** Who is signed in, and which pages the menu may show. */
  @Get('me')
  async me(@User() user: Ctx) {
    const c = await one(pool, 'SELECT name, currency, company_today(id) AS today FROM companies WHERE id = $1', [user.companyId]);
    const alerts = RESOURCE.get('alerts')!.read.includes(user.role) ? (await one(pool, "SELECT count(*)::int AS n FROM alerts WHERE company_id = $1 AND state = 'Open'", [user.companyId]))!.n : null;
    return {
      name: user.name, alerts, role: user.role, company: c!.name, currency: c!.currency, today: c!.today,
      pages: [...(user.role === 'Maintenance staff' ? [] : ['dashboard']), ...RESOURCES.filter((r) => r.read.includes(user.role)).map((r) => r.key),
        ...(['Admin', 'Property manager', 'Accountant'].includes(user.role) ? ['reports'] : []), ...(user.role === 'Admin' ? ['settings'] : [])],
    };
  }
}
