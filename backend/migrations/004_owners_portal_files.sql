-- Money that belongs to property owners, payouts, uploads, alerts, invites, the tenant portal and more settings.

-- Settings -----------------------------------------------------------------------------------------------------
ALTER TABLE companies
  ADD COLUMN message_templates jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN remind_days_before integer NOT NULL DEFAULT 3 CHECK (remind_days_before BETWEEN 0 AND 30),
  ADD COLUMN overdue_every_days integer NOT NULL DEFAULT 7 CHECK (overdue_every_days BETWEEN 1 AND 60),
  ADD COLUMN send_from time NOT NULL DEFAULT '09:00',
  ADD COLUMN financial_year_start integer NOT NULL DEFAULT 1 CHECK (financial_year_start BETWEEN 1 AND 12),
  ADD COLUMN invoice_prefix text NOT NULL DEFAULT 'INV' CHECK (invoice_prefix ~ '^[A-Z0-9]{1,8}$'),
  ADD COLUMN receipt_prefix text NOT NULL DEFAULT 'RCP' CHECK (receipt_prefix ~ '^[A-Z0-9]{1,8}$'),
  ADD COLUMN portal_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN whatsapp_mode text NOT NULL DEFAULT 'QR code' CHECK (whatsapp_mode IN ('QR code', 'Cloud API'));

-- Owner accounts -----------------------------------------------------------------------------------------------
-- Rent of a managed property is the owner's money. It waits as "not yet collected" until the tenant pays.
INSERT INTO accounts (company_id, code, name, type, system_key)
SELECT c.id, CASE WHEN EXISTS (SELECT 1 FROM accounts a WHERE a.company_id = c.id AND a.code = n.code AND a.deleted_at IS NULL) THEN n.code || '-S' ELSE n.code END, n.name, n.type, n.key
FROM companies c CROSS JOIN (VALUES
  ('2300', 'Payable to owners', 'Liability', 'owner_payable'),
  ('2310', 'Owner rent not yet collected', 'Liability', 'owner_uncollected'),
  ('4030', 'Management fee income', 'Income', 'fee_income')) n(code, name, type, key);

-- Maintenance cost is posted here by itself, so the account must always exist.
UPDATE accounts SET system_key = 'repairs' WHERE id IN (
  SELECT DISTINCT ON (company_id) id FROM accounts WHERE type = 'Expense' AND system_key IS NULL AND deleted_at IS NULL AND name = 'Repairs and maintenance' ORDER BY company_id, id);
INSERT INTO accounts (company_id, code, name, type, system_key)
SELECT c.id, '5010-S', 'Repairs and maintenance', 'Expense', 'repairs' FROM companies c WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.company_id = c.id AND a.system_key = 'repairs');

ALTER TABLE journal_entries ADD COLUMN property_id bigint REFERENCES properties;
ALTER TABLE journal_lines ADD COLUMN owner_id bigint REFERENCES owners,
  ADD COLUMN part text CHECK (part IN ('Rent', 'Fee', 'Expense', 'Payout'));
CREATE INDEX journal_entries_property ON journal_entries (property_id) WHERE property_id IS NOT NULL;
CREATE INDEX journal_lines_owner ON journal_lines (owner_id) WHERE owner_id IS NOT NULL;
UPDATE journal_entries e SET property_id = u.property_id FROM invoices i JOIN units u ON u.id = i.unit_id WHERE e.source_type = 'invoice' AND i.id = e.source_id;
UPDATE journal_entries e SET property_id = u.property_id FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN units u ON u.id = i.unit_id WHERE e.source_type = 'payment' AND p.id = e.source_id;
UPDATE journal_entries e SET property_id = x.property_id FROM expenses x WHERE e.source_type = 'expense' AND x.id = e.source_id;

-- Who owns the money is fixed when an invoice is approved, so a later change of owner or fee does not rewrite history.
ALTER TABLE invoices ADD COLUMN owner_id bigint REFERENCES owners, ADD COLUMN fee_percent numeric(5,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices DROP CONSTRAINT invoices_kind_check, ADD CONSTRAINT invoices_kind_check CHECK (kind IN ('Rent', 'Deposit', 'Maintenance', 'Other'));
ALTER TABLE payments ADD COLUMN owner_amount numeric(14,2) NOT NULL DEFAULT 0, ADD COLUMN fee_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN source text NOT NULL DEFAULT 'Office' CHECK (source IN ('Office', 'Portal')), ADD COLUMN reject_reason text;
ALTER TABLE payments DROP CONSTRAINT payments_state_check, ADD CONSTRAINT payments_state_check CHECK (state IN ('Pending approval', 'Approved', 'Rejected', 'Void'));
ALTER TABLE expenses ADD COLUMN owner_id bigint REFERENCES owners, ADD COLUMN own_cost boolean NOT NULL DEFAULT false;

CREATE TABLE owner_payouts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  no text NOT NULL,
  owner_id bigint NOT NULL REFERENCES owners,
  date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  paid_from text NOT NULL CHECK (paid_from IN ('Bank', 'Cash')),
  reference text,
  state text NOT NULL DEFAULT 'Paid' CHECK (state IN ('Paid', 'Void')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, no)
);
CREATE INDEX owner_payouts_owner ON owner_payouts (owner_id);

-- Maintenance --------------------------------------------------------------------------------------------------
ALTER TABLE maintenance_requests ADD COLUMN visit_time text, ADD COLUMN charge_amount numeric(14,2) CHECK (charge_amount > 0), ADD COLUMN charge_text text;
ALTER TABLE maintenance_requests DROP CONSTRAINT maintenance_requests_source_check, ADD CONSTRAINT maintenance_requests_source_check CHECK (source IN ('Office', 'WhatsApp', 'Portal'));
CREATE INDEX expenses_maintenance ON expenses (maintenance_id) WHERE maintenance_id IS NOT NULL;

-- Uploads ------------------------------------------------------------------------------------------------------
ALTER TABLE files ADD COLUMN resource text, ADD COLUMN record_id bigint, ADD COLUMN name text NOT NULL DEFAULT 'Photo', ADD COLUMN kind text NOT NULL DEFAULT 'Photo',
  ADD COLUMN size integer, ADD COLUMN uploaded_by text, ADD COLUMN deleted_at timestamptz;
UPDATE files SET resource = 'maintenance', record_id = maintenance_id, size = length(data), uploaded_by = 'Tenant, WhatsApp';
DELETE FROM files WHERE record_id IS NULL;
ALTER TABLE files DROP COLUMN maintenance_id, ALTER COLUMN resource SET NOT NULL, ALTER COLUMN record_id SET NOT NULL, ALTER COLUMN size SET NOT NULL;
CREATE INDEX files_record ON files (resource, record_id);

-- Alerts for the office ----------------------------------------------------------------------------------------
CREATE TABLE alerts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  key text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  link text,
  times integer NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'Open' CHECK (state IN ('Open', 'Done')),
  emailed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now()
);
-- While an alert is open, the same problem only raises its count.
CREATE UNIQUE INDEX alerts_open ON alerts (company_id, key) WHERE state = 'Open';

-- Users --------------------------------------------------------------------------------------------------------
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users DROP CONSTRAINT users_status_check, ADD CONSTRAINT users_status_check CHECK (status IN ('Invited', 'Active', 'Blocked'));
CREATE TABLE user_tokens (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX user_tokens_user ON user_tokens (user_id);

-- Tenant portal ------------------------------------------------------------------------------------------------
CREATE TABLE tenant_codes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES tenants ON DELETE CASCADE,
  code_hash text NOT NULL,
  tries integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);
CREATE INDEX tenant_codes_tenant ON tenant_codes (tenant_id);
CREATE TABLE tenant_sessions (
  token_hash text PRIMARY KEY,
  tenant_id bigint NOT NULL REFERENCES tenants ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX tenant_sessions_tenant ON tenant_sessions (tenant_id);

-- Messages -----------------------------------------------------------------------------------------------------
-- secret_body holds a sign-in code only until it is sent. template and params are for WhatsApp's own Cloud API.
ALTER TABLE outbox ADD COLUMN secret_body text, ADD COLUMN expires_at timestamptz, ADD COLUMN template text, ADD COLUMN params jsonb;
