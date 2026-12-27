-- All views again, because the tables behind them have new columns. This file replaces 002_views.sql.
DROP VIEW IF EXISTS v_units, v_properties, v_owners, v_invoices, v_payments, v_leases, v_tenants, v_installments, v_expenses, v_accounts, v_enquiries, v_follow_ups, v_maintenance, v_messages, v_chats, v_users;

CREATE VIEW v_units AS
SELECT u.*, p.name AS property, p.type AS property_type, l.tenant_id, t.name AS tenant, l.end_date AS lease_end,
  CASE WHEN l.id IS NOT NULL THEN 'Occupied' WHEN u.under_repair THEN 'Under repair' ELSE 'Vacant' END AS status
FROM units u JOIN properties p ON p.id = u.property_id
LEFT JOIN leases l ON l.unit_id = u.id AND l.state = 'Active' AND l.deleted_at IS NULL
  AND company_today(u.company_id) BETWEEN l.start_date AND l.end_date
LEFT JOIN tenants t ON t.id = l.tenant_id;

CREATE VIEW v_properties AS
SELECT p.*, o.name AS owner, coalesce(s.units, 0) AS units, coalesce(s.occupied, 0) AS occupied, coalesce(s.rent, 0) AS rent,
  CASE WHEN coalesce(s.units, 0) = 0 THEN 'Being set up' WHEN s.units = s.occupied THEN 'Full' ELSE 'Has vacancy' END AS status
FROM properties p LEFT JOIN owners o ON o.id = p.owner_id
LEFT JOIN (SELECT property_id, count(*)::int AS units, count(*) FILTER (WHERE status = 'Occupied')::int AS occupied,
  sum(rent) FILTER (WHERE status = 'Occupied') AS rent FROM v_units WHERE deleted_at IS NULL GROUP BY property_id) s ON s.property_id = p.id;

CREATE VIEW v_owners AS
SELECT o.*, coalesce((SELECT string_agg(name, ', ' ORDER BY name) FROM properties p WHERE p.owner_id = o.id AND p.deleted_at IS NULL), 'None') AS properties,
  CASE WHEN o.agreement_end IS NOT NULL AND o.agreement_end <= company_today(o.company_id) + 30 THEN 'Agreement due' ELSE 'Active' END AS status,
  coalesce(m.due, 0) AS due, coalesce(m.uncollected, 0) AS uncollected
FROM owners o LEFT JOIN LATERAL (SELECT sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'owner_payable') AS due, sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'owner_uncollected') AS uncollected
  FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.owner_id = o.id) m ON true;

CREATE VIEW v_owner_payouts AS
SELECT p.*, o.name AS owner, p.state AS status FROM owner_payouts p JOIN owners o ON o.id = p.owner_id;

CREATE VIEW v_invoices AS
SELECT i.*, t.name AS tenant, u.unit_no AS unit, p.name AS property, p.id AS property_id, pay.paid,
  CASE WHEN i.state = 'Approved' THEN i.total - pay.paid ELSE 0 END AS balance,
  CASE WHEN i.state <> 'Approved' THEN i.state
    WHEN i.total <= pay.paid THEN 'Paid'
    WHEN i.due_date < company_today(i.company_id) THEN 'Overdue'
    WHEN pay.paid > 0 THEN 'Partially paid' ELSE 'Sent' END AS status
FROM invoices i JOIN tenants t ON t.id = i.tenant_id
LEFT JOIN units u ON u.id = i.unit_id LEFT JOIN properties p ON p.id = u.property_id
CROSS JOIN LATERAL (SELECT coalesce(sum(amount), 0) AS paid FROM payments WHERE invoice_id = i.id AND state = 'Approved' AND deleted_at IS NULL) pay;

CREATE VIEW v_payments AS
SELECT p.*, i.no AS invoice, i.tenant_id, t.name AS tenant, p.state AS status,
  coalesce((SELECT status FROM outbox o WHERE o.document = 'receipt' AND o.document_id = p.id ORDER BY o.id DESC LIMIT 1), 'Not sent') AS slip
FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN tenants t ON t.id = i.tenant_id;

CREATE VIEW v_leases AS
SELECT l.*, t.name AS tenant, u.unit_no AS unit, p.name AS property,
  CASE WHEN l.state <> 'Active' THEN l.state
    WHEN l.end_date < company_today(l.company_id) THEN 'Expired'
    WHEN l.end_date <= company_today(l.company_id) + 90 THEN 'Expiring soon' ELSE 'Active' END AS status,
  CASE WHEN l.registered_on IS NOT NULL THEN 'Registered' WHEN l.signed_on IS NULL THEN 'Not signed'
    WHEN l.signed_on + interval '2 months' < company_today(l.company_id) THEN 'Overdue' ELSE 'To register' END AS registration,
  (l.signed_on + interval '2 months')::date AS register_by
FROM leases l JOIN tenants t ON t.id = l.tenant_id JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id;

CREATE VIEW v_tenants AS
SELECT t.*, l.unit, l.property, l.rent, l.end_date AS lease_end, coalesce(b.balance, 0) AS balance,
  CASE WHEN coalesce(b.overdue, 0) > 0 THEN 'Payment overdue' WHEN l.id IS NULL THEN 'No lease'
    WHEN l.status IN ('Expiring soon', 'Expired') THEN 'Leaving soon' ELSE 'Active' END AS status
FROM tenants t
LEFT JOIN LATERAL (SELECT * FROM v_leases x WHERE x.tenant_id = t.id AND x.state = 'Active' AND x.deleted_at IS NULL ORDER BY x.start_date DESC LIMIT 1) l ON true
LEFT JOIN LATERAL (SELECT sum(balance) AS balance, sum(balance) FILTER (WHERE status = 'Overdue') AS overdue FROM v_invoices i WHERE i.tenant_id = t.id AND i.deleted_at IS NULL) b ON true;

CREATE VIEW v_installments AS
SELECT s.*, l.no AS lease, l.tenant, l.unit, l.property, l.tenant_id, i.no AS invoice,
  coalesce(i.paid, 0) AS paid, 
  CASE WHEN i.id IS NULL THEN 'Upcoming' WHEN i.status = 'Void' OR i.deleted_at IS NOT NULL THEN 'Invoice void'
    WHEN i.status = 'Draft' THEN 'Pending approval' ELSE i.status END AS status
FROM installments s JOIN v_leases l ON l.id = s.lease_id LEFT JOIN v_invoices i ON i.id = s.invoice_id;

CREATE VIEW v_expenses AS
SELECT e.*, a.name AS category, p.name AS property, m.no AS maintenance, o.name AS owner, e.state AS status
FROM expenses e JOIN accounts a ON a.id = e.account_id LEFT JOIN properties p ON p.id = e.property_id LEFT JOIN maintenance_requests m ON m.id = e.maintenance_id
LEFT JOIN owners o ON o.id = e.owner_id;

CREATE VIEW v_accounts AS
SELECT a.*, coalesce(CASE WHEN a.type IN ('Asset', 'Expense') THEN s.debit - s.credit ELSE s.credit - s.debit END, 0) AS balance
FROM accounts a LEFT JOIN (SELECT account_id, sum(debit) AS debit, sum(credit) AS credit FROM journal_lines GROUP BY account_id) s ON s.account_id = a.id;

CREATE VIEW v_enquiries AS
SELECT e.*, u.name AS assignee, (SELECT min(date) FROM follow_ups f WHERE f.enquiry_id = e.id AND NOT f.done AND f.deleted_at IS NULL) AS next_follow_up
FROM enquiries e LEFT JOIN users u ON u.id = e.assigned_to;

CREATE VIEW v_follow_ups AS
SELECT f.*, e.name AS enquiry, u.name AS assignee,
  CASE WHEN f.done THEN 'Done' WHEN f.date < company_today(f.company_id) THEN 'Overdue' WHEN f.date = company_today(f.company_id) THEN 'Today' ELSE 'Upcoming' END AS status
FROM follow_ups f JOIN enquiries e ON e.id = f.enquiry_id LEFT JOIN users u ON u.id = f.assigned_to;

CREATE VIEW v_maintenance AS
SELECT m.*, u.unit_no AS unit, p.name AS property, t.name AS tenant, coalesce(s.name, m.vendor, 'Not assigned') AS assignee, (m.created_at AT TIME ZONE c.timezone)::date AS reported,
  x.cost, b.charged, greatest(x.cost - b.charged, 0) AS uncharged,
  CASE WHEN b.charged > 0 THEN 'Charged' WHEN m.charge_amount IS NOT NULL THEN 'On next rent invoice' WHEN x.cost > 0 THEN 'Not charged' ELSE 'No cost' END AS charge
FROM maintenance_requests m JOIN companies c ON c.id = m.company_id LEFT JOIN units u ON u.id = m.unit_id LEFT JOIN properties p ON p.id = u.property_id
LEFT JOIN tenants t ON t.id = m.tenant_id LEFT JOIN users s ON s.id = m.assigned_to
CROSS JOIN LATERAL (SELECT coalesce(sum(amount), 0) AS cost FROM expenses e WHERE e.maintenance_id = m.id AND e.state <> 'Void' AND e.deleted_at IS NULL) x
-- Worked out from the invoices themselves, so a voided invoice makes the charge open again.
CROSS JOIN LATERAL (SELECT coalesce(sum((l ->> 'amount')::numeric), 0) AS charged FROM invoices i, jsonb_array_elements(i.lines) l
  WHERE i.tenant_id = m.tenant_id AND i.state <> 'Void' AND i.deleted_at IS NULL AND (l ->> 'maintenance_id')::bigint = m.id) b;

CREATE VIEW v_messages AS
SELECT o.*, coalesce(o.to_name, o.phone) AS name, NULL::timestamptz AS deleted_at FROM outbox o;

CREATE VIEW v_chats AS
SELECT i.*, coalesce(t.name, i.name, i.phone) AS sender, CASE WHEN i.tenant_id IS NULL THEN 'New contact' ELSE 'Tenant' END AS status, NULL::timestamptz AS deleted_at
FROM inbound_messages i LEFT JOIN tenants t ON t.id = i.tenant_id;

CREATE VIEW v_users AS
SELECT id, company_id, name, email, phone, role, status, last_login_at, created_at, deleted_at FROM users;

CREATE VIEW v_alerts AS
SELECT a.*, a.state AS status, NULL::timestamptz AS deleted_at FROM alerts a;
