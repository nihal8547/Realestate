import { CanActivate, createParamDecorator, ExecutionContext, HttpException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hash, verify } from '@node-rs/argon2';
import type { NextFunction, Request, Response } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { one, pool } from '../db/db.js';
import { Limit, tooMany } from '../limits.js';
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

const rightKey = (req: Request) => {
  const key = process.env.AUTOMATION_KEY;
  return Boolean(key) && timingSafeEqual(Buffer.from(sha(String(req.headers['x-automation-key'] ?? ''))), Buffer.from(sha(key!)));
};
/** Refuses a wrong key before the body, which can be large, is read. */
export const checkKey = (req: Request, _res: Response, next: NextFunction) => next(rightKey(req) ? undefined : new UnauthorizedException('Wrong automation key.'));

const perUser = new Limit(300, 60);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(c: ExecutionContext): Promise<boolean> {
    const flag = (name: string) => this.reflector.getAllAndOverride<boolean>(name, [c.getHandler(), c.getClass()]);
    if (flag('public')) return true;
    const req = c.switchToHttp().getRequest<AuthedRequest>();
    if (flag('automation')) {
      if (!rightKey(req)) throw new UnauthorizedException('Wrong automation key.');
      return true;
    }
    const token = readCookie(req);
    const user = token && (await one(pool, `SELECT u.id, u.company_id, u.role, u.name FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'Active' AND u.deleted_at IS NULL`, [sha(token)]));
    if (!user) throw new UnauthorizedException('Please sign in.');
    if (!perUser.add(String(user.id))) throw tooMany();
    req.ctx = { userId: user.id, companyId: user.company_id, role: user.role, name: user.name };
    return true;
  }
}

@Injectable()
export class AuthService {
  // One person on one address gets 8 tries. The wider limits stop guessing from many addresses or for many emails.
  private readonly limits = [new Limit(8, 900), new Limit(40, 900), new Limit(100, 900)];
  private readonly dummy = hash(randomBytes(16).toString('hex'));

  async login(email: string, password: string, ip: string) {
    const mail = email.toLowerCase();
    const keys = [`${mail} ${ip}`, ip, mail];
    // Counted before the password is checked, so many tries sent at the same moment are all counted.
    if (!this.limits.map((l, i) => l.add(keys[i])).every(Boolean)) throw new HttpException('Too many wrong tries. Wait 15 minutes.', 429);
    const user = await one(pool, "SELECT id, password_hash FROM users WHERE lower(email) = lower($1) AND status = 'Active' AND deleted_at IS NULL", [email]);
    // The hash is always checked, so timing does not reveal which emails exist.
    const ok = await verify(user?.password_hash ?? (await this.dummy), password);
    if (!user || !ok) throw new UnauthorizedException('Wrong email or password.');
    this.limits[0].reset(keys[0]);
    this.limits[1].undo(keys[1]);
    this.limits[2].undo(keys[2]);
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
