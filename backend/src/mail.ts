import { createTransport, type Transporter } from 'nodemailer';

/** Email is optional. Without SMTP_URL, links are shown to the Admin and alerts stay in the bell. */
export const mailReady = () => Boolean(process.env.SMTP_URL && process.env.MAIL_FROM);
let transport: Transporter | undefined;

export async function sendMail(to: string, subject: string, text: string) {
  if (!transport) {
    const u = new URL(process.env.SMTP_URL!); // such as smtps://user:password@mail.example.com:465
    const secure = u.protocol === 'smtps:';
    transport = createTransport({
      host: u.hostname, port: Number(u.port) || (secure ? 465 : 587), secure, auth: u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } : undefined,
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    });
  }
  await transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
}
