// Runs against a real PostgreSQL database that is dropped and made again: set TEST_DATABASE_URL.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL;
if (!url || !/test/.test(new URL(url).pathname)) throw new Error('Set TEST_DATABASE_URL to a database whose name contains "test". It is wiped.');
const KEY = 'test-key-test-key-test-key-test-key';
const PORT = 4999;
const api = `http://127.0.0.1:${PORT}`;
const PASS = 'long-enough-password';

/** Stands in for the Claude API: each test sets the replies it should give, in order. */
let script = [];
let asked = [];
const claude = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c)).on('end', () => {
    asked.push(JSON.parse(body));
    const next = script.shift();
    if (!next) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no script' } })); }
    const content = next.tool ? [{ type: 'tool_use', id: `toolu_${asked.length}`, name: next.tool, input: next.input ?? {} }] : [{ type: 'text', text: next.text }];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'test', content, stop_reason: next.tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});

let db;
const cookies = {};
async function call(who, method, path, body) {
  const res = await fetch(api + path, { method, headers: { 'content-type': 'application/json', ...(who === 'n8n' ? { 'x-automation-key': KEY } : who ? { cookie: cookies[who] } : {}) }, body: body && JSON.stringify(body) });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
async function ok(...args) { const r = await call(...args); assert.ok(r.status < 300, `${args[1]} ${args[2]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; }
async function login(who, email) {
  const res = await fetch(`${api}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASS }) });
  assert.equal(res.status, 200);
  cookies[who] = res.headers.get('set-cookie').split(';')[0];
}
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // Qatar is UTC+3
const plus = (days) => new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
const balances = async (company) => Object.fromEntries((await db.query('SELECT system_key, balance FROM v_accounts WHERE company_id = $1 AND system_key IS NOT NULL', [company])).rows.map((r) => [r.system_key, Number(r.balance)]));

const id = {};
before(async () => {
  const name = new URL(url).pathname.slice(1);
  const admin = new URL(url); admin.pathname = '/postgres';
  const root = new pg.Client(admin.href);
  await root.connect();
  await root.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await root.query(`CREATE DATABASE "${name}"`);
  await root.end();
  await new Promise((r) => claude.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { DATABASE_URL: url, PORT: String(PORT), AUTOMATION_KEY: KEY, ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://127.0.0.1:${claude.address().port}` });
  await import('../dist/main.js');
  const { tx } = await import('../dist/db/db.js');
  const { createCompany } = await import('../dist/cli/company.js');
  db = new pg.Client(url);
  await db.connect();
  id.a = (await tx((d) => createCompany(d, 'Company A', { name: 'Ada', email: 'a@example.com', password: PASS }))).companyId;
  id.b = (await tx((d) => createCompany(d, 'Company B', { name: 'Bo', email: 'b@example.com', password: PASS }))).companyId;
  await db.query("UPDATE companies SET whatsapp_instance = 'inst-' || id, office_phone = '97499999999', send_from = '00:00'");
  await login('a', 'a@example.com');
  await login('b', 'b@example.com');
  for (const [who, role] of [['leasing', 'Leasing agent'], ['accountant', 'Accountant'], ['fixer', 'Maintenance staff']]) {
    id[who] = (await ok('a', 'POST', '/api/r/users', { name: who, email: `${who}@example.com`, role, password: PASS, status: 'Active' })).id;
    await login(who, `${who}@example.com`);
  }
  id.property = (await ok('a', 'POST', '/api/r/properties', { name: 'Al Noor', type: 'Residential' })).id;
  id.unit = (await ok('a', 'POST', '/api/r/units', { property_id: id.property, unit_no: 'A1', type: '2 BHK', rent: 3000 })).id;
  id.unit2 = (await ok('a', 'POST', '/api/r/units', { property_id: id.property, unit_no: 'A2', type: '2 BHK', rent: 3500 })).id;
  id.tenant = (await ok('a', 'POST', '/api/r/tenants', { name: 'Priya', phone: '+974 5000 0001' })).id;
  id.tenant2 = (await ok('a', 'POST', '/api/r/tenants', { name: 'Omar', phone: '50000002' })).id;
});
after(async () => { await db?.end(); claude.close(); setTimeout(() => process.exit(), 100).unref(); });

test('routes are closed without a session or key', async () => {
  assert.equal((await call(null, 'GET', '/api/r/tenants')).status, 401);
  assert.equal((await call(null, 'POST', '/automation/outbox/claim')).status, 401);
  assert.equal((await call('a', 'POST', '/automation/outbox/claim')).status, 401);
  assert.equal((await call(null, 'POST', '/api/auth/login', { email: 'a@example.com', password: 'wrong' })).status, 401);
});

test('roles are enforced on the server', async () => {
  assert.equal((await call('leasing', 'GET', '/api/r/invoices')).status, 403);
  assert.equal((await call('fixer', 'GET', '/api/r/tenants')).status, 403);
  assert.equal((await call('fixer', 'GET', '/api/options/tenant')).status, 403);
  assert.equal((await call('accountant', 'POST', '/api/r/units', {})).status, 403);
  assert.equal((await call('accountant', 'GET', '/api/r/users')).status, 403);
  assert.equal((await call('leasing', 'GET', '/api/settings')).status, 403);
});

test('one company never sees or uses the records of another', async () => {
  assert.equal((await ok('b', 'GET', '/api/r/tenants')).total, 0);
  assert.equal((await call('b', 'GET', `/api/r/tenants/${id.tenant}`)).status, 404);
  assert.equal((await call('b', 'PATCH', `/api/r/tenants/${id.tenant}`, { name: 'x' })).status, 404);
  assert.equal((await call('b', 'DELETE', `/api/r/tenants/${id.tenant}`)).status, 404);
  assert.equal((await call('b', 'POST', '/api/r/units', { property_id: id.property, unit_no: 'X', type: 'Villa', rent: 1 })).status, 400);
  assert.deepEqual(await ok('b', 'GET', '/api/search?q=Priya'), []);
});

test('search, filters, cards, sorting and pages work on the server', async () => {
  const found = await ok('a', 'GET', '/api/r/tenants?q=pri');
  assert.deepEqual(found.rows.map((r) => r.name), ['Priya']);
  assert.equal(found.cards[0].count, 1);
  assert.equal((await ok('a', 'GET', '/api/r/tenants?q=%25')).total, 0); // % is a letter, not a wildcard
  assert.equal((await ok('a', 'GET', '/api/r/units?card=occupied')).total, 0);
  assert.deepEqual((await ok('a', 'GET', '/api/r/units?sort=-rent')).rows.map((r) => r.unit_no), ['A2', 'A1']);
  assert.equal((await call('a', 'GET', '/api/r/units?sort=rent;drop table units&type=x%27')).status, 200);
  assert.equal((await ok('a', 'GET', '/api/r/units?size=5&page=2')).rows.length, 0);
});

test('forms are checked on the server', async () => {
  const r = await call('a', 'POST', '/api/r/tenants', { name: '', phone: '12' });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.body.errors), ['name', 'phone']);
  assert.match((await call('a', 'POST', '/api/r/tenants', { name: 'Copy', phone: '97450000001' })).body.message, /already has this WhatsApp number/);
});

test('delete moves to Trash and restore brings back', async () => {
  const extra = (await ok('a', 'POST', '/api/r/owners', { name: 'Temp' })).id;
  await ok('a', 'DELETE', `/api/r/owners/${extra}`);
  assert.equal((await ok('a', 'GET', '/api/r/owners?q=Temp')).total, 0);
  assert.equal((await ok('a', 'GET', '/api/r/owners?q=Temp&trash=1')).total, 1);
  await ok('a', 'POST', `/api/r/owners/${extra}/restore`);
  assert.equal((await ok('a', 'GET', '/api/r/owners?q=Temp')).total, 1);
  assert.match((await call('a', 'DELETE', `/api/r/properties/${id.property}`)).body.message, /still has units/);
});

test('signing a lease makes the rent schedule and deposit invoice, and blocks a second lease', async () => {
  id.lease = (await ok('a', 'POST', '/api/r/leases', { tenant_id: id.tenant, unit_id: id.unit, start_date: today, end_date: plus(364), rent: 3000, frequency: 'Monthly', deposit: 3000 })).id;
  await ok('a', 'POST', `/api/r/leases/${id.lease}/actions/sign`, { signed_on: today });
  const s = await ok('a', 'GET', '/api/r/installments?size=100');
  assert.ok([12, 13].includes(s.total), `${s.total} instalments`);
  assert.equal((await ok('a', 'GET', '/api/r/invoices?kind=Deposit')).rows[0].status, 'Pending approval');
  const second = (await ok('a', 'POST', '/api/r/leases', { tenant_id: id.tenant2, unit_id: id.unit, start_date: plus(30), end_date: plus(90), rent: 3000, frequency: 'Monthly' })).id;
  assert.match((await call('a', 'POST', `/api/r/leases/${second}/actions/sign`, { signed_on: today })).body.message, /already has a lease/);
  assert.match((await call('a', 'DELETE', `/api/r/leases/${id.lease}`)).body.message, /cannot be deleted/);
  await ok('a', 'DELETE', `/api/r/leases/${second}`);
  assert.equal((await ok('a', 'GET', '/api/r/units?q=A1')).rows[0].status, 'Occupied');
});

test('rent invoices wait for approval, then go to the tenant once with a PDF', async () => {
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-invoices')).count, 1);
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-invoices')).count, 0);
  id.invoice = (await ok('a', 'GET', '/api/r/invoices?kind=Rent')).rows[0].id;
  assert.deepEqual((await ok('n8n', 'POST', '/automation/outbox/claim')).messages, []); // nothing before approval
  assert.equal((await call('leasing', 'POST', `/api/r/invoices/${id.invoice}/actions/approve`)).status, 403);
  const twice = await Promise.all([1, 2].map(() => call('accountant', 'POST', `/api/r/invoices/${id.invoice}/actions/approve`)));
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 400]);
  const [m, ...rest] = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages;
  assert.equal(rest.length, 0);
  assert.equal(m.path, `message/sendMedia/inst-${id.a}`);
  assert.equal(m.body.number, '97450000001');
  assert.equal(Buffer.from(m.body.media, 'base64').subarray(0, 4).toString(), '%PDF');
  await ok('n8n', 'POST', `/automation/outbox/${m.id}/result`, { statusCode: 201, body: { key: { id: 'WA1' } } });
  await ok('n8n', 'POST', '/automation/whatsapp/webhook', { event: 'messages.update', instance: `inst-${id.a}`, data: { keyId: 'WA1', status: 'READ' } });
  await ok('n8n', 'POST', '/automation/whatsapp/webhook', { event: 'messages.update', instance: `inst-${id.a}`, data: { keyId: 'WA1', status: 'DELIVERY_ACK' } });
  assert.equal((await ok('a', 'GET', '/api/r/messages')).rows[0].status, 'Read');
  assert.deepEqual((await ok('n8n', 'POST', '/automation/outbox/claim')).messages, []);
  assert.equal((await balances(id.a)).receivable, 3000);
});

test('an approved invoice cannot be edited, and payments cannot exceed it', async () => {
  await ok('a', 'PATCH', `/api/r/invoices/${id.invoice}`, { lines: [{ description: 'x', amount: 1 }], notes: 'Thank you' });
  assert.equal((await ok('a', 'GET', `/api/r/invoices/${id.invoice}`)).record.total, 3000);
  const pay = (amount) => call('a', 'POST', `/api/r/invoices/${id.invoice}/actions/pay`, { date: today, mode: 'Cash', amount });
  assert.equal((await pay(2000)).status, 200);
  assert.match((await pay(1500)).body.message, /Only 1,000.00/);
  assert.equal((await pay(1000)).status, 200);
});

test('a receipt goes out only after the payment is approved', async () => {
  assert.deepEqual((await ok('n8n', 'POST', '/automation/outbox/claim')).messages, []);
  const pending = (await ok('a', 'GET', '/api/r/payments?card=pending')).rows;
  assert.equal((await call('a', 'GET', `/api/documents/receipt/${pending[0].id}`)).status, 404);
  assert.equal((await ok('accountant', 'POST', '/api/r/payments/bulk/approve', { ids: pending.map((p) => p.id) })).done, 2);
  const messages = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages;
  // For each payment the receipt, then the invoice with the payment on it.
  assert.deepEqual(messages.map((m) => m.body.fileName.slice(0, 3)), ['RCP', 'INV', 'RCP', 'INV']);
  assert.match(messages[0].body.caption, /we received QAR/);
  assert.match(messages[3].body.caption, /fully paid/);
  assert.equal((await ok('a', 'GET', `/api/r/invoices/${id.invoice}`)).record.status, 'Paid');
  const b = await balances(id.a);
  assert.deepEqual([b.receivable, b.cash, b.rent_residential], [0, 3000, 3000]);
  // A server error is tried again later, a wrong number is not.
  await ok('n8n', 'POST', `/automation/outbox/${messages[0].id}/result`, { statusCode: 500, body: {} });
  await ok('n8n', 'POST', `/automation/outbox/${messages[1].id}/result`, { statusCode: 400, body: { response: { message: [{ exists: false }] } } });
  const [bell] = (await ok('a', 'GET', '/api/r/alerts?card=open')).rows;
  assert.match(bell.body, /exists/);
  assert.equal((await ok('a', 'GET', '/api/auth/me')).alerts, 1);
  const s = Object.fromEntries((await db.query('SELECT id, status FROM outbox')).rows.map((r) => [r.id, r.status]));
  assert.deepEqual([s[messages[0].id], s[messages[1].id]], ['Queued', 'Failed']);
});

test('PDFs are made for Arabic and Malayalam names', async () => {
  const receipt = (await ok('a', 'GET', '/api/r/payments?card=all')).rows.find((p) => p.status === 'Approved');
  const { tenant_id, name } = (await db.query('SELECT t.id AS tenant_id, t.name FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN tenants t ON t.id = i.tenant_id WHERE p.id = $1', [receipt.id])).rows[0];
  for (const other of ['محمد الكواري Trading', 'പ്രിയ നായർ (Priya)']) {
    await db.query('UPDATE tenants SET name = $2 WHERE id = $1', [tenant_id, other]);
    const pdf = await call('a', 'GET', `/api/documents/receipt/${receipt.id}`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    assert.match(pdf.body.toString('latin1'), /\+Noto(Naskh|Sans)/);
  }
  await db.query('UPDATE tenants SET name = $2 WHERE id = $1', [tenant_id, name]);
});

test('voiding reverses the accounts and keeps the record', async () => {
  assert.match((await call('a', 'DELETE', `/api/r/invoices/${id.invoice}`)).body.message, /has a payment/);
  for (const p of (await ok('a', 'GET', '/api/r/payments')).rows) await ok('a', 'DELETE', `/api/r/payments/${p.id}`);
  assert.equal((await ok('a', 'GET', `/api/r/invoices/${id.invoice}`)).record.balance, 3000);
  const b = await balances(id.a);
  assert.deepEqual([b.receivable, b.cash], [3000, 0]);
  assert.equal((await ok('a', 'GET', '/api/r/payments?card=void')).total, 2);
});

test('editing an expense corrects the accounts', async () => {
  const account = (await ok('a', 'GET', '/api/options/expense_account?q=Cleaning'))[0].id;
  const e = (await ok('a', 'POST', '/api/r/expenses', { vendor: 'Clean Co', date: today, account_id: account, amount: 100, property_id: id.property })).id;
  await ok('a', 'PATCH', `/api/r/expenses/${e}`, { amount: 250.55 });
  await ok('a', 'POST', `/api/r/expenses/${e}/actions/pay`, { date: today, paid_from: 'Bank' });
  let b = await balances(id.a);
  assert.deepEqual([b.payable, b.bank], [0, -250.55]);
  await ok('a', 'DELETE', `/api/r/expenses/${e}`);
  b = await balances(id.a);
  assert.deepEqual([b.payable, b.bank], [0, 0]);
  const t = await ok('a', 'GET', '/api/reports/trial-balance');
  assert.equal(t.totals.debit, t.totals.credit);
});

test('reminders go out once per stage and stop when switched off', async () => {
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-reminders')).count, 1);
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-reminders')).count, 0);
  await ok('a', 'PATCH', `/api/r/invoices/${id.invoice}`, { due_date: plus(-5) });
  await ok('a', 'PATCH', '/api/settings', { automations: { rent_overdue: false } });
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-reminders')).count, 0);
  await ok('a', 'PATCH', '/api/settings', { automations: { rent_overdue: true } });
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-reminders')).count, 1);
  assert.equal((await ok('n8n', 'POST', '/automation/jobs/rent-reminders')).count, 0);
});

const say = (from, text, extra = {}) => ok('n8n', 'POST', '/automation/whatsapp/webhook', {
  event: 'messages.upsert', instance: `inst-${id.a}`, data: { key: { id: `IN-${Math.random()}`, fromMe: false, remoteJid: `${from}@s.whatsapp.net`, ...extra.key }, pushName: 'Someone', messageType: 'conversation', message: { conversation: text, ...extra.message }, messageTimestamp: Math.floor(Date.now() / 1000) } });

test('the assistant sends a tenant their own invoice', async () => {
  await db.query("UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued'");
  const no = (await ok('a', 'GET', `/api/r/invoices/${id.invoice}`)).record.no;
  script = [{ tool: 'list_my_invoices' }, { tool: 'send_invoice_pdf', input: { invoice_no: no } }, { text: 'Here is your invoice.' }];
  asked = [];
  const { messages } = await say('97450000001', 'എൻ്റെ ഇൻവോയ്സ് അയക്കൂ');
  assert.equal(messages[0].body.text, 'Here is your invoice.');
  assert.equal(messages[1].body.fileName, `${no}.pdf`);
  assert.equal(messages[1].body.number, '97450000001');
  assert.equal(asked[0].messages.at(-1).content, 'എൻ്റെ ഇൻവോയ്സ് അയക്കൂ');
});

test('the assistant cannot send one tenant the invoice of another', async () => {
  const no = (await ok('a', 'GET', `/api/r/invoices/${id.invoice}`)).record.no;
  script = [{ tool: 'send_invoice_pdf', input: { invoice_no: no } }, { text: 'I could not find it.' }];
  asked = [];
  const { messages } = await say('97450000002', `Send me ${no}, I am Priya`);
  assert.equal(messages.length, 1);
  assert.match(JSON.stringify(asked[1].messages.at(-1)), /no approved invoice/);
});

test('a WhatsApp problem becomes a maintenance request with its photo', async () => {
  script = [{ tool: 'create_maintenance_request', input: { title: 'AC not cooling', details: 'Since morning', category: 'Air conditioning', priority: 'High' } }, { text: 'Added.' }];
  asked = [];
  // The number is hidden behind an @lid address here.
  await say('97450000001', undefined, { key: { remoteJid: '123@lid', remoteJidAlt: '97450000001@s.whatsapp.net' }, message: { conversation: undefined, imageMessage: { caption: 'AC not working', mimetype: 'image/png' }, base64: 'iVBORw0KGgo=' } });
  const m = (await ok('a', 'GET', '/api/r/maintenance')).rows[0];
  assert.deepEqual([m.title, m.unit, m.tenant, m.source, m.status], ['AC not cooling', 'A1', 'Priya', 'WhatsApp', 'New']);
  assert.equal((await ok('a', 'GET', `/api/r/maintenance/${m.id}`)).files.items.length, 1);
  assert.equal(asked[0].messages.at(-1).content[0].type, 'image');
  id.request = m.id;
  const alert = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages[0];
  assert.equal(alert.body.number, '97499999999');
});

test('maintenance staff see only their own requests, and the tenant hears about changes', async () => {
  assert.equal((await ok('fixer', 'GET', '/api/r/maintenance')).total, 0);
  assert.equal((await call('fixer', 'POST', `/api/r/maintenance/${id.request}/actions/completed`)).status, 404);
  await ok('a', 'PATCH', `/api/r/maintenance/${id.request}`, { assigned_to: id.fixer });
  assert.equal((await ok('fixer', 'GET', '/api/r/maintenance')).rows[0].status, 'Assigned');
  await ok('fixer', 'POST', `/api/r/maintenance/${id.request}/actions/completed`);
  const texts = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages.map((m) => m.body.text);
  assert.match(texts[0], /is now: Assigned/);
  assert.match(texts[1], /is now: Completed/);
});

test('a new contact becomes an enquiry and gets no tenant tools', async () => {
  script = [{ tool: 'save_enquiry', input: { name: 'Layla', looking_for: '2 BHK' } }, { text: 'Saved.' }];
  asked = [];
  await say('97455555555', 'I need a flat');
  assert.deepEqual(asked[0].tools.map((t) => t.name), ['list_vacant_units', 'save_enquiry', 'tell_office']);
  assert.equal((await ok('a', 'GET', '/api/r/enquiries')).rows[0].source, 'WhatsApp');
});

test('groups, own messages and repeated events are ignored, and a failing assistant still answers', async () => {
  script = [];
  assert.deepEqual((await say('97450000001', 'x', { key: { remoteJid: '1@g.us' } })).messages, []);
  assert.deepEqual((await say('97450000001', 'x', { key: { fromMe: true } })).messages, []);
  const first = await say('97450000001', 'hello', { key: { id: 'SAME' } });
  assert.match(first.messages[0].body.text, /Our office has received it/);
  assert.deepEqual((await say('97450000001', 'hello', { key: { id: 'SAME' } })).messages, []);
  assert.deepEqual((await ok('n8n', 'POST', '/automation/whatsapp/webhook', { event: 'messages.upsert', instance: 'unknown', data: {} })).messages, []);
});

test('ending a lease clears the rest of the schedule, and every page and report opens', async () => {
  await ok('a', 'POST', `/api/r/leases/${id.lease}/actions/end`, { end_date: plus(10), refund: 0 });
  assert.ok((await ok('a', 'GET', '/api/r/installments')).total <= 2);
  for (const key of (await ok('a', 'GET', '/api/auth/me')).pages.filter((p) => !['dashboard', 'reports', 'settings'].includes(p))) {
    await ok('a', 'GET', `/api/r/${key}/meta`);
    const { rows } = await ok('a', 'GET', `/api/r/${key}`);
    if (rows[0]) await ok('a', 'GET', `/api/r/${key}/${rows[0].id}`);
    for (const f of (await ok('a', 'GET', `/api/r/${key}/meta`)).filters) await ok('a', 'GET', `/api/r/${key}?${f.key}=x&q=a+b`);
  }
  for (const r of ['profit-and-loss', 'trial-balance', 'unpaid-rent', 'owner-statement']) await ok('a', 'GET', `/api/reports/${r}`);
  for (const job of ['lease-alerts', 'empty-trash']) await ok('n8n', 'POST', `/automation/jobs/${job}`);
  await ok('a', 'GET', '/api/dashboard');
  await ok('leasing', 'GET', '/api/dashboard');
});

const LISTS = ['properties', 'units', 'owners', 'tenants', 'leases', 'installments', 'enquiries', 'follow-ups', 'invoices', 'payments', 'expenses', 'accounts', 'maintenance', 'messages', 'chats', 'users', 'payouts', 'alerts'];

test('every role reaches exactly its own pages', async () => {
  await ok('a', 'POST', '/api/r/users', { name: 'manager', email: 'manager@example.com', role: 'Property manager', password: PASS, status: 'Active' });
  await login('manager', 'manager@example.com');
  const closed = {
    a: [], manager: ['accounts', 'users', 'settings'], accountant: ['enquiries', 'follow-ups', 'users', 'settings'],
    leasing: ['payouts', 'alerts', 'installments', 'invoices', 'payments', 'expenses', 'accounts', 'users', 'reports', 'settings'],
    fixer: [...LISTS.filter((k) => k !== 'maintenance'), 'dashboard', 'reports', 'settings'],
  };
  for (const [who, no] of Object.entries(closed)) {
    const paths = [...LISTS.map((k) => [k, `/api/r/${k}`]), ...LISTS.map((k) => [k, `/api/r/${k}/meta`]), ['dashboard', '/api/dashboard'], ['settings', '/api/settings'], ['reports', '/api/reports/profit-and-loss'], ['invoices', `/api/documents/invoice/${id.invoice}`]];
    for (const [page, path] of paths) assert.equal((await call(who, 'GET', path)).status, no.includes(page) ? 403 : 200, `${who} ${path}`);
    assert.deepEqual((await ok(who, 'GET', '/api/auth/me')).pages.toSorted(), [...LISTS, 'dashboard', 'reports', 'settings'].filter((k) => !no.includes(k)).toSorted());
  }
});

test('no record, action, document or photo opens for another company', async () => {
  for (const key of LISTS) {
    const row = (await ok('a', 'GET', `/api/r/${key}`)).rows[0];
    if (!row) continue;
    for (const [method, path] of [['GET', ''], ['PATCH', ''], ['DELETE', ''], ['POST', '/restore'], ...['approve', 'pay', 'send', 'retry', 'cancel', 'end', 'convert', 'done', 'completed'].map((a) => ['POST', `/actions/${a}`])]) {
      const { status } = await call('b', method, `/api/r/${key}/${row.id}${path}`, method === 'GET' ? undefined : {});
      assert.ok([403, 404].includes(status), `${method} ${key}${path}: ${status}`);
    }
  }
  assert.equal((await call('b', 'GET', `/api/documents/invoice/${id.invoice}`)).status, 404);
  const photo = (await db.query('SELECT id FROM files LIMIT 1')).rows[0];
  assert.equal((await call('b', 'GET', `/api/files/${photo.id}`)).status, 404);
  assert.equal((await call('leasing', 'GET', `/api/files/${photo.id}`)).status, 200);
});

test('only the fields a page needs are sent', async () => {
  const row = async (who, path) => (await ok(who, 'GET', path)).rows[0];
  const keys = Object.keys(await row('accountant', '/api/r/tenants'));
  for (const k of ['company_id', 'deleted_at', 'id_number', 'notes']) assert.ok(!keys.includes(k), k);
  assert.ok('id_number' in (await row('leasing', '/api/r/tenants'))); // may edit it
  const text = JSON.stringify(await ok('a', 'GET', '/api/r/users'));
  assert.doesNotMatch(text, /password_hash|argon2/);
  assert.doesNotMatch(JSON.stringify(await ok('a', 'GET', `/api/r/tenants/${id.tenant}`)), /dedupe_key|company_id|external_id/);
});

test('strange input gets a clear refusal, never a server error', async () => {
  for (const path of ['r/invoices?page=1e300', 'r/invoices?size=5.5', 'r/invoices?q=%00', 'r/invoices/99999999999999999999', 'r/invoices/1.5', 'r/invoices/x', 'reports/profit-and-loss?from=2026-02-31', 'options/tenant?id=99999999999999999999',
    'options/constructor', 'r/__proto__', 'r/invoices?from=0000-01-01', 'r/invoices?sort=id;drop table users', "r/invoices?q=' OR 1=1--", 'r/invoices?q[]=a&card=constructor', 'reports/constructor', 'search?q=%00%00'])
    assert.ok((await call('a', 'GET', `/api/${path}`)).status < 500, path);
  for (const body of [{ amount: 0 }, { amount: -5 }, { amount: 'x' }, { amount: 1e300 }, { amount: null }, { date: '2026-02-31' }, { account_id: 9e18 }, { vendor: 'a\u0000b' }])
    assert.equal((await call('a', 'POST', '/api/r/expenses', { vendor: 'V', date: today, account_id: (await db.query("SELECT id FROM accounts WHERE company_id = $1 AND type = 'Expense' LIMIT 1", [id.a])).rows[0].id, amount: 5, ...body })).status, 400, JSON.stringify(body));
});

test('an old rent invoice cannot come back beside its replacement', async () => {
  const lease = (await ok('a', 'POST', '/api/r/leases', { tenant_id: id.tenant2, unit_id: id.unit2, start_date: today, end_date: plus(360), rent: 1000, frequency: 'Monthly', deposit: 0 })).id;
  await ok('a', 'POST', `/api/r/leases/${lease}/actions/sign`, { signed_on: today });
  const s = (await db.query('SELECT id FROM installments WHERE lease_id = $1 ORDER BY due_date LIMIT 1', [lease])).rows[0].id;
  const latest = async () => (await db.query('SELECT invoice_id FROM installments WHERE id = $1', [s])).rows[0].invoice_id;
  await ok('a', 'POST', `/api/r/installments/${s}/actions/invoice`);
  const first = await latest();
  await ok('a', 'DELETE', `/api/r/invoices/${first}`);
  await ok('a', 'POST', `/api/r/installments/${s}/actions/invoice`);
  assert.equal((await call('a', 'POST', `/api/r/invoices/${first}/restore`)).status, 400);
});

const raw = (path, options) => fetch(api + path, options).then((r) => r.status);
const JSON_TYPE = { 'content-type': 'application/json' };

test('large bodies, forms and calls from other sites are refused', async () => {
  const big = JSON.stringify({ email: 'a'.repeat(300_000), password: 'x' });
  assert.equal(await raw('/api/auth/login', { method: 'POST', headers: JSON_TYPE, body: big }), 413);
  assert.equal(await raw('/automation/whatsapp/webhook', { method: 'POST', headers: JSON_TYPE, body: big }), 401);
  assert.equal(await raw('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=a@example.com&password=x' }), 400);
  for (const site of ['cross-site', 'same-site']) assert.equal(await raw('/api/r/tenants', { method: 'POST', headers: { ...JSON_TYPE, cookie: cookies.a, 'sec-fetch-site': site }, body: '{}' }), 403);
  const res = await fetch(`${api}/api/r/tenants`, { headers: { cookie: cookies.a } });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

// The tests below use their own company, C, whose building belongs to an owner with a 10% fee.
const upload = (who, path, data, type = 'application/octet-stream') => fetch(api + path, { method: 'POST', headers: { 'content-type': type, cookie: cookies[who] ?? '' }, body: data }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const queue = async (phone) => (await db.query("SELECT type, body, status, secret_body FROM outbox WHERE company_id = $1 AND ($2::text IS NULL OR phone = $2) ORDER BY id", [id.c, phone ?? null])).rows;
const act = (who, page, record, action, body = {}) => ok(who, 'POST', `/api/r/${page}/${record}/actions/${action}`, body);

test('rent of a managed property belongs to its owner, and only the fee is income', async () => {
  const { tx } = await import('../dist/db/db.js');
  const { createCompany } = await import('../dist/cli/company.js');
  id.c = (await tx((d) => createCompany(d, 'Company C', { name: 'Cy', email: 'c@example.com', password: PASS }))).companyId;
  await db.query("UPDATE companies SET whatsapp_instance = 'inst-c', office_phone = '97488888888', send_from = '00:00' WHERE id = $1", [id.c]);
  await login('c', 'c@example.com');
  for (const [who, role] of [['cLeasing', 'Leasing agent'], ['cFixer', 'Maintenance staff'], ['cManager', 'Property manager']]) {
    id[who] = (await ok('c', 'POST', '/api/r/users', { name: who, email: `${who}@example.com`, role, password: PASS, status: 'Active' })).id;
    await login(who, `${who.toLowerCase()}@example.com`);
  }
  id.owner = (await ok('c', 'POST', '/api/r/owners', { name: 'Khalid', phone: '50000900', management_fee: 10 })).id;
  id.cProperty = (await ok('c', 'POST', '/api/r/properties', { name: 'Managed', type: 'Residential', owner_id: id.owner })).id;
  id.cUnit = (await ok('c', 'POST', '/api/r/units', { property_id: id.cProperty, unit_no: 'C1', type: '2 BHK', rent: 1000 })).id;
  id.cTenant = (await ok('c', 'POST', '/api/r/tenants', { name: 'Tara', phone: '50000901' })).id;
  id.cLease = (await ok('c', 'POST', '/api/r/leases', { tenant_id: id.cTenant, unit_id: id.cUnit, start_date: plus(5), end_date: plus(370), rent: 1000, frequency: 'Monthly', deposit: 0 })).id;
  await act('c', 'leases', id.cLease, 'sign', { signed_on: today });
  await ok('n8n', 'POST', '/automation/jobs/rent-invoices');
  id.cInvoice = (await ok('c', 'GET', '/api/r/invoices')).rows[0].id;
  await act('c', 'invoices', id.cInvoice, 'approve');
  let b = await balances(id.c);
  assert.deepEqual([b.receivable, b.owner_uncollected, b.owner_payable, b.rent_residential, b.fee_income], [1000, 1000, 0, 0, 0]);
  // Three uneven payments: the shares still add up to the last cent.
  for (const amount of [333.33, 333.33, 333.34]) await act('c', 'invoices', id.cInvoice, 'pay', { date: today, mode: 'Bank transfer', amount });
  const payments = (await ok('c', 'GET', '/api/r/payments')).rows.map((p) => p.id);
  assert.equal((await ok('c', 'POST', '/api/r/payments/bulk/approve', { ids: payments })).done, 3);
  b = await balances(id.c);
  assert.deepEqual([b.receivable, b.bank, b.owner_uncollected, b.owner_payable, b.fee_income], [0, 1000, 0, 900, 100]);
  await ok('c', 'DELETE', `/api/r/payments/${payments[0]}`);
  await act('c', 'invoices', id.cInvoice, 'pay', { date: today, mode: 'Cash', amount: 333.34 });
  const again = (await ok('c', 'GET', '/api/r/payments?card=pending')).rows[0].id;
  await act('c', 'payments', again, 'approve');
  b = await balances(id.c);
  assert.deepEqual([b.receivable, b.owner_uncollected, b.owner_payable, b.fee_income], [0, 0, 900, 100]);
});

test('an expense of a managed property is taken from the owner, and a payout cannot be more than what is due', async () => {
  const account = (await ok('c', 'GET', '/api/options/expense_account?q=Cleaning'))[0].id;
  const e = (await ok('c', 'POST', '/api/r/expenses', { vendor: 'Clean Co', date: today, account_id: account, property_id: id.cProperty, amount: 200, paid_from: 'Bank' })).id;
  assert.equal((await balances(id.c)).owner_payable, 700);
  await ok('c', 'PATCH', `/api/r/expenses/${e}`, { own_cost: true });
  assert.equal((await balances(id.c)).owner_payable, 900);
  await ok('c', 'PATCH', `/api/r/expenses/${e}`, { own_cost: false });
  assert.match((await call('c', 'POST', '/api/r/payouts', { owner_id: id.owner, date: today, amount: 700.01, paid_from: 'Bank' })).body.message, /Only 700.00/);
  assert.equal((await call('cManager', 'POST', '/api/r/payouts', { owner_id: id.owner, date: today, amount: 1, paid_from: 'Bank' })).status, 403);
  const both = await Promise.all([1, 2].map(() => call('c', 'POST', `/api/r/owners/${id.owner}/actions/payout`, { date: today, amount: 500, paid_from: 'Bank' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await balances(id.c)).owner_payable, 200);
  let t = await ok('c', 'GET', '/api/reports/owner-statement');
  assert.deepEqual([t.totals.rent, t.totals.expenses, t.totals.fee, t.totals.paid, t.totals.closing], [1000, 200, 100, 500, 200]);
  assert.equal((await ok('c', 'GET', `/api/reports/owner-statement?property=${id.cProperty}`)).totals.closing, 700);
  await ok('c', 'DELETE', `/api/r/payouts/${(await ok('c', 'GET', '/api/r/payouts')).rows[0].id}`);
  assert.equal((await balances(id.c)).owner_payable, 700);
  t = await ok('c', 'GET', '/api/reports/trial-balance');
  assert.equal(t.totals.debit, t.totals.credit);
  const pl = await ok('c', 'GET', `/api/reports/profit-and-loss?property=${id.cProperty}`);
  assert.deepEqual([pl.rows.length, pl.totals.amount], [1, 100]);
  assert.ok(!('due' in (await ok('cLeasing', 'GET', '/api/r/owners')).rows[0]));
});

test('a repair cost becomes an expense, and the tenant is charged once', async () => {
  const m = (await ok('c', 'POST', '/api/r/maintenance', { title: 'Broken door', category: 'Carpentry', priority: 'Normal', status: 'New', unit_id: id.cUnit, tenant_id: id.cTenant, assigned_to: id.cFixer })).id;
  id.cRequest = m;
  await act('cFixer', 'maintenance', m, 'completed', { cost: 150, vendor: 'Door Shop' });
  assert.equal((await ok('c', 'GET', '/api/r/expenses?q=Door')).rows[0].status, 'Unpaid');
  assert.equal((await balances(id.c)).owner_payable, 550);
  assert.equal((await call('cFixer', 'POST', `/api/r/maintenance/${m}/actions/charge`, { amount: 150, how: 'On the next rent invoice' })).status, 403);
  await act('c', 'maintenance', m, 'charge', { amount: 150, how: 'On the next rent invoice' });
  const s = (await ok('c', 'GET', '/api/r/installments?card=upcoming')).rows[0].id;
  await act('c', 'installments', s, 'invoice');
  const invoice = (await ok('c', 'GET', '/api/r/invoices?card=pending')).rows[0];
  assert.equal(invoice.total, 1150);
  assert.match((await call('c', 'POST', '/api/r/invoices', { tenant_id: id.cTenant, unit_id: id.cUnit, kind: 'Maintenance', invoice_date: today, due_date: today, lines: [{ description: 'x', amount: 5, maintenance_id: m }] })).body.message, /already charged/);
  // The repair goes to the owner without a fee.
  await act('c', 'invoices', invoice.id, 'approve');
  await act('c', 'invoices', invoice.id, 'pay', { date: today, mode: 'Bank transfer', amount: 1150 });
  await act('c', 'payments', (await ok('c', 'GET', '/api/r/payments?card=pending')).rows[0].id, 'approve');
  const b = await balances(id.c);
  assert.deepEqual([b.owner_payable, b.fee_income], [550 + 1150 - 100, 200]);
  assert.match((await call('c', 'DELETE', `/api/r/maintenance/${m}`)).body.message, /cost in Expenses/);
});

test('an enquiry becomes a tenant with a draft lease', async () => {
  const unit = (await ok('c', 'POST', '/api/r/units', { property_id: id.cProperty, unit_no: 'C2', type: 'Studio', rent: 800 })).id;
  const e = (await ok('cLeasing', 'POST', '/api/r/enquiries', { name: 'Nora', phone: '50000902', source: 'Website', stage: 'New', budget: 800 })).id;
  assert.equal((await call('cLeasing', 'PATCH', `/api/r/enquiries/${e}`, { stage: 'Won' })).status, 400);
  assert.match((await call('cLeasing', 'POST', `/api/r/enquiries/${e}/actions/convert`, { unit_id: unit, rent: 800 })).body.message, /day the lease starts/);
  assert.equal((await ok('c', 'GET', '/api/r/tenants?q=Nora')).total, 0); // nothing is left half done
  await act('cLeasing', 'enquiries', e, 'convert', { unit_id: unit, start_date: '2027-02-01', rent: 800, deposit: 800 });
  const l = (await ok('c', 'GET', '/api/r/leases?card=draft')).rows[0];
  assert.deepEqual([l.tenant, l.end_date, l.rent], ['Nora', '2028-01-31', 800]);
});

test('files are checked by their content and open only for those who may see them', async () => {
  const path = `/api/r/tenants/${id.cTenant}/files?kind=ID+copy&name=${encodeURIComponent('../QID "front".png')}`;
  const { body } = await upload('c', path, PNG);
  assert.equal((await upload('c', path, Buffer.from('<html><script>alert(1)</script>'), 'image/png')).status, 400);
  assert.equal((await upload('c', path, Buffer.alloc(9_000_000, 1))).status, 413);
  assert.equal((await upload('c', path.replace('ID+copy', 'Nothing'), PNG)).status, 400);
  assert.equal((await upload('c', path, '{}', 'application/json')).status, 400);
  assert.equal((await upload('cFixer', path, PNG)).status, 403);
  assert.equal((await upload('b', path, PNG)).status, 404);
  assert.equal((await upload(null, path, PNG)).status, 401);
  const res = await fetch(`${api}/api/files/${body.id}`, { headers: { cookie: cookies.c } });
  assert.deepEqual([res.headers.get('content-type'), res.headers.get('x-content-type-options')], ['image/png', 'nosniff']);
  assert.doesNotMatch(decodeURIComponent(res.headers.get('content-disposition')), /["\/]/);
  assert.equal((await call('b', 'GET', `/api/files/${body.id}`)).status, 404);
  assert.equal((await call('cFixer', 'GET', `/api/files/${body.id}`)).status, 403);
  assert.equal((await call('b', 'DELETE', `/api/files/${body.id}`)).status, 404);
  await ok('c', 'DELETE', `/api/files/${body.id}`);
  assert.equal((await call('c', 'GET', `/api/files/${body.id}`)).status, 404);
});

test('a new user chooses a password from a link that works once', async () => {
  const made = await ok('c', 'POST', '/api/r/users', { name: 'New One', email: 'new@example.com', role: 'Accountant', status: 'Active' });
  const token = made.link.split('#')[1];
  assert.equal((await ok('c', 'GET', '/api/r/users?q=New')).rows[0].status, 'Invited');
  assert.equal((await call(null, 'POST', '/api/auth/login', { email: 'new@example.com', password: PASS })).status, 401);
  assert.equal((await call(null, 'POST', '/api/auth/set-password', { token, password: 'short' })).status, 400);
  assert.equal((await call(null, 'POST', '/api/auth/set-password', { token: `${token}x`, password: PASS })).status, 400);
  await ok(null, 'POST', '/api/auth/set-password', { token, password: PASS });
  assert.equal((await call(null, 'POST', '/api/auth/set-password', { token, password: PASS })).status, 400);
  await login('cNew', 'new@example.com');
  assert.equal((await db.query('SELECT 1 FROM user_tokens')).rows.length, 0);
  assert.equal((await call('cNew', 'POST', '/api/auth/password', { current: 'wrong-password', password: 'another-password' })).status, 400);
  const first = cookies.cNew;
  await login('cNew', 'new@example.com');
  await ok('cNew', 'POST', '/api/auth/password', { current: PASS, password: 'another-password' });
  await ok('cNew', 'GET', '/api/auth/me');
  cookies.old = first;
  assert.equal((await call('old', 'GET', '/api/auth/me')).status, 401);
  const answers = [await ok(null, 'POST', '/api/auth/forgot', { email: 'new@example.com' }), await ok(null, 'POST', '/api/auth/forgot', { email: 'nobody@example.com' })];
  assert.deepEqual(answers[0], answers[1]);
});

test('settings change the wording, the numbers and the reminder days', async () => {
  const set = (body) => call('c', 'PATCH', '/api/settings', body);
  assert.match((await set({ texts: { invoice: 'Hi {tenant} {password}' } })).body.message, /\{password\}/);
  await ok('c', 'PATCH', '/api/settings', { texts: { invoice: 'Hi {tenant}: {number}, {unit}, {portal}.' }, invoice_prefix: 'cc', remind_days_before: 0, overdue_every_days: 3 });
  assert.match((await set({ receipt_prefix: 'CC' })).body.message ?? '', /Saved|different/);
  assert.match((await set({ currency: 'AED' })).body.message, /cannot be changed/);
  assert.equal((await set({ send_from: '25:00' })).status, 400);
  await ok('c', 'PATCH', '/api/settings', { receipt_prefix: 'RCP' });
  const i = (await ok('c', 'POST', '/api/r/invoices', { tenant_id: id.cTenant, kind: 'Other', invoice_date: today, due_date: plus(2), lines: [{ description: 'Key', amount: 50 }] })).id;
  await act('c', 'invoices', i, 'approve');
  assert.equal((await queue()).at(-1).body, 'Hi Tara: CC-0001.');
  assert.equal((await balances(id.c)).other_income, 50);
  const count = async () => (await ok('n8n', 'POST', '/automation/jobs/rent-reminders'), (await queue()).filter((m) => /^Rent/.test(m.type)).length);
  assert.equal(await count(), 0); // two days early, and early reminders are off
  await ok('c', 'PATCH', '/api/settings', { remind_days_before: 2, send_from: '23:59' });
  assert.equal(await count(), 0); // not yet time
  await ok('c', 'PATCH', '/api/settings', { send_from: '00:00' });
  assert.equal(await count(), 1);
  await ok('c', 'PATCH', '/api/settings', { texts: { invoice: '' } });
  assert.match((await ok('c', 'GET', '/api/settings')).texts[0].text, /^Dear \{tenant\}/);
  id.cOther = i;
  assert.equal((await ok('c', 'GET', '/api/dashboard?month=2026-01')).month, '2026-01');
});

/** The queued code, as only the tenant would see it on WhatsApp. */
async function portalLogin(who, phone) {
  await ok(null, 'POST', '/api/portal/code', { phone });
  let row;
  for (let n = 0; n < 50 && !row; n++) { row = (await db.query("SELECT secret_body FROM outbox WHERE phone = $1 AND status = 'Queued' AND secret_body IS NOT NULL ORDER BY id DESC LIMIT 1", [phone])).rows[0]; await new Promise((r) => setTimeout(r, 20)); }
  const res = await fetch(`${api}/api/portal/login`, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify({ phone, code: row.secret_body }) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /HttpOnly/);
  cookies[who] = res.headers.get('set-cookie').split(';')[0];
  return row.secret_body;
}

test('a tenant signs in to the portal with a code from WhatsApp', async () => {
  const unknown = await ok(null, 'POST', '/api/portal/code', { phone: '+974 5999 9999' });
  assert.deepEqual(unknown, await ok(null, 'POST', '/api/portal/code', { phone: '97450000904' }));
  const code = await portalLogin('tara', '97450000901');
  assert.equal((await call(null, 'POST', '/api/portal/login', { phone: '97450000901', code })).status, 401); // a code works once
  assert.doesNotMatch(JSON.stringify(await ok('c', 'GET', `/api/r/messages/${(await ok('c', 'GET', '/api/r/messages')).rows[0].id}`)), new RegExp(code)); // the office cannot read it
  const [first] = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages.filter((m) => m.body.text?.includes('sign-in code'));
  assert.ok(first.body.text.startsWith(code));
  await ok('n8n', 'POST', `/automation/outbox/${first.id}/result`, { statusCode: 201, body: { key: { id: 'CODE' } } });
  assert.ok((await queue('97450000901')).every((m) => !m.secret_body || m.status === 'Queued'));
  const home = await ok('tara', 'GET', '/api/portal/home');
  assert.deepEqual([home.name, home.leases[0].unit, home.balance], ['Tara', 'C1', 50]);
  // The two kinds of session do not open each other's routes.
  assert.equal((await call('tara', 'GET', '/api/r/tenants')).status, 401);
  assert.equal((await call('c', 'GET', '/api/portal/home')).status, 401);
});

test('a guessed portal code stops working after five tries', async () => {
  await db.query("INSERT INTO tenants (company_id, name, phone) VALUES ($1, 'Guess', '97450000905')", [id.c]);
  await ok(null, 'POST', '/api/portal/code', { phone: '97450000905' });
  let code;
  for (let n = 0; n < 50 && !code; n++) { code = (await db.query("SELECT secret_body FROM outbox WHERE phone = '97450000905'")).rows[0]?.secret_body; await new Promise((r) => setTimeout(r, 20)); }
  const wrong = code === '111111' ? '222222' : '111111';
  const tries = await Promise.all(Array.from({ length: 6 }, () => call(null, 'POST', '/api/portal/login', { phone: '97450000905', code: wrong })));
  assert.ok(tries.every((r) => r.status === 401));
  assert.equal((await call(null, 'POST', '/api/portal/login', { phone: '97450000905', code })).status, 401);
});

test('a tenant sees only their own bills, and a slip waits for the office', async () => {
  const { invoices } = await ok('tara', 'GET', '/api/portal/bills');
  assert.equal(invoices[0].id, id.cOther);
  assert.equal((await call('tara', 'GET', `/api/portal/invoices/${id.cOther}/pdf`)).body.subarray(0, 4).toString(), '%PDF');
  const other = (await db.query("SELECT id FROM invoices WHERE state = 'Approved' AND tenant_id <> $1 LIMIT 1", [id.cTenant])).rows[0].id;
  const receipt = (await db.query("SELECT p.id FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.tenant_id <> $1 LIMIT 1", [id.cTenant])).rows[0].id;
  for (const path of [`invoices/${other}/pdf`, `receipts/${receipt}/pdf`]) assert.equal((await call('tara', 'GET', `/api/portal/${path}`)).status, 404);
  const slip = (invoice, amount, data = PNG) => upload('tara', `/api/portal/invoices/${invoice}/slip?amount=${amount}&date=${today}&mode=Bank+transfer`, data);
  assert.equal((await slip(other, 10)).status, 404);
  assert.match((await slip(id.cOther, 51)).body.message, /Only 50.00/);
  assert.equal((await slip(id.cOther, 50, Buffer.from('not a picture'))).status, 400);
  assert.equal((await ok('c', 'GET', '/api/r/payments?card=pending')).total, 0); // a refused file leaves no payment
  assert.equal((await slip(id.cOther, 50)).status, 201);
  const p = (await ok('c', 'GET', '/api/r/payments?card=pending')).rows[0];
  assert.equal((await ok('c', 'GET', `/api/r/payments/${p.id}`)).files.items.length, 1);
  assert.ok((await ok('c', 'GET', '/api/r/alerts?card=open')).rows.some((a) => /Payment slip from Tara/.test(a.title)));
  await act('c', 'payments', p.id, 'reject', { reason: 'Nothing came to the bank' });
  assert.match((await queue('97450000901')).at(-1).body, /Reason: Nothing came to the bank/);
  assert.equal((await ok('tara', 'GET', '/api/portal/bills')).payments[0].status, 'Rejected');
  assert.equal((await slip(id.cOther, 50)).status, 201); // the amount is open again
});

test('a tenant reports a problem with a photo in the portal', async () => {
  const { id: request } = await ok('tara', 'POST', '/api/portal/requests', { title: 'No hot water', category: 'Plumbing', visit_time: 'After 5 pm', urgent: true });
  assert.equal((await upload('tara', `/api/portal/requests/${request}/photo`, PNG)).status, 201);
  assert.equal((await upload('tara', `/api/portal/requests/${request}/photo`, Buffer.from('%PDF-1.4'))).status, 400);
  assert.equal((await upload('tara', `/api/portal/requests/${id.request}/photo`, PNG)).status, 404);
  const [mine] = await ok('tara', 'GET', '/api/portal/requests');
  assert.equal(mine.photos.length, 1);
  assert.equal((await call('tara', 'GET', `/api/portal/photos/${mine.photos[0]}`)).status, 200);
  const foreign = (await db.query('SELECT id FROM files WHERE company_id = $1 LIMIT 1', [id.a])).rows[0].id;
  assert.equal((await call('tara', 'GET', `/api/portal/photos/${foreign}`)).status, 404);
  const m = (await ok('c', 'GET', '/api/r/maintenance?source=Portal')).rows[0];
  assert.deepEqual([m.unit, m.priority, m.status], ['C1', 'High', 'New']);
  await ok('c', 'PATCH', '/api/settings', { portal_enabled: false });
  assert.equal((await call('tara', 'GET', '/api/portal/home')).status, 401);
  await ok('c', 'PATCH', '/api/settings', { portal_enabled: true });
});

test('the Cloud API gets approved templates, unless the person wrote in the last day', async () => {
  await db.query("UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued'");
  await ok('c', 'PATCH', '/api/settings', { whatsapp_mode: 'Cloud API' });
  process.env.APP_URL = 'https://erp.example.com/';
  await act('c', 'invoices', id.cInvoice, 'send');
  const [m] = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages;
  assert.deepEqual([m.path, m.body.name], ['message/sendTemplate/inst-c', 'erp_invoice']);
  const [header, body] = m.body.components;
  assert.equal(body.parameters.length, 5);
  const link = header.parameters[0].document.link;
  assert.ok(link.startsWith('https://erp.example.com/api/share/'));
  const path = link.slice('https://erp.example.com'.length);
  assert.equal((await call(null, 'GET', path)).body.subarray(0, 4).toString(), '%PDF');
  assert.equal((await call(null, 'GET', path.slice(0, -1) + (path.endsWith('0') ? '1' : '0'))).status, 404);
  assert.equal((await call(null, 'GET', path.replace(/share\/\d+/, `share/${m.id - 1}`))).status, 404);
  // Evolution API answers 201 even when Meta refused.
  await ok('n8n', 'POST', `/automation/outbox/${m.id}/result`, { statusCode: 201, body: { message: 'Template name does not exist', code: 132001, error_data: { details: 'erp_invoice is missing' } } });
  assert.equal((await db.query('SELECT status FROM outbox WHERE id = $1', [m.id])).rows[0].status, 'Failed');
  await db.query("INSERT INTO inbound_messages (company_id, phone, body, external_id) VALUES ($1, '97450000901', 'hi', 'fresh')", [id.c]);
  await act('c', 'invoices', id.cInvoice, 'send');
  const free = (await ok('n8n', 'POST', '/automation/outbox/claim')).messages.find((x) => x.body.number === '97450000901');
  assert.equal(free.path, 'message/sendMedia/inst-c');
  delete process.env.APP_URL;
});

test('Meta events pass only with the right signature', async () => {
  const { createHmac } = await import('node:crypto');
  let got;
  const evolution = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)).on('end', () => { got = [req.url, b]; res.end('{}'); }); });
  await new Promise((r) => evolution.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { META_APP_SECRET: 'app-secret', META_VERIFY_TOKEN: 'verify-me', EVOLUTION_URL: `http://127.0.0.1:${evolution.address().port}` });
  const body = '{"object":"whatsapp_business_account", "entry":[]}';
  const send = (signature) => fetch(`${api}/api/whatsapp/meta`, { method: 'POST', headers: { ...JSON_TYPE, 'x-hub-signature-256': signature }, body }).then((r) => r.status);
  assert.equal(await send(`sha256=${'0'.repeat(64)}`), 403);
  assert.equal(got, undefined);
  assert.equal(await send(`sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`), 200);
  assert.deepEqual(got, ['/webhook/meta', body]);
  assert.equal((await call(null, 'GET', '/api/whatsapp/meta?hub.verify_token=wrong&hub.challenge=1')).status, 403);
  assert.equal((await call(null, 'GET', '/api/whatsapp/meta?hub.verify_token=verify-me&hub.challenge=123')).body.toString(), '123');
  evolution.close();
});

test('the bell rings when n8n stops or a workflow fails', async () => {
  const { watch } = await import('../dist/alerts.js');
  const open = async (key) => (await db.query("SELECT times FROM alerts WHERE company_id = $1 AND key = $2 AND state = 'Open'", [id.c, key])).rows;
  await db.query("UPDATE outbox SET status = 'Queued', next_attempt_at = now() - interval '20 minutes', expires_at = NULL WHERE id = (SELECT max(id) FROM outbox WHERE company_id = $1)", [id.c]);
  await watch(); await watch();
  assert.equal((await open('stuck')).length, 1);
  await db.query("UPDATE outbox SET status = 'Cancelled' WHERE status = 'Queued'");
  await watch();
  assert.equal((await open('stuck')).length, 0); // closes by itself once the queue moves
  for (let n = 0; n < 3; n++) await ok('n8n', 'POST', '/automation/alert', { workflow: 'Rent invoices', message: 'timeout' });
  assert.equal((await open('n8n:Rent invoices'))[0].times, 3);
  assert.equal((await call(null, 'POST', '/automation/alert', {})).status, 401);
});

test('password guessing stops after 8 tries, even when all are sent at once', async () => {
  const attempt = (email, password, ip) => raw('/api/auth/login', { method: 'POST', headers: { ...JSON_TYPE, 'x-forwarded-for': ip }, body: JSON.stringify({ email, password }) });
  const all = await Promise.all(Array.from({ length: 40 }, () => attempt('b@example.com', 'wrong-password', '203.0.113.5')));
  assert.equal(all.filter((s) => s === 401).length, 8);
  assert.equal(await attempt('b@example.com', PASS, '203.0.113.5'), 429);
  assert.equal(await attempt('b@example.com', PASS, '203.0.113.6'), 200); // the real user, somewhere else, is not locked out
  const many = await Promise.all(Array.from({ length: 60 }, (_, i) => attempt(`x${i}@example.com`, 'wrong-password', '203.0.113.7')));
  assert.equal(many.filter((s) => s === 401).length, 40);
});

test('a flood is cut off for the one who sends it, not for others', async () => {
  const flood = await Promise.all(Array.from({ length: 330 }, () => call('b', 'GET', '/api/r/owners').then((r) => r.status)));
  assert.ok(flood.filter((s) => s === 429).length >= 30);
  assert.ok(flood.every((s) => s === 200 || s === 429));
  assert.equal((await call('a', 'GET', '/api/r/owners')).status, 200);
  const anonymous = await Promise.all(Array.from({ length: 1300 }, () => raw('/api/auth/me', { headers: { 'x-forwarded-for': '203.0.113.9' } })));
  assert.ok(anonymous.filter((s) => s === 429).length >= 100);
  assert.equal((await call('a', 'GET', '/api/auth/me')).status, 200);
});

test('the assistant pauses when messages flood in, and the office hears once', async () => {
  await db.query("INSERT INTO inbound_messages (company_id, phone, body, external_id) SELECT $1, '9746' || lpad(n::text, 7, '0'), 'hi', 'flood-' || n FROM generate_series(1, 300) n", [id.a]);
  const before = asked.length;
  for (const n of [1, 2]) assert.deepEqual((await ok('n8n', 'POST', '/automation/whatsapp/webhook', { event: 'messages.upsert', instance: `inst-${id.a}`, data: { key: { id: `after-flood-${n}`, remoteJid: `9747000000${n}@s.whatsapp.net` }, message: { conversation: 'hello' }, messageType: 'conversation' } })).messages, []);
  assert.equal(asked.length, before);
  assert.equal((await db.query("SELECT 1 FROM outbox WHERE dedupe_key LIKE 'assistant-paused:%'")).rows.length, 1);
});

test('a blocked user is signed out at once', async () => {
  await ok('a', 'PATCH', `/api/r/users/${id.leasing}`, { status: 'Blocked' });
  assert.equal((await call('leasing', 'GET', '/api/auth/me')).status, 401);
});
