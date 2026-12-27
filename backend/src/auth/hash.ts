import { createHash, createHmac } from 'node:crypto';

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** For values that are short or go into links: useless without the server's own key. */
export const sign = (purpose: string, value: string) => createHmac('sha256', process.env.AUTOMATION_KEY!).update(`${purpose}:${value}`).digest('hex');
