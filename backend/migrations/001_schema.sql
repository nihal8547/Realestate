CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE companies (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  address text,
  cr_number text,
  office_phone text,
  currency text NOT NULL DEFAULT 'QAR',
  timezone text NOT NULL DEFAULT 'Asia/Qatar',
  vat_enabled boolean NOT NULL DEFAULT false,
  vat_rate numeric(5,2) NOT NULL DEFAULT 0,
  bank_details text,
  whatsapp_instance text UNIQUE,
  auto_approve_rent_invoices boolean NOT NULL DEFAULT false,
  invoice_days_before integer NOT NULL DEFAULT 7 CHECK (invoice_days_before BETWEEN 0 AND 60),
  automations jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- "Today" for a company, in its own time zone.
CREATE FUNCTION company_today(cid bigint) RETURNS date LANGUAGE sql STABLE AS
$$ SELECT (now() AT TIME ZONE timezone)::date FROM companies WHERE id = cid $$;

CREATE TABLE counters (
  company_id bigint NOT NULL REFERENCES companies,
  prefix text NOT NULL,
  value integer NOT NULL,
  PRIMARY KEY (company_id, prefix)
);

CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  name text NOT NULL,
  email text NOT NULL,
  phone text,
  role text NOT NULL CHECK (role IN ('Admin','Property manager','Leasing agent','Accountant','Maintenance staff')),
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Blocked')),
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX users_email ON users (lower(email)) WHERE deleted_at IS NULL;

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE owners (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  name text NOT NULL,
  phone text,
  email text,
  management_fee numeric(5,2) NOT NULL DEFAULT 0 CHECK (management_fee BETWEEN 0 AND 100),
  agreement_end date,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE properties (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  name text NOT NULL,
  type text NOT NULL,
  address text,
  owner_id bigint REFERENCES owners,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE units (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  property_id bigint NOT NULL REFERENCES properties,
  unit_no text NOT NULL,
  type text NOT NULL,
  rent numeric(14,2) NOT NULL CHECK (rent >= 0),
  under_repair boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX units_no ON units (property_id, lower(unit_no)) WHERE deleted_at IS NULL;

CREATE TABLE tenants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  name text NOT NULL,
  phone text NOT NULL CHECK (phone ~ '^[0-9]{8,15}$'),
  email text,
  id_number text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
-- WhatsApp messages are matched to a tenant by number, so a number belongs to one tenant.
CREATE UNIQUE INDEX tenants_phone ON tenants (company_id, phone) WHERE deleted_at IS NULL;

CREATE TABLE leases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  no text NOT NULL,
  tenant_id bigint NOT NULL REFERENCES tenants,
  unit_id bigint NOT NULL REFERENCES units,
  start_date date NOT NULL,
  end_date date NOT NULL,
  rent numeric(14,2) NOT NULL CHECK (rent > 0),
  frequency text NOT NULL DEFAULT 'Monthly' CHECK (frequency IN ('Monthly','Quarterly','Half-yearly','Yearly')),
  deposit numeric(14,2) NOT NULL DEFAULT 0 CHECK (deposit >= 0),
  signed_on date,
  registered_on date,
  registration_no text,
  state text NOT NULL DEFAULT 'Draft' CHECK (state IN ('Draft','Active','Ended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (end_date > start_date),
  UNIQUE (company_id, no),
  -- A unit can never have two running leases over the same days.
  CONSTRAINT leases_no_overlap EXCLUDE USING gist (unit_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
    WHERE (state <> 'Draft' AND deleted_at IS NULL)
);
CREATE INDEX leases_tenant ON leases (tenant_id);

CREATE TABLE accounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  code text NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('Asset','Liability','Equity','Income','Expense')),
  system_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, system_key)
);
CREATE UNIQUE INDEX accounts_code ON accounts (company_id, code) WHERE deleted_at IS NULL;

CREATE TABLE invoices (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  no text NOT NULL,
  kind text NOT NULL DEFAULT 'Rent' CHECK (kind IN ('Rent','Deposit','Other')),
  tenant_id bigint NOT NULL REFERENCES tenants,
  lease_id bigint REFERENCES leases,
  unit_id bigint REFERENCES units,
  invoice_date date NOT NULL,
  due_date date NOT NULL,
  lines jsonb NOT NULL,
  subtotal numeric(14,2) NOT NULL,
  vat numeric(14,2) NOT NULL DEFAULT 0,
  total numeric(14,2) NOT NULL CHECK (total > 0),
  notes text,
  state text NOT NULL DEFAULT 'Draft' CHECK (state IN ('Draft','Pending approval','Approved','Void')),
  approved_by bigint REFERENCES users,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, no)
);
CREATE INDEX invoices_tenant ON invoices (tenant_id);
CREATE INDEX invoices_due ON invoices (company_id, due_date);

CREATE TABLE installments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  lease_id bigint NOT NULL REFERENCES leases,
  due_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  period text NOT NULL,
  invoice_id bigint REFERENCES invoices,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX installments_due ON installments (company_id, due_date);

CREATE TABLE payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  no text NOT NULL,
  invoice_id bigint NOT NULL REFERENCES invoices,
  date date NOT NULL,
  mode text NOT NULL CHECK (mode IN ('Bank transfer','Cash','Cheque','Card')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text,
  state text NOT NULL DEFAULT 'Pending approval' CHECK (state IN ('Pending approval','Approved','Void')),
  approved_by bigint REFERENCES users,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, no)
);
CREATE INDEX payments_invoice ON payments (invoice_id);

CREATE TABLE maintenance_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  no text NOT NULL,
  title text NOT NULL,
  description text,
  category text NOT NULL,
  priority text NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Low','Normal','High')),
  unit_id bigint REFERENCES units,
  tenant_id bigint REFERENCES tenants,
  assigned_to bigint REFERENCES users,
  vendor text,
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New','Assigned','In progress','Waiting for parts','Completed','Cancelled')),
  source text NOT NULL DEFAULT 'Office' CHECK (source IN ('Office','WhatsApp')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, no)
);

CREATE TABLE expenses (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  no text NOT NULL,
  date date NOT NULL,
  vendor text NOT NULL,
  account_id bigint NOT NULL REFERENCES accounts,
  property_id bigint REFERENCES properties,
  maintenance_id bigint REFERENCES maintenance_requests,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  description text,
  paid_from text CHECK (paid_from IN ('Bank','Cash')),
  state text NOT NULL DEFAULT 'Unpaid' CHECK (state IN ('Unpaid','Paid','Void')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, no)
);

CREATE TABLE journal_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  date date NOT NULL,
  memo text NOT NULL,
  source_type text NOT NULL,
  source_id bigint NOT NULL,
  reversed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX journal_source ON journal_entries (source_type, source_id);
CREATE TABLE journal_lines (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id bigint NOT NULL REFERENCES journal_entries ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES accounts,
  debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK (debit = 0 OR credit = 0)
);
CREATE INDEX journal_lines_account ON journal_lines (account_id);
CREATE INDEX journal_lines_entry ON journal_lines (entry_id);

-- The database itself refuses an entry whose debits and credits differ.
CREATE FUNCTION check_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT sum(debit) - sum(credit) FROM journal_lines WHERE entry_id = NEW.entry_id) <> 0 THEN
    RAISE EXCEPTION 'Journal entry % is not balanced', NEW.entry_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT OR UPDATE ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();

CREATE TABLE enquiries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  name text NOT NULL,
  phone text NOT NULL,
  looking_for text,
  source text NOT NULL DEFAULT 'WhatsApp',
  budget numeric(14,2),
  assigned_to bigint REFERENCES users,
  stage text NOT NULL DEFAULT 'New' CHECK (stage IN ('New','Contacted','Viewing booked','Negotiation','Won','Lost')),
  notes text,
  tenant_id bigint REFERENCES tenants,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE follow_ups (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  enquiry_id bigint NOT NULL REFERENCES enquiries,
  task text NOT NULL,
  type text NOT NULL,
  date date NOT NULL,
  time time,
  assigned_to bigint REFERENCES users,
  done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

-- Everything that goes out on WhatsApp waits here until n8n sends it.
CREATE TABLE outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  tenant_id bigint REFERENCES tenants,
  to_name text,
  phone text NOT NULL,
  type text NOT NULL,
  ref text,
  body text NOT NULL,
  document text CHECK (document IN ('invoice','receipt')),
  document_id bigint,
  status text NOT NULL DEFAULT 'Queued' CHECK (status IN ('Queued','Sending','Sent','Delivered','Read','Failed','Cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  last_error text,
  external_id text,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, dedupe_key)
);
CREATE INDEX outbox_queue ON outbox (next_attempt_at) WHERE status = 'Queued';
CREATE INDEX outbox_external ON outbox (external_id);

CREATE TABLE inbound_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  tenant_id bigint REFERENCES tenants,
  phone text NOT NULL,
  name text,
  body text NOT NULL,
  external_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, external_id)
);
CREATE INDEX inbound_phone ON inbound_messages (company_id, phone, created_at);

CREATE TABLE files (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  maintenance_id bigint REFERENCES maintenance_requests ON DELETE CASCADE,
  mime_type text NOT NULL,
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id bigint NOT NULL REFERENCES companies,
  resource text NOT NULL,
  record_id bigint NOT NULL,
  user_id bigint REFERENCES users,
  what text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_record ON activity (resource, record_id);
