import { NotFoundException } from '@nestjs/common';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { day, money } from '../billing/billing.js';
import { one, type Queryable, type Row } from '../db/db.js';

const font = (file: string) => fileURLToPath(new URL(`../../assets/fonts/${file}`, import.meta.url));
const ARABIC = font('NotoNaskhArabic-Regular.ttf');
const MALAYALAM = font('NotoSansMalayalam-Regular.ttf');
const LEFT = 50, RIGHT = 545, INK = '#1d2536', MUTED = '#5a6478', LINE = '#d6dce7';

/** The built-in PDF font has only Latin letters, so Arabic and Malayalam names get their own font, which also has Latin letters. */
function pick(doc: PDFKit.PDFDocument, text: string, bold = false) {
  return doc.font(/[\u0600-\u06FF]/.test(text) ? ARABIC : /[\u0D00-\u0D7F]/.test(text) ? MALAYALAM : bold ? 'Helvetica-Bold' : 'Helvetica');
}

/** pdfkit shapes Arabic letters but places words left to right, so a run of Arabic words is reversed first. */
const words = (text: string) => text.replace(/[\u0600-\u06FF]+(?: +[\u0600-\u06FF]+)*( ?)/g, (run, gap) => run.trim().split(/ +/).reverse().join(' ') + gap + gap);

function build(draw: (doc: PDFKit.PDFDocument) => void, title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: LEFT, info: { Title: title } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
    draw(doc);
    doc.end();
  });
}

function header(doc: PDFKit.PDFDocument, c: Row, title: string, no: string) {
  pick(doc, c.name, true).fontSize(15).fillColor(INK).text(words(c.name), LEFT, 50, { width: 300 });
  const under = [c.address, c.cr_number && `CR number: ${c.cr_number}`].filter(Boolean).join('\n');
  if (under) pick(doc, under).fontSize(9).fillColor(MUTED).text(words(under), { width: 300 });
  const bottom = doc.y;
  doc.font('Helvetica-Bold').fontSize(20).fillColor(INK).text(title, 350, 48, { width: RIGHT - 350, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(no, 350, 74, { width: RIGHT - 350, align: 'right' });
  doc.y = Math.max(bottom, 90) + 24;
}

function facts(doc: PDFKit.PDFDocument, items: [string, string][]) {
  const top = doc.y, w = (RIGHT - LEFT) / 2;
  let y = top, rowBottom = top;
  items.forEach(([label, value], i) => {
    const x = LEFT + (i % 2) * w;
    if (i % 2 === 0) y = rowBottom;
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(label, x, y, { width: w - 16 });
    pick(doc, value, true).fontSize(10.5).fillColor(INK).text(words(value), x, doc.y + 1, { width: w - 16 });
    rowBottom = Math.max(rowBottom, doc.y + 12);
  });
  doc.y = rowBottom + 8;
}

function line(doc: PDFKit.PDFDocument, left: string, right: string, bold = false) {
  if (doc.y > 740) doc.addPage();
  const y = doc.y;
  pick(doc, left, bold).fontSize(10).fillColor(INK).text(words(left), LEFT, y, { width: 350 });
  const bottom = doc.y;
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(right, 400, y, { width: RIGHT - 400, align: 'right' });
  doc.y = Math.max(bottom, doc.y) + 6;
  doc.moveTo(LEFT, doc.y).lineTo(RIGHT, doc.y).lineWidth(0.5).strokeColor(LINE).stroke();
  doc.y += 8;
}

const load = async (db: Queryable, companyId: number) => (await one(db, 'SELECT * FROM companies WHERE id = $1', [companyId]))!;

export async function invoicePdf(db: Queryable, companyId: number, id: number) {
  const i = await one(db, 'SELECT * FROM v_invoices WHERE id = $1 AND company_id = $2', [id, companyId]);
  if (!i) throw new NotFoundException('Invoice not found.');
  const c = await load(db, companyId);
  const data = await build((doc) => {
    header(doc, c, 'Invoice', i.no);
    facts(doc, [['Bill to', i.tenant], ['Unit', i.unit ? `${i.unit}, ${i.property}` : 'None'], ['Invoice date', day(i.invoice_date)], ['Due date', day(i.due_date)]]);
    line(doc, 'Description', `Amount (${c.currency})`, true);
    for (const l of i.lines) line(doc, l.description, money(l.amount));
    if (i.vat > 0) { line(doc, 'Subtotal', money(i.subtotal)); line(doc, `VAT ${c.vat_rate}%`, money(i.vat)); }
    line(doc, 'Total', `${c.currency} ${money(i.total)}`, true);
    if (i.paid > 0) { line(doc, 'Paid', money(i.paid)); line(doc, 'Balance due', `${c.currency} ${money(i.balance)}`, true); }
    for (const [label, text] of [['How to pay', c.bank_details], ['Note', i.notes]]) {
      if (!text) continue;
      if (doc.y > 690) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(label, LEFT, doc.y + 10);
      pick(doc, text).fontSize(9.5).fillColor(MUTED).text(words(text), { width: RIGHT - LEFT });
    }
    const stamp = i.state === 'Void' ? 'VOID' : i.state !== 'Approved' ? 'NOT APPROVED' : i.balance <= 0 ? 'PAID' : '';
    if (stamp) doc.save().rotate(-30, { origin: [300, 420] }).font('Helvetica-Bold').fontSize(54).fillColor(stamp === 'PAID' ? '#17663a' : '#b42323').opacity(0.18).text(stamp, 60, 390, { width: 480, align: 'center' }).restore();
  }, `Invoice ${i.no}`);
  return { data, name: `${i.no}.pdf`, state: i.state as string, tenantId: i.tenant_id as number };
}

export async function receiptPdf(db: Queryable, companyId: number, id: number) {
  const p = await one(db, 'SELECT p.*, i.total, i.balance, i.unit, i.property FROM v_payments p JOIN v_invoices i ON i.id = p.invoice_id WHERE p.id = $1 AND p.company_id = $2', [id, companyId]);
  if (!p || p.state !== 'Approved') throw new NotFoundException('There is no receipt until the payment is approved.');
  const c = await load(db, companyId);
  const data = await build((doc) => {
    header(doc, c, 'Payment receipt', p.no);
    facts(doc, [['Received from', p.tenant], ['Unit', p.unit ? `${p.unit}, ${p.property}` : 'None'], ['Date', day(p.date)], ['Paid by', p.reference ? `${p.mode}, ${p.reference}` : p.mode]]);
    line(doc, 'For', `Amount (${c.currency})`, true);
    line(doc, `Invoice ${p.invoice}`, money(p.amount));
    line(doc, 'Total received', `${c.currency} ${money(p.amount)}`, true);
    line(doc, 'Balance left on this invoice', money(p.balance));
  }, `Receipt ${p.no}`);
  return { data, name: `${p.no}.pdf`, state: p.state as string, tenantId: p.tenant_id as number };
}
