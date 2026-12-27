import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';

const DB: Record<string, string> = {
  leases_no_overlap: 'This unit already has a lease in that period.',
  users_email: 'This email is already used by another user.',
  tenants_phone: 'Another tenant already has this WhatsApp number.',
  units_no: 'This property already has a unit with that number.',
  accounts_code: 'Another account already has this code.',
  companies_whatsapp_instance_key: 'Another company already uses this WhatsApp instance.',
};

/** Turns every error into { message, errors? } in plain words. Details stay in the server log. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (e instanceof HttpException) {
      const body = e.getResponse();
      return res.status(e.getStatus()).json({ message: e.message, ...(typeof body === 'object' && 'errors' in body ? { errors: body.errors } : {}) });
    }
    if (e?.constraint && DB[e.constraint]) return res.status(400).json({ message: DB[e.constraint] });
    if (e?.code === '40P01' || e?.code === '40001') return res.status(409).json({ message: 'Someone else changed this at the same time. Try again.' });
    if (e?.type === 'entity.too.large') return res.status(413).json({ message: 'This is too large.' });
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ message: 'The request could not be read.' });
    // Class 22 is a value the database cannot read, such as a number that is far too large.
    if (/^22/.test(e?.code ?? '') || ['23502', '23503', '23505', '23514'].includes(e?.code)) return res.status(400).json({ message: 'One of the values is not valid. Check them and try again.' });
    if (e?.code === '57014' || /timeout exceeded when trying to connect/.test(e?.message ?? '')) {
      console.error('Too slow or too busy:', e.message);
      return res.status(503).json({ message: 'The server is busy. Try again in a moment.' });
    }
    console.error(e);
    return res.status(500).json({ message: 'Something went wrong. Try again.' });
  }
}
