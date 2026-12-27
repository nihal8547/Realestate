import { BadRequestException, CanActivate, createParamDecorator, ExecutionContext, HttpException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hash, verify } from '@node-rs/argon2';
import type { NextFunction, Request, Response } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { one, pool, tx } from '../db/db.js';
import { mailReady } from '../mail.js';
import { Limit, tooMany } from '../limits.js';
import type { Ctx } from '../resources/types.js';
import { sha } from './hash.js';
import { passwordLink } from './links.js';

export const COOKIE = 'erp_session';
export const PORTAL_COOKIE = 'erp_portal';
const DAYS = 7;
type AuthedRequest = Request & { ctx?: Ctx; tenant?: Tenant };
/** A tenant who is signed in to the portal. Every portal query takes the tenant from here and nowhere else. */
export interface Tenant { id: number; companyId: number; name: string; phone: string }

export const Public = () => SetMetadata('public', true);
/** For routes that only n8n calls, with the shared key instead of a user. */
export const Automation = () => SetMetadata('automation', true);
/** For the tenant portal. A staff session does not open these routes, and a tenant's session opens nothing else. */
export const Portal = () => SetMetadata('portal', true);
export const SignedTenant = createParamDecorator((_: unknown, c: ExecutionContext): Tenant => c.switchToHttp().getRequest<AuthedRequest>().tenant!);
export const User = createParamDecorator((_: unknown, c: ExecutionContext): Ctx => c.switchToHttp().getRequest<AuthedRequest>().ctx!);

export const readCookie = (req: Request, name = COOKIE) => req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

const rightKey = (req: Request) => {
  const key = process.env.AUTOMATION_KEY;
  return Boolean(key) && timingSafeEqual(Buffer.from(sha(String(req.headers['x-automation-key'] ?? ''))), Buffer.from(sha(key!)));
};
/** Refuses a wrong key before the body, which can be large, is read. */
export const checkKey = (req: Request, _res: Response, next: NextFunction) => next(rightKey(req) ? undefined : new UnauthorizedException('Wrong automation key.'));

const perUser = new Limit(300, 60);
const perTenant = new Limit(90, 60);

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
    if (flag('portal')) {
      const token = readCookie(req, PORTAL_COOKIE);
      const t = token && (await one(pool, `SELECT t.id, t.company_id, t.name, t.phone FROM tenant_sessions s JOIN tenants t ON t.id = s.tenant_id JOIN companies c ON c.id = t.company_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND t.deleted_at IS NULL AND c.portal_enabled`, [sha(token)]));
      if (!t) throw new UnauthorizedException('Please sign in.');
      if (!perTenant.add(String(t.id))) throw tooMany();
      req.tenant = { id: t.id, companyId: t.company_id, name: t.name, phone: t.phone };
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

  private readonly forgotLimits = [new Limit(3, 900), new Limit(20, 900)];
  private readonly linkLimit = new Limit(20, 900);
  private readonly ownLimit = new Limit(8, 900);

  /** The answer is the same and equally fast for every email, so nobody can find out who has an account. */
  forgot(email: string, ip: string) {
    if (![email.toLowerCase(), ip].map((k, i) => this.forgotLimits[i].add(k)).every(Boolean)) throw tooMany();
    if (!mailReady()) return;
    void (async () => {
      const user = await one(pool, "SELECT * FROM users WHERE lower(email) = lower($1) AND status <> 'Blocked' AND deleted_at IS NULL", [email]);
      if (user) await passwordLink(pool, user, 1);
    })().catch((e) => console.error('Password email failed:', e instanceof Error ? e.message : e));
  }

  async setPassword(token: string, password: string, ip: string) {
    if (!this.linkLimit.add(ip)) throw tooMany();
    const password_hash = await hash(password);
    await tx(async (db) => {
      const t = await one(db, 'DELETE FROM user_tokens WHERE token_hash = $1 AND expires_at > now() RETURNING user_id', [sha(token)]);
      const u = t && (await one(db, "UPDATE users SET password_hash = $2, status = 'Active' WHERE id = $1 AND status <> 'Blocked' AND deleted_at IS NULL RETURNING id", [t.user_id, password_hash]));
      if (!u) throw new BadRequestException('This link was used already or is too old. Ask for a new one.');
      await db.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    });
  }

  /** Changes the user's own password and signs out their other devices. */
  async changePassword(userId: number, current: string, next: string, token: string | undefined) {
    if (!this.ownLimit.add(String(userId))) throw new HttpException('Too many wrong tries. Wait 15 minutes.', 429);
    const user = await one(pool, 'SELECT password_hash FROM users WHERE id = $1', [userId]);
    if (!(await verify(user!.password_hash ?? (await this.dummy), current))) throw new BadRequestException('Your current password is not right.');
    this.ownLimit.reset(String(userId));
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, await hash(next)]);
    await pool.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, sha(token ?? '')]);
    await pool.query('DELETE FROM user_tokens WHERE user_id = $1', [userId]);
  }

  async logout(token: string | undefined) {
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]);
  }
}
