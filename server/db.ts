import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  ApplicantPortalConfig,
  BrandingConfig,
  CompanyProfileConfig,
  EmployeeIdConfig,
  FormFieldDef,
  OktaConfigStored,
  Permission,
  ScimAttributeMapping,
  SmtpConfigStored,
  WorkflowTemplateStep,
} from './types.ts';

const dataRoot = path.resolve(process.env['HRIS_DATA_DIR'] || './data');
export const VAULT_DIR = path.join(dataRoot, 'vault');
const DB_PATH = path.join(dataRoot, 'jdm-hris.db');

fs.mkdirSync(dataRoot, { recursive: true });
fs.mkdirSync(VAULT_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS roles (
    id TEXT PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    description TEXT NOT NULL,
    permissions_json TEXT NOT NULL,
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    okta_sub TEXT UNIQUE,
    role_id TEXT NOT NULL,
    employee_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    email_verified INTEGER NOT NULL DEFAULT 1,
    verification_token_hash TEXT,
    verification_expires_at TEXT,
    verification_sent_at TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(role_id) REFERENCES roles(id)
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    auth_method TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cost_centers (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    budget_annual REAL NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS departments (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    manager_employee_id TEXT,
    cost_center_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS classifications (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    pay_basis TEXT NOT NULL DEFAULT 'salary',
    benefits_eligible INTEGER NOT NULL DEFAULT 1,
    overtime_eligible INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pay_grades (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    pay_basis TEXT NOT NULL DEFAULT 'salary',
    min_rate REAL NOT NULL DEFAULT 0,
    mid_rate REAL NOT NULL DEFAULT 0,
    max_rate REAL NOT NULL DEFAULT 0,
    steps_json TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS job_titles (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    department_id TEXT,
    pay_grade_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS position_descriptions (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    job_title_id TEXT,
    flsa_status TEXT NOT NULL DEFAULT 'exempt',
    summary TEXT NOT NULL DEFAULT '',
    responsibilities TEXT NOT NULL DEFAULT '',
    qualifications TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workflow_templates (
    id TEXT PRIMARY KEY,
    workflow_type TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    steps_json TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS letter_templates (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    doc_category TEXT NOT NULL,
    body_template TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_field_definitions (
    id TEXT PRIMARY KEY,
    field_key TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    field_type TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    required INTEGER NOT NULL DEFAULT 0,
    sensitive INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS association_types (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    target_kind TEXT NOT NULL DEFAULT 'employee',
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY,
    employee_number TEXT UNIQUE NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    work_email TEXT UNIQUE NOT NULL,
    personal_email TEXT,
    phone TEXT,
    job_title TEXT,
    department_id TEXT,
    cost_center_id TEXT,
    classification_id TEXT,
    manager_id TEXT,
    employment_status TEXT NOT NULL DEFAULT 'onboarding',
    hire_date TEXT,
    termination_date TEXT,
    address_line1 TEXT,
    city TEXT,
    state TEXT,
    postal_code TEXT,
    ssn_enc TEXT,
    ssn_last4 TEXT,
    bank_name TEXT,
    bank_routing_enc TEXT,
    bank_account_enc TEXT,
    bank_account_last4 TEXT,
    bank_account_type TEXT,
    custom_fields_json TEXT NOT NULL DEFAULT '{}',
    okta_id TEXT,
    scim_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS employee_associations (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    association_type_id TEXT NOT NULL,
    target_employee_id TEXT,
    target_label TEXT NOT NULL,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
    FOREIGN KEY(association_type_id) REFERENCES association_types(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    workflow_type TEXT NOT NULL,
    title TEXT NOT NULL,
    employee_id TEXT,
    applicant_name TEXT,
    applicant_email TEXT,
    target_department_id TEXT,
    target_classification_id TEXT,
    target_job_title TEXT,
    effective_date TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    initiated_by TEXT,
    steps_json TEXT NOT NULL,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS secure_documents (
    id TEXT PRIMARY KEY,
    employee_id TEXT,
    workflow_id TEXT,
    title TEXT NOT NULL,
    doc_category TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    sha256_checksum TEXT NOT NULL,
    verification_status TEXT NOT NULL DEFAULT 'pending',
    uploaded_by TEXT NOT NULL,
    verified_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payroll_profiles (
    employee_id TEXT PRIMARY KEY,
    pay_basis TEXT NOT NULL DEFAULT 'salary',
    rate REAL NOT NULL DEFAULT 0,
    pay_frequency TEXT NOT NULL DEFAULT 'biweekly',
    filing_status TEXT NOT NULL DEFAULT 'single',
    federal_additional_withholding REAL NOT NULL DEFAULT 0,
    oregon_allowances INTEGER NOT NULL DEFAULT 1,
    pre_tax_deduction_per_period REAL NOT NULL DEFAULT 0,
    post_tax_deduction_per_period REAL NOT NULL DEFAULT 0,
    exempt_federal INTEGER NOT NULL DEFAULT 0,
    exempt_oregon INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS payroll_runs (
    id TEXT PRIMARY KEY,
    run_number TEXT UNIQUE NOT NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    pay_date TEXT NOT NULL,
    pay_frequency TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    total_gross REAL NOT NULL DEFAULT 0,
    total_taxes REAL NOT NULL DEFAULT 0,
    total_deductions REAL NOT NULL DEFAULT 0,
    total_net REAL NOT NULL DEFAULT 0,
    created_by TEXT,
    approved_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payroll_items (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    regular_hours REAL NOT NULL DEFAULT 0,
    overtime_hours REAL NOT NULL DEFAULT 0,
    gross_pay REAL NOT NULL DEFAULT 0,
    federal_tax REAL NOT NULL DEFAULT 0,
    social_security_tax REAL NOT NULL DEFAULT 0,
    medicare_tax REAL NOT NULL DEFAULT 0,
    oregon_income_tax REAL NOT NULL DEFAULT 0,
    oregon_transit_tax REAL NOT NULL DEFAULT 0,
    oregon_paid_leave REAL NOT NULL DEFAULT 0,
    oregon_wbf_tax REAL NOT NULL DEFAULT 0,
    pre_tax_deductions REAL NOT NULL DEFAULT 0,
    post_tax_deductions REAL NOT NULL DEFAULT 0,
    net_pay REAL NOT NULL DEFAULT 0,
    breakdown_json TEXT NOT NULL DEFAULT '{}',
    FOREIGN KEY(run_id) REFERENCES payroll_runs(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tax_configurations (
    id TEXT PRIMARY KEY,
    jurisdiction TEXT NOT NULL,
    rate_key TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    config_json TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_url TEXT NOT NULL,
    last_synced_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scim_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    scopes_json TEXT NOT NULL,
    created_by TEXT,
    last_used_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT,
    actor_email TEXT,
    actor_role TEXT,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT,
    ip_address TEXT,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_forms (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    form_type TEXT NOT NULL DEFAULT 'hr_form',
    description TEXT NOT NULL DEFAULT '',
    fields_json TEXT NOT NULL DEFAULT '[]',
    requires_signature INTEGER NOT NULL DEFAULT 0,
    signature_statement TEXT NOT NULL DEFAULT '',
    workflow_template_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS form_submissions (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL,
    form_name TEXT NOT NULL,
    submitted_by_user_id TEXT NOT NULL,
    submitted_by_email TEXT NOT NULL,
    employee_id TEXT,
    workflow_id TEXT,
    job_application_id TEXT,
    answers_json TEXT NOT NULL DEFAULT '{}',
    esign_request_id TEXT,
    status TEXT NOT NULL DEFAULT 'submitted',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS job_postings (
    id TEXT PRIMARY KEY,
    req_number TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    job_title_id TEXT,
    department_id TEXT,
    cost_center_id TEXT,
    classification_id TEXT,
    pay_grade_id TEXT,
    position_description_id TEXT,
    location TEXT NOT NULL DEFAULT 'Oregon / Hybrid',
    employment_type TEXT NOT NULL DEFAULT 'Full-Time',
    visibility TEXT NOT NULL DEFAULT 'both',
    status TEXT NOT NULL DEFAULT 'draft',
    compensation_display TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    responsibilities TEXT NOT NULL DEFAULT '',
    qualifications TEXT NOT NULL DEFAULT '',
    application_form_id TEXT,
    onboarding_template_id TEXT,
    offer_letter_template_id TEXT,
    approval_workflow_id TEXT,
    require_esign_on_apply INTEGER NOT NULL DEFAULT 1,
    hiring_manager_id TEXT,
    created_by TEXT,
    closes_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS job_applications (
    id TEXT PRIMARY KEY,
    application_number TEXT UNIQUE NOT NULL,
    job_id TEXT NOT NULL,
    applicant_type TEXT NOT NULL,
    applicant_user_id TEXT NOT NULL,
    employee_id TEXT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    cover_note TEXT NOT NULL DEFAULT '',
    answers_json TEXT NOT NULL DEFAULT '{}',
    resume_storage_key TEXT,
    resume_filename TEXT,
    resume_mime_type TEXT,
    resume_size_bytes INTEGER,
    esign_request_id TEXT,
    stage TEXT NOT NULL DEFAULT 'submitted',
    reviewer_notes TEXT NOT NULL DEFAULT '',
    workflow_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(job_id) REFERENCES job_postings(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS esign_requests (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    doc_category TEXT NOT NULL DEFAULT 'Policy Acknowledgment',
    document_text TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL,
    signer_user_id TEXT,
    signer_name TEXT NOT NULL,
    signer_email TEXT NOT NULL,
    employee_id TEXT,
    workflow_id TEXT,
    workflow_step_id TEXT,
    form_submission_id TEXT,
    job_application_id TEXT,
    requested_by_user_id TEXT,
    requested_by_email TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    signature_mode TEXT,
    signed_name TEXT,
    signature_image_enc TEXT,
    consent_accepted INTEGER NOT NULL DEFAULT 0,
    signed_at TEXT,
    signer_ip TEXT,
    signer_user_agent TEXT,
    seal_hmac TEXT,
    decline_reason TEXT,
    vault_document_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_invites (
    id TEXT PRIMARY KEY,
    token_hash TEXT UNIQUE NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role_id TEXT NOT NULL,
    employee_id TEXT,
    workflow_id TEXT,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    revoked_at TEXT,
    invited_by_user_id TEXT,
    invited_by_email TEXT,
    email_status TEXT NOT NULL DEFAULT 'not_sent',
    email_error TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS applicant_profiles (
    user_id TEXT PRIMARY KEY,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    address_line1 TEXT,
    city TEXT,
    state TEXT,
    postal_code TEXT,
    headline TEXT,
    linkedin_url TEXT,
    portfolio_url TEXT,
    work_authorized INTEGER NOT NULL DEFAULT 1,
    summary TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS leave_policies (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    leave_category TEXT NOT NULL DEFAULT 'pto',
    accrual_hours_per_period REAL NOT NULL DEFAULT 0,
    annual_max_hours REAL NOT NULL DEFAULT 240,
    max_carryover_hours REAL NOT NULL DEFAULT 80,
    is_paid INTEGER NOT NULL DEFAULT 1,
    requires_approval INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS leave_balances (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    policy_id TEXT NOT NULL,
    accrued_hours REAL NOT NULL DEFAULT 0,
    used_hours REAL NOT NULL DEFAULT 0,
    pending_hours REAL NOT NULL DEFAULT 0,
    carryover_hours REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE(employee_id, policy_id),
    FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
    FOREIGN KEY(policy_id) REFERENCES leave_policies(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS leave_ledger (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    policy_id TEXT NOT NULL,
    entry_type TEXT NOT NULL,
    hours_delta REAL NOT NULL,
    balance_after REAL NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    actor_email TEXT,
    reference_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
    FOREIGN KEY(policy_id) REFERENCES leave_policies(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS time_off_requests (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    policy_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    hours REAL NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    reviewer_user_id TEXT,
    reviewer_name TEXT,
    reviewer_comment TEXT NOT NULL DEFAULT '',
    reviewed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
    FOREIGN KEY(policy_id) REFERENCES leave_policies(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS benefit_plans (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    carrier TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    employee_cost_per_period REAL NOT NULL DEFAULT 0,
    employer_cost_per_period REAL NOT NULL DEFAULT 0,
    is_pre_tax INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS benefit_enrollments (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    coverage_tier TEXT NOT NULL DEFAULT 'employee',
    status TEXT NOT NULL DEFAULT 'pending',
    effective_date TEXT NOT NULL,
    end_date TEXT,
    employee_cost_per_period REAL NOT NULL DEFAULT 0,
    employer_cost_per_period REAL NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(employee_id) REFERENCES employees(id) ON DELETE CASCADE,
    FOREIGN KEY(plan_id) REFERENCES benefit_plans(id) ON DELETE CASCADE
  );
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('workflow_templates', 'enforce_sequence', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('workflows', 'enforce_sequence', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('workflows', 'job_posting_id', 'TEXT');
ensureColumn('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'verification_token_hash', 'TEXT');
ensureColumn('users', 'verification_expires_at', 'TEXT');
ensureColumn('users', 'verification_sent_at', 'TEXT');
ensureColumn('sessions', 'impersonated_by_user_id', 'TEXT');

function seedMinimalOperationalDefaults(): void {
  const now = new Date().toISOString();

  const defaultRoles: Array<{
    id: string;
    name: string;
    description: string;
    permissions: Permission[];
  }> = [
    {
      id: 'super_admin',
      name: 'Super Admin',
      description: 'Full administrative, security, payroll, recruiting, forms, e-sign, and integration access',
      permissions: [
        'directory:read',
        'directory:write',
        'pii:read',
        'pii:write',
        'workflows:read',
        'workflows:write',
        'vault:read',
        'vault:write',
        'vault:verify',
        'payroll:read',
        'payroll:run',
        'reports:read',
        'reports:export',
        'recruiting:read',
        'recruiting:post',
        'recruiting:review',
        'recruiting:apply',
        'forms:manage',
        'esign:manage',
        'admin:config',
        'integrations:manage',
        'audit:read',
        'self:read',
        'self:write',
      ],
    },
    {
      id: 'hr_manager',
      name: 'HR Manager',
      description: 'Manages directory, recruiting, workflows, forms, e-signatures, document verification, and reporting',
      permissions: [
        'directory:read',
        'directory:write',
        'pii:read',
        'pii:write',
        'workflows:read',
        'workflows:write',
        'vault:read',
        'vault:write',
        'vault:verify',
        'reports:read',
        'reports:export',
        'recruiting:read',
        'recruiting:post',
        'recruiting:review',
        'recruiting:apply',
        'forms:manage',
        'esign:manage',
        'audit:read',
        'self:read',
        'self:write',
      ],
    },
    {
      id: 'payroll_admin',
      name: 'Payroll Administrator',
      description: 'Manages compensation profiles, payroll runs, and tax tables',
      permissions: [
        'directory:read',
        'pii:read',
        'payroll:read',
        'payroll:run',
        'reports:read',
        'reports:export',
        'recruiting:read',
        'recruiting:apply',
        'self:read',
        'self:write',
      ],
    },
    {
      id: 'dept_manager',
      name: 'Department Manager',
      description: 'Views directory, initiates workflows, posts/reviews team requisitions, and views team reports',
      permissions: [
        'directory:read',
        'workflows:read',
        'workflows:write',
        'reports:read',
        'recruiting:read',
        'recruiting:post',
        'recruiting:review',
        'recruiting:apply',
        'self:read',
        'self:write',
      ],
    },
    {
      id: 'employee',
      name: 'Employee',
      description: 'Self-service access to personal records, internal jobs, documents, forms, e-signatures, and pay stubs',
      permissions: [
        'directory:read',
        'self:read',
        'self:write',
        'vault:read',
        'vault:write',
        'workflows:read',
        'workflows:write',
        'recruiting:read',
        'recruiting:apply',
      ],
    },
    {
      id: 'candidate',
      name: 'Onboarding Candidate',
      description: 'Pre-hire self-service access for onboarding checklists, SSN/bank setup, forms, e-signatures, and documents',
      permissions: ['self:read', 'self:write', 'workflows:read', 'workflows:write', 'vault:read', 'vault:write', 'recruiting:apply'],
    },
    {
      id: 'external_applicant',
      name: 'External Applicant',
      description: 'External candidate account for submitting job applications, custom forms, and e-signatures',
      permissions: ['self:read', 'self:write', 'recruiting:apply'],
    },
  ];

  const insertRole = db.prepare(`
    INSERT OR IGNORE INTO roles (id, name, description, permissions_json, is_system, created_at)
    VALUES (?, ?, ?, ?, 1, ?)
  `);
  for (const r of defaultRoles) {
    insertRole.run(r.id, r.name, r.description, JSON.stringify(r.permissions), now);
  }

  // One-time upgrade of system roles when new HCM permissions are introduced
  const hcmRoleUpgradeDone = db.prepare("SELECT value_json FROM system_settings WHERE key = 'hcm_v2_roles_synced'").get();
  if (!hcmRoleUpgradeDone) {
    const updateRolePerms = db.prepare('UPDATE roles SET permissions_json = ?, description = ? WHERE id = ? AND is_system = 1');
    for (const r of defaultRoles) {
      updateRolePerms.run(JSON.stringify(r.permissions), r.description, r.id);
    }
    db.prepare('INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'hcm_v2_roles_synced',
      JSON.stringify({ upgradedAt: now }),
      now,
    );
  }

  const upsertSettingIfMissing = db.prepare(`
    INSERT OR IGNORE INTO system_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);

  const empIdCfg: EmployeeIdConfig = {
    prefix: 'JDM',
    includeYear: true,
    separator: '-',
    padding: 5,
    nextSeq: 1,
  };
  upsertSettingIfMissing.run('employee_id_config', JSON.stringify(empIdCfg), now);

  const companyCfg: CompanyProfileConfig = {
    name: 'JDM',
    legalName: 'JDM Enterprise',
    state: 'OR',
    feinLast4: '',
    oregonBin: '',
  };
  upsertSettingIfMissing.run('company_profile', JSON.stringify(companyCfg), now);

  const oktaCfg: OktaConfigStored = {
    issuer: '',
    clientId: '',
    clientSecretEnc: '',
    enabled: false,
    autoProvision: true,
    defaultRoleId: 'employee',
  };
  upsertSettingIfMissing.run('okta_config', JSON.stringify(oktaCfg), now);

  const smtpCfg: SmtpConfigStored = {
    host: '',
    port: 587,
    secure: false,
    username: '',
    passwordEnc: '',
    fromName: 'JDM HRIS',
    fromEmail: '',
    replyTo: '',
    enabled: false,
  };
  upsertSettingIfMissing.run('smtp_config', JSON.stringify(smtpCfg), now);

  const applicantPortalCfg: ApplicantPortalConfig = {
    requireEmailVerification: false,
  };
  upsertSettingIfMissing.run('applicant_portal_config', JSON.stringify(applicantPortalCfg), now);

  const defaultMappings: ScimAttributeMapping[] = [
    { scimPath: 'userName', hrisField: 'work_email', direction: 'bidirectional', required: true },
    { scimPath: 'externalId', hrisField: 'employee_number', direction: 'outbound', required: true },
    { scimPath: 'name.givenName', hrisField: 'first_name', direction: 'bidirectional', required: true },
    { scimPath: 'name.familyName', hrisField: 'last_name', direction: 'bidirectional', required: true },
    { scimPath: 'title', hrisField: 'job_title', direction: 'bidirectional', required: false },
    {
      scimPath: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department',
      hrisField: 'department_name',
      direction: 'outbound',
      required: false,
    },
    {
      scimPath: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:costCenter',
      hrisField: 'cost_center_code',
      direction: 'outbound',
      required: false,
    },
    {
      scimPath: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:employeeNumber',
      hrisField: 'employee_number',
      direction: 'outbound',
      required: true,
    },
  ];
  upsertSettingIfMissing.run('scim_attribute_mappings', JSON.stringify(defaultMappings), now);

  // Structural tax rate records with verified live .gov URLs
  const taxSeed: Array<{
    id: string;
    jurisdiction: string;
    rate_key: string;
    label: string;
    config: Record<string, unknown>;
    source_name: string;
    source_url: string;
  }> = [
    {
      id: 'tax_fed_income',
      jurisdiction: 'Federal',
      rate_key: 'federal_income_brackets',
      label: 'Federal Income Tax Withholding (IRS Pub. 15-T)',
      config: {
        standardDeductionSingle: 15000,
        standardDeductionMarried: 30000,
        bracketsSingle: [
          { upTo: 11925, rate: 0.1 },
          { upTo: 48475, rate: 0.12 },
          { upTo: 103350, rate: 0.22 },
          { upTo: 197300, rate: 0.24 },
          { upTo: 250525, rate: 0.32 },
          { upTo: 626350, rate: 0.35 },
          { upTo: null, rate: 0.37 },
        ],
        bracketsMarried: [
          { upTo: 23850, rate: 0.1 },
          { upTo: 96950, rate: 0.12 },
          { upTo: 206700, rate: 0.22 },
          { upTo: 394600, rate: 0.24 },
          { upTo: 501050, rate: 0.32 },
          { upTo: 751600, rate: 0.35 },
          { upTo: null, rate: 0.37 },
        ],
      },
      source_name: 'IRS Publication 15-T',
      source_url: 'https://www.irs.gov/publications/p15t',
    },
    {
      id: 'tax_fed_fica',
      jurisdiction: 'Federal',
      rate_key: 'federal_fica',
      label: 'Federal FICA (Social Security & Medicare)',
      config: {
        socialSecurityRate: 0.062,
        socialSecurityWageBase: 184500,
        medicareRate: 0.0145,
        additionalMedicareRate: 0.009,
        additionalMedicareThreshold: 200000,
      },
      source_name: 'IRS Topic No. 751',
      source_url: 'https://www.irs.gov/taxtopics/tc751',
    },
    {
      id: 'tax_or_income',
      jurisdiction: 'Oregon',
      rate_key: 'oregon_income_brackets',
      label: 'Oregon Personal Income Tax Withholding (OR-W-4)',
      config: {
        standardDeductionSingle: 2835,
        standardDeductionMarried: 5670,
        exemptionCreditPerAllowance: 256,
        bracketsSingle: [
          { upTo: 4400, rate: 0.0475 },
          { upTo: 11050, rate: 0.0675 },
          { upTo: 125000, rate: 0.0875 },
          { upTo: null, rate: 0.099 },
        ],
        bracketsMarried: [
          { upTo: 8800, rate: 0.0475 },
          { upTo: 22100, rate: 0.0675 },
          { upTo: 250000, rate: 0.0875 },
          { upTo: null, rate: 0.099 },
        ],
      },
      source_name: 'Oregon Dept. of Revenue',
      source_url: 'https://www.oregon.gov/dor/programs/businesses/Pages/default.aspx',
    },
    {
      id: 'tax_or_stt',
      jurisdiction: 'Oregon',
      rate_key: 'oregon_statewide_transit',
      label: 'Oregon Statewide Transit Tax (STT)',
      config: { rate: 0.001 },
      source_name: 'Oregon Dept. of Revenue — STT',
      source_url: 'https://www.oregon.gov/dor/programs/businesses/pages/statewide-transit-tax.aspx',
    },
    {
      id: 'tax_or_plo',
      jurisdiction: 'Oregon',
      rate_key: 'oregon_paid_leave',
      label: 'Paid Leave Oregon (Employee 60% of 1.0% Rate)',
      config: {
        totalRate: 0.01,
        employeeShareFactor: 0.6,
        effectiveEmployeeRate: 0.006,
        wageBaseCap: 184500,
      },
      source_name: 'Paid Leave Oregon',
      source_url: 'https://paidleave.oregon.gov/employers/Pages/default.aspx',
    },
    {
      id: 'tax_or_wbf',
      jurisdiction: 'Oregon',
      rate_key: 'oregon_wbf',
      label: 'Oregon Workers’ Benefit Fund (WBF Employee Share)',
      config: { centsPerHourTotal: 1.8, employeeCentsPerHour: 0.9 },
      source_name: 'Oregon DCBS — WBF',
      source_url: 'https://www.oregon.gov/dcbs/wbf/Pages/index.aspx',
    },
  ];

  const insertTax = db.prepare(`
    INSERT OR IGNORE INTO tax_configurations (id, jurisdiction, rate_key, label, config_json, source_name, source_url, last_synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateTaxUrls = db.prepare(`
    UPDATE tax_configurations SET source_name = ?, source_url = ?, jurisdiction = ? WHERE rate_key = ?
  `);

  for (const t of taxSeed) {
    insertTax.run(t.id, t.jurisdiction, t.rate_key, t.label, JSON.stringify(t.config), t.source_name, t.source_url, now);
    updateTaxUrls.run(t.source_name, t.source_url, t.jurisdiction, t.rate_key);
  }

  // Structural default workflow templates (editable/extensible in Admin)
  const defaultWorkflowTemplates: Array<{
    id: string;
    workflow_type: string;
    name: string;
    description: string;
    steps: WorkflowTemplateStep[];
  }> = [
    {
      id: 'wft_onboarding_default',
      workflow_type: 'onboarding',
      name: 'Standard Employee Onboarding',
      description: 'Default checklist for new hires and onboarding candidates',
      steps: [
        { id: 'st_profile', title: 'Complete personal profile & contact details', assigneeRole: 'candidate' },
        { id: 'st_pii', title: 'Submit encrypted SSN & direct deposit routing', assigneeRole: 'candidate' },
        { id: 'st_docs', title: 'Upload W-4, OR-W-4 & I-9 documentation to Vault', assigneeRole: 'candidate', requiredDocCategory: 'Tax / W-4' },
        { id: 'st_it', title: 'Provision Okta / enterprise directory access', assigneeRole: 'it' },
        { id: 'st_hr', title: 'HR final review & activate employee profile', assigneeRole: 'hr' },
      ],
    },
    {
      id: 'wft_position_default',
      workflow_type: 'position_change',
      name: 'Standard Position Change / Transfer',
      description: 'Department, title, or classification transition workflow',
      steps: [
        { id: 'st_mgr', title: 'Manager justification & effective date confirmation', assigneeRole: 'manager' },
        { id: 'st_comp', title: 'Review compensation & classification impact', assigneeRole: 'hr' },
        { id: 'st_apply', title: 'Apply department, classification & title update', assigneeRole: 'hr' },
      ],
    },
    {
      id: 'wft_termination_default',
      workflow_type: 'termination',
      name: 'Standard Separation / Offboarding',
      description: 'Employee separation, asset return, and access revocation',
      steps: [
        { id: 'st_notice', title: 'Document separation reason & final pay date', assigneeRole: 'hr' },
        { id: 'st_assets', title: 'Reconcile equipment & record associations', assigneeRole: 'manager' },
        { id: 'st_revoke', title: 'Deactivate Okta/SCIM access & archive vault records', assigneeRole: 'it' },
      ],
    },
    {
      id: 'wft_leave_default',
      workflow_type: 'leave_of_absence',
      name: 'Standard Leave of Absence',
      description: 'Leave coordination including Paid Leave Oregon review',
      steps: [
        { id: 'st_req', title: 'Confirm leave dates & Paid Leave Oregon coordination', stepType: 'approval', assigneeRole: 'hr' },
        { id: 'st_mgr', title: 'Manager coverage & handoff confirmation', stepType: 'approval', assigneeRole: 'manager' },
      ],
    },
    {
      id: 'wft_job_req_default',
      workflow_type: 'job_requisition',
      name: 'Standard Job Requisition Approval',
      description: 'Budget and HR sign-off prior to publishing a job posting',
      steps: [
        { id: 'st_mgr_req', title: 'Hiring manager requisition sign-off', stepType: 'approval', assigneeRole: 'manager' },
        { id: 'st_hr_req', title: 'HR classification & compensation verification', stepType: 'approval', assigneeRole: 'hr' },
      ],
    },
    {
      id: 'wft_custom_approval_default',
      workflow_type: 'custom_approval',
      name: 'Two-Step Manager & HR Approval',
      description: 'Configurable approval chain for form submissions and personnel requests',
      steps: [
        { id: 'st_mgr_app', title: 'Department Manager Approval', stepType: 'approval', assigneeRole: 'manager' },
        { id: 'st_hr_app', title: 'HR Final Approval', stepType: 'approval', assigneeRole: 'hr' },
      ],
    },
  ];

  const insertWfTpl = db.prepare(`
    INSERT OR IGNORE INTO workflow_templates (id, workflow_type, name, description, steps_json, is_default, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)
  `);
  for (const w of defaultWorkflowTemplates) {
    insertWfTpl.run(w.id, w.workflow_type, w.name, w.description, JSON.stringify(w.steps), now);
  }

  // Structural default custom forms (editable/extensible in Admin Form Builder)
  const standardJobAppFields: FormFieldDef[] = [
    {
      id: 'f_work_auth',
      key: 'work_authorized',
      label: 'Are you legally authorized to work in the United States?',
      type: 'radio',
      required: true,
      options: ['Yes', 'No'],
    },
    {
      id: 'f_start_date',
      key: 'earliest_start_date',
      label: 'Earliest Available Start Date',
      type: 'date',
      required: true,
    },
    {
      id: 'f_experience',
      key: 'relevant_experience',
      label: 'Relevant Experience Summary',
      type: 'textarea',
      required: true,
      placeholder: 'Summarize relevant roles, certifications, or skills...',
    },
    {
      id: 'f_referral',
      key: 'referral_source',
      label: 'How did you hear about this position?',
      type: 'select',
      required: false,
      options: ['Company Careers Page', 'Employee Referral', 'Job Board', 'LinkedIn', 'Other'],
    },
  ];

  const policyAckFields: FormFieldDef[] = [
    {
      id: 'f_handbook_read',
      key: 'handbook_reviewed',
      label: 'I confirm I have received and reviewed the Employee Handbook and Workplace Policies.',
      type: 'checkbox',
      required: true,
    },
    {
      id: 'f_ack_date',
      key: 'acknowledgment_date',
      label: 'Effective Date',
      type: 'date',
      required: true,
    },
    {
      id: 'f_comments',
      key: 'notes',
      label: 'Questions or Accommodations Note (Optional)',
      type: 'textarea',
      required: false,
    },
  ];

  const insertCustomForm = db.prepare(`
    INSERT OR IGNORE INTO custom_forms (id, code, name, form_type, description, fields_json, requires_signature, signature_statement, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  insertCustomForm.run(
    'frm_job_app_standard',
    'JOB-APP-STD',
    'Standard Job Application Form',
    'job_application',
    'Default application questionnaire for internal and external postings',
    JSON.stringify(standardJobAppFields),
    1,
    'I certify that all information provided in this application is accurate and complete to the best of my knowledge.',
    now,
    now,
  );
  insertCustomForm.run(
    'frm_policy_ack',
    'POL-ACK-01',
    'Handbook & Confidentiality Acknowledgment',
    'acknowledgment',
    'Standard acknowledgment form with electronic signature capture',
    JSON.stringify(policyAckFields),
    1,
    'By signing below, I acknowledge receipt of the policy document and agree to comply with organizational standards.',
    now,
    now,
  );

  // Structural letter & form templates (editable/creatable in Admin)
  const defaultLetters = [
    {
      id: 'lt_offer',
      code: 'OFFER-LTR',
      name: 'Offer of Employment Letter',
      doc_category: 'Offer / Contract',
      body_template: `{{today_date}}

{{full_name}}
{{work_email}}

Dear {{first_name}},

{{company_name}} is pleased to offer you the position of {{job_title}} in the {{department}} department, reporting to {{manager_name}}. Your classification is {{classification}}, with a target start date of {{hire_date}}.

Compensation: {{pay_rate}} ({{pay_basis}}), paid on a {{pay_frequency}} schedule.

This offer is contingent upon completion of your onboarding checklist, Form I-9 employment eligibility verification, and required federal and Oregon withholding forms in the JDM HRIS self-service portal.

Sincerely,

Human Resources
{{company_name}}`,
    },
    {
      id: 'lt_verify',
      code: 'EMP-VERIF',
      name: 'Employment Verification Letter',
      doc_category: 'Policy Acknowledgment',
      body_template: `Date: {{today_date}}
To Whom It May Concern:

This letter verifies that {{full_name}} (Employee ID: {{employee_number}}) is currently recorded with {{company_name}} as {{job_title}} in the {{department}} department.

Hire Date: {{hire_date}}
Employment Status: {{employment_status}}
Classification: {{classification}}

Please contact Human Resources for any additional verification requests.

Sincerely,
Human Resources
{{company_name}}`,
    },
    {
      id: 'lt_volunteer',
      code: 'VOL-AGREE',
      name: 'Unpaid Volunteer Service Agreement',
      doc_category: 'Offer / Contract',
      body_template: `VOLUNTEER SERVICE ACKNOWLEDGMENT
Date: {{today_date}}
Organization: {{company_name}}
Volunteer Name: {{full_name}} ({{employee_number}})
Assignment: {{job_title}} — {{department}}
Start Date: {{hire_date}}

I acknowledge that my service with {{company_name}} is strictly on an unpaid volunteer basis without expectation of wages, salary, or employee benefits. I agree to adhere to all organizational confidentiality, safety, and conduct policies.

Signature: _______________________________   Date: _______________`,
    },
    {
      id: 'lt_pos_change',
      code: 'POS-CHG',
      name: 'Position & Compensation Change Notice',
      doc_category: 'Offer / Contract',
      body_template: `PERSONNEL ACTION NOTICE
Date: {{today_date}}
Employee: {{full_name}} ({{employee_number}})
Department: {{department}} (Cost Center: {{cost_center}})
Position Title: {{job_title}}
Classification: {{classification}}
Compensation: {{pay_rate}} ({{pay_basis}} / {{pay_frequency}})

This notice confirms the updated position and compensation terms recorded in JDM HRIS.

Authorized By: Human Resources, {{company_name}}`,
    },
    {
      id: 'lt_separation',
      code: 'SEP-NOTICE',
      name: 'Separation & Final Pay Notice',
      doc_category: 'Termination Notice',
      body_template: `SEPARATION NOTICE
Date: {{today_date}}
Employee: {{full_name}} ({{employee_number}})
Department: {{department}}
Position: {{job_title}}

This document confirms separation of employment with {{company_name}} effective {{termination_date}}. Final wages will be issued in accordance with Oregon Bureau of Labor and Industries (BOLI) final paycheck timelines, and system access will be deactivated per security policy.

Human Resources
{{company_name}}`,
    },
  ];

  const insertLetter = db.prepare(`
    INSERT OR IGNORE INTO letter_templates (id, code, name, doc_category, body_template, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const lt of defaultLetters) {
    insertLetter.run(lt.id, lt.code, lt.name, lt.doc_category, lt.body_template, now, now);
  }

  // Default Branding config
  const existingBrand = db.prepare("SELECT key FROM system_settings WHERE key = 'branding_config'").get();
  if (!existingBrand) {
    const defaultBrand: BrandingConfig = {
      portalName: 'JDM HRIS',
      primaryColor: '#162B49',
      accentColor: '#1D4E89',
      logoDataUrl: '',
      tagline: 'People, Payroll & Operations',
      emailHeaderText: 'People & HR Operations',
      emailFooterText:
        'This automated message was issued by your organization personnel portal. Please do not forward confidential links.',
      showLetterhead: true,
    };
    db.prepare('INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'branding_config',
      JSON.stringify(defaultBrand),
      now,
    );
  }

  // Default Leave / PTO Policies
  const leavePolicyCount = (db.prepare('SELECT COUNT(*) AS cnt FROM leave_policies').get() as { cnt: number }).cnt;
  if (leavePolicyCount === 0) {
    const insertLeavePolicy = db.prepare(
      `INSERT INTO leave_policies
       (id, code, name, leave_category, accrual_hours_per_period, annual_max_hours, max_carryover_hours, is_paid, requires_approval, active, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    insertLeavePolicy.run(
      'lp_pto',
      'PTO',
      'Paid Time Off',
      'pto',
      4.62,
      240,
      80,
      1,
      1,
      'Standard biweekly vacation & personal PTO accrual (~15 days/yr).',
      now,
      now,
    );
    insertLeavePolicy.run(
      'lp_sick',
      'OR-SICK',
      'Oregon Paid Sick Time',
      'sick',
      3.08,
      80,
      40,
      1,
      1,
      'Protected Oregon statutory sick leave (1 hr per 30 hrs worked, up to 40+ hrs/yr).',
      now,
      now,
    );
    insertLeavePolicy.run(
      'lp_float',
      'FLOAT',
      'Floating Holiday',
      'floating',
      0,
      16,
      0,
      1,
      1,
      'Annual discretionary floating holiday hours.',
      now,
      now,
    );
  }

  // Default Benefit Plans
  const benefitPlanCount = (db.prepare('SELECT COUNT(*) AS cnt FROM benefit_plans').get() as { cnt: number }).cnt;
  if (benefitPlanCount === 0) {
    const insertBenefitPlan = db.prepare(
      `INSERT INTO benefit_plans
       (id, code, name, category, carrier, description, employee_cost_per_period, employer_cost_per_period, is_pre_tax, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    insertBenefitPlan.run(
      'bp_med_ppo',
      'MED-PPO',
      'Pacific Northwest PPO Medical',
      'medical',
      'Regence BlueCross BlueShield',
      'Comprehensive medical coverage ($500 deductible, $25 primary care copay, nationwide PPO network).',
      95,
      320,
      1,
      now,
      now,
    );
    insertBenefitPlan.run(
      'bp_den_std',
      'DEN-PLUS',
      'Premier Dental Plan',
      'dental',
      'Delta Dental of Oregon',
      '100% preventive care, 80% basic restorative, $2,000 annual calendar maximum.',
      18,
      36,
      1,
      now,
      now,
    );
    insertBenefitPlan.run(
      'bp_vis_std',
      'VIS-CORE',
      'Vision Care Plan',
      'vision',
      'VSP Vision',
      'Annual eye exam ($10 copay), frames and contact lens allowance.',
      6,
      12,
      1,
      now,
      now,
    );
    insertBenefitPlan.run(
      'bp_ret_401k',
      'RET-401K',
      '401(k) Retirement Savings Plan',
      'retirement_401k',
      'Fidelity Workplace',
      'Pre-tax retirement savings with 100% employer match up to 4% of eligible compensation.',
      0,
      0,
      1,
      now,
      now,
    );
  }
}

seedMinimalOperationalDefaults();

export function getSetting<T>(key: string, fallback: T): T {
  const row = db.prepare('SELECT value_json FROM system_settings WHERE key = ?').get(key) as
    | { value_json: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: unknown): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO system_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), now);
}

export function generateNextEmployeeNumber(): string {
  const tx = db.transaction(() => {
    const cfg = getSetting<EmployeeIdConfig>('employee_id_config', {
      prefix: 'JDM',
      includeYear: true,
      separator: '-',
      padding: 5,
      nextSeq: 1,
    });
    const yearPart = cfg.includeYear ? `${new Date().getFullYear()}${cfg.separator}` : '';
    const seqPart = String(cfg.nextSeq).padStart(Math.max(2, cfg.padding), '0');
    const code = `${cfg.prefix}${cfg.separator}${yearPart}${seqPart}`;
    cfg.nextSeq += 1;
    setSetting('employee_id_config', cfg);
    return code;
  });
  return tx();
}

export const DEFAULT_BRANDING: BrandingConfig = {
  portalName: 'JDM HRIS',
  primaryColor: '#162B49',
  accentColor: '#1D4E89',
  logoDataUrl: '',
  tagline: 'People, Payroll & Operations',
  emailHeaderText: 'People & HR Operations',
  emailFooterText:
    'This automated message was issued by your organization personnel portal. Please do not forward confidential links.',
  showLetterhead: true,
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidBrandingLogoUrl(raw: string): boolean {
  const val = raw.trim();
  if (!val) return true;
  if (val.startsWith('/') && !val.startsWith('//') && val.length <= 300) return true;
  if (/^https:\/\/[^\s"'<>]+$/i.test(val) && val.length <= 500) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(val) && val.length <= 450_000) {
    return true;
  }
  return false;
}

export function sanitizeBrandingConfig(input: Partial<BrandingConfig>): BrandingConfig {
  const primary = typeof input.primaryColor === 'string' && HEX_COLOR_RE.test(input.primaryColor.trim())
    ? input.primaryColor.trim().toUpperCase()
    : DEFAULT_BRANDING.primaryColor;
  const accent = typeof input.accentColor === 'string' && HEX_COLOR_RE.test(input.accentColor.trim())
    ? input.accentColor.trim().toUpperCase()
    : DEFAULT_BRANDING.accentColor;
  const logoRaw = typeof input.logoDataUrl === 'string' ? input.logoDataUrl.trim() : '';
  const logoDataUrl = isValidBrandingLogoUrl(logoRaw) ? logoRaw : '';

  return {
    portalName: (typeof input.portalName === 'string' ? input.portalName.trim() : '').slice(0, 60) || DEFAULT_BRANDING.portalName,
    primaryColor: primary,
    accentColor: accent,
    logoDataUrl,
    tagline: (typeof input.tagline === 'string' ? input.tagline.trim() : '').slice(0, 120) || DEFAULT_BRANDING.tagline,
    emailHeaderText:
      (typeof input.emailHeaderText === 'string' ? input.emailHeaderText.trim() : '').slice(0, 100) ||
      DEFAULT_BRANDING.emailHeaderText,
    emailFooterText:
      (typeof input.emailFooterText === 'string' ? input.emailFooterText.trim() : '').slice(0, 400) ||
      DEFAULT_BRANDING.emailFooterText,
    showLetterhead: input.showLetterhead !== undefined ? Boolean(input.showLetterhead) : DEFAULT_BRANDING.showLetterhead,
  };
}

export function getEffectiveBrandingConfig(): BrandingConfig {
  const stored = getSetting<Partial<BrandingConfig>>('branding_config', DEFAULT_BRANDING);
  return sanitizeBrandingConfig(stored);
}

export function writeAuditLog(entry: {
  actorUserId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  details?: Record<string, unknown>;
}): void {
  const id = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  db.prepare(
    `INSERT INTO audit_logs (id, actor_user_id, actor_email, actor_role, action, resource_type, resource_id, ip_address, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    entry.actorUserId ?? null,
    entry.actorEmail ?? null,
    entry.actorRole ?? null,
    entry.action,
    entry.resourceType,
    entry.resourceId ?? null,
    entry.ipAddress ?? null,
    JSON.stringify(entry.details ?? {}),
    new Date().toISOString(),
  );
}
