/** Pick lists used by forms. Every value is looked up on the server, inside the user's own company. */
export const REFS: Record<string, { from: string; label: string; sub: string; where?: string }> = {
  owner: { from: 'v_owners', label: 'name', sub: 'phone' },
  property: { from: 'v_properties', label: 'name', sub: 'address' },
  unit: { from: 'v_units', label: 'unit_no', sub: "property || ', ' || status" },
  tenant: { from: 'v_tenants', label: 'name', sub: "coalesce(unit, phone)" },
  open_invoice: { from: 'v_invoices', label: 'no', sub: "tenant || ', balance ' || balance", where: "state = 'Approved' AND balance > 0" },
  expense_account: { from: 'v_accounts', label: 'name', sub: 'code', where: "type = 'Expense'" },
  user: { from: 'v_users', label: 'name', sub: 'role', where: "status = 'Active'" },
  enquiry: { from: 'v_enquiries', label: 'name', sub: 'looking_for' },
  maintenance: { from: 'v_maintenance', label: 'no', sub: 'title' },
};
