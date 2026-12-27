# Realestate ERP

ERP for real estate companies, set up for Qatar (QAR, Asia/Qatar time): properties, units, tenants, leases, rent schedule, enquiries, follow-ups, invoices, payments, expenses, double-entry accounts, reports, maintenance, and WhatsApp automation.

| Folder | What it does |
| --- | --- |
| `backend/` | NestJS and PostgreSQL. All rules, search, filters, accounts, PDFs, the WhatsApp queue and the assistant. |
| `frontend/` | Next.js. Shows data and takes input, nothing else. |
| `n8n/` | Workflows that send, receive and schedule. See [n8n/README.md](n8n/README.md). |

## How approval and sending work

1. Rent invoices are made each day for rent due soon and wait as **Pending approval**. Staff can also make invoices by hand.
2. When an Admin or Accountant approves an invoice, it is posted to the accounts and the PDF goes to the tenant on WhatsApp within about a minute.
3. A recorded payment also waits for approval. Approving it posts it and sends the receipt PDF.
4. Approved records cannot be edited or deleted. **Void** cancels them with a reversing entry. Everything else moves to Trash for 30 days.

Each message can be switched on or off in Settings.

## WhatsApp assistant

When a known tenant writes, the assistant can send their own invoices and receipts, tell them their balance and lease dates, and add a maintenance request with the photo they sent. An unknown number becomes an enquiry. Anything else is passed to the office.

The tenant is identified by their WhatsApp number on the server. The model cannot choose another tenant, so save each tenant's correct number.

It uses the Claude API (`claude-opus-5-6` unless `AGENT_MODEL` is set), which is billed by use. That model needs 30-day data retention on your Claude account. Messages, photos and the tenant details needed for an answer are sent to the API. If the model declines a message, the API may answer with a fallback model. Without a key, tenants get a "we will reply soon" message and the office is told.

## Run it

You need a server with Docker (4 GB of memory or more) and `openssl`.

```sh
./setup.sh                      # makes .env with random keys
nano .env                       # add ANTHROPIC_API_KEY
docker compose up -d --build

# first company and admin user
docker compose exec -e COMPANY_NAME="My Company" -e ADMIN_NAME="Your name" \
  -e ADMIN_EMAIL="you@example.com" -e ADMIN_PASSWORD="a-long-password" \
  backend node dist/cli/create-admin.js
```

The site is at http://localhost:3000. Then follow [n8n/README.md](n8n/README.md) to turn on WhatsApp.

The site is open only on the server itself until you do the next step.

## Open it to the internet

1. Point your domain to the server and open ports 80 and 443. Keep every other port closed except SSH.
2. In `.env`, remove the `#` from `COMPOSE_PROFILES=https`, `DOMAIN` and `COOKIE_SECURE=true`, and fill in the domain.
3. Run `docker compose up -d`. Caddy gets the https certificate by itself.
4. Put the domain behind [Cloudflare](https://www.cloudflare.com) with the proxy on and SSL mode "Full (strict)". The limits below stop floods from a few addresses. An attack from thousands of machines fills the server's line before any code runs, and only a network like Cloudflare can absorb that. Once it works, let ports 80 and 443 accept only [Cloudflare's addresses](https://www.cloudflare.com/ips/), so nobody can go around it.

If you use your own Nginx instead of Caddy, set `proxy_set_header X-Forwarded-For $remote_addr;`. Without it, a visitor can pretend to be another address.

n8n (5678) and Evolution API (8080) must stay closed to the internet. From your own computer, use a tunnel: `ssh -L 5678:127.0.0.1:5678 -L 8080:127.0.0.1:8080 user@server`.

**Also**

- Back up the database every day and keep a copy elsewhere: `docker compose exec -T db pg_dumpall -U erp | gzip > backup.sql.gz`
- Keep a safe copy of `.env`. Without `N8N_ENCRYPTION_KEY`, n8n cannot read its saved keys.

## Security

| Risk | What stops it |
| --- | --- |
| Password guessing | 8 tries for one person from one address, 40 from one address, 100 for one email, in 15 minutes |
| Floods | 300 calls a minute for each user, 1,200 for each address. Slow queries stop after 15 seconds. Bodies are limited to 200 KB |
| Seeing another company's data | The company comes from the session on the server, in every query |
| Seeing too much | Each role opens only its own pages, and a list sends only the fields it shows or edits |
| Another site acting for a signed-in user | SameSite cookie, and the browser's `Sec-Fetch-Site` header is checked |
| A WhatsApp flood running up the Claude bill | 30 answers an hour for one number, 300 messages an hour for the company (`ASSISTANT_HOURLY_LIMIT`) |
| A problem in n8n or Evolution API | They use their own database users, which cannot open the ERP's data |

The call limits are counted in the memory of one backend process. If you run several, move them to a shared store.

## Demo data

`docker compose exec backend node dist/cli/seed-demo.js` adds a demo company (admin@example.com, demo-password-1). Use it only on a test installation. **Never connect WhatsApp to the demo company**, because its made-up phone numbers may belong to real people.

## Work on the code

Needs Node.js 22 and PostgreSQL 16 or newer.

```sh
cd backend && cp .env.example .env && npm install && npm run build && npm start
cd frontend && npm install && npm run dev

# tests wipe this database, so its name must contain "test"
cd backend && TEST_DATABASE_URL=postgres://postgres@localhost:5432/erp_test npm test
```

The database is updated by itself when the backend starts. New changes go in a new file in `backend/migrations/`. Every list page is described in `backend/src/resources/definitions.ts`; a column, filter, field or button added there appears in the web app without frontend changes.

## Not built yet

- Tenant web portal. Tenants use WhatsApp for now.
- Online payment.
- VAT is off, and can be turned on in Settings if Qatar brings it in.
