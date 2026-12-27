import { CanActivate, createParamDecorator, ExecutionContext, HttpException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hash, verify } from '@node-rs/argon2';
import type { Request } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { one, pool } from '../db/db.js';
import type { Ctx } from '../resources/types.js';

export const COOKIE = 'erp_session';
const DAYS = 7;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type AuthedRequest = Request & { ctx?: Ctx };

export const Public = () => SetMetadata('public', true);
/** For routes that only n8n calls, with the shared key instead of a user. */
export const Automation = () => SetMetadata('automation', true);
export const User = createParamDecorator((_: unknown, c: ExecutionContext): Ctx => c.switchToHttp().getRequest<AuthedRequest>().ctx!);

export const readCookie = (req: Request) => req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(c: ExecutionContext): Promise<boolean> {
    const flag = (name: string) => this.reflector.getAllAndOverride<boolean>(name, [c.getHandler(), c.getClass()]);
    if (flag('public')) return true;
    const req = c.switchToHttp().getRequest<AuthedRequest>();
    if (flag('automation')) {
      const key = process.env.AUTOMATION_KEY;
      if (!key || !timingSafeEqual(Buffer.from(sha(String(req.headers['x-automation-key'] ?? ''))), Buffer.from(sha(key)))) throw new UnauthorizedException('Wrong automation key.');
      return true;
    }
    const token = readCookie(req);
    const user = token && (await one(pool, `SELECT u.id, u.company_id, u.role, u.name FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'Active' AND u.deleted_at IS NULL`, [sha(token)]));
    if (!user) throw new UnauthorizedException('Please sign in.');
    req.ctx = { userId: user.id, companyId: user.company_id, role: user.role, name: user.name };
    return true;
  }
}

@Injectable()
export class AuthService {
  private readonly failures = new Map<string, { count: number; until: number }>();
  private readonly dummy = hash(randomBytes(16).toString('hex'));

  async login(email: string, password: string, ip: string) {
    const keys = [`e:${email.toLowerCase()}`, `i:${ip}`];
    const now = Date.now();
    for (const [k, f] of this.failures) if (f.until < now) this.failures.delete(k);
    if ((this.failures.get(keys[0])?.count ?? 0) >= 8 || (this.failures.get(keys[1])?.count ?? 0) >= 40) throw new HttpException('Too many wrong tries. Wait 15 minutes.', 429);
    const user = await one(pool, "SELECT id, password_hash FROM users WHERE lower(email) = lower($1) AND status = 'Active' AND deleted_at IS NULL", [email]);
    // The hash is always checked, so timing does not reveal which emails exist.
    const ok = await verify(user?.password_hash ?? (await this.dummy), password);
    if (!user || !ok) {
      for (const k of keys) this.failures.set(k, { count: (this.failures.get(k)?.count ?? 0) + 1, until: now + 15 * 60_000 });
      throw new UnauthorizedException('Wrong email or password.');
    }
    this.failures.delete(keys[0]);
    const token = randomBytes(32).toString('base64url');
    await pool.query("INSERT INTO sessions VALUES ($1, $2, now() + make_interval(days => $3))", [sha(token), user.id, DAYS]);
    await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    await pool.query('DELETE FROM sessions WHERE expires_at < now()');
    return { token, maxAge: DAYS * 86_400_000 };
  }

  async logout(token: string | undefined) {
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]);
  }
}
