import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Express } from 'express';
import {
  type AuthenticatedRequest,
  getApplicantPortalConfig,
  getAppUrl,
  getEffectiveOktaConfig,
  getRedirectUri,
  requireAuth,
  requirePermission,
  validateExternalHttpsUrl,
} from './auth.ts';
import {
  decryptBuffer,
  decryptField,
  encryptBuffer,
  encryptField,
  hashPassword,
  hasConfiguredEncryptionKey,
  resolveVaultPath,
  sha256Hex,
} from './crypto.ts';
import {
  db,
  DEFAULT_BRANDING,
  generateNextEmployeeNumber,
  getEffectiveBrandingConfig,
  getSetting,
  isValidBrandingLogoUrl,
  sanitizeBrandingConfig,
  setSetting,
  VAULT_DIR,
  writeAuditLog,
} from './db.ts';
import { renderLetterTextForEmployee } from './formsAndEsign.ts';
import {
  getEffectiveSmtpConfig,
  sendAccountInviteEmail,
  sendApplicantVerificationEmail,
  testSmtpConnectionAndSend,
} from './mailer.ts';
import { getEmployeeLeaveBalances } from './timeOffAndBenefits.ts';
import type {
  ApplicantPortalConfig,
  AuthUser,
  BrandingConfig,
  CompanyProfileConfig,
  EmployeeIdConfig,
  OktaConfigStored,
  Permission,
  ScimAttributeMapping,
  SmtpConfigStored,
  WorkflowStep,
  WorkflowTemplateStep,
} from './types.ts';

function canUserActOnWorkflowStep(user: AuthUser, step: WorkflowStep, wfEmployeeId: string | null): boolean {
  const perms = user.permissions;
  const isAdminOrHr = perms.includes('directory:write') || perms.includes('admin:config');
  if (isAdminOrHr) return true;

  switch (step.assigneeRole) {
    case 'candidate':
    case 'employee':
    case 'applicant':
      return Boolean(wfEmployeeId && wfEmployeeId === user.employee_id);
    case 'specific_user':
      return Boolean(step.assigneeUserId && step.assigneeUserId === user.id);
    case 'specific_role':
      return Boolean(step.assigneeRoleId && step.assigneeRoleId === user.role_id);
    case 'manager':
      return user.role_id === 'dept_manager' || perms.includes('recruiting:review');
    case 'payroll':
      return perms.includes('payroll:run');
    case 'it':
      return perms.includes('integrations:manage');
    case 'hr':
    default:
      return isAdminOrHr;
  }
}

function sanitizeEmployeeRow(row: Record<string, unknown>) {
  let customFields: Record<string, unknown> = {};
  try {
    customFields = JSON.parse(String(row['custom_fields_json'] || '{}')) as Record<string, unknown>;
  } catch {
    customFields = {};
  }
  const ssnLast4 = row['ssn_last4'] ? String(row['ssn_last4']) : null;
  const bankLast4 = row['bank_account_last4'] ? String(row['bank_account_last4']) : null;
  return {
    id: row['id'],
    employee_number: row['employee_number'],
    first_name: row['first_name'],
    last_name: row['last_name'],
    work_email: row['work_email'],
    personal_email: row['personal_email'],
    phone: row['phone'],
    job_title: row['job_title'],
    department_id: row['department_id'],
    department_name: row['department_name'] || null,
    cost_center_id: row['cost_center_id'],
    cost_center_code: row['cost_center_code'] || null,
    classification_id: row['classification_id'],
    classification_name: row['classification_name'] || null,
    manager_id: row['manager_id'],
    employment_status: row['employment_status'],
    hire_date: row['hire_date'],
    termination_date: row['termination_date'],
    address_line1: row['address_line1'],
    city: row['city'],
    state: row['state'],
    postal_code: row['postal_code'],
    has_ssn: Boolean(row['ssn_enc']),
    ssn_masked: ssnLast4 ? `•••-••-${ssnLast4}` : null,
    bank_name: row['bank_name'],
    bank_account_type: row['bank_account_type'],
    has_bank_info: Boolean(row['bank_account_enc']),
    bank_account_masked: bankLast4 ? `••••${bankLast4}` : null,
    custom_fields: customFields,
    okta_id: row['okta_id'],
    scim_active: Boolean(row['scim_active']),
    created_at: row['created_at'],
    updated_at: row['updated_at'],
  };
}

function wouldCreateManagerCycle(employeeId: string, candidateManagerId: string | null): boolean {
  if (!candidateManagerId) return false;
  if (employeeId === candidateManagerId) return true;
  const visited = new Set<string>([employeeId]);
  let current: string | null = candidateManagerId;
  while (current) {
    if (visited.has(current)) return true;
    visited.add(current);
    const row = db.prepare('SELECT manager_id FROM employees WHERE id = ?').get(current) as
      | { manager_id: string | null }
      | undefined;
    current = row?.manager_id ?? null;
  }
  return false;
}

async function issueAccountInvite(params: {
  email: string;
  displayName: string;
  roleId: string;
  employeeId?: string | null;
  workflowId?: string | null;
  expiresInDays?: number;
  sendEmail?: boolean;
  actor?: AuthUser;
  ipAddress?: string;
}): Promise<{
  id: string;
  inviteUrl: string;
  expiresAt: string;
  emailStatus: 'sent' | 'failed' | 'not_sent';
  emailError: string | null;
}> {
  const id = `inv_${crypto.randomBytes(8).toString('hex')}`;
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const days = Math.min(30, Math.max(1, Math.floor(params.expiresInDays ?? 7)));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
  const inviteUrl = `${getAppUrl()}/?invite=${rawToken}`;
  const cleanEmail = params.email.trim().toLowerCase();

  const roleRow = db.prepare('SELECT name FROM roles WHERE id = ?').get(params.roleId) as { name: string } | undefined;
  const roleName = roleRow?.name || params.roleId;

  db.prepare(
    `INSERT INTO account_invites (
      id, token_hash, email, display_name, role_id, employee_id, workflow_id,
      expires_at, invited_by_user_id, invited_by_email, email_status, email_error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'not_sent', NULL, ?)`,
  ).run(
    id,
    tokenHash,
    cleanEmail,
    params.displayName.trim(),
    params.roleId,
    params.employeeId || null,
    params.workflowId || null,
    expiresAt,
    params.actor?.id || null,
    params.actor?.email || null,
    now.toISOString(),
  );

  let emailStatus: 'sent' | 'failed' | 'not_sent' = 'not_sent';
  let emailError: string | null = null;

  if (params.sendEmail !== false) {
    const smtpCfg = getEffectiveSmtpConfig();
    if (smtpCfg.enabled) {
      const mailRes = await sendAccountInviteEmail({
        to: cleanEmail,
        displayName: params.displayName.trim(),
        inviteUrl,
        expiresAt,
        roleName,
        invitedBy: params.actor?.email || null,
      });
      if (mailRes.sent) {
        emailStatus = 'sent';
      } else {
        emailStatus = 'failed';
        emailError = mailRes.error || 'Failed to deliver invite email';
      }
      db.prepare('UPDATE account_invites SET email_status = ?, email_error = ? WHERE id = ?').run(
        emailStatus,
        emailError,
        id,
      );
    }
  }

  writeAuditLog({
    actorUserId: params.actor?.id,
    actorEmail: params.actor?.email,
    actorRole: params.actor?.role_name,
    action: 'ACCOUNT_INVITE_CREATED',
    resourceType: 'account_invite',
    resourceId: id,
    ipAddress: params.ipAddress,
    details: { email: cleanEmail, role_id: params.roleId, employee_id: params.employeeId || null, emailStatus },
  });

  return { id, inviteUrl, expiresAt, emailStatus, emailError };
}

export function registerApiRoutes(app: Express): void {
  // Overview summary (strictly real counts from SQLite)
  app.get('/api/overview', requireAuth, (req: AuthenticatedRequest, res) => {
    const empCounts = db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN employment_status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN employment_status = 'onboarding' THEN 1 ELSE 0 END) AS onboarding,
          SUM(CASE WHEN employment_status = 'terminated' THEN 1 ELSE 0 END) AS terminated
         FROM employees`,
      )
      .get() as { total: number; active: number; onboarding: number; terminated: number };

    const openWorkflows = (
      db.prepare("SELECT COUNT(*) AS cnt FROM workflows WHERE status IN ('open', 'in_progress')").get() as { cnt: number }
    ).cnt;
    const pendingDocs = (
      db.prepare("SELECT COUNT(*) AS cnt FROM secure_documents WHERE verification_status = 'pending'").get() as { cnt: number }
    ).cnt;
    const deptCount = (db.prepare('SELECT COUNT(*) AS cnt FROM departments WHERE active = 1').get() as { cnt: number }).cnt;
    const latestRun = db
      .prepare('SELECT id, run_number, pay_date, status, total_gross, total_net FROM payroll_runs ORDER BY created_at DESC LIMIT 1')
      .get();

    const canAudit = req.authUser?.permissions.includes('audit:read');
    const recentAudits = canAudit
      ? db
          .prepare('SELECT id, actor_email, action, resource_type, resource_id, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 8')
          .all()
      : [];

    const myWorkflows = req.authUser?.employee_id
      ? db
          .prepare("SELECT id, workflow_type, title, status, effective_date FROM workflows WHERE employee_id = ? AND status != 'completed' ORDER BY updated_at DESC")
          .all(req.authUser.employee_id)
      : [];

    const perms = req.authUser?.permissions || [];
    const isHrOrPayroll = perms.includes('directory:write') || perms.includes('payroll:run') || perms.includes('admin:config');
    const pendingTimeOffCount = isHrOrPayroll
      ? (db.prepare("SELECT COUNT(*) AS cnt FROM time_off_requests WHERE status = 'pending'").get() as { cnt: number }).cnt
      : req.authUser?.employee_id
        ? (
            db
              .prepare(
                `SELECT COUNT(*) AS cnt FROM time_off_requests tr
                 JOIN employees e ON e.id = tr.employee_id
                 WHERE tr.status = 'pending' AND e.manager_id = ?`,
              )
              .get(req.authUser.employee_id) as { cnt: number }
          ).cnt
        : 0;

    const myLeaveBalances = req.authUser?.employee_id ? getEmployeeLeaveBalances(req.authUser.employee_id) : [];
    const myLeaveAvailableHours = myLeaveBalances
      .filter((b) => Number(b['is_paid'] || 0) === 1)
      .reduce((sum, b) => sum + Number(b['available_hours'] || 0), 0);

    res.json({
      counts: {
        totalEmployees: empCounts.total || 0,
        activeEmployees: empCounts.active || 0,
        onboardingEmployees: empCounts.onboarding || 0,
        terminatedEmployees: empCounts.terminated || 0,
        openWorkflows,
        pendingDocs,
        departments: deptCount,
        pendingTimeOffCount,
      },
      myLeaveAvailableHours: Math.round(myLeaveAvailableHours * 100) / 100,
      latestPayrollRun: latestRun || null,
      recentAudits,
      myWorkflows,
      encryptionKeyConfigured: hasConfiguredEncryptionKey(),
    });
  });

  // Self-Service Profile Portal (current employee or onboarding candidate)
  app.get('/api/self/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    if (!req.authUser?.employee_id) {
      res.json({ employee: null, associations: [], workflows: [], documents: [] });
      return;
    }
    const row = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code, cl.name AS classification_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         LEFT JOIN classifications cl ON cl.id = e.classification_id
         WHERE e.id = ?`,
      )
      .get(req.authUser.employee_id) as Record<string, unknown> | undefined;

    if (!row) {
      res.json({ employee: null, associations: [], workflows: [], documents: [] });
      return;
    }

    const workflows = db
      .prepare('SELECT * FROM workflows WHERE employee_id = ? ORDER BY updated_at DESC')
      .all(req.authUser.employee_id);
    const documents = db
      .prepare('SELECT id, title, doc_category, original_filename, mime_type, size_bytes, verification_status, created_at FROM secure_documents WHERE employee_id = ? ORDER BY created_at DESC')
      .all(req.authUser.employee_id);
    const associations = db
      .prepare(
        `SELECT ea.*, at.label AS association_label
         FROM employee_associations ea
         JOIN association_types at ON at.id = ea.association_type_id
         WHERE ea.employee_id = ?`,
      )
      .all(req.authUser.employee_id);

    res.json({
      employee: sanitizeEmployeeRow(row),
      associations,
      workflows,
      documents,
    });
  });

  app.put('/api/self/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    if (!req.authUser?.employee_id) {
      res.status(400).json({ error: 'No employee record linked to your account' });
      return;
    }
    const { personal_email, phone, address_line1, city, state, postal_code } = req.body as Record<string, string | undefined>;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE employees
       SET personal_email = ?, phone = ?, address_line1 = ?, city = ?, state = ?, postal_code = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      personal_email?.trim() || null,
      phone?.trim() || null,
      address_line1?.trim() || null,
      city?.trim() || null,
      state?.trim() || null,
      postal_code?.trim() || null,
      now,
      req.authUser.employee_id,
    );

    writeAuditLog({
      actorUserId: req.authUser.id,
      actorEmail: req.authUser.email,
      actorRole: req.authUser.role_name,
      action: 'SELF_PROFILE_UPDATED',
      resourceType: 'employee',
      resourceId: req.authUser.employee_id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.post('/api/self/sensitive', requireAuth, (req: AuthenticatedRequest, res) => {
    if (!req.authUser?.employee_id) {
      res.status(400).json({ error: 'No employee record linked to your account' });
      return;
    }
    const { ssn, bankName, bankRouting, bankAccount, bankAccountType } = req.body as {
      ssn?: string;
      bankName?: string;
      bankRouting?: string;
      bankAccount?: string;
      bankAccountType?: string;
    };

    const now = new Date().toISOString();
    if (ssn && ssn.trim()) {
      const digits = ssn.replace(/\D/g, '');
      if (digits.length !== 9) {
        res.status(400).json({ error: 'SSN must contain 9 digits' });
        return;
      }
      const formatted = `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
      db.prepare('UPDATE employees SET ssn_enc = ?, ssn_last4 = ?, updated_at = ? WHERE id = ?').run(
        encryptField(formatted),
        digits.slice(5),
        now,
        req.authUser.employee_id,
      );
    }

    if (bankAccount && bankAccount.trim()) {
      const acctDigits = bankAccount.replace(/\s+/g, '');
      const routingDigits = (bankRouting || '').replace(/\D/g, '');
      if (routingDigits.length !== 9) {
        res.status(400).json({ error: 'Bank routing number must contain 9 digits' });
        return;
      }
      db.prepare(
        `UPDATE employees
         SET bank_name = ?, bank_routing_enc = ?, bank_account_enc = ?, bank_account_last4 = ?, bank_account_type = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        bankName?.trim() || 'Bank Account',
        encryptField(routingDigits),
        encryptField(acctDigits),
        acctDigits.slice(-4),
        bankAccountType === 'savings' ? 'savings' : 'checking',
        now,
        req.authUser.employee_id,
      );
    }

    writeAuditLog({
      actorUserId: req.authUser.id,
      actorEmail: req.authUser.email,
      actorRole: req.authUser.role_name,
      action: 'SELF_SENSITIVE_INFO_UPDATED',
      resourceType: 'employee',
      resourceId: req.authUser.employee_id,
      ipAddress: req.ip,
      details: { updatedSsn: Boolean(ssn), updatedBank: Boolean(bankAccount) },
    });

    res.json({ ok: true });
  });

  // Directory & Org Chart
  app.get('/api/employees', requireAuth, requirePermission('directory:read'), (_req, res) => {
    const rows = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code, cl.name AS classification_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         LEFT JOIN classifications cl ON cl.id = e.classification_id
         ORDER BY e.employee_number ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    res.json(rows.map(sanitizeEmployeeRow));
  });

  app.post('/api/employees', requireAuth, requirePermission('directory:write'), (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    const firstName = String(body['first_name'] || '').trim();
    const lastName = String(body['last_name'] || '').trim();
    const workEmail = String(body['work_email'] || '').trim().toLowerCase();
    if (!firstName || !lastName || !workEmail.includes('@')) {
      res.status(400).json({ error: 'First name, last name, and valid work email are required' });
      return;
    }

    const exists = db.prepare('SELECT id FROM employees WHERE LOWER(work_email) = ?').get(workEmail);
    if (exists) {
      res.status(409).json({ error: 'An employee with this work email already exists' });
      return;
    }

    const id = `emp_${crypto.randomBytes(8).toString('hex')}`;
    const empNumber =
      typeof body['employee_number'] === 'string' && body['employee_number'].trim()
        ? body['employee_number'].trim()
        : generateNextEmployeeNumber();
    const now = new Date().toISOString();

    let ssnEnc: string | null = null;
    let ssnLast4: string | null = null;
    if (typeof body['ssn'] === 'string' && body['ssn'].trim()) {
      const digits = body['ssn'].replace(/\D/g, '');
      if (digits.length === 9) {
        ssnEnc = encryptField(`${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`);
        ssnLast4 = digits.slice(5);
      }
    }

    db.prepare(
      `INSERT INTO employees (
        id, employee_number, first_name, last_name, work_email, personal_email, phone,
        job_title, department_id, cost_center_id, classification_id, manager_id,
        employment_status, hire_date, address_line1, city, state, postal_code,
        ssn_enc, ssn_last4, custom_fields_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      empNumber,
      firstName,
      lastName,
      workEmail,
      body['personal_email'] ? String(body['personal_email']).trim() : null,
      body['phone'] ? String(body['phone']).trim() : null,
      body['job_title'] ? String(body['job_title']).trim() : null,
      body['department_id'] || null,
      body['cost_center_id'] || null,
      body['classification_id'] || null,
      body['manager_id'] || null,
      typeof body['employment_status'] === 'string' ? body['employment_status'] : 'active',
      typeof body['hire_date'] === 'string' && body['hire_date'] ? body['hire_date'] : now.slice(0, 10),
      body['address_line1'] ? String(body['address_line1']).trim() : null,
      body['city'] ? String(body['city']).trim() : null,
      body['state'] ? String(body['state']).trim() : null,
      body['postal_code'] ? String(body['postal_code']).trim() : null,
      ssnEnc,
      ssnLast4,
      JSON.stringify(body['custom_fields'] || {}),
      now,
      now,
    );

    // Optional login user creation for local fallback / self-service
    if (typeof body['initial_password'] === 'string' && body['initial_password'].length >= 10) {
      const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
      const roleId = typeof body['role_id'] === 'string' ? body['role_id'] : 'employee';
      db.prepare(
        `INSERT OR IGNORE INTO users (id, email, display_name, password_hash, role_id, employee_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      ).run(userId, workEmail, `${firstName} ${lastName}`, hashPassword(body['initial_password']), roleId, id, now);
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_CREATED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
      details: { employee_number: empNumber, work_email: workEmail },
    });

    res.status(201).json({ id, employee_number: empNumber });
  });

  app.get('/api/employees/:id/full', requireAuth, requirePermission('directory:read'), (req: AuthenticatedRequest, res) => {
    try {
      const id = req.params['id'];
    const empRow = db
      .prepare(
        `SELECT e.*, d.name AS department_name, c.code AS cost_center_code, c.name AS cost_center_name,
                cl.name AS classification_name, cl.pay_basis AS classification_pay_basis
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers c ON c.id = e.cost_center_id
         LEFT JOIN classifications cl ON cl.id = e.classification_id
         WHERE e.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!empRow) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const perms = req.authUser?.permissions || [];
    const isSelf = req.authUser?.employee_id === id;
    const isAdminOrHr = perms.includes('directory:write') || perms.includes('admin:config');

    const manager = empRow['manager_id']
      ? db
          .prepare(
            'SELECT id, employee_number, first_name, last_name, job_title, work_email FROM employees WHERE id = ?',
          )
          .get(String(empRow['manager_id'])) || null
      : null;

    const directReports = db
      .prepare(
        `SELECT id, employee_number, first_name, last_name, job_title, employment_status
         FROM employees
         WHERE manager_id = ?
         ORDER BY last_name ASC, first_name ASC`,
      )
      .all(id);

    const linkedUser = isAdminOrHr || isSelf
      ? db
          .prepare(
            `SELECT u.id, u.email, u.display_name, u.role_id, r.name AS role_name,
                    u.status, u.email_verified, u.okta_sub, u.last_login_at, u.created_at
             FROM users u
             JOIN roles r ON r.id = u.role_id
             WHERE u.employee_id = ?
             ORDER BY u.created_at ASC
             LIMIT 1`,
          )
          .get(id) || null
      : null;

    const associations = db
      .prepare(
        `SELECT ea.*, at.code AS type_code, at.label AS type_label,
                te.first_name || ' ' || te.last_name AS target_employee_name, te.employee_number AS target_employee_number
         FROM employee_associations ea
         JOIN association_types at ON at.id = ea.association_type_id
         LEFT JOIN employees te ON te.id = ea.target_employee_id
         WHERE ea.employee_id = ?
         ORDER BY ea.created_at DESC`,
      )
      .all(id);

    const workflows = (
      db
        .prepare(
          `SELECT w.*, e.employee_number, e.first_name, e.last_name, d.name AS target_department_name
           FROM workflows w
           LEFT JOIN employees e ON e.id = w.employee_id
           LEFT JOIN departments d ON d.id = w.target_department_id
           WHERE w.employee_id = ?
           ORDER BY w.updated_at DESC`,
        )
        .all(id) as Array<Record<string, unknown>>
    ).map((w) => ({
      ...w,
      steps: JSON.parse(String(w['steps_json'] || '[]')) as WorkflowStep[],
    }));

    const canSeeDocs = perms.includes('vault:verify') || perms.includes('admin:config') || isSelf;
    const documents = canSeeDocs
      ? db
          .prepare(
            `SELECT d.id, d.employee_id, d.workflow_id, d.title, d.doc_category, d.original_filename,
                    d.mime_type, d.size_bytes, d.sha256_checksum, d.verification_status,
                    d.uploaded_by, d.verified_by, d.created_at,
                    e.employee_number, e.first_name, e.last_name
             FROM secure_documents d
             LEFT JOIN employees e ON e.id = d.employee_id
             WHERE d.employee_id = ?
             ORDER BY d.created_at DESC`,
          )
          .all(id)
      : [];

    const canSeeEsign = isAdminOrHr || perms.includes('esign:manage') || isSelf;
    const esignRequests = canSeeEsign
      ? db
          .prepare(
            `SELECT id, title, doc_category, document_text, payload_sha256, signer_user_id, signer_name, signer_email,
                    employee_id, workflow_id, workflow_step_id, form_submission_id, job_application_id,
                    requested_by_email, status, signature_mode, signed_name, consent_accepted,
                    signed_at, signer_ip, seal_hmac, decline_reason, vault_document_id, created_at, updated_at
             FROM esign_requests
             WHERE employee_id = ?
             ORDER BY created_at DESC`,
          )
          .all(id)
      : [];

    const canSeeForms = isAdminOrHr || perms.includes('forms:manage') || isSelf;
    const formSubmissions = canSeeForms
      ? (
          db
            .prepare(
              `SELECT fs.*, cf.code AS form_code, cf.form_type,
                      er.status AS esign_status, er.signed_at
               FROM form_submissions fs
               LEFT JOIN custom_forms cf ON cf.id = fs.form_id
               LEFT JOIN esign_requests er ON er.id = fs.esign_request_id
               WHERE fs.employee_id = ?
               ORDER BY fs.created_at DESC`,
            )
            .all(id) as Array<Record<string, unknown>>
        ).map((s) => ({
          ...s,
          answers: JSON.parse(String(s['answers_json'] || '{}')),
        }))
      : [];

    const canSeePayroll = perms.includes('payroll:read') || isSelf;
    const payrollProfile = canSeePayroll
      ? db
          .prepare(
            `SELECT e.id AS employee_id, e.employee_number, e.first_name, e.last_name, e.work_email,
                    e.employment_status, e.bank_account_last4, d.name AS department_name,
                    COALESCE(p.pay_basis, COALESCE(cl.pay_basis, 'salary')) AS pay_basis,
                    COALESCE(p.rate, 0) AS rate,
                    COALESCE(p.pay_frequency, 'biweekly') AS pay_frequency,
                    COALESCE(p.filing_status, 'single') AS filing_status,
                    COALESCE(p.federal_additional_withholding, 0) AS federal_additional_withholding,
                    COALESCE(p.oregon_allowances, 1) AS oregon_allowances,
                    COALESCE(p.pre_tax_deduction_per_period, 0) AS pre_tax_deduction_per_period,
                    COALESCE(p.post_tax_deduction_per_period, 0) AS post_tax_deduction_per_period,
                    COALESCE(p.exempt_federal, 0) AS exempt_federal,
                    COALESCE(p.exempt_oregon, 0) AS exempt_oregon
             FROM employees e
             LEFT JOIN departments d ON d.id = e.department_id
             LEFT JOIN classifications cl ON cl.id = e.classification_id
             LEFT JOIN payroll_profiles p ON p.employee_id = e.id
             WHERE e.id = ?`,
          )
          .get(id) || null
      : null;

    const recentPaystubs = canSeePayroll
      ? db
          .prepare(
            `SELECT pi.*, pr.run_number, pr.period_start, pr.period_end, pr.pay_date, pr.status AS run_status
             FROM payroll_items pi
             JOIN payroll_runs pr ON pr.id = pi.run_id
             WHERE pi.employee_id = ?
             ORDER BY pr.pay_date DESC
             LIMIT 12`,
          )
          .all(id)
      : [];

    const jobTitleStr = typeof empRow['job_title'] === 'string' ? empRow['job_title'].trim() : '';
    const positionDescription = jobTitleStr
      ? db
          .prepare(
            `SELECT pd.*, jt.title AS job_title_name, jt.code AS job_title_code
             FROM position_descriptions pd
             LEFT JOIN job_titles jt ON jt.id = pd.job_title_id
             WHERE LOWER(jt.title) = LOWER(?) OR LOWER(pd.title) = LOWER(?)
             ORDER BY pd.updated_at DESC
             LIMIT 1`,
          )
          .get(jobTitleStr, jobTitleStr) || null
      : null;

    const canSeeLeaveAndBenefits =
      isAdminOrHr || isSelf || perms.includes('payroll:read') || empRow['manager_id'] === req.authUser?.employee_id;
    const leaveBalances = canSeeLeaveAndBenefits ? getEmployeeLeaveBalances(id) : [];
    const leaveLedger = canSeeLeaveAndBenefits
      ? db
          .prepare(
            `SELECT ll.*, lp.code AS policy_code, lp.name AS policy_name
             FROM leave_ledger ll
             JOIN leave_policies lp ON lp.id = ll.policy_id
             WHERE ll.employee_id = ?
             ORDER BY ll.created_at DESC
             LIMIT 40`,
          )
          .all(id)
      : [];
    const timeOffRequests = canSeeLeaveAndBenefits
      ? db
          .prepare(
            `SELECT tr.*, lp.code AS policy_code, lp.name AS policy_name, lp.leave_category
             FROM time_off_requests tr
             JOIN leave_policies lp ON lp.id = tr.policy_id
             WHERE tr.employee_id = ?
             ORDER BY tr.created_at DESC
             LIMIT 30`,
          )
          .all(id)
      : [];
    const benefitEnrollments = canSeeLeaveAndBenefits
      ? db
          .prepare(
            `SELECT be.*, bp.code AS plan_code, bp.name AS plan_name, bp.category, bp.carrier, bp.is_pre_tax
             FROM benefit_enrollments be
             JOIN benefit_plans bp ON bp.id = be.plan_id
             WHERE be.employee_id = ?
             ORDER BY be.updated_at DESC`,
          )
          .all(id)
      : [];

    res.json({
      employee: sanitizeEmployeeRow(empRow),
      manager,
      directReports,
      linkedUser,
      associations,
      workflows,
      documents,
      esignRequests,
      formSubmissions,
      payrollProfile,
      recentPaystubs,
      positionDescription,
      leaveBalances,
      leaveLedger,
      timeOffRequests,
      benefitEnrollments,
    });
    } catch (err) {
      console.error('Error in /api/employees/:id/full:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/employees/:id', requireAuth, requirePermission('directory:write'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const managerId = body['manager_id'] ? String(body['manager_id']) : null;
    if (wouldCreateManagerCycle(id, managerId)) {
      res.status(400).json({ error: 'Invalid manager assignment: would create a circular reporting loop' });
      return;
    }

    // Admin-restricted manual Employee ID editing
    let nextEmployeeNumber = String(existing['employee_number']);
    let employeeNumberChanged = false;
    if (body['employee_number'] !== undefined) {
      const requestedEmpNum = String(body['employee_number'] || '').trim();
      if (requestedEmpNum !== nextEmployeeNumber) {
        if (!req.authUser?.permissions.includes('admin:config')) {
          res.status(403).json({ error: 'Only administrators (admin:config) can manually change an Employee ID number' });
          return;
        }
        if (!requestedEmpNum || requestedEmpNum.length > 40) {
          res.status(400).json({ error: 'Employee ID number must be between 1 and 40 characters' });
          return;
        }
        const conflict = db
          .prepare('SELECT id FROM employees WHERE employee_number = ? AND id != ?')
          .get(requestedEmpNum, id);
        if (conflict) {
          res.status(409).json({ error: `Employee ID "${requestedEmpNum}" is already assigned to another employee` });
          return;
        }
        nextEmployeeNumber = requestedEmpNum;
        employeeNumberChanged = true;
      }
    }

    // Optional work email update with uniqueness validation
    let nextWorkEmail = String(existing['work_email']);
    if (body['work_email'] !== undefined) {
      const requestedEmail = String(body['work_email'] || '').trim().toLowerCase();
      if (!requestedEmail || !requestedEmail.includes('@')) {
        res.status(400).json({ error: 'A valid work email address is required' });
        return;
      }
      if (requestedEmail !== nextWorkEmail.toLowerCase()) {
        const emailConflict = db
          .prepare('SELECT id FROM employees WHERE LOWER(work_email) = ? AND id != ?')
          .get(requestedEmail, id);
        if (emailConflict) {
          res.status(409).json({ error: 'Another employee already uses this work email address' });
          return;
        }
        nextWorkEmail = requestedEmail;
      }
    }

    // Optional PII banking/SSN validation before write
    const hasPiiWrite = Boolean(req.authUser?.permissions.includes('pii:write'));
    let ssnUpdate: { enc: string; last4: string } | null = null;
    if (typeof body['ssn'] === 'string' && body['ssn'].trim()) {
      if (!hasPiiWrite) {
        res.status(403).json({ error: 'Insufficient permissions (pii:write) to update SSN' });
        return;
      }
      const digits = body['ssn'].replace(/\D/g, '');
      if (digits.length !== 9) {
        res.status(400).json({ error: 'SSN must contain 9 digits' });
        return;
      }
      ssnUpdate = {
        enc: encryptField(`${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`),
        last4: digits.slice(5),
      };
    }

    let bankUpdate: { name: string; routingEnc: string; accountEnc: string; last4: string; accountType: string } | null = null;
    if (typeof body['bank_account'] === 'string' && body['bank_account'].trim()) {
      if (!hasPiiWrite) {
        res.status(403).json({ error: 'Insufficient permissions (pii:write) to update direct deposit details' });
        return;
      }
      const acctDigits = body['bank_account'].replace(/\s+/g, '');
      const routingDigits = String(body['bank_routing'] || '').replace(/\D/g, '');
      if (routingDigits.length !== 9) {
        res.status(400).json({ error: 'Bank routing number must contain 9 digits' });
        return;
      }
      bankUpdate = {
        name: String(body['bank_name'] || existing['bank_name'] || 'Bank Account').trim(),
        routingEnc: encryptField(routingDigits),
        accountEnc: encryptField(acctDigits),
        last4: acctDigits.slice(-4),
        accountType: body['bank_account_type'] === 'savings' ? 'savings' : 'checking',
      };
    }

    const now = new Date().toISOString();
    const cleanOpt = (key: string): string | null => {
      if (body[key] === undefined) return existing[key] ? String(existing[key]) : null;
      const val = String(body[key] || '').trim();
      return val || null;
    };

    db.prepare(
      `UPDATE employees
       SET employee_number = ?, first_name = ?, last_name = ?, work_email = ?,
           personal_email = ?, phone = ?, job_title = ?,
           department_id = ?, cost_center_id = ?, classification_id = ?, manager_id = ?,
           employment_status = ?, hire_date = ?, termination_date = ?,
           address_line1 = ?, city = ?, state = ?, postal_code = ?,
           custom_fields_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextEmployeeNumber,
      String(body['first_name'] || existing['first_name']).trim(),
      String(body['last_name'] || existing['last_name']).trim(),
      nextWorkEmail,
      cleanOpt('personal_email'),
      cleanOpt('phone'),
      cleanOpt('job_title'),
      body['department_id'] !== undefined ? (body['department_id'] || null) : existing['department_id'],
      body['cost_center_id'] !== undefined ? (body['cost_center_id'] || null) : existing['cost_center_id'],
      body['classification_id'] !== undefined ? (body['classification_id'] || null) : existing['classification_id'],
      managerId,
      String(body['employment_status'] || existing['employment_status']),
      String(body['hire_date'] || existing['hire_date'] || now.slice(0, 10)),
      cleanOpt('termination_date'),
      cleanOpt('address_line1'),
      cleanOpt('city'),
      cleanOpt('state'),
      cleanOpt('postal_code'),
      JSON.stringify(body['custom_fields'] ?? JSON.parse(String(existing['custom_fields_json'] || '{}'))),
      now,
      id,
    );

    if (ssnUpdate) {
      db.prepare('UPDATE employees SET ssn_enc = ?, ssn_last4 = ?, updated_at = ? WHERE id = ?').run(
        ssnUpdate.enc,
        ssnUpdate.last4,
        now,
        id,
      );
    }

    if (bankUpdate) {
      db.prepare(
        `UPDATE employees
         SET bank_name = ?, bank_routing_enc = ?, bank_account_enc = ?, bank_account_last4 = ?, bank_account_type = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        bankUpdate.name,
        bankUpdate.routingEnc,
        bankUpdate.accountEnc,
        bankUpdate.last4,
        bankUpdate.accountType,
        now,
        id,
      );
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: employeeNumberChanged ? 'EMPLOYEE_NUMBER_CHANGED' : 'EMPLOYEE_UPDATED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
      details: {
        ...(employeeNumberChanged
          ? { old_employee_number: existing['employee_number'], new_employee_number: nextEmployeeNumber }
          : {}),
        updated_ssn: Boolean(ssnUpdate),
        updated_bank: Boolean(bankUpdate),
      },
    });
    res.json({ ok: true, employee_number: nextEmployeeNumber });
  });

  app.delete('/api/employees/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    if (req.authUser?.employee_id === id) {
      res.status(400).json({ error: 'Cannot delete the employee record linked to your own active account' });
      return;
    }
    const existing = db.prepare('SELECT id, employee_number, first_name, last_name FROM employees WHERE id = ?').get(id) as
      | { id: string; employee_number: string; first_name: string; last_name: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }
    const tx = db.transaction(() => {
      db.prepare('UPDATE employees SET manager_id = NULL WHERE manager_id = ?').run(id);
      db.prepare('UPDATE users SET employee_id = NULL WHERE employee_id = ?').run(id);
      db.prepare('DELETE FROM employee_associations WHERE employee_id = ? OR target_employee_id = ?').run(id, id);
      db.prepare('DELETE FROM payroll_profiles WHERE employee_id = ?').run(id);
      db.prepare('DELETE FROM employees WHERE id = ?').run(id);
    });
    tx();
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_DELETED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
      details: {
        employee_number: existing.employee_number,
        name: `${existing.first_name} ${existing.last_name}`.trim(),
      },
    });
    res.json({ ok: true });
  });

  app.post('/api/employees/:id/reveal-sensitive', requireAuth, (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const isSelf = req.authUser?.employee_id === id && req.authUser?.permissions.includes('self:read');
    const isPrivileged = req.authUser?.permissions.includes('pii:read');
    if (!isSelf && !isPrivileged) {
      res.status(403).json({ error: 'Insufficient permissions (pii:read)' });
      return;
    }

    const row = db
      .prepare('SELECT id, employee_number, ssn_enc, bank_name, bank_routing_enc, bank_account_enc, bank_account_type FROM employees WHERE id = ?')
      .get(id) as
      | {
          id: string;
          employee_number: string;
          ssn_enc: string | null;
          bank_name: string | null;
          bank_routing_enc: string | null;
          bank_account_enc: string | null;
          bank_account_type: string | null;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PII_DECRYPTED_AND_VIEWED',
      resourceType: 'employee',
      resourceId: id,
      ipAddress: req.ip,
      details: { employee_number: row.employee_number, self_access: isSelf },
    });

    res.json({
      ssn: row.ssn_enc ? decryptField(row.ssn_enc) : null,
      bank_name: row.bank_name,
      bank_routing: row.bank_routing_enc ? decryptField(row.bank_routing_enc) : null,
      bank_account: row.bank_account_enc ? decryptField(row.bank_account_enc) : null,
      bank_account_type: row.bank_account_type,
    });
  });

  app.get('/api/employees/:id/associations', requireAuth, requirePermission('directory:read'), (req, res) => {
    const rows = db
      .prepare(
        `SELECT ea.*, at.code AS type_code, at.label AS type_label,
                te.first_name || ' ' || te.last_name AS target_employee_name, te.employee_number AS target_employee_number
         FROM employee_associations ea
         JOIN association_types at ON at.id = ea.association_type_id
         LEFT JOIN employees te ON te.id = ea.target_employee_id
         WHERE ea.employee_id = ?
         ORDER BY ea.created_at DESC`,
      )
      .all(req.params['id']);
    res.json(rows);
  });

  app.post('/api/employees/:id/associations', requireAuth, requirePermission('directory:write'), (req: AuthenticatedRequest, res) => {
    const empId = req.params['id'];
    const { association_type_id, target_employee_id, target_label, notes } = req.body as {
      association_type_id?: string;
      target_employee_id?: string;
      target_label?: string;
      notes?: string;
    };
    if (!association_type_id || !target_label?.trim()) {
      res.status(400).json({ error: 'Association type and label are required' });
      return;
    }
    const id = `asc_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(
      `INSERT INTO employee_associations (id, employee_id, association_type_id, target_employee_id, target_label, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, empId, association_type_id, target_employee_id || null, target_label.trim(), notes?.trim() || '', new Date().toISOString());
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_ASSOCIATION_ADDED',
      resourceType: 'employee_association',
      resourceId: id,
      ipAddress: req.ip,
      details: { employee_id: empId, target_label },
    });
    res.status(201).json({ id });
  });

  app.put('/api/associations/:assocId', requireAuth, requirePermission('directory:write'), (req: AuthenticatedRequest, res) => {
    const assocId = req.params['assocId'];
    const existing = db.prepare('SELECT id FROM employee_associations WHERE id = ?').get(assocId);
    if (!existing) {
      res.status(404).json({ error: 'Association not found' });
      return;
    }
    const { association_type_id, target_employee_id, target_label, notes } = req.body as {
      association_type_id?: string;
      target_employee_id?: string | null;
      target_label?: string;
      notes?: string;
    };
    if (!association_type_id || !target_label?.trim()) {
      res.status(400).json({ error: 'Association type and label are required' });
      return;
    }
    db.prepare(
      `UPDATE employee_associations
       SET association_type_id = ?, target_employee_id = ?, target_label = ?, notes = ?
       WHERE id = ?`,
    ).run(association_type_id, target_employee_id || null, target_label.trim(), notes?.trim() || '', assocId);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_ASSOCIATION_UPDATED',
      resourceType: 'employee_association',
      resourceId: assocId,
      ipAddress: req.ip,
      details: { target_label: target_label.trim() },
    });
    res.json({ ok: true });
  });

  app.delete('/api/associations/:assocId', requireAuth, requirePermission('directory:write'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM employee_associations WHERE id = ?').run(req.params['assocId']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_ASSOCIATION_REMOVED',
      resourceType: 'employee_association',
      resourceId: req.params['assocId'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Lifecycle Workflows & Customizable Approvals
  app.get('/api/workflows', requireAuth, requirePermission('workflows:read'), (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    const isAdminOrHr =
      authUser.permissions.includes('directory:write') || authUser.permissions.includes('admin:config');

    const rows = db
      .prepare(
        `SELECT w.*, e.employee_number, e.first_name, e.last_name, d.name AS target_department_name
         FROM workflows w
         LEFT JOIN employees e ON e.id = w.employee_id
         LEFT JOIN departments d ON d.id = w.target_department_id
         ORDER BY w.updated_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    const mapped = rows
      .map(
        (r): Record<string, unknown> & { steps: WorkflowStep[] } => ({
          ...r,
          steps: JSON.parse(String(r['steps_json'] || '[]')) as WorkflowStep[],
        }),
      )
      .filter((wf) => {
        if (isAdminOrHr) return true;
        const wfEmpId = wf['employee_id'] ? String(wf['employee_id']) : null;
        if (wfEmpId && wfEmpId === authUser.employee_id) return true;
        if (wf['initiated_by'] === authUser.id) return true;
        return wf.steps.some((st) => canUserActOnWorkflowStep(authUser, st, wfEmpId));
      });

    res.json(mapped);
  });

  app.post('/api/workflows', requireAuth, requirePermission('workflows:write'), async (req: AuthenticatedRequest, res) => {
    const {
      workflow_type,
      template_id,
      title,
      employee_id,
      applicant_name,
      applicant_email,
      target_department_id,
      target_classification_id,
      target_job_title,
      effective_date,
      notes,
      send_invite,
    } = req.body as Record<string, unknown>;

    const wfTypeStr = typeof workflow_type === 'string' ? workflow_type : '';
    const allowedWfTypes = ['onboarding', 'position_change', 'termination', 'leave_of_absence', 'job_requisition', 'custom_approval'];
    if (!wfTypeStr || !allowedWfTypes.includes(wfTypeStr)) {
      res.status(400).json({ error: 'Valid workflow type required' });
      return;
    }

    const strOrUndef = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    const tplIdArg = strOrUndef(template_id);
    const titleArg = strOrUndef(title);
    const empIdArg = strOrUndef(employee_id);
    const applicantNameArg = strOrUndef(applicant_name);
    const applicantEmailArg = strOrUndef(applicant_email);
    const targetDeptArg = strOrUndef(target_department_id);
    const targetClsArg = strOrUndef(target_classification_id);
    const targetTitleArg = strOrUndef(target_job_title);
    const effDateArg = strOrUndef(effective_date);
    const notesArg = strOrUndef(notes);

    const now = new Date().toISOString();
    let linkedEmployeeId = empIdArg || null;

    if (wfTypeStr === 'onboarding' && !linkedEmployeeId && applicantNameArg?.trim() && applicantEmailArg?.trim()) {
      const emailLower = applicantEmailArg.trim().toLowerCase();
      const parts = applicantNameArg.trim().split(/\s+/);
      const first = parts[0] || applicantNameArg.trim();
      const last = parts.slice(1).join(' ') || 'Hire';
      linkedEmployeeId = `emp_${crypto.randomBytes(8).toString('hex')}`;
      const empNumber = generateNextEmployeeNumber();

      db.prepare(
        `INSERT INTO employees (id, employee_number, first_name, last_name, work_email, job_title, department_id, classification_id, employment_status, hire_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'onboarding', ?, ?, ?)`,
      ).run(
        linkedEmployeeId,
        empNumber,
        first,
        last,
        emailLower,
        targetTitleArg?.trim() || 'New Hire',
        targetDeptArg || null,
        targetClsArg || null,
        effDateArg || now.slice(0, 10),
        now,
        now,
      );
    }

    let tplRow: { steps_json: string; enforce_sequence?: number } | undefined;
    if (tplIdArg) {
      tplRow = db.prepare('SELECT steps_json, enforce_sequence FROM workflow_templates WHERE id = ?').get(tplIdArg) as
        | { steps_json: string; enforce_sequence?: number }
        | undefined;
    }
    if (!tplRow) {
      tplRow = db
        .prepare('SELECT steps_json, enforce_sequence FROM workflow_templates WHERE workflow_type = ? ORDER BY is_default DESC, created_at ASC LIMIT 1')
        .get(wfTypeStr) as { steps_json: string; enforce_sequence?: number } | undefined;
    }

    const templateSteps: WorkflowTemplateStep[] = tplRow
      ? (JSON.parse(tplRow.steps_json) as WorkflowTemplateStep[])
      : [{ id: 'st_review', title: 'Complete workflow review', stepType: 'task', assigneeRole: 'hr' }];

    const steps: WorkflowStep[] = templateSteps.map((s) => ({
      id: s.id || `st_${crypto.randomBytes(4).toString('hex')}`,
      title: s.title,
      stepType: s.stepType || 'task',
      assigneeRole: s.assigneeRole,
      assigneeRoleId: s.assigneeRoleId,
      assigneeUserId: s.assigneeUserId,
      assigneeDisplay: s.assigneeDisplay,
      requiredDocCategory: s.requiredDocCategory,
      requiredFormId: s.requiredFormId,
      letterTemplateId: s.letterTemplateId,
      completed: false,
    }));

    const wfId = `wf_${crypto.randomBytes(8).toString('hex')}`;
    const resolvedTitle =
      titleArg?.trim() || `${wfTypeStr.replace(/_/g, ' ')}: ${applicantNameArg?.trim() || linkedEmployeeId || 'Process'}`;

    db.prepare(
      `INSERT INTO workflows (
        id, workflow_type, title, employee_id, applicant_name, applicant_email,
        target_department_id, target_classification_id, target_job_title,
        effective_date, status, initiated_by, steps_json, notes, enforce_sequence, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`,
    ).run(
      wfId,
      wfTypeStr,
      resolvedTitle,
      linkedEmployeeId,
      applicantNameArg?.trim() || null,
      applicantEmailArg?.trim() || null,
      targetDeptArg || null,
      targetClsArg || null,
      targetTitleArg?.trim() || null,
      effDateArg || now.slice(0, 10),
      req.authUser?.id || null,
      JSON.stringify(steps),
      notesArg?.trim() || '',
      tplRow?.enforce_sequence ? 1 : 0,
      now,
      now,
    );

    let inviteResult: {
      id: string;
      inviteUrl: string;
      expiresAt: string;
      emailStatus: 'sent' | 'failed' | 'not_sent';
      emailError: string | null;
    } | null = null;

    if (wfTypeStr === 'onboarding' && Boolean(send_invite)) {
      let targetEmail = applicantEmailArg?.trim().toLowerCase() || '';
      let targetName = applicantNameArg?.trim() || '';
      if (linkedEmployeeId && (!targetEmail || !targetName)) {
        const emp = db
          .prepare('SELECT first_name, last_name, work_email FROM employees WHERE id = ?')
          .get(linkedEmployeeId) as { first_name: string; last_name: string; work_email: string } | undefined;
        if (emp) {
          if (!targetEmail) targetEmail = emp.work_email.toLowerCase();
          if (!targetName) targetName = `${emp.first_name} ${emp.last_name}`.trim();
        }
      }
      if (targetEmail.includes('@') && targetName) {
        inviteResult = await issueAccountInvite({
          email: targetEmail,
          displayName: targetName,
          roleId: 'candidate',
          employeeId: linkedEmployeeId,
          workflowId: wfId,
          expiresInDays: 7,
          sendEmail: true,
          actor: req.authUser,
          ipAddress: req.ip,
        });
      }
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'WORKFLOW_CREATED',
      resourceType: 'workflow',
      resourceId: wfId,
      ipAddress: req.ip,
      details: { workflow_type: wfTypeStr, employee_id: linkedEmployeeId, invite_issued: Boolean(inviteResult) },
    });

    res.status(201).json({
      id: wfId,
      inviteUrl: inviteResult?.inviteUrl || null,
      inviteEmailStatus: inviteResult?.emailStatus || null,
      inviteEmailError: inviteResult?.emailError || null,
    });
  });

  app.patch('/api/workflows/:id/steps/:stepId', requireAuth, requirePermission('workflows:write'), (req: AuthenticatedRequest, res) => {
    const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(req.params['id']) as Record<string, unknown> | undefined;
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }

    const steps = JSON.parse(String(wf['steps_json'] || '[]')) as WorkflowStep[];
    const stepIndex = steps.findIndex((s) => s.id === req.params['stepId']);
    if (stepIndex === -1) {
      res.status(404).json({ error: 'Step not found' });
      return;
    }
    const step = steps[stepIndex];
    const wfEmpId = wf['employee_id'] ? String(wf['employee_id']) : null;

    if (!canUserActOnWorkflowStep(req.authUser!, step, wfEmpId)) {
      res.status(403).json({ error: `This step is assigned to ${step.assigneeDisplay || step.assigneeRole.toUpperCase()}` });
      return;
    }

    const { completed, decision, comment } = req.body as {
      completed?: boolean;
      decision?: 'approved' | 'rejected' | 'changes_requested';
      comment?: string;
    };

    const enforceSeq = Boolean(wf['enforce_sequence']);
    if (enforceSeq && (completed || decision === 'approved')) {
      const priorIncomplete = steps.slice(0, stepIndex).some((prev) => !prev.completed);
      if (priorIncomplete) {
        res.status(400).json({ error: 'Sequential approval is enabled: earlier steps must be completed first' });
        return;
      }
    }

    const now = new Date().toISOString();
    if (decision) {
      step.decision = decision;
      step.decisionComment = comment?.trim() || undefined;
      step.completed = decision === 'approved';
      step.completedBy = req.authUser?.email;
      step.completedAt = now;
    } else {
      step.completed = Boolean(completed);
      step.completedBy = completed ? req.authUser?.email : undefined;
      step.completedAt = completed ? now : undefined;
      if (!completed) {
        step.decision = undefined;
      }
    }

    const allDone = steps.every((s) => s.completed);
    const anyDone = steps.some((s) => s.completed || Boolean(s.decision));
    const nextStatus = allDone ? 'completed' : anyDone ? 'in_progress' : 'open';

    const tx = db.transaction(() => {
      db.prepare('UPDATE workflows SET steps_json = ?, status = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(steps),
        nextStatus,
        now,
        wf['id'],
      );

      // Automatic lifecycle & requisition transitions upon completion
      if (allDone) {
        const wfType = String(wf['workflow_type']);
        if (wfType === 'job_requisition' && wf['job_posting_id']) {
          db.prepare("UPDATE job_postings SET status = 'published', updated_at = ? WHERE id = ?").run(
            now,
            String(wf['job_posting_id']),
          );
        } else if (wf['employee_id']) {
          const empId = String(wf['employee_id']);
          if (wfType === 'onboarding') {
            const empCls = db
              .prepare(
                `SELECT c.pay_basis
                 FROM employees e
                 LEFT JOIN classifications c ON c.id = e.classification_id
                 WHERE e.id = ?`,
              )
              .get(empId) as { pay_basis?: string } | undefined;
            const completedStatus = empCls?.pay_basis === 'unpaid' ? 'volunteer' : 'active';
            db.prepare('UPDATE employees SET employment_status = ?, scim_active = 1, updated_at = ? WHERE id = ?').run(
              completedStatus,
              now,
              empId,
            );
            db.prepare("UPDATE users SET role_id = 'employee' WHERE employee_id = ? AND role_id IN ('candidate', 'external_applicant')").run(empId);
          } else if (wfType === 'position_change') {
            db.prepare(
              `UPDATE employees
               SET department_id = COALESCE(?, department_id),
                   classification_id = COALESCE(?, classification_id),
                   job_title = COALESCE(?, job_title),
                   updated_at = ?
               WHERE id = ?`,
            ).run(
              wf['target_department_id'] || null,
              wf['target_classification_id'] || null,
              wf['target_job_title'] || null,
              now,
              empId,
            );
          } else if (wfType === 'termination') {
            db.prepare(
              "UPDATE employees SET employment_status = 'terminated', scim_active = 0, termination_date = ?, updated_at = ? WHERE id = ?",
            ).run(String(wf['effective_date'] || now.slice(0, 10)), now, empId);
            db.prepare("UPDATE users SET status = 'inactive' WHERE employee_id = ?").run(empId);
          }
        }
      }

      writeAuditLog({
        actorUserId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        actorRole: req.authUser?.role_name,
        action: 'WORKFLOW_STEP_UPDATED',
        resourceType: 'workflow',
        resourceId: String(wf['id']),
        ipAddress: req.ip,
        details: { stepId: step.id, completed: step.completed, decision: step.decision, workflowStatus: nextStatus },
      });
    });

    tx();
    res.json({ ok: true, status: nextStatus, steps });
  });

  app.post('/api/workflows/:id/steps/:stepId/request-esign', requireAuth, requirePermission('workflows:write'), (req: AuthenticatedRequest, res) => {
    const canSend =
      req.authUser?.permissions.includes('esign:manage') ||
      req.authUser?.permissions.includes('directory:write') ||
      req.authUser?.permissions.includes('admin:config');
    if (!canSend) {
      res.status(403).json({ error: 'Insufficient permissions to issue workflow signature requests' });
      return;
    }

    const wf = db.prepare('SELECT * FROM workflows WHERE id = ?').get(req.params['id']) as Record<string, unknown> | undefined;
    if (!wf || !wf['employee_id']) {
      res.status(404).json({ error: 'Workflow or linked employee record not found' });
      return;
    }
    const steps = JSON.parse(String(wf['steps_json'] || '[]')) as WorkflowStep[];
    const step = steps.find((s) => s.id === req.params['stepId']);
    if (!step) {
      res.status(404).json({ error: 'Workflow step not found' });
      return;
    }

    const tplId = (req.body as { letter_template_id?: string })?.letter_template_id || step.letterTemplateId || 'lt_offer';
    const empId = String(wf['employee_id']);
    const emp = db.prepare('SELECT id, first_name, last_name, work_email FROM employees WHERE id = ?').get(empId) as
      | { id: string; first_name: string; last_name: string; work_email: string }
      | undefined;
    if (!emp) {
      res.status(404).json({ error: 'Linked employee not found' });
      return;
    }
    const rendered = renderLetterTextForEmployee(tplId, empId);
    if (!rendered) {
      res.status(404).json({ error: 'Letter template not found' });
      return;
    }
    const usr = db.prepare('SELECT id FROM users WHERE employee_id = ? OR LOWER(email) = ?').get(emp.id, emp.work_email.toLowerCase()) as
      | { id: string }
      | undefined;

    const esignId = `esg_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO esign_requests (
        id, title, doc_category, document_text, payload_sha256,
        signer_user_id, signer_name, signer_email, employee_id,
        workflow_id, workflow_step_id, requested_by_user_id, requested_by_email,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(
      esignId,
      rendered.title,
      rendered.docCategory,
      rendered.renderedText,
      sha256Hex(rendered.renderedText),
      usr?.id || null,
      `${emp.first_name} ${emp.last_name}`.trim(),
      emp.work_email.toLowerCase(),
      emp.id,
      String(wf['id']),
      step.id,
      req.authUser?.id || null,
      req.authUser?.email || null,
      now,
      now,
    );

    step.esignRequestId = esignId;
    db.prepare('UPDATE workflows SET steps_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(steps), now, wf['id']);

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'WORKFLOW_ESIGN_DISPATCHED',
      resourceType: 'esign_request',
      resourceId: esignId,
      ipAddress: req.ip,
      details: { workflow_id: wf['id'], step_id: step.id },
    });

    res.status(201).json({ id: esignId });
  });

  app.put('/api/workflows/:id', requireAuth, requirePermission('workflows:write'), (req: AuthenticatedRequest, res) => {
    const isAdminOrHr =
      req.authUser?.permissions.includes('directory:write') || req.authUser?.permissions.includes('admin:config');
    if (!isAdminOrHr) {
      res.status(403).json({ error: 'Only HR or administrators can edit workflow details' });
      return;
    }
    const existing = db.prepare('SELECT * FROM workflows WHERE id = ?').get(req.params['id']) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    const body = req.body as {
      title?: string;
      effective_date?: string | null;
      target_department_id?: string | null;
      target_classification_id?: string | null;
      target_job_title?: string | null;
      notes?: string;
      status?: string;
      enforce_sequence?: boolean;
    };
    const allowedStatuses = ['open', 'in_progress', 'completed', 'cancelled'];
    const nextStatus = body.status && allowedStatuses.includes(body.status) ? body.status : String(existing['status']);
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE workflows
       SET title = ?, effective_date = ?, target_department_id = ?, target_classification_id = ?,
           target_job_title = ?, notes = ?, status = ?, enforce_sequence = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      body.title?.trim() || String(existing['title']),
      body.effective_date !== undefined ? (body.effective_date || null) : existing['effective_date'],
      body.target_department_id !== undefined ? (body.target_department_id || null) : existing['target_department_id'],
      body.target_classification_id !== undefined ? (body.target_classification_id || null) : existing['target_classification_id'],
      body.target_job_title !== undefined ? (body.target_job_title?.trim() || null) : existing['target_job_title'],
      body.notes !== undefined ? body.notes : existing['notes'],
      nextStatus,
      body.enforce_sequence !== undefined ? (body.enforce_sequence ? 1 : 0) : existing['enforce_sequence'],
      now,
      req.params['id'],
    );
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'WORKFLOW_UPDATED',
      resourceType: 'workflow',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { status: nextStatus },
    });
    res.json({ ok: true });
  });

  app.delete('/api/workflows/:id', requireAuth, requirePermission('workflows:write'), (req: AuthenticatedRequest, res) => {
    const isAdminOrHr =
      req.authUser?.permissions.includes('directory:write') || req.authUser?.permissions.includes('admin:config');
    if (!isAdminOrHr) {
      res.status(403).json({ error: 'Only HR or administrators can delete workflows' });
      return;
    }
    const existing = db.prepare('SELECT id, title FROM workflows WHERE id = ?').get(req.params['id']) as
      | { id: string; title: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    db.prepare('DELETE FROM workflows WHERE id = ?').run(existing.id);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'WORKFLOW_DELETED',
      resourceType: 'workflow',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { title: existing.title },
    });
    res.json({ ok: true });
  });

  // Secure Document Vault (Encrypted at rest with AES-256-GCM)
  app.get('/api/documents', requireAuth, requirePermission('vault:read'), (req: AuthenticatedRequest, res) => {
    const canSeeAll = req.authUser?.permissions.includes('vault:verify') || req.authUser?.permissions.includes('admin:config');
    const rows = canSeeAll
      ? db
          .prepare(
            `SELECT d.id, d.employee_id, d.workflow_id, d.title, d.doc_category, d.original_filename,
                    d.mime_type, d.size_bytes, d.sha256_checksum, d.verification_status,
                    d.uploaded_by, d.verified_by, d.created_at,
                    e.employee_number, e.first_name, e.last_name
             FROM secure_documents d
             LEFT JOIN employees e ON e.id = d.employee_id
             ORDER BY d.created_at DESC`,
          )
          .all()
      : db
          .prepare(
            `SELECT d.id, d.employee_id, d.workflow_id, d.title, d.doc_category, d.original_filename,
                    d.mime_type, d.size_bytes, d.sha256_checksum, d.verification_status,
                    d.uploaded_by, d.verified_by, d.created_at,
                    e.employee_number, e.first_name, e.last_name
             FROM secure_documents d
             LEFT JOIN employees e ON e.id = d.employee_id
             WHERE d.employee_id = ?
             ORDER BY d.created_at DESC`,
          )
          .all(req.authUser?.employee_id || '__none__');

    res.json(rows);
  });

  app.post('/api/documents', requireAuth, requirePermission('vault:write'), (req: AuthenticatedRequest, res) => {
    const { employeeId, workflowId, title, docCategory, originalFilename, mimeType, contentBase64 } = req.body as {
      employeeId?: string;
      workflowId?: string;
      title?: string;
      docCategory?: string;
      originalFilename?: string;
      mimeType?: string;
      contentBase64?: string;
    };

    const targetEmployeeId = employeeId || req.authUser?.employee_id || null;
    const isPrivileged = req.authUser?.permissions.includes('vault:verify') || req.authUser?.permissions.includes('directory:write');
    if (!isPrivileged && targetEmployeeId !== req.authUser?.employee_id) {
      res.status(403).json({ error: 'Cannot upload documents for another employee' });
      return;
    }

    if (!title?.trim() || !docCategory?.trim() || !originalFilename?.trim() || !contentBase64) {
      res.status(400).json({ error: 'Document title, category, filename, and file contents are required' });
      return;
    }

    const rawBuffer = Buffer.from(contentBase64, 'base64');
    if (rawBuffer.length === 0 || rawBuffer.length > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'Document size must be between 1 byte and 10 MB' });
      return;
    }

    const docId = `doc_${crypto.randomBytes(8).toString('hex')}`;
    const storageKey = `${docId}.enc`;
    const vaultPath = resolveVaultPath(VAULT_DIR, storageKey);
    const encryptedPayload = encryptBuffer(rawBuffer);
    const checksum = sha256Hex(rawBuffer);

    fs.writeFileSync(vaultPath, encryptedPayload);

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO secure_documents (
        id, employee_id, workflow_id, title, doc_category, original_filename,
        mime_type, size_bytes, storage_key, sha256_checksum, verification_status,
        uploaded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(
      docId,
      targetEmployeeId,
      workflowId || null,
      title.trim(),
      docCategory.trim(),
      originalFilename.trim(),
      mimeType || 'application/octet-stream',
      rawBuffer.length,
      storageKey,
      checksum,
      req.authUser?.email || 'unknown',
      now,
    );

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'VAULT_DOCUMENT_UPLOADED',
      resourceType: 'secure_document',
      resourceId: docId,
      ipAddress: req.ip,
      details: { docCategory, size_bytes: rawBuffer.length, sha256: checksum },
    });

    res.status(201).json({ id: docId, sha256_checksum: checksum });
  });

  app.get('/api/documents/:id/download', requireAuth, requirePermission('vault:read'), (req: AuthenticatedRequest, res) => {
    const doc = db.prepare('SELECT * FROM secure_documents WHERE id = ?').get(req.params['id']) as
      | {
          id: string;
          employee_id: string | null;
          original_filename: string;
          mime_type: string;
          storage_key: string;
        }
      | undefined;

    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const canSeeAll = req.authUser?.permissions.includes('vault:verify') || req.authUser?.permissions.includes('admin:config');
    if (!canSeeAll && doc.employee_id !== req.authUser?.employee_id) {
      res.status(403).json({ error: 'Access denied to this document' });
      return;
    }

    try {
      const vaultPath = resolveVaultPath(VAULT_DIR, doc.storage_key);
      const encrypted = fs.readFileSync(vaultPath);
      const plaintext = decryptBuffer(encrypted);

      writeAuditLog({
        actorUserId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        actorRole: req.authUser?.role_name,
        action: 'VAULT_DOCUMENT_DOWNLOADED',
        resourceType: 'secure_document',
        resourceId: doc.id,
        ipAddress: req.ip,
      });

      const safeFilename = doc.original_filename.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(plaintext);
    } catch {
      res.status(500).json({ error: 'Failed to decrypt document from vault' });
    }
  });

  app.patch('/api/documents/:id/verify', requireAuth, requirePermission('vault:verify'), (req: AuthenticatedRequest, res) => {
    const { status } = req.body as { status?: string };
    if (!status || !['pending', 'verified', 'rejected'].includes(status)) {
      res.status(400).json({ error: 'Invalid verification status' });
      return;
    }
    const info = db
      .prepare('UPDATE secure_documents SET verification_status = ?, verified_by = ? WHERE id = ?')
      .run(status, req.authUser?.email || null, req.params['id']);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'VAULT_DOCUMENT_VERIFICATION_UPDATED',
      resourceType: 'secure_document',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { status },
    });
    res.json({ ok: true });
  });

  app.patch('/api/documents/:id', requireAuth, requirePermission('vault:verify'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id, title, doc_category, employee_id FROM secure_documents WHERE id = ?').get(req.params['id']) as
      | { id: string; title: string; doc_category: string; employee_id: string | null }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    const { title, doc_category, employee_id } = (req.body || {}) as {
      title?: string;
      doc_category?: string;
      employee_id?: string | null;
    };
    const nextTitle = title !== undefined ? title.trim() : existing.title;
    const nextCat = doc_category !== undefined ? doc_category.trim() : existing.doc_category;
    const nextEmp = employee_id !== undefined ? (employee_id || null) : existing.employee_id;
    if (!nextTitle || !nextCat) {
      res.status(400).json({ error: 'Document title and category are required' });
      return;
    }
    db.prepare('UPDATE secure_documents SET title = ?, doc_category = ?, employee_id = ? WHERE id = ?').run(
      nextTitle,
      nextCat,
      nextEmp,
      existing.id,
    );
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'VAULT_DOCUMENT_METADATA_UPDATED',
      resourceType: 'secure_document',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { title: nextTitle, doc_category: nextCat },
    });
    res.json({ ok: true });
  });

  app.delete('/api/documents/:id', requireAuth, requirePermission('vault:verify'), (req: AuthenticatedRequest, res) => {
    const doc = db.prepare('SELECT id, storage_key FROM secure_documents WHERE id = ?').get(req.params['id']) as
      | { id: string; storage_key: string }
      | undefined;
    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    try {
      const vaultPath = resolveVaultPath(VAULT_DIR, doc.storage_key);
      if (fs.existsSync(vaultPath)) fs.unlinkSync(vaultPath);
    } catch {
      // Ignore missing physical blob
    }
    db.prepare('DELETE FROM secure_documents WHERE id = ?').run(doc.id);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'VAULT_DOCUMENT_DELETED',
      resourceType: 'secure_document',
      resourceId: doc.id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Custom Report Builder
  app.post('/api/reports/run', requireAuth, requirePermission('reports:read'), (req: AuthenticatedRequest, res) => {
    const { entity, columns, filters } = req.body as {
      entity?: 'employees' | 'workflows' | 'payroll_items' | 'audit_logs' | 'documents';
      columns?: string[];
      filters?: Array<{ field: string; op: 'equals' | 'contains'; value: string }>;
    };

    const allowedEntities = new Set(['employees', 'workflows', 'payroll_items', 'audit_logs', 'documents']);
    const targetEntity = entity && allowedEntities.has(entity) ? entity : 'employees';

    if (targetEntity === 'audit_logs' && !req.authUser?.permissions.includes('audit:read')) {
      res.status(403).json({ error: 'Audit log reporting requires audit:read permission' });
      return;
    }
    if (targetEntity === 'payroll_items' && !req.authUser?.permissions.includes('payroll:read')) {
      res.status(403).json({ error: 'Payroll reporting requires payroll:read permission' });
      return;
    }

    let rawRows: Array<Record<string, unknown>> = [];
    if (targetEntity === 'employees') {
      const rows = db
        .prepare(
          `SELECT e.employee_number, e.first_name, e.last_name, e.work_email, e.job_title,
                  d.name AS department, c.code AS cost_center, cl.name AS classification,
                  e.employment_status, e.hire_date, e.state, e.ssn_last4, e.bank_account_last4, e.custom_fields_json
           FROM employees e
           LEFT JOIN departments d ON d.id = e.department_id
           LEFT JOIN cost_centers c ON c.id = e.cost_center_id
           LEFT JOIN classifications cl ON cl.id = e.classification_id
           ORDER BY e.employee_number ASC`,
        )
        .all() as Array<Record<string, unknown>>;
      rawRows = rows.map((r) => {
        const cf = JSON.parse(String(r['custom_fields_json'] || '{}')) as Record<string, unknown>;
        const out: Record<string, unknown> = {
          employee_number: r['employee_number'],
          first_name: r['first_name'],
          last_name: r['last_name'],
          work_email: r['work_email'],
          job_title: r['job_title'] || '',
          department: r['department'] || '',
          cost_center: r['cost_center'] || '',
          classification: r['classification'] || '',
          employment_status: r['employment_status'],
          hire_date: r['hire_date'] || '',
          state: r['state'] || '',
          ssn_masked: r['ssn_last4'] ? `•••-••-${r['ssn_last4']}` : '',
          bank_masked: r['bank_account_last4'] ? `••••${r['bank_account_last4']}` : '',
        };
        for (const [k, v] of Object.entries(cf)) {
          out[`custom:${k}`] = v;
        }
        return out;
      });
    } else if (targetEntity === 'workflows') {
      rawRows = db
        .prepare(
          `SELECT w.id, w.workflow_type, w.title, w.status, w.effective_date, w.applicant_name,
                  e.employee_number, d.name AS target_department, w.created_at
           FROM workflows w
           LEFT JOIN employees e ON e.id = w.employee_id
           LEFT JOIN departments d ON d.id = w.target_department_id
           ORDER BY w.created_at DESC`,
        )
        .all() as Array<Record<string, unknown>>;
    } else if (targetEntity === 'payroll_items') {
      rawRows = db
        .prepare(
          `SELECT pr.run_number, pr.pay_date, pr.status AS run_status,
                  e.employee_number, e.first_name, e.last_name,
                  pi.gross_pay, pi.federal_tax, pi.social_security_tax, pi.medicare_tax,
                  pi.oregon_income_tax, pi.oregon_transit_tax, pi.oregon_paid_leave, pi.oregon_wbf_tax,
                  pi.pre_tax_deductions, pi.post_tax_deductions, pi.net_pay
           FROM payroll_items pi
           JOIN payroll_runs pr ON pr.id = pi.run_id
           JOIN employees e ON e.id = pi.employee_id
           ORDER BY pr.pay_date DESC, e.employee_number ASC`,
        )
        .all() as Array<Record<string, unknown>>;
    } else if (targetEntity === 'documents') {
      rawRows = db
        .prepare(
          `SELECT d.id, d.title, d.doc_category, d.original_filename, d.verification_status,
                  d.uploaded_by, d.verified_by, e.employee_number, d.created_at
           FROM secure_documents d
           LEFT JOIN employees e ON e.id = d.employee_id
           ORDER BY d.created_at DESC`,
        )
        .all() as Array<Record<string, unknown>>;
    } else {
      rawRows = db
        .prepare(
          `SELECT id, actor_email, actor_role, action, resource_type, resource_id, ip_address, created_at
           FROM audit_logs
           ORDER BY created_at DESC
           LIMIT 1000`,
        )
        .all() as Array<Record<string, unknown>>;
    }

    const activeFilters = (filters || []).filter((f) => f.field && f.value.trim() !== '');
    const filtered = rawRows.filter((row) =>
      activeFilters.every((f) => {
        const cell = String(row[f.field] ?? '').toLowerCase();
        const needle = f.value.trim().toLowerCase();
        return f.op === 'equals' ? cell === needle : cell.includes(needle);
      }),
    );

    const availableColumns = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
    const selectedColumns =
      columns && columns.length > 0
        ? columns.filter((c) => availableColumns.length === 0 || availableColumns.includes(c))
        : availableColumns;

    const projected = filtered.map((row) => {
      const obj: Record<string, unknown> = {};
      for (const col of selectedColumns) {
        obj[col] = row[col] ?? '';
      }
      return obj;
    });

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_REPORT_EXECUTED',
      resourceType: 'report',
      ipAddress: req.ip,
      details: { entity: targetEntity, rowCount: projected.length },
    });

    res.json({ entity: targetEntity, columns: selectedColumns, availableColumns, rows: projected });
  });

  // Lookup tables readable by authenticated users for dropdowns & directory filters
  app.get('/api/lookups', requireAuth, (_req, res) => {
    const departments = db.prepare('SELECT * FROM departments ORDER BY code ASC').all();
    const costCenters = db.prepare('SELECT * FROM cost_centers ORDER BY code ASC').all();
    const classifications = db.prepare('SELECT * FROM classifications ORDER BY code ASC').all();
    const payGrades = db.prepare('SELECT * FROM pay_grades ORDER BY code ASC').all();
    const jobTitles = db
      .prepare(
        `SELECT jt.*, d.name AS department_name, pg.code AS pay_grade_code, pg.title AS pay_grade_title
         FROM job_titles jt
         LEFT JOIN departments d ON d.id = jt.department_id
         LEFT JOIN pay_grades pg ON pg.id = jt.pay_grade_id
         ORDER BY jt.code ASC`,
      )
      .all();
    const positionDescriptions = db
      .prepare(
        `SELECT pd.*, jt.title AS job_title_name, jt.code AS job_title_code
         FROM position_descriptions pd
         LEFT JOIN job_titles jt ON jt.id = pd.job_title_id
         ORDER BY pd.code ASC`,
      )
      .all();
    const workflowTemplates = db.prepare('SELECT * FROM workflow_templates ORDER BY workflow_type ASC, is_default DESC, name ASC').all();
    const letterTemplates = db.prepare('SELECT * FROM letter_templates ORDER BY name ASC').all();
    const customFields = db.prepare('SELECT * FROM custom_field_definitions ORDER BY sort_order ASC, label ASC').all();
    const associationTypes = db.prepare('SELECT * FROM association_types ORDER BY label ASC').all();
    const roles = db.prepare('SELECT id, name, description, permissions_json, is_system FROM roles ORDER BY name ASC').all();
    const customForms = db
      .prepare('SELECT id, code, name, form_type, description, fields_json, requires_signature, signature_statement, workflow_template_id, active FROM custom_forms WHERE active = 1 ORDER BY form_type ASC, name ASC')
      .all();
    const approverUsers = db
      .prepare(
        `SELECT id, display_name, email, role_id
         FROM users
         WHERE status = 'active' AND role_id NOT IN ('external_applicant', 'candidate')
         ORDER BY display_name ASC`,
      )
      .all();
    const companyProfile = getSetting<CompanyProfileConfig>('company_profile', {
      name: 'JDM',
      legalName: 'JDM Enterprise',
      state: 'OR',
      feinLast4: '',
      oregonBin: '',
    });

    res.json({
      departments,
      costCenters,
      classifications,
      payGrades: (payGrades as Array<Record<string, unknown>>).map((pg) => ({
        ...pg,
        steps: JSON.parse(String(pg['steps_json'] || '[]')),
      })),
      jobTitles,
      positionDescriptions,
      workflowTemplates: (workflowTemplates as Array<Record<string, unknown>>).map((wf) => ({
        ...wf,
        steps: JSON.parse(String(wf['steps_json'] || '[]')),
      })),
      letterTemplates,
      customForms: (customForms as Array<Record<string, unknown>>).map((cf) => ({
        ...cf,
        fields: JSON.parse(String(cf['fields_json'] || '[]')),
      })),
      approverUsers,
      customFields: (customFields as Array<Record<string, unknown>>).map((cf) => ({
        ...cf,
        options: JSON.parse(String(cf['options_json'] || '[]')),
      })),
      associationTypes,
      roles: (roles as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        permissions: JSON.parse(String(r['permissions_json'] || '[]')),
      })),
      companyProfile,
      branding: getEffectiveBrandingConfig(),
    });
  });

  // Admin Configuration & Okta/SCIM Management
  app.get('/api/admin/config', requireAuth, requirePermission('admin:config'), (_req, res) => {
    const employeeIdConfig = getSetting<EmployeeIdConfig>('employee_id_config', {
      prefix: 'JDM',
      includeYear: true,
      separator: '-',
      padding: 5,
      nextSeq: 1,
    });
    const companyProfile = getSetting<CompanyProfileConfig>('company_profile', {
      name: 'JDM',
      legalName: 'JDM Enterprise',
      state: 'OR',
      feinLast4: '',
      oregonBin: '',
    });
    const branding = getEffectiveBrandingConfig();
    const okta = getEffectiveOktaConfig();
    const smtp = getEffectiveSmtpConfig();
    const scimMappings = getSetting<ScimAttributeMapping[]>('scim_attribute_mappings', []);
    const scimTokens = db
      .prepare('SELECT id, name, token_prefix, scopes_json, created_by, last_used_at, revoked_at, created_at FROM scim_tokens ORDER BY created_at DESC')
      .all();
    const users = db
      .prepare(
        `SELECT u.id, u.email, u.display_name, u.okta_sub, u.role_id, u.employee_id, u.status, u.email_verified, u.last_login_at, u.created_at,
                r.name AS role_name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         ORDER BY u.created_at DESC`,
      )
      .all();

    res.json({
      employeeIdConfig,
      companyProfile,
      branding,
      okta: {
        issuer: okta.issuer,
        clientId: okta.clientId,
        clientSecretConfigured: Boolean(okta.clientSecret),
        enabled: okta.enabled,
        autoProvision: okta.autoProvision,
        defaultRoleId: okta.defaultRoleId,
        fromEnv: okta.fromEnv,
        redirectUri: getRedirectUri('/auth/callback'),
      },
      smtp: {
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        username: smtp.username,
        passwordConfigured: Boolean(smtp.password),
        fromName: smtp.fromName,
        fromEmail: smtp.fromEmail,
        replyTo: smtp.replyTo,
        enabled: smtp.enabled,
        fromEnv: smtp.fromEnv,
      },
      applicantPortal: getApplicantPortalConfig(),
      scimMappings,
      scimTokens,
      users,
      encryptionKeyConfigured: hasConfiguredEncryptionKey(),
    });
  });

  app.put('/api/admin/branding', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const body = (req.body || {}) as Partial<BrandingConfig>;
    if (typeof body.logoDataUrl === 'string' && body.logoDataUrl.trim() && !isValidBrandingLogoUrl(body.logoDataUrl)) {
      res.status(400).json({
        error: 'Logo must be a valid HTTPS URL, root-relative path, or PNG/JPEG/WEBP/GIF data image under 350 KB (SVG data URIs are blocked)',
      });
      return;
    }
    const sanitized = sanitizeBrandingConfig({ ...DEFAULT_BRANDING, ...body });
    setSetting('branding_config', sanitized);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'BRANDING_UPDATED',
      resourceType: 'system_settings',
      resourceId: 'branding_config',
      ipAddress: req.ip,
      details: {
        portalName: sanitized.portalName,
        primaryColor: sanitized.primaryColor,
        accentColor: sanitized.accentColor,
        showLetterhead: sanitized.showLetterhead,
      },
    });
    res.json({ branding: sanitized });
  });

  app.put('/api/admin/employee-id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const body = req.body as Partial<EmployeeIdConfig>;
    const cfg: EmployeeIdConfig = {
      prefix: (body.prefix || 'JDM').trim().toUpperCase().slice(0, 12),
      includeYear: Boolean(body.includeYear),
      separator: (body.separator ?? '-').slice(0, 2),
      padding: Math.min(8, Math.max(2, Number(body.padding) || 5)),
      nextSeq: Math.max(1, Number(body.nextSeq) || 1),
    };
    setSetting('employee_id_config', cfg);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_ID_CONFIG_UPDATED',
      resourceType: 'system_setting',
      resourceId: 'employee_id_config',
      ipAddress: req.ip,
      details: cfg as unknown as Record<string, unknown>,
    });
    res.json(cfg);
  });

  app.put('/api/admin/company', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const body = req.body as Partial<CompanyProfileConfig>;
    const cfg: CompanyProfileConfig = {
      name: (body.name || 'JDM').trim(),
      legalName: (body.legalName || 'JDM Enterprise').trim(),
      state: (body.state || 'OR').trim().toUpperCase().slice(0, 2),
      feinLast4: (body.feinLast4 || '').replace(/\D/g, '').slice(0, 4),
      oregonBin: (body.oregonBin || '').trim().slice(0, 20),
    };
    setSetting('company_profile', cfg);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'COMPANY_PROFILE_UPDATED',
      resourceType: 'system_setting',
      resourceId: 'company_profile',
      ipAddress: req.ip,
    });
    res.json(cfg);
  });

  // Departments CRUD
  app.post('/api/admin/departments', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, name, cost_center_id } = req.body as { code?: string; name?: string; cost_center_id?: string };
    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Department code and name are required' });
      return;
    }
    const id = `dept_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare('INSERT INTO departments (id, code, name, cost_center_id, active, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(
        id,
        code.trim().toUpperCase(),
        name.trim(),
        cost_center_id || null,
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Department code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'DEPARTMENT_CREATED',
      resourceType: 'department',
      resourceId: id,
      ipAddress: req.ip,
      details: { code, name },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/departments/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id FROM departments WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Department not found' });
      return;
    }
    const { code, name, cost_center_id, active } = req.body as {
      code?: string;
      name?: string;
      cost_center_id?: string | null;
      active?: boolean;
    };
    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Department code and name are required' });
      return;
    }
    try {
      db.prepare('UPDATE departments SET code = ?, name = ?, cost_center_id = ?, active = COALESCE(?, active) WHERE id = ?').run(
        code.trim().toUpperCase(),
        name.trim(),
        cost_center_id || null,
        active === undefined ? null : active ? 1 : 0,
        req.params['id'],
      );
    } catch {
      res.status(409).json({ error: 'Department code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'DEPARTMENT_UPDATED',
      resourceType: 'department',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), name: name.trim() },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/departments/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM departments WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'DEPARTMENT_DELETED',
      resourceType: 'department',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Cost Centers CRUD
  app.post('/api/admin/cost-centers', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, name, budget_annual } = req.body as { code?: string; name?: string; budget_annual?: number };
    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Cost center code and name are required' });
      return;
    }
    const id = `cc_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare('INSERT INTO cost_centers (id, code, name, budget_annual, active, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(
        id,
        code.trim().toUpperCase(),
        name.trim(),
        Math.max(0, Number(budget_annual) || 0),
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Cost center code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'COST_CENTER_CREATED',
      resourceType: 'cost_center',
      resourceId: id,
      ipAddress: req.ip,
      details: { code, name },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/cost-centers/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id FROM cost_centers WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Cost center not found' });
      return;
    }
    const { code, name, budget_annual, active } = req.body as {
      code?: string;
      name?: string;
      budget_annual?: number;
      active?: boolean;
    };
    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Cost center code and name are required' });
      return;
    }
    try {
      db.prepare(
        'UPDATE cost_centers SET code = ?, name = ?, budget_annual = ?, active = COALESCE(?, active) WHERE id = ?',
      ).run(
        code.trim().toUpperCase(),
        name.trim(),
        Math.max(0, Number(budget_annual) || 0),
        active === undefined ? null : active ? 1 : 0,
        req.params['id'],
      );
    } catch {
      res.status(409).json({ error: 'Cost center code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'COST_CENTER_UPDATED',
      resourceType: 'cost_center',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), name: name.trim() },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/cost-centers/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM cost_centers WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'COST_CENTER_DELETED',
      resourceType: 'cost_center',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Classifications CRUD
  app.post('/api/admin/classifications', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, name, pay_basis, benefits_eligible, overtime_eligible } = req.body as {
      code?: string;
      name?: string;
      pay_basis?: string;
      benefits_eligible?: boolean;
      overtime_eligible?: boolean;
    };
    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Classification code and name are required' });
      return;
    }
    const id = `cls_${crypto.randomBytes(6).toString('hex')}`;
    const resolvedBasis = pay_basis === 'hourly' ? 'hourly' : pay_basis === 'unpaid' ? 'unpaid' : 'salary';
    try {
      db.prepare(
        'INSERT INTO classifications (id, code, name, pay_basis, benefits_eligible, overtime_eligible, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      ).run(
        id,
        code.trim().toUpperCase(),
        name.trim(),
        resolvedBasis,
        resolvedBasis === 'unpaid' ? 0 : benefits_eligible !== false ? 1 : 0,
        resolvedBasis === 'unpaid' ? 0 : overtime_eligible ? 1 : 0,
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Classification code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CLASSIFICATION_CREATED',
      resourceType: 'classification',
      resourceId: id,
      ipAddress: req.ip,
      details: { code, name },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/classifications/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id FROM classifications WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Classification not found' });
      return;
    }
    const { code, name, pay_basis, benefits_eligible, overtime_eligible, active } = req.body as {
      code?: string;
      name?: string;
      pay_basis?: string;
      benefits_eligible?: boolean;
      overtime_eligible?: boolean;
      active?: boolean;
    };
    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Classification code and name are required' });
      return;
    }
    const resolvedBasis = pay_basis === 'hourly' ? 'hourly' : pay_basis === 'unpaid' ? 'unpaid' : 'salary';
    try {
      db.prepare(
        `UPDATE classifications
         SET code = ?, name = ?, pay_basis = ?, benefits_eligible = ?, overtime_eligible = ?, active = COALESCE(?, active)
         WHERE id = ?`,
      ).run(
        code.trim().toUpperCase(),
        name.trim(),
        resolvedBasis,
        resolvedBasis === 'unpaid' ? 0 : benefits_eligible !== false ? 1 : 0,
        resolvedBasis === 'unpaid' ? 0 : overtime_eligible ? 1 : 0,
        active === undefined ? null : active ? 1 : 0,
        req.params['id'],
      );
    } catch {
      res.status(409).json({ error: 'Classification code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CLASSIFICATION_UPDATED',
      resourceType: 'classification',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), name: name.trim(), pay_basis: resolvedBasis },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/classifications/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM classifications WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CLASSIFICATION_DELETED',
      resourceType: 'classification',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Custom Fields CRUD
  app.post('/api/admin/custom-fields', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { field_key, label, field_type, options, required, sensitive } = req.body as {
      field_key?: string;
      label?: string;
      field_type?: string;
      options?: string[];
      required?: boolean;
      sensitive?: boolean;
    };
    const key = (field_key || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!key || !label?.trim()) {
      res.status(400).json({ error: 'Field key and label are required' });
      return;
    }
    const id = `cf_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare(
        `INSERT INTO custom_field_definitions (id, field_key, label, field_type, options_json, required, sensitive, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        id,
        key,
        label.trim(),
        ['text', 'number', 'date', 'select', 'boolean'].includes(field_type || '') ? field_type : 'text',
        JSON.stringify(Array.isArray(options) ? options : []),
        required ? 1 : 0,
        sensitive ? 1 : 0,
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Custom field key already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FIELD_CREATED',
      resourceType: 'custom_field',
      resourceId: id,
      ipAddress: req.ip,
      details: { field_key: key, label },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/custom-fields/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id, field_key FROM custom_field_definitions WHERE id = ?').get(req.params['id']) as
      | { id: string; field_key: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Custom field not found' });
      return;
    }
    const { label, field_type, options, required, sensitive } = req.body as {
      label?: string;
      field_type?: string;
      options?: string[];
      required?: boolean;
      sensitive?: boolean;
    };
    if (!label?.trim()) {
      res.status(400).json({ error: 'Field label is required' });
      return;
    }
    db.prepare(
      `UPDATE custom_field_definitions
       SET label = ?, field_type = ?, options_json = ?, required = ?, sensitive = ?
       WHERE id = ?`,
    ).run(
      label.trim(),
      ['text', 'number', 'date', 'select', 'boolean'].includes(field_type || '') ? field_type : 'text',
      JSON.stringify(Array.isArray(options) ? options : []),
      required ? 1 : 0,
      sensitive ? 1 : 0,
      existing.id,
    );
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FIELD_UPDATED',
      resourceType: 'custom_field',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { field_key: existing.field_key, label: label.trim() },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/custom-fields/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM custom_field_definitions WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FIELD_DELETED',
      resourceType: 'custom_field',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Record Association Types CRUD
  app.post('/api/admin/association-types', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, label, target_kind, description } = req.body as {
      code?: string;
      label?: string;
      target_kind?: string;
      description?: string;
    };
    if (!code?.trim() || !label?.trim()) {
      res.status(400).json({ error: 'Association code and label are required' });
      return;
    }
    const id = `at_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare(
        'INSERT INTO association_types (id, code, label, target_kind, description, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        code.trim().toUpperCase(),
        label.trim(),
        ['employee', 'asset', 'project', 'external'].includes(target_kind || '') ? target_kind : 'employee',
        description?.trim() || '',
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Association type code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ASSOCIATION_TYPE_CREATED',
      resourceType: 'association_type',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), label: label.trim() },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/association-types/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id FROM association_types WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Association type not found' });
      return;
    }
    const { code, label, target_kind, description } = req.body as {
      code?: string;
      label?: string;
      target_kind?: string;
      description?: string;
    };
    if (!code?.trim() || !label?.trim()) {
      res.status(400).json({ error: 'Association code and label are required' });
      return;
    }
    try {
      db.prepare('UPDATE association_types SET code = ?, label = ?, target_kind = ?, description = ? WHERE id = ?').run(
        code.trim().toUpperCase(),
        label.trim(),
        ['employee', 'asset', 'project', 'external'].includes(target_kind || '') ? target_kind : 'employee',
        description?.trim() || '',
        req.params['id'],
      );
    } catch {
      res.status(409).json({ error: 'Association type code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ASSOCIATION_TYPE_UPDATED',
      resourceType: 'association_type',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), label: label.trim() },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/association-types/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM association_types WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ASSOCIATION_TYPE_DELETED',
      resourceType: 'association_type',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Pay Grades / Salary Tables CRUD
  app.post('/api/admin/pay-grades', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, title, pay_basis, min_rate, mid_rate, max_rate, steps } = req.body as {
      code?: string;
      title?: string;
      pay_basis?: string;
      min_rate?: number;
      mid_rate?: number;
      max_rate?: number;
      steps?: Array<{ step: number; rate: number }>;
    };
    if (!code?.trim() || !title?.trim()) {
      res.status(400).json({ error: 'Pay grade code and title are required' });
      return;
    }
    const resolvedBasis = pay_basis === 'hourly' ? 'hourly' : pay_basis === 'unpaid' ? 'unpaid' : 'salary';
    const id = `pg_${crypto.randomBytes(6).toString('hex')}`;
    const minVal = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(min_rate) || 0);
    const midVal = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(mid_rate) || 0);
    const maxVal = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(max_rate) || 0);
    try {
      db.prepare(
        `INSERT INTO pay_grades (id, code, title, pay_basis, min_rate, mid_rate, max_rate, steps_json, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(
        id,
        code.trim().toUpperCase(),
        title.trim(),
        resolvedBasis,
        minVal,
        midVal,
        maxVal,
        JSON.stringify(Array.isArray(steps) ? steps : []),
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Pay grade code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAY_GRADE_CREATED',
      resourceType: 'pay_grade',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), pay_basis: resolvedBasis },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/pay-grades/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id FROM pay_grades WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Pay grade not found' });
      return;
    }
    const { code, title, pay_basis, min_rate, mid_rate, max_rate, steps, active } = req.body as {
      code?: string;
      title?: string;
      pay_basis?: string;
      min_rate?: number;
      mid_rate?: number;
      max_rate?: number;
      steps?: Array<{ step: number; rate: number }>;
      active?: boolean;
    };
    if (!code?.trim() || !title?.trim()) {
      res.status(400).json({ error: 'Pay grade code and title are required' });
      return;
    }
    const resolvedBasis = pay_basis === 'hourly' ? 'hourly' : pay_basis === 'unpaid' ? 'unpaid' : 'salary';
    const minVal = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(min_rate) || 0);
    const midVal = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(mid_rate) || 0);
    const maxVal = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(max_rate) || 0);
    try {
      db.prepare(
        `UPDATE pay_grades
         SET code = ?, title = ?, pay_basis = ?, min_rate = ?, mid_rate = ?, max_rate = ?, steps_json = ?, active = COALESCE(?, active)
         WHERE id = ?`,
      ).run(
        code.trim().toUpperCase(),
        title.trim(),
        resolvedBasis,
        minVal,
        midVal,
        maxVal,
        JSON.stringify(Array.isArray(steps) ? steps : []),
        active === undefined ? null : active ? 1 : 0,
        req.params['id'],
      );
    } catch {
      res.status(409).json({ error: 'Pay grade code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAY_GRADE_UPDATED',
      resourceType: 'pay_grade',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), pay_basis: resolvedBasis },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/pay-grades/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM pay_grades WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAY_GRADE_DELETED',
      resourceType: 'pay_grade',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Job Titles CRUD (creation allowed for Admin, HR directory writers, and Recruiters for quick-add standardization)
  app.post('/api/admin/job-titles', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const canCreateJobTitle =
      perms.includes('admin:config') || perms.includes('directory:write') || perms.includes('recruiting:post');
    if (!canCreateJobTitle) {
      res.status(403).json({ error: 'Insufficient permissions to add job titles' });
      return;
    }
    const { code, title, department_id, pay_grade_id } = req.body as {
      code?: string;
      title?: string;
      department_id?: string;
      pay_grade_id?: string;
    };
    const cleanTitle = (title || '').trim();
    if (!cleanTitle) {
      res.status(400).json({ error: 'Job title is required' });
      return;
    }

    // Auto-generate a unique uppercase code when omitted (e.g. from inline Quick-Add)
    let resolvedCode = (code || '').trim().toUpperCase();
    if (!resolvedCode) {
      const words = cleanTitle.replace(/[^a-zA-Z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
      const baseCode =
        words.length >= 2
          ? words
              .slice(0, 4)
              .map((w) => w.slice(0, 3).toUpperCase())
              .join('-')
          : (words[0] || 'TITLE').slice(0, 10).toUpperCase();
      resolvedCode = baseCode;
      let suffix = 2;
      while (db.prepare('SELECT id FROM job_titles WHERE code = ?').get(resolvedCode)) {
        resolvedCode = `${baseCode}-${suffix}`;
        suffix += 1;
      }
    }

    const id = `jt_${crypto.randomBytes(6).toString('hex')}`;
    try {
      db.prepare(
        `INSERT INTO job_titles (id, code, title, department_id, pay_grade_id, active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      ).run(id, resolvedCode, cleanTitle, department_id || null, pay_grade_id || null, new Date().toISOString());
    } catch {
      res.status(409).json({ error: 'Job title code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_TITLE_CREATED',
      resourceType: 'job_title',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: resolvedCode, title: cleanTitle },
    });
    res.status(201).json({
      id,
      code: resolvedCode,
      title: cleanTitle,
      department_id: department_id || null,
      pay_grade_id: pay_grade_id || null,
      active: 1,
    });
  });

  app.put('/api/admin/job-titles/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id, title FROM job_titles WHERE id = ?').get(req.params['id']) as
      | { id: string; title: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Job title not found' });
      return;
    }
    const { code, title, department_id, pay_grade_id, active, sync_employees } = req.body as {
      code?: string;
      title?: string;
      department_id?: string | null;
      pay_grade_id?: string | null;
      active?: boolean;
      sync_employees?: boolean;
    };
    if (!code?.trim() || !title?.trim()) {
      res.status(400).json({ error: 'Job title code and title are required' });
      return;
    }
    const cleanTitle = title.trim();
    try {
      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE job_titles
           SET code = ?, title = ?, department_id = ?, pay_grade_id = ?, active = COALESCE(?, active)
           WHERE id = ?`,
        ).run(
          code.trim().toUpperCase(),
          cleanTitle,
          department_id || null,
          pay_grade_id || null,
          active === undefined ? null : active ? 1 : 0,
          existing.id,
        );
        if (sync_employees && existing.title !== cleanTitle) {
          db.prepare('UPDATE employees SET job_title = ?, updated_at = ? WHERE job_title = ?').run(
            cleanTitle,
            new Date().toISOString(),
            existing.title,
          );
        }
      });
      tx();
    } catch {
      res.status(409).json({ error: 'Job title code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_TITLE_UPDATED',
      resourceType: 'job_title',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), old_title: existing.title, title: cleanTitle, sync_employees: Boolean(sync_employees) },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/job-titles/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM job_titles WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_TITLE_DELETED',
      resourceType: 'job_title',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Position Descriptions CRUD
  app.post('/api/admin/position-descriptions', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, title, job_title_id, flsa_status, summary, responsibilities, qualifications } = req.body as {
      code?: string;
      title?: string;
      job_title_id?: string;
      flsa_status?: string;
      summary?: string;
      responsibilities?: string;
      qualifications?: string;
    };
    if (!code?.trim() || !title?.trim()) {
      res.status(400).json({ error: 'Position code and title are required' });
      return;
    }
    const id = `pd_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const flsa = flsa_status === 'non_exempt' ? 'non_exempt' : flsa_status === 'unpaid' ? 'unpaid' : 'exempt';
    try {
      db.prepare(
        `INSERT INTO position_descriptions (id, code, title, job_title_id, flsa_status, summary, responsibilities, qualifications, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        code.trim().toUpperCase(),
        title.trim(),
        job_title_id || null,
        flsa,
        summary?.trim() || '',
        responsibilities?.trim() || '',
        qualifications?.trim() || '',
        now,
        now,
      );
    } catch {
      res.status(409).json({ error: 'Position description code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'POSITION_DESCRIPTION_CREATED',
      resourceType: 'position_description',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), title: title.trim() },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/position-descriptions/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { title, job_title_id, flsa_status, summary, responsibilities, qualifications } = req.body as {
      title?: string;
      job_title_id?: string | null;
      flsa_status?: string;
      summary?: string;
      responsibilities?: string;
      qualifications?: string;
    };
    const existing = db.prepare('SELECT id FROM position_descriptions WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Position description not found' });
      return;
    }
    const flsa = flsa_status === 'non_exempt' ? 'non_exempt' : flsa_status === 'unpaid' ? 'unpaid' : 'exempt';
    db.prepare(
      `UPDATE position_descriptions
       SET title = COALESCE(?, title), job_title_id = ?, flsa_status = ?, summary = ?, responsibilities = ?, qualifications = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      title?.trim() || null,
      job_title_id || null,
      flsa,
      summary?.trim() || '',
      responsibilities?.trim() || '',
      qualifications?.trim() || '',
      new Date().toISOString(),
      req.params['id'],
    );
    res.json({ ok: true });
  });

  app.delete('/api/admin/position-descriptions/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM position_descriptions WHERE id = ?').run(req.params['id']);
    res.json({ ok: true });
  });

  // Process / Workflow Template Configurations CRUD
  app.post('/api/admin/workflow-templates', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { workflow_type, name, description, steps, is_default, enforce_sequence } = req.body as {
      workflow_type?: string;
      name?: string;
      description?: string;
      steps?: WorkflowTemplateStep[];
      is_default?: boolean;
      enforce_sequence?: boolean;
    };
    const allowedTypes = ['onboarding', 'position_change', 'termination', 'leave_of_absence', 'job_requisition', 'custom_approval'];
    if (!workflow_type || !allowedTypes.includes(workflow_type) || !name?.trim()) {
      res.status(400).json({ error: 'Valid workflow type and template name are required' });
      return;
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      res.status(400).json({ error: 'At least one workflow step is required' });
      return;
    }
    const allowedRoles = new Set(['employee', 'candidate', 'applicant', 'hr', 'manager', 'it', 'payroll', 'specific_role', 'specific_user']);
    const allowedStepTypes = new Set(['task', 'approval', 'form', 'esign', 'document']);
    const id = `wft_${crypto.randomBytes(6).toString('hex')}`;
    const normalizedSteps = steps.map((s, idx) => ({
      id: s.id?.trim() || `st_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
      title: String(s.title || '').trim(),
      stepType: s.stepType && allowedStepTypes.has(s.stepType) ? s.stepType : 'task',
      assigneeRole: allowedRoles.has(s.assigneeRole) ? s.assigneeRole : 'hr',
      assigneeRoleId: s.assigneeRoleId?.trim() || undefined,
      assigneeUserId: s.assigneeUserId?.trim() || undefined,
      assigneeDisplay: s.assigneeDisplay?.trim() || undefined,
      requiredDocCategory: s.requiredDocCategory?.trim() || undefined,
      requiredFormId: s.requiredFormId?.trim() || undefined,
      letterTemplateId: s.letterTemplateId?.trim() || undefined,
    }));
    const tx = db.transaction(() => {
      if (is_default) {
        db.prepare('UPDATE workflow_templates SET is_default = 0 WHERE workflow_type = ?').run(workflow_type);
      }
      db.prepare(
        `INSERT INTO workflow_templates (id, workflow_type, name, description, steps_json, is_default, enforce_sequence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        workflow_type,
        name.trim(),
        description?.trim() || '',
        JSON.stringify(normalizedSteps),
        is_default ? 1 : 0,
        enforce_sequence ? 1 : 0,
        new Date().toISOString(),
      );
    });
    tx();
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'WORKFLOW_TEMPLATE_CREATED',
      resourceType: 'workflow_template',
      resourceId: id,
      ipAddress: req.ip,
      details: { workflow_type, name: name.trim(), stepCount: normalizedSteps.length },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/workflow-templates/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT * FROM workflow_templates WHERE id = ?').get(req.params['id']) as
      | { id: string; workflow_type: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow template not found' });
      return;
    }
    const { name, description, steps, is_default, enforce_sequence } = req.body as {
      name?: string;
      description?: string;
      steps?: WorkflowTemplateStep[];
      is_default?: boolean;
      enforce_sequence?: boolean;
    };
    const allowedRoles = new Set(['employee', 'candidate', 'applicant', 'hr', 'manager', 'it', 'payroll', 'specific_role', 'specific_user']);
    const allowedStepTypes = new Set(['task', 'approval', 'form', 'esign', 'document']);
    const normalizedSteps = Array.isArray(steps)
      ? steps.map((s, idx) => ({
          id: s.id?.trim() || `st_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
          title: String(s.title || '').trim(),
          stepType: s.stepType && allowedStepTypes.has(s.stepType) ? s.stepType : 'task',
          assigneeRole: allowedRoles.has(s.assigneeRole) ? s.assigneeRole : 'hr',
          assigneeRoleId: s.assigneeRoleId?.trim() || undefined,
          assigneeUserId: s.assigneeUserId?.trim() || undefined,
          assigneeDisplay: s.assigneeDisplay?.trim() || undefined,
          requiredDocCategory: s.requiredDocCategory?.trim() || undefined,
          requiredFormId: s.requiredFormId?.trim() || undefined,
          letterTemplateId: s.letterTemplateId?.trim() || undefined,
        }))
      : null;

    const tx = db.transaction(() => {
      if (is_default) {
        db.prepare('UPDATE workflow_templates SET is_default = 0 WHERE workflow_type = ?').run(existing.workflow_type);
      }
      db.prepare(
        `UPDATE workflow_templates
         SET name = COALESCE(?, name),
             description = COALESCE(?, description),
             steps_json = COALESCE(?, steps_json),
             is_default = COALESCE(?, is_default),
             enforce_sequence = COALESCE(?, enforce_sequence)
         WHERE id = ?`,
      ).run(
        name?.trim() || null,
        description !== undefined ? description.trim() : null,
        normalizedSteps ? JSON.stringify(normalizedSteps) : null,
        is_default !== undefined ? (is_default ? 1 : 0) : null,
        enforce_sequence !== undefined ? (enforce_sequence ? 1 : 0) : null,
        existing.id,
      );
    });
    tx();
    res.json({ ok: true });
  });

  app.delete('/api/admin/workflow-templates/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM workflow_templates WHERE id = ?').run(req.params['id']);
    res.json({ ok: true });
  });

  // Letter & Form Templates CRUD + Merge Endpoint
  app.post('/api/admin/letter-templates', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { code, name, doc_category, body_template } = req.body as {
      code?: string;
      name?: string;
      doc_category?: string;
      body_template?: string;
    };
    if (!code?.trim() || !name?.trim() || !body_template?.trim()) {
      res.status(400).json({ error: 'Template code, name, and body text are required' });
      return;
    }
    const id = `lt_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    try {
      db.prepare(
        `INSERT INTO letter_templates (id, code, name, doc_category, body_template, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, code.trim().toUpperCase(), name.trim(), doc_category?.trim() || 'Offer / Contract', body_template, now, now);
    } catch {
      res.status(409).json({ error: 'Letter template code already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'LETTER_TEMPLATE_CREATED',
      resourceType: 'letter_template',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), name: name.trim() },
    });
    res.status(201).json({ id });
  });

  app.put('/api/admin/letter-templates/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { name, doc_category, body_template } = req.body as {
      name?: string;
      doc_category?: string;
      body_template?: string;
    };
    const existing = db.prepare('SELECT id FROM letter_templates WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Letter template not found' });
      return;
    }
    db.prepare(
      `UPDATE letter_templates
       SET name = COALESCE(?, name), doc_category = COALESCE(?, doc_category), body_template = COALESCE(?, body_template), updated_at = ?
       WHERE id = ?`,
    ).run(name?.trim() || null, doc_category?.trim() || null, body_template ?? null, new Date().toISOString(), req.params['id']);
    res.json({ ok: true });
  });

  app.delete('/api/admin/letter-templates/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM letter_templates WHERE id = ?').run(req.params['id']);
    res.json({ ok: true });
  });

  app.post('/api/letters/render', requireAuth, (req: AuthenticatedRequest, res) => {
    const { employee_id, template_id, custom_overrides } = req.body as {
      employee_id?: string;
      template_id?: string;
      custom_overrides?: Record<string, string>;
    };
    if (!employee_id || !template_id) {
      res.status(400).json({ error: 'employee_id and template_id are required' });
      return;
    }
    const isSelf = req.authUser?.employee_id === employee_id && req.authUser?.permissions.includes('self:read');
    const canReadDir = req.authUser?.permissions.includes('directory:read') || req.authUser?.permissions.includes('vault:write');
    if (!isSelf && !canReadDir) {
      res.status(403).json({ error: 'Not authorized to generate letters for this employee' });
      return;
    }

    const template = db.prepare('SELECT * FROM letter_templates WHERE id = ?').get(template_id) as
      | { id: string; code: string; name: string; doc_category: string; body_template: string }
      | undefined;
    if (!template) {
      res.status(404).json({ error: 'Letter template not found' });
      return;
    }

    const emp = db
      .prepare(
        `SELECT e.*, d.name AS department_name, cc.code AS cost_center_code, cc.name AS cost_center_name,
                cl.name AS classification_name, cl.pay_basis AS classification_pay_basis,
                m.first_name AS manager_first_name, m.last_name AS manager_last_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN cost_centers cc ON cc.id = e.cost_center_id
         LEFT JOIN classifications cl ON cl.id = e.classification_id
         LEFT JOIN employees m ON m.id = e.manager_id
         WHERE e.id = ?`,
      )
      .get(employee_id) as Record<string, unknown> | undefined;
    if (!emp) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }

    const payProfile = db.prepare('SELECT * FROM payroll_profiles WHERE employee_id = ?').get(employee_id) as
      | { pay_basis: string; rate: number; pay_frequency: string }
      | undefined;
    const company = getSetting<CompanyProfileConfig>('company_profile', {
      name: 'JDM',
      legalName: 'JDM Enterprise',
      state: 'OR',
      feinLast4: '',
      oregonBin: '',
    });

    const payBasis = payProfile?.pay_basis || String(emp['classification_pay_basis'] || 'salary');
    const payRateFormatted =
      payBasis === 'unpaid'
        ? '$0.00 (Unpaid Volunteer)'
        : payProfile
          ? payBasis === 'hourly'
            ? `$${Number(payProfile.rate).toFixed(2)} / hr`
            : `$${Number(payProfile.rate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / yr`
          : 'Not configured';

    const brand = getEffectiveBrandingConfig();
    const tokens: Record<string, string> = {
      today_date: new Date().toISOString().slice(0, 10),
      portal_name: brand.portalName,
      company_tagline: brand.tagline,
      brand_footer: brand.emailFooterText,
      company_name: company.legalName || company.name || 'JDM Enterprise',
      company_short_name: company.name || 'JDM',
      company_state: company.state || 'OR',
      employee_number: String(emp['employee_number'] || ''),
      first_name: String(emp['first_name'] || ''),
      last_name: String(emp['last_name'] || ''),
      full_name: `${String(emp['first_name'] || '')} ${String(emp['last_name'] || '')}`.trim(),
      work_email: String(emp['work_email'] || ''),
      personal_email: String(emp['personal_email'] || ''),
      phone: String(emp['phone'] || ''),
      job_title: String(emp['job_title'] || 'Unassigned'),
      department: String(emp['department_name'] || 'Unassigned'),
      cost_center: emp['cost_center_code'] ? `${emp['cost_center_code']} — ${emp['cost_center_name'] || ''}` : 'Unassigned',
      classification: String(emp['classification_name'] || 'Unassigned'),
      employment_status: String(emp['employment_status'] || 'active'),
      hire_date: String(emp['hire_date'] || 'TBD'),
      termination_date: String(emp['termination_date'] || 'TBD'),
      manager_name: emp['manager_first_name']
        ? `${String(emp['manager_first_name'])} ${String(emp['manager_last_name'] || '')}`.trim()
        : 'Department Lead',
      address: [emp['address_line1'], emp['city'], emp['state'], emp['postal_code']].filter(Boolean).join(', '),
      pay_rate: payRateFormatted,
      pay_basis: payBasis,
      pay_frequency: payProfile?.pay_frequency || 'biweekly',
      ...(custom_overrides || {}),
    };

    const renderedText = template.body_template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
      return tokens[key] !== undefined ? tokens[key] : `[${key}]`;
    });

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'EMPLOYEE_LETTER_GENERATED',
      resourceType: 'letter_template',
      resourceId: template.id,
      ipAddress: req.ip,
      details: { employee_id, template_code: template.code },
    });

    res.json({
      title: `${template.name} — ${tokens['full_name']}`,
      doc_category: template.doc_category,
      rendered_text: renderedText,
      branding: {
        ...brand,
        legalName: company.legalName || company.name || brand.portalName,
      },
    });
  });

  // RBAC Roles & User Role Assignment
  app.post('/api/admin/roles', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { id, name, description, permissions } = req.body as {
      id?: string;
      name?: string;
      description?: string;
      permissions?: Permission[];
    };
    if (!name?.trim() || !Array.isArray(permissions)) {
      res.status(400).json({ error: 'Role name and permissions array are required' });
      return;
    }
    const roleId = (id?.trim() || name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')).replace(/^_+|_+$/g, '');
    if (!roleId) {
      res.status(400).json({ error: 'Valid role identifier required' });
      return;
    }
    try {
      db.prepare(
        'INSERT INTO roles (id, name, description, permissions_json, is_system, created_at) VALUES (?, ?, ?, ?, 0, ?)',
      ).run(roleId, name.trim(), (description || '').trim(), JSON.stringify(permissions), new Date().toISOString());
    } catch {
      res.status(409).json({ error: 'A role with this ID or name already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'RBAC_ROLE_CREATED',
      resourceType: 'role',
      resourceId: roleId,
      ipAddress: req.ip,
      details: { name: name.trim(), permissionCount: permissions.length },
    });
    res.status(201).json({ id: roleId });
  });

  app.put('/api/admin/roles/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { name, description, permissions } = req.body as {
      name?: string;
      description?: string;
      permissions?: Permission[];
    };
    const roleId = req.params['id'];
    if (!Array.isArray(permissions)) {
      res.status(400).json({ error: 'Permissions array required' });
      return;
    }
    const existing = db.prepare('SELECT id FROM roles WHERE id = ?').get(roleId);
    if (!existing) {
      db.prepare(
        'INSERT INTO roles (id, name, description, permissions_json, is_system, created_at) VALUES (?, ?, ?, ?, 0, ?)',
      ).run(roleId, (name || roleId).trim(), (description || '').trim(), JSON.stringify(permissions), new Date().toISOString());
    } else {
      db.prepare('UPDATE roles SET name = COALESCE(?, name), description = COALESCE(?, description), permissions_json = ? WHERE id = ?').run(
        name?.trim() || null,
        description !== undefined ? description.trim() : null,
        JSON.stringify(permissions),
        roleId,
      );
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'RBAC_ROLE_UPDATED',
      resourceType: 'role',
      resourceId: roleId,
      ipAddress: req.ip,
      details: { permissionCount: permissions.length },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/roles/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const role = db.prepare('SELECT id, is_system FROM roles WHERE id = ?').get(req.params['id']) as
      | { id: string; is_system: number }
      | undefined;
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }
    if (role.is_system) {
      res.status(400).json({ error: 'Built-in system roles cannot be deleted' });
      return;
    }
    const assignedUsers = (db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE role_id = ?').get(role.id) as { cnt: number }).cnt;
    if (assignedUsers > 0) {
      res.status(400).json({ error: `Cannot delete role while ${assignedUsers} user account(s) are assigned to it` });
      return;
    }
    db.prepare('DELETE FROM roles WHERE id = ?').run(role.id);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'RBAC_ROLE_DELETED',
      resourceType: 'role',
      resourceId: role.id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/users', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { email, display_name, password, role_id, employee_id } = req.body as {
      email?: string;
      display_name?: string;
      password?: string;
      role_id?: string;
      employee_id?: string;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail.includes('@') || !display_name?.trim() || !password || password.length < 10 || !role_id) {
      res.status(400).json({ error: 'Email, display name, password (min 10 chars), and role are required' });
      return;
    }
    const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
    try {
      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, role_id, employee_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
      ).run(userId, cleanEmail, display_name.trim(), hashPassword(password), role_id, employee_id || null, new Date().toISOString());
    } catch {
      res.status(409).json({ error: 'User with this email already exists' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'USER_ACCOUNT_CREATED',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: req.ip,
      details: { email: cleanEmail, role_id },
    });
    res.status(201).json({ id: userId });
  });

  app.patch('/api/admin/users/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { display_name, email, role_id, status, employee_id, new_password } = req.body as {
      display_name?: string;
      email?: string;
      role_id?: string;
      status?: string;
      employee_id?: string | null;
      new_password?: string;
    };
    const existing = db
      .prepare('SELECT id, email, display_name, role_id, status, employee_id FROM users WHERE id = ?')
      .get(req.params['id']) as
      | { id: string; email: string; display_name: string; role_id: string; status: string; employee_id: string | null }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const nextRoleId = role_id || existing.role_id;
    const nextStatus = status || existing.status;
    if (existing.role_id === 'super_admin' && (nextRoleId !== 'super_admin' || nextStatus !== 'active')) {
      const otherAdmins = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role_id = 'super_admin' AND status = 'active' AND id != ?")
          .get(existing.id) as { cnt: number }
      ).cnt;
      if (otherAdmins === 0) {
        res.status(400).json({ error: 'Cannot demote or deactivate the last active Super Admin account' });
        return;
      }
    }

    const nextEmail = email !== undefined ? email.trim().toLowerCase() : existing.email;
    if (!nextEmail || !nextEmail.includes('@')) {
      res.status(400).json({ error: 'Valid email address is required' });
      return;
    }
    const nextName = display_name !== undefined ? display_name.trim() : existing.display_name;
    if (!nextName) {
      res.status(400).json({ error: 'Display name is required' });
      return;
    }
    if (new_password !== undefined && new_password.length > 0 && new_password.length < 10) {
      res.status(400).json({ error: 'New password must be at least 10 characters' });
      return;
    }

    const nextEmpId = employee_id === undefined ? existing.employee_id : employee_id || null;

    try {
      db.prepare(
        `UPDATE users
         SET display_name = ?, email = ?, role_id = ?, status = ?, employee_id = ?
         WHERE id = ?`,
      ).run(nextName, nextEmail, nextRoleId, nextStatus, nextEmpId, existing.id);

      if (new_password && new_password.length >= 10) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(new_password), existing.id);
      }
      if (nextStatus !== 'active') {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
      }
    } catch {
      res.status(409).json({ error: 'Another user account already uses that email address' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'USER_ACCESS_UPDATED',
      resourceType: 'user',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: {
        email: nextEmail,
        role_id: nextRoleId,
        status: nextStatus,
        employee_id: nextEmpId,
        password_reset: Boolean(new_password && new_password.length >= 10),
      },
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/users/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const targetId = req.params['id'];
    if (targetId === req.authUser?.id || targetId === req.authUser?.impersonated_by?.id) {
      res.status(400).json({ error: 'Cannot delete your own active administrator account' });
      return;
    }
    const existing = db.prepare('SELECT id, email, role_id FROM users WHERE id = ?').get(targetId) as
      | { id: string; email: string; role_id: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    if (existing.role_id === 'super_admin') {
      const otherAdmins = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role_id = 'super_admin' AND status = 'active' AND id != ?")
          .get(existing.id) as { cnt: number }
      ).cnt;
      if (otherAdmins === 0) {
        res.status(400).json({ error: 'Cannot delete the last active Super Admin account' });
        return;
      }
    }
    db.prepare('DELETE FROM sessions WHERE user_id = ? OR impersonated_by_user_id = ?').run(existing.id, existing.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(existing.id);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'USER_ACCOUNT_DELETED',
      resourceType: 'user',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { email: existing.email },
    });
    res.json({ ok: true });
  });

  app.put('/api/admin/applicant-portal', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const { requireEmailVerification } = (req.body || {}) as { requireEmailVerification?: boolean };
    const cfg: ApplicantPortalConfig = {
      requireEmailVerification: Boolean(requireEmailVerification),
    };
    setSetting('applicant_portal_config', cfg);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'APPLICANT_PORTAL_CONFIG_UPDATED',
      resourceType: 'system_setting',
      resourceId: 'applicant_portal_config',
      ipAddress: req.ip,
      details: cfg as unknown as Record<string, unknown>,
    });
    res.json(cfg);
  });

  app.post('/api/admin/users/:id/verify-email', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id, email FROM users WHERE id = ?').get(req.params['id']) as
      | { id: string; email: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    db.prepare(
      `UPDATE users
       SET email_verified = 1, verification_token_hash = NULL, verification_expires_at = NULL
       WHERE id = ?`,
    ).run(existing.id);

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ADMIN_USER_EMAIL_VERIFIED',
      resourceType: 'user',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { email: existing.email },
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/users/:id/resend-verification', requireAuth, requirePermission('admin:config'), async (req: AuthenticatedRequest, res) => {
    const existing = db
      .prepare('SELECT id, email, display_name, email_verified FROM users WHERE id = ?')
      .get(req.params['id']) as
      | { id: string; email: string; display_name: string; email_verified: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const rawToken = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      `UPDATE users
       SET email_verified = 0, verification_token_hash = ?, verification_expires_at = ?, verification_sent_at = ?
       WHERE id = ?`,
    ).run(sha256Hex(rawToken), expiresAt, now, existing.id);

    const verifyUrl = `${getAppUrl()}/jobs?verify=${encodeURIComponent(rawToken)}`;
    const emailRes = await sendApplicantVerificationEmail({
      to: existing.email,
      displayName: existing.display_name,
      verifyUrl,
      expiresAt,
    });

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ADMIN_VERIFICATION_EMAIL_RESENT',
      resourceType: 'user',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { email: existing.email, sent: emailRes.sent },
    });

    if (!emailRes.sent) {
      res.status(400).json({ error: emailRes.error || 'SMTP delivery failed', verifyUrl });
      return;
    }
    res.json({ ok: true, verifyUrl });
  });

  // Okta & SCIM Configuration under Admin
  app.put('/api/admin/okta', requireAuth, requirePermission('integrations:manage'), (req: AuthenticatedRequest, res) => {
    const { issuer, clientId, clientSecret, enabled, autoProvision, defaultRoleId } = req.body as {
      issuer?: string;
      clientId?: string;
      clientSecret?: string;
      enabled?: boolean;
      autoProvision?: boolean;
      defaultRoleId?: string;
    };

    const current = getSetting<OktaConfigStored>('okta_config', {
      issuer: '',
      clientId: '',
      clientSecretEnc: '',
      enabled: false,
      autoProvision: true,
      defaultRoleId: 'employee',
    });

    const cleanIssuer = (issuer ?? current.issuer).trim().replace(/\/+$/, '');
    if (cleanIssuer) {
      try {
        validateExternalHttpsUrl(cleanIssuer);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Okta Issuer URL' });
        return;
      }
    }

    const updated: OktaConfigStored = {
      issuer: cleanIssuer,
      clientId: (clientId ?? current.clientId).trim(),
      clientSecretEnc:
        clientSecret && clientSecret.trim() ? encryptField(clientSecret.trim()) : current.clientSecretEnc,
      enabled: Boolean(enabled),
      autoProvision: autoProvision !== false,
      defaultRoleId: defaultRoleId || current.defaultRoleId || 'employee',
    };

    setSetting('okta_config', updated);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'OKTA_CONFIG_UPDATED',
      resourceType: 'integration',
      resourceId: 'okta_oidc',
      ipAddress: req.ip,
      details: { issuer: updated.issuer, enabled: updated.enabled, autoProvision: updated.autoProvision },
    });

    res.json({ ok: true });
  });

  app.post('/api/admin/okta/test', requireAuth, requirePermission('integrations:manage'), async (req: AuthenticatedRequest, res) => {
    const okta = getEffectiveOktaConfig();
    if (!okta.issuer) {
      res.status(400).json({ error: 'Configure an Okta Issuer URL first' });
      return;
    }
    try {
      const parsed = validateExternalHttpsUrl(`${okta.issuer}/.well-known/openid-configuration`);
      const resp = await fetch(parsed.toString(), { headers: { Accept: 'application/json' } });
      if (!resp.ok) {
        res.status(400).json({ ok: false, error: `Discovery endpoint returned HTTP ${resp.status}` });
        return;
      }
      const doc = (await resp.json()) as {
        issuer?: string;
        authorization_endpoint?: string;
        token_endpoint?: string;
        userinfo_endpoint?: string;
      };
      writeAuditLog({
        actorUserId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        actorRole: req.authUser?.role_name,
        action: 'OKTA_DISCOVERY_TESTED',
        resourceType: 'integration',
        resourceId: 'okta_oidc',
        ipAddress: req.ip,
        details: { issuer: doc.issuer },
      });
      res.json({
        ok: true,
        issuer: doc.issuer,
        authorization_endpoint: doc.authorization_endpoint,
        token_endpoint: doc.token_endpoint,
        userinfo_endpoint: doc.userinfo_endpoint,
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Discovery test failed' });
    }
  });

  app.put('/api/admin/scim-mappings', requireAuth, requirePermission('integrations:manage'), (req: AuthenticatedRequest, res) => {
    const { mappings } = req.body as { mappings?: ScimAttributeMapping[] };
    if (!Array.isArray(mappings)) {
      res.status(400).json({ error: 'Mappings array required' });
      return;
    }
    setSetting('scim_attribute_mappings', mappings);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'SCIM_MAPPINGS_UPDATED',
      resourceType: 'integration',
      resourceId: 'scim_v2',
      ipAddress: req.ip,
      details: { count: mappings.length },
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/scim-tokens', requireAuth, requirePermission('integrations:manage'), (req: AuthenticatedRequest, res) => {
    const { name } = req.body as { name?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Token label is required' });
      return;
    }
    const rawToken = `jdm_scim_${crypto.randomBytes(24).toString('hex')}`;
    const id = `scim_${crypto.randomBytes(6).toString('hex')}`;
    const prefix = rawToken.slice(0, 16);
    const hash = sha256Hex(rawToken);
    db.prepare(
      `INSERT INTO scim_tokens (id, name, token_prefix, token_hash, scopes_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, name.trim(), prefix, hash, JSON.stringify(['Users:read', 'Users:write', 'Groups:read']), req.authUser?.email || null, new Date().toISOString());

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'SCIM_TOKEN_CREATED',
      resourceType: 'scim_token',
      resourceId: id,
      ipAddress: req.ip,
      details: { name: name.trim(), prefix },
    });

    res.status(201).json({ id, name: name.trim(), token: rawToken, token_prefix: prefix });
  });

  app.delete('/api/admin/scim-tokens/:id', requireAuth, requirePermission('integrations:manage'), (req: AuthenticatedRequest, res) => {
    db.prepare('UPDATE scim_tokens SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'SCIM_TOKEN_REVOKED',
      resourceType: 'scim_token',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Account Setup & Onboarding Invitation Links
  app.get('/api/admin/invites', requireAuth, (req: AuthenticatedRequest, res) => {
    const canManage =
      req.authUser?.permissions.includes('admin:config') || req.authUser?.permissions.includes('directory:write');
    if (!canManage) {
      res.status(403).json({ error: 'Insufficient permissions to view account invitation links' });
      return;
    }
    const rows = db
      .prepare(
        `SELECT i.id, i.email, i.display_name, i.role_id, i.employee_id, i.workflow_id,
                i.expires_at, i.used_at, i.revoked_at, i.invited_by_email, i.email_status, i.email_error, i.created_at,
                r.name AS role_name
         FROM account_invites i
         LEFT JOIN roles r ON r.id = i.role_id
         ORDER BY i.created_at DESC
         LIMIT 200`,
      )
      .all();
    res.json(rows);
  });

  app.post('/api/admin/invites', requireAuth, async (req: AuthenticatedRequest, res) => {
    const hasAdmin = Boolean(req.authUser?.permissions.includes('admin:config'));
    const hasDirWrite = Boolean(req.authUser?.permissions.includes('directory:write'));
    if (!hasAdmin && !hasDirWrite) {
      res.status(403).json({ error: 'Insufficient permissions to issue account setup links' });
      return;
    }

    const { email, display_name, role_id, employee_id, workflow_id, expires_in_days, send_email } = req.body as {
      email?: string;
      display_name?: string;
      role_id?: string;
      employee_id?: string;
      workflow_id?: string;
      expires_in_days?: number;
      send_email?: boolean;
    };

    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanName = (display_name || '').trim();
    const targetRoleId = (role_id || 'employee').trim();

    if (!cleanEmail.includes('@') || !cleanName) {
      res.status(400).json({ error: 'Valid email address and full name are required' });
      return;
    }
    if (!hasAdmin && targetRoleId !== 'candidate' && targetRoleId !== 'employee') {
      res.status(403).json({ error: 'Only administrators may issue invitations for elevated roles' });
      return;
    }

    const roleExists = db.prepare('SELECT id FROM roles WHERE id = ?').get(targetRoleId);
    if (!roleExists) {
      res.status(400).json({ error: 'Specified role does not exist' });
      return;
    }

    const issued = await issueAccountInvite({
      email: cleanEmail,
      displayName: cleanName,
      roleId: targetRoleId,
      employeeId: employee_id || null,
      workflowId: workflow_id || null,
      expiresInDays: expires_in_days ?? 7,
      sendEmail: send_email !== false,
      actor: req.authUser,
      ipAddress: req.ip,
    });

    res.status(201).json({
      id: issued.id,
      email: cleanEmail,
      role_id: targetRoleId,
      inviteUrl: issued.inviteUrl,
      expires_at: issued.expiresAt,
      email_status: issued.emailStatus,
      email_error: issued.emailError,
    });
  });

  app.post('/api/admin/invites/:id/resend', requireAuth, async (req: AuthenticatedRequest, res) => {
    const canManage =
      req.authUser?.permissions.includes('admin:config') || req.authUser?.permissions.includes('directory:write');
    if (!canManage) {
      res.status(403).json({ error: 'Insufficient permissions to resend invitations' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT i.*, r.name AS role_name
         FROM account_invites i
         LEFT JOIN roles r ON r.id = i.role_id
         WHERE i.id = ?`,
      )
      .get(req.params['id']) as
      | {
          id: string;
          email: string;
          display_name: string;
          role_id: string;
          role_name: string | null;
          used_at: string | null;
          revoked_at: string | null;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Invitation not found' });
      return;
    }
    if (existing.used_at || existing.revoked_at) {
      res.status(400).json({ error: 'Cannot resend an invitation that has already been used or revoked' });
      return;
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const inviteUrl = `${getAppUrl()}/?invite=${rawToken}`;

    db.prepare('UPDATE account_invites SET token_hash = ?, expires_at = ? WHERE id = ?').run(
      tokenHash,
      expiresAt,
      existing.id,
    );

    let emailStatus: 'sent' | 'failed' | 'not_sent' = 'not_sent';
    let emailError: string | null = null;
    const smtpCfg = getEffectiveSmtpConfig();
    if (smtpCfg.enabled) {
      const mailRes = await sendAccountInviteEmail({
        to: existing.email,
        displayName: existing.display_name,
        inviteUrl,
        expiresAt,
        roleName: existing.role_name || existing.role_id,
        invitedBy: req.authUser?.email || null,
      });
      if (mailRes.sent) {
        emailStatus = 'sent';
      } else {
        emailStatus = 'failed';
        emailError = mailRes.error || 'SMTP delivery failed';
      }
      db.prepare('UPDATE account_invites SET email_status = ?, email_error = ? WHERE id = ?').run(
        emailStatus,
        emailError,
        existing.id,
      );
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ACCOUNT_INVITE_RESENT',
      resourceType: 'account_invite',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { email: existing.email, emailStatus },
    });

    res.json({
      id: existing.id,
      inviteUrl,
      expires_at: expiresAt,
      email_status: emailStatus,
      email_error: emailError,
    });
  });

  app.delete('/api/admin/invites/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const canManage =
      req.authUser?.permissions.includes('admin:config') || req.authUser?.permissions.includes('directory:write');
    if (!canManage) {
      res.status(403).json({ error: 'Insufficient permissions to revoke invitations' });
      return;
    }
    const info = db
      .prepare('UPDATE account_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL')
      .run(new Date().toISOString(), req.params['id']);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Active pending invitation not found' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ACCOUNT_INVITE_REVOKED',
      resourceType: 'account_invite',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // SMTP Email Connector Configuration & Testing
  app.get('/api/admin/smtp', requireAuth, requirePermission('integrations:manage'), (_req, res) => {
    const smtp = getEffectiveSmtpConfig();
    res.json({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      username: smtp.username,
      passwordConfigured: Boolean(smtp.password),
      fromName: smtp.fromName,
      fromEmail: smtp.fromEmail,
      replyTo: smtp.replyTo,
      enabled: smtp.enabled,
      fromEnv: smtp.fromEnv,
    });
  });

  app.put('/api/admin/smtp', requireAuth, requirePermission('integrations:manage'), (req: AuthenticatedRequest, res) => {
    const { host, port, secure, username, password, fromName, fromEmail, replyTo, enabled } = req.body as {
      host?: string;
      port?: number;
      secure?: boolean;
      username?: string;
      password?: string;
      fromName?: string;
      fromEmail?: string;
      replyTo?: string;
      enabled?: boolean;
    };

    const current = getSetting<SmtpConfigStored>('smtp_config', {
      host: '',
      port: 587,
      secure: false,
      username: '',
      passwordEnc: '',
      fromName: 'JDM HRIS',
      fromEmail: '',
      replyTo: '',
      enabled: false,
    });

    const cleanHost = (host ?? current.host).trim();
    if (cleanHost && /[\s\r\n]/.test(cleanHost)) {
      res.status(400).json({ error: 'Invalid SMTP host format' });
      return;
    }
    const cleanPort = Number(port ?? current.port);
    if (!Number.isFinite(cleanPort) || cleanPort < 1 || cleanPort > 65535) {
      res.status(400).json({ error: 'SMTP port must be between 1 and 65535' });
      return;
    }
    const cleanFromEmail = (fromEmail ?? current.fromEmail).trim();
    if (cleanFromEmail && !cleanFromEmail.includes('@')) {
      res.status(400).json({ error: 'Valid From Email address is required' });
      return;
    }
    const cleanReplyTo = (replyTo ?? current.replyTo).trim();
    if (cleanReplyTo && !cleanReplyTo.includes('@')) {
      res.status(400).json({ error: 'Reply-To must be a valid email address' });
      return;
    }

    const updated: SmtpConfigStored = {
      host: cleanHost,
      port: Math.floor(cleanPort),
      secure: Boolean(secure ?? current.secure),
      username: (username ?? current.username).trim(),
      passwordEnc: password && password.trim() ? encryptField(password.trim()) : current.passwordEnc,
      fromName: (fromName ?? current.fromName).trim() || 'JDM HRIS',
      fromEmail: cleanFromEmail,
      replyTo: cleanReplyTo,
      enabled: Boolean(enabled),
    };

    setSetting('smtp_config', updated);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'SMTP_CONFIG_UPDATED',
      resourceType: 'integration',
      resourceId: 'smtp_connector',
      ipAddress: req.ip,
      details: { host: updated.host, port: updated.port, secure: updated.secure, enabled: updated.enabled },
    });

    res.json({ ok: true });
  });

  app.post('/api/admin/smtp/test', requireAuth, requirePermission('integrations:manage'), async (req: AuthenticatedRequest, res) => {
    const { testRecipient } = (req.body || {}) as { testRecipient?: string };
    const result = await testSmtpConnectionAndSend(testRecipient);

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'SMTP_CONNECTOR_TESTED',
      resourceType: 'integration',
      resourceId: 'smtp_connector',
      ipAddress: req.ip,
      details: { ok: result.ok, verified: result.verified, sentTestEmail: result.sentTestEmail },
    });

    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // Security Audit Logs
  app.get('/api/admin/audit-logs', requireAuth, requirePermission('audit:read'), (req, res) => {
    const search = typeof req.query['q'] === 'string' ? req.query['q'].trim().toLowerCase() : '';
    const rows = search
      ? db
          .prepare(
            `SELECT * FROM audit_logs
             WHERE LOWER(COALESCE(actor_email, '')) LIKE ? OR LOWER(action) LIKE ? OR LOWER(resource_type) LIKE ?
             ORDER BY created_at DESC LIMIT 250`,
          )
          .all(`%${search}%`, `%${search}%`, `%${search}%`)
      : db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 250').all();
    res.json(rows);
  });
}
