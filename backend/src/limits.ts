import { HttpException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const MAX_KEYS = 50_000;

/** Counts events for each key in a fixed window. Kept in memory, so every backend process counts for itself. */
export class Limit {
  private readonly hits = new Map<string, { count: number; until: number }>();
  constructor(private readonly max: number, private readonly seconds: number) {}

  /** Counts one event. Returns false when the key is over its limit. */
  add(key: string): boolean {
    const now = Date.now();
    let hit = this.hits.get(key);
    if (!hit || hit.until <= now) {
      this.hits.delete(key);
      if (this.hits.size >= MAX_KEYS) this.makeRoom(now);
      this.hits.set(key, (hit = { count: 0, until: now + this.seconds * 1000 }));
    }
    return ++hit.count <= this.max;
  }
  undo(key: string) { const hit = this.hits.get(key); if (hit) hit.count--; }
  reset(key: string) { this.hits.delete(key); }

  /** A flood of new keys must not fill the memory: finished windows go first, then the oldest. */
  private makeRoom(now: number) {
    for (const [k, h] of this.hits) if (h.until <= now) this.hits.delete(k);
    for (const k of this.hits.keys()) { if (this.hits.size < MAX_KEYS * 0.9) break; this.hits.delete(k); }
  }
}

export const tooMany = () => new HttpException('Too many requests. Wait a minute and try again.', 429);

/** An office can share one address, so this is far above what a full office uses. Signed-in users have their own lower limit. */
const perAddress = new Limit(1200, 60);

/** Runs before the body is read, so refused calls cost almost nothing. */
export function protectApi(req: Request, res: Response, next: NextFunction) {
  res.set('Cache-Control', 'no-store');
  if (!perAddress.add(req.ip ?? '')) return next(tooMany());
  // Browsers always say where a request comes from. Another site must not be able to change anything here.
  const from = req.headers['sec-fetch-site'];
  if (!['GET', 'HEAD'].includes(req.method) && (from === 'cross-site' || from === 'same-site')) return next(new HttpException('This request came from another site.', 403));
  next();
}
