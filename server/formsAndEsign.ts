import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Express, NextFunction, Response } from 'express';
import { type AuthenticatedRequest, getAppUrl, requireAuth } from './auth.ts';
import {
  decryptField,
  encryptBuffer,
  encryptField,
  getSessionSecret,
  resolveVaultPath,
  sha256Hex,
} from './crypto.ts';
import { db, getEffectiveBrandingConfig, getSetting, VAULT_DIR, writeAuditLog } from './db.ts';
import { getEffectiveSmtpConfig, sendEsignNotificationEmail } from './mailer.ts';
import type { CompanyProfileConfig, FormFieldDef, WorkflowStep, WorkflowTemplateStep } from './types.ts';

function canManageFormsOrAdmin(req: AuthenticatedRequest): boolean {
  const perms = req.authUser?.permissions || [];
  return perms.includes('forms:manage') || perms.includes('admin:config');
}

function canManageEsign(req: AuthenticatedRequest): boolean {
  const perms = req.authUser?.permissions || [];
  return perms.includes('esign:manage') || perms.includes('vault:verify') || perms.includes('admin:config');
}

function requireFormManage(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!canManageFormsOrAdmin(req)) {
    res.status(403).json({ error: 'Insufficient permissions (forms:manage)' });
    return;
  }
  next();
}

function requireEsignManage(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!canManageEsign(req)) {
    res.status(403).json({ error: 'Insufficient permissions (esign:manage)' });
    return;
  }
  next();
}

export function validateSignatureDataUrl(dataUrl: string | undefined): string {
  const trimmed = (dataUrl || '').trim();
  if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    throw new Error('Signature image must be a valid PNG or JPEG data URL');
  }
  if (trimmed.length > 700_000) {
    throw new Error('Signature image exceeds maximum allowed size');
  }
  return trimmed;
}

export function computeEsignSealHmac(params: {
  id: string;
  payloadSha256: string;
  signerEmail: string;
  signedName: string;
  signedAt: string;
  signatureImageHash: string;
}): string {
  const canonical = [
    params.id,
    params.payloadSha256,
    params.signerEmail.toLowerCase(),
    params.signedName,
    params.signedAt,
    params.signatureImageHash,
  ].join('|');
  return crypto.createHmac('sha256', getSessionSecret()).update(canonical, 'utf8').digest('hex');
}

export function storeSignedDocumentInVault(params: {
  employeeId: string;
  workflowId?: string | null;
  title: string;
  docCategory: string;
  documentText: string;
  signedName: string;
  signerEmail: string;
  signedAt: string;
  esignId: string;
  payloadSha256: string;
  sealHmac: string;
}): string {
  const certificateText = `${params.documentText}

------------------------------------------------------------------------
ELECTRONIC SIGNATURE CERTIFICATE (JDM HRIS)
E-Sign Record ID: ${params.esignId}
Signed By:        ${params.signedName} <${params.signerEmail}>
Signed At (UTC):  ${params.signedAt}
Document SHA-256: ${params.payloadSha256}
Cryptographic Seal (HMAC-SHA256): ${params.sealHmac}
------------------------------------------------------------------------
`;
  const rawBuffer = Buffer.from(certificateText, 'utf8');
  const docId = `doc_${crypto.randomBytes(8).toString('hex')}`;
  const storageKey = `${docId}.enc`;
  const vaultPath = resolveVaultPath(VAULT_DIR, storageKey);
  fs.writeFileSync(vaultPath, encryptBuffer(rawBuffer));
  const checksum = sha256Hex(rawBuffer);
  const safeBase = params.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'signed-document';

  db.prepare(
    `INSERT INTO secure_documents (
      id, employee_id, workflow_id, title, doc_category, original_filename,
      mime_type, size_bytes, storage_key, sha256_checksum, verification_status,
      uploaded_by, verified_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'text/plain', ?, ?, ?, 'verified', ?, ?, ?)`,
  ).run(
    docId,
    params.employeeId,
    params.workflowId || null,
    `${params.title} (Signed)`,
    params.docCategory,
    `${safeBase}-signed.txt`,
    rawBuffer.length,
    storageKey,
    checksum,
    params.signerEmail,
    'e-signature-system',
    params.signedAt,
  );
  return docId;
}

export function createImmediateSignedEsignRecord(params: {
  title: string;
  docCategory: string;
  documentText: string;
  signerUserId: string;
  signerName: string;
  signerEmail: string;
  employeeId?: string | null;
  workflowId?: string | null;
  formSubmissionId?: string | null;
  jobApplicationId?: string | null;
  signatureMode: 'draw' | 'type' | 'upload';
  signedName: string;
  signatureDataUrl: string;
  ipAddress?: string;
  userAgent?: string;
}): { esignId: string; sealHmac: string; vaultDocId: string | null } {
  const cleanDataUrl = validateSignatureDataUrl(params.signatureDataUrl);
  const now = new Date().toISOString();
  const esignId = `esg_${crypto.randomBytes(8).toString('hex')}`;
  const payloadSha256 = sha256Hex(params.documentText);
  const signatureImageHash = sha256Hex(cleanDataUrl);
  const sealHmac = computeEsignSealHmac({
    id: esignId,
    payloadSha256,
    signerEmail: params.signerEmail,
    signedName: params.signedName,
    signedAt: now,
    signatureImageHash,
  });

  let vaultDocId: string | null = null;
  if (params.employeeId) {
    vaultDocId = storeSignedDocumentInVault({
      employeeId: params.employeeId,
      workflowId: params.workflowId,
      title: params.title,
      docCategory: params.docCategory,
      documentText: params.documentText,
      signedName: params.signedName,
      signerEmail: params.signerEmail,
      signedAt: now,
      esignId,
      payloadSha256,
      sealHmac,
    });
  }

  db.prepare(
    `INSERT INTO esign_requests (
      id, title, doc_category, document_text, payload_sha256,
      signer_user_id, signer_name, signer_email, employee_id,
      workflow_id, form_submission_id, job_application_id,
      requested_by_user_id, requested_by_email, status,
      signature_mode, signed_name, signature_image_enc, consent_accepted,
      signed_at, signer_ip, signer_user_agent, seal_hmac, vault_document_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'signed', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    esignId,
    params.title,
    params.docCategory,
    params.documentText,
    payloadSha256,
    params.signerUserId,
    params.signerName,
    params.signerEmail.toLowerCase(),
    params.employeeId || null,
    params.workflowId || null,
    params.formSubmissionId || null,
    params.jobApplicationId || null,
    params.signerUserId,
    params.signerEmail.toLowerCase(),
    params.signatureMode,
    params.signedName,
    encryptField(cleanDataUrl),
    now,
    params.ipAddress || null,
    params.userAgent || null,
    sealHmac,
    vaultDocId,
    now,
    now,
  );

  return { esignId, sealHmac, vaultDocId };
}

export function renderLetterTextForEmployee(templateId: string, employeeId: string): {
  title: string;
  docCategory: string;
  renderedText: string;
} | null {
  const template = db.prepare('SELECT * FROM letter_templates WHERE id = ?').get(templateId) as
    | { id: string; code: string; name: string; doc_category: string; body_template: string }
    | undefined;
  if (!template) return null;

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
    .get(employeeId) as Record<string, unknown> | undefined;
  if (!emp) return null;

  const payProfile = db.prepare('SELECT * FROM payroll_profiles WHERE employee_id = ?').get(employeeId) as
    | { pay_basis: string; rate: number; pay_frequency: string }
    | undefined;

  const company = (() => {
    const row = db.prepare("SELECT value_json FROM system_settings WHERE key = 'company_profile'").get() as
      | { value_json: string }
      | undefined;
    if (row) {
      try {
        return JSON.parse(row.value_json) as CompanyProfileConfig;
      } catch {
        // fallback below
      }
    }
    return { name: 'JDM', legalName: 'JDM Enterprise', state: 'OR', feinLast4: '', oregonBin: '' };
  })();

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
  const fullName = `${String(emp['first_name'] || '')} ${String(emp['last_name'] || '')}`.trim();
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
    full_name: fullName,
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
  };

  const renderedText = template.body_template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    return tokens[key] !== undefined ? tokens[key] : `[${key}]`;
  });

  return {
    title: `${template.name} — ${fullName}`,
    docCategory: template.doc_category,
    renderedText,
  };
}

export function registerFormsAndEsignRoutes(app: Express): void {
  // -------- Custom Forms Builder & Submissions --------
  app.get('/api/forms', requireAuth, (req: AuthenticatedRequest, res) => {
    const includeInactive = canManageFormsOrAdmin(req);
    const rows = includeInactive
      ? db.prepare('SELECT * FROM custom_forms ORDER BY form_type ASC, name ASC').all()
      : db.prepare('SELECT * FROM custom_forms WHERE active = 1 ORDER BY form_type ASC, name ASC').all();

    res.json(
      (rows as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        fields: JSON.parse(String(r['fields_json'] || '[]')) as FormFieldDef[],
      })),
    );
  });

  app.post('/api/forms', requireAuth, requireFormManage, (req: AuthenticatedRequest, res) => {
    const { code, name, form_type, description, fields, requires_signature, signature_statement, workflow_template_id } =
      req.body as {
        code?: string;
        name?: string;
        form_type?: string;
        description?: string;
        fields?: FormFieldDef[];
        requires_signature?: boolean;
        signature_statement?: string;
        workflow_template_id?: string | null;
      };

    if (!code?.trim() || !name?.trim()) {
      res.status(400).json({ error: 'Form code and name are required' });
      return;
    }
    const allowedTypes = new Set(['job_application', 'onboarding', 'approval_request', 'hr_form', 'acknowledgment']);
    const resolvedType = form_type && allowedTypes.has(form_type) ? form_type : 'hr_form';
    const normalizedFields: FormFieldDef[] = Array.isArray(fields)
      ? fields.map((f, idx) => ({
          id: f.id?.trim() || `fld_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
          key: (f.key || f.label || `field_${idx + 1}`).trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'),
          label: String(f.label || `Field ${idx + 1}`).trim(),
          type: [
            'text',
            'textarea',
            'number',
            'date',
            'select',
            'multiselect',
            'checkbox',
            'radio',
            'section_header',
          ].includes(f.type)
            ? f.type
            : 'text',
          required: Boolean(f.required),
          options: Array.isArray(f.options) ? f.options.map((o) => String(o).trim()).filter(Boolean) : undefined,
          placeholder: f.placeholder?.trim() || undefined,
          helpText: f.helpText?.trim() || undefined,
        }))
      : [];

    const id = `frm_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    try {
      db.prepare(
        `INSERT INTO custom_forms (
          id, code, name, form_type, description, fields_json,
          requires_signature, signature_statement, workflow_template_id,
          active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(
        id,
        code.trim().toUpperCase(),
        name.trim(),
        resolvedType,
        description?.trim() || '',
        JSON.stringify(normalizedFields),
        requires_signature ? 1 : 0,
        signature_statement?.trim() || '',
        workflow_template_id || null,
        req.authUser?.email || null,
        now,
        now,
      );
    } catch {
      res.status(409).json({ error: 'A form with this code already exists' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FORM_CREATED',
      resourceType: 'custom_form',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: code.trim().toUpperCase(), name: name.trim(), fieldCount: normalizedFields.length },
    });
    res.status(201).json({ id });
  });

  app.put('/api/forms/:id', requireAuth, requireFormManage, (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT id FROM custom_forms WHERE id = ?').get(req.params['id']);
    if (!existing) {
      res.status(404).json({ error: 'Custom form not found' });
      return;
    }
    const {
      name,
      form_type,
      description,
      fields,
      requires_signature,
      signature_statement,
      workflow_template_id,
      active,
    } = req.body as {
      name?: string;
      form_type?: string;
      description?: string;
      fields?: FormFieldDef[];
      requires_signature?: boolean;
      signature_statement?: string;
      workflow_template_id?: string | null;
      active?: boolean;
    };

    const allowedTypes = new Set(['job_application', 'onboarding', 'approval_request', 'hr_form', 'acknowledgment']);
    const normalizedFields = Array.isArray(fields)
      ? fields.map((f, idx) => ({
          id: f.id?.trim() || `fld_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
          key: (f.key || f.label || `field_${idx + 1}`).trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'),
          label: String(f.label || `Field ${idx + 1}`).trim(),
          type: [
            'text',
            'textarea',
            'number',
            'date',
            'select',
            'multiselect',
            'checkbox',
            'radio',
            'section_header',
          ].includes(f.type)
            ? f.type
            : 'text',
          required: Boolean(f.required),
          options: Array.isArray(f.options) ? f.options.map((o) => String(o).trim()).filter(Boolean) : undefined,
          placeholder: f.placeholder?.trim() || undefined,
          helpText: f.helpText?.trim() || undefined,
        }))
      : null;

    db.prepare(
      `UPDATE custom_forms
       SET name = COALESCE(?, name),
           form_type = COALESCE(?, form_type),
           description = COALESCE(?, description),
           fields_json = COALESCE(?, fields_json),
           requires_signature = COALESCE(?, requires_signature),
           signature_statement = COALESCE(?, signature_statement),
           workflow_template_id = ?,
           active = COALESCE(?, active),
           updated_at = ?
       WHERE id = ?`,
    ).run(
      name?.trim() || null,
      form_type && allowedTypes.has(form_type) ? form_type : null,
      description !== undefined ? description.trim() : null,
      normalizedFields ? JSON.stringify(normalizedFields) : null,
      requires_signature !== undefined ? (requires_signature ? 1 : 0) : null,
      signature_statement !== undefined ? signature_statement.trim() : null,
      workflow_template_id === undefined ? null : workflow_template_id || null,
      active !== undefined ? (active ? 1 : 0) : null,
      new Date().toISOString(),
      req.params['id'],
    );

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FORM_UPDATED',
      resourceType: 'custom_form',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.delete('/api/forms/:id', requireAuth, requireFormManage, (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM custom_forms WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FORM_DELETED',
      resourceType: 'custom_form',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.get('/api/form-submissions', requireAuth, (req: AuthenticatedRequest, res) => {
    const canSeeAll =
      canManageFormsOrAdmin(req) ||
      req.authUser?.permissions.includes('directory:write') ||
      req.authUser?.permissions.includes('recruiting:review');

    const rows = canSeeAll
      ? db
          .prepare(
            `SELECT fs.*, cf.code AS form_code, cf.form_type, er.status AS esign_status, er.signed_at
             FROM form_submissions fs
             LEFT JOIN custom_forms cf ON cf.id = fs.form_id
             LEFT JOIN esign_requests er ON er.id = fs.esign_request_id
             ORDER BY fs.created_at DESC`,
          )
          .all()
      : db
          .prepare(
            `SELECT fs.*, cf.code AS form_code, cf.form_type, er.status AS esign_status, er.signed_at
             FROM form_submissions fs
             LEFT JOIN custom_forms cf ON cf.id = fs.form_id
             LEFT JOIN esign_requests er ON er.id = fs.esign_request_id
             WHERE fs.submitted_by_user_id = ? OR (fs.employee_id IS NOT NULL AND fs.employee_id = ?)
             ORDER BY fs.created_at DESC`,
          )
          .all(req.authUser?.id || '', req.authUser?.employee_id || '__none__');

    res.json(
      (rows as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        answers: JSON.parse(String(r['answers_json'] || '{}')),
      })),
    );
  });

  app.post('/api/forms/:id/submit', requireAuth, (req: AuthenticatedRequest, res) => {
    const form = db.prepare('SELECT * FROM custom_forms WHERE id = ? AND active = 1').get(req.params['id']) as
      | {
          id: string;
          code: string;
          name: string;
          form_type: string;
          fields_json: string;
          requires_signature: number;
          signature_statement: string;
          workflow_template_id: string | null;
        }
      | undefined;
    if (!form) {
      res.status(404).json({ error: 'Active form not found' });
      return;
    }

    const { answers, workflow_id, workflow_step_id, signature_mode, signed_name, signature_data_url, consent_accepted } =
      req.body as {
        answers?: Record<string, unknown>;
        workflow_id?: string;
        workflow_step_id?: string;
        signature_mode?: 'draw' | 'type' | 'upload';
        signed_name?: string;
        signature_data_url?: string;
        consent_accepted?: boolean;
      };

    const fields = JSON.parse(form.fields_json || '[]') as FormFieldDef[];
    const answerMap = answers || {};
    for (const f of fields) {
      if (f.type === 'section_header') continue;
      if (f.required) {
        const val = answerMap[f.key];
        const empty =
          val === undefined ||
          val === null ||
          val === '' ||
          val === false ||
          (Array.isArray(val) && val.length === 0);
        if (empty) {
          res.status(400).json({ error: `Required field missing: ${f.label}` });
          return;
        }
      }
    }

    if (form.requires_signature) {
      if (!consent_accepted || !signed_name?.trim() || !signature_data_url) {
        res.status(400).json({ error: 'Electronic signature, printed name, and consent are required for this form' });
        return;
      }
    }

    const subId = `fsub_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();

    let createdWorkflowId: string | null = workflow_id || null;
    let createdEsignId: string | null = null;

    try {
      const tx = db.transaction(() => {
        // Optional automatic workflow/approval process launch on standalone form submission
        if (!createdWorkflowId && form.workflow_template_id) {
          const wft = db.prepare('SELECT * FROM workflow_templates WHERE id = ?').get(form.workflow_template_id) as
            | { id: string; workflow_type: string; name: string; steps_json: string; enforce_sequence: number }
            | undefined;
          if (wft) {
            const tplSteps = JSON.parse(wft.steps_json || '[]') as WorkflowTemplateStep[];
            const steps: WorkflowStep[] = tplSteps.map((s) => ({
              id: s.id || `st_${crypto.randomBytes(4).toString('hex')}`,
              title: s.title,
              stepType: s.stepType || 'approval',
              assigneeRole: s.assigneeRole,
              assigneeRoleId: s.assigneeRoleId,
              assigneeUserId: s.assigneeUserId,
              assigneeDisplay: s.assigneeDisplay,
              requiredDocCategory: s.requiredDocCategory,
              requiredFormId: s.requiredFormId,
              letterTemplateId: s.letterTemplateId,
              completed: false,
            }));
            createdWorkflowId = `wf_${crypto.randomBytes(8).toString('hex')}`;
            db.prepare(
              `INSERT INTO workflows (
                id, workflow_type, title, employee_id, applicant_name, applicant_email,
                effective_date, status, initiated_by, steps_json, notes, enforce_sequence, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`,
            ).run(
              createdWorkflowId,
              wft.workflow_type,
              `${form.name} — ${req.authUser?.display_name}`,
              req.authUser?.employee_id || null,
              req.authUser?.display_name || null,
              req.authUser?.email || null,
              now.slice(0, 10),
              req.authUser?.id || null,
              JSON.stringify(steps),
              `Triggered by form submission ${subId}`,
              wft.enforce_sequence ? 1 : 0,
              now,
              now,
            );
          }
        }

        if (form.requires_signature && signature_data_url && signed_name?.trim()) {
          const summaryLines = fields
            .filter((f) => f.type !== 'section_header')
            .map((f) => `${f.label}: ${String(answerMap[f.key] ?? '')}`)
            .join('\n');
          const docText = `${form.name} (${form.code})\nSubmitted By: ${req.authUser?.display_name} <${req.authUser?.email}>\nSubmitted At: ${now}\n\n${summaryLines}\n\nAttestation:\n${form.signature_statement}`;
          const esignRes = createImmediateSignedEsignRecord({
            title: `${form.name} Submission`,
            docCategory: form.form_type === 'acknowledgment' ? 'Policy Acknowledgment' : 'Offer / Contract',
            documentText: docText,
            signerUserId: req.authUser!.id,
            signerName: req.authUser!.display_name,
            signerEmail: req.authUser!.email,
            employeeId: req.authUser?.employee_id,
            workflowId: createdWorkflowId,
            formSubmissionId: subId,
            signatureMode: signature_mode || 'draw',
            signedName: signed_name.trim(),
            signatureDataUrl: signature_data_url,
            ipAddress: req.ip,
            userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
          });
          createdEsignId = esignRes.esignId;
        }

        db.prepare(
          `INSERT INTO form_submissions (
            id, form_id, form_name, submitted_by_user_id, submitted_by_email,
            employee_id, workflow_id, answers_json, esign_request_id, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          subId,
          form.id,
          form.name,
          req.authUser!.id,
          req.authUser!.email,
          req.authUser?.employee_id || null,
          createdWorkflowId,
          JSON.stringify(answerMap),
          createdEsignId,
          createdWorkflowId ? 'in_review' : 'submitted',
          now,
          now,
        );

        // If attached to a workflow step, mark that step complete
        if (workflow_id && workflow_step_id) {
          const wfRow = db.prepare('SELECT * FROM workflows WHERE id = ?').get(workflow_id) as
            | { id: string; steps_json: string }
            | undefined;
          if (wfRow) {
            const wfSteps = JSON.parse(wfRow.steps_json || '[]') as WorkflowStep[];
            const targetStep = wfSteps.find((s) => s.id === workflow_step_id);
            if (targetStep) {
              targetStep.completed = true;
              targetStep.completedBy = req.authUser?.email;
              targetStep.completedAt = now;
              targetStep.formSubmissionId = subId;
              const allDone = wfSteps.every((s) => s.completed);
              const nextStatus = allDone ? 'completed' : 'in_progress';
              db.prepare('UPDATE workflows SET steps_json = ?, status = ?, updated_at = ? WHERE id = ?').run(
                JSON.stringify(wfSteps),
                nextStatus,
                now,
                wfRow.id,
              );
            }
          }
        }
      });
      tx();
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit form' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'CUSTOM_FORM_SUBMITTED',
      resourceType: 'form_submission',
      resourceId: subId,
      ipAddress: req.ip,
      details: { form_id: form.id, esign_request_id: createdEsignId, workflow_id: createdWorkflowId },
    });

    res.status(201).json({ id: subId, esign_request_id: createdEsignId, workflow_id: createdWorkflowId });
  });

  app.patch('/api/form-submissions/:id/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const canApprove =
      canManageFormsOrAdmin(req) ||
      req.authUser?.permissions.includes('directory:write') ||
      req.authUser?.permissions.includes('recruiting:review');
    if (!canApprove) {
      res.status(403).json({ error: 'Not authorized to update submission status' });
      return;
    }
    const { status } = req.body as { status?: string };
    if (!status || !['submitted', 'in_review', 'approved', 'rejected'].includes(status)) {
      res.status(400).json({ error: 'Valid status required' });
      return;
    }
    db.prepare('UPDATE form_submissions SET status = ?, updated_at = ? WHERE id = ?').run(
      status,
      new Date().toISOString(),
      req.params['id'],
    );
    res.json({ ok: true });
  });

  // -------- Electronic Signatures Engine --------
  app.get('/api/esign/requests', requireAuth, (req: AuthenticatedRequest, res) => {
    const canSeeAll = canManageEsign(req) || req.authUser?.permissions.includes('directory:write');
    const rows = canSeeAll
      ? db
          .prepare(
            `SELECT id, title, doc_category, document_text, payload_sha256,
                    signer_user_id, signer_name, signer_email, employee_id,
                    workflow_id, workflow_step_id, form_submission_id, job_application_id,
                    requested_by_email, status, signature_mode, signed_name, consent_accepted,
                    signed_at, signer_ip, seal_hmac, decline_reason, vault_document_id, created_at
             FROM esign_requests
             ORDER BY created_at DESC`,
          )
          .all()
      : db
          .prepare(
            `SELECT id, title, doc_category, document_text, payload_sha256,
                    signer_user_id, signer_name, signer_email, employee_id,
                    workflow_id, workflow_step_id, form_submission_id, job_application_id,
                    requested_by_email, status, signature_mode, signed_name, consent_accepted,
                    signed_at, signer_ip, seal_hmac, decline_reason, vault_document_id, created_at
             FROM esign_requests
             WHERE signer_user_id = ?
                OR LOWER(signer_email) = ?
                OR (employee_id IS NOT NULL AND employee_id = ?)
             ORDER BY created_at DESC`,
          )
          .all(req.authUser?.id || '', (req.authUser?.email || '').toLowerCase(), req.authUser?.employee_id || '__none__');

    res.json(rows);
  });

  app.post('/api/esign/requests', requireAuth, requireEsignManage, async (req: AuthenticatedRequest, res) => {
    const {
      title,
      doc_category,
      document_text,
      letter_template_id,
      employee_id,
      signer_user_id,
      signer_name,
      signer_email,
      workflow_id,
      workflow_step_id,
    } = req.body as {
      title?: string;
      doc_category?: string;
      document_text?: string;
      letter_template_id?: string;
      employee_id?: string;
      signer_user_id?: string;
      signer_name?: string;
      signer_email?: string;
      workflow_id?: string;
      workflow_step_id?: string;
    };

    let resolvedTitle = title?.trim() || '';
    let resolvedCategory = doc_category?.trim() || 'Policy Acknowledgment';
    let resolvedText = document_text?.trim() || '';
    let resolvedName = signer_name?.trim() || '';
    let resolvedEmail = (signer_email || '').trim().toLowerCase();
    let resolvedUserId = signer_user_id || null;

    if (employee_id) {
      const emp = db.prepare('SELECT id, first_name, last_name, work_email FROM employees WHERE id = ?').get(employee_id) as
        | { id: string; first_name: string; last_name: string; work_email: string }
        | undefined;
      if (emp) {
        if (!resolvedName) resolvedName = `${emp.first_name} ${emp.last_name}`.trim();
        if (!resolvedEmail) resolvedEmail = emp.work_email.toLowerCase();
        if (!resolvedUserId) {
          const usr = db.prepare('SELECT id FROM users WHERE employee_id = ? OR LOWER(email) = ?').get(emp.id, resolvedEmail) as
            | { id: string }
            | undefined;
          resolvedUserId = usr?.id || null;
        }
      }
    }

    if (letter_template_id && employee_id) {
      const rendered = renderLetterTextForEmployee(letter_template_id, employee_id);
      if (rendered) {
        if (!resolvedTitle) resolvedTitle = rendered.title;
        resolvedCategory = rendered.docCategory;
        if (!resolvedText) resolvedText = rendered.renderedText;
      }
    }

    if (!resolvedTitle || !resolvedText || !resolvedEmail.includes('@') || !resolvedName) {
      res.status(400).json({ error: 'Title, document text, signer name, and signer email are required' });
      return;
    }

    const id = `esg_${crypto.randomBytes(8).toString('hex')}`;
    const now = new Date().toISOString();
    const payloadSha256 = sha256Hex(resolvedText);

    db.prepare(
      `INSERT INTO esign_requests (
        id, title, doc_category, document_text, payload_sha256,
        signer_user_id, signer_name, signer_email, employee_id,
        workflow_id, workflow_step_id, requested_by_user_id, requested_by_email,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(
      id,
      resolvedTitle,
      resolvedCategory,
      resolvedText,
      payloadSha256,
      resolvedUserId,
      resolvedName,
      resolvedEmail,
      employee_id || null,
      workflow_id || null,
      workflow_step_id || null,
      req.authUser?.id || null,
      req.authUser?.email || null,
      now,
      now,
    );

    let emailSent = false;
    if (getEffectiveSmtpConfig().enabled) {
      const mailRes = await sendEsignNotificationEmail({
        to: resolvedEmail,
        signerName: resolvedName,
        title: resolvedTitle,
        portalUrl: getAppUrl(),
      });
      emailSent = mailRes.sent;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ESIGN_REQUEST_CREATED',
      resourceType: 'esign_request',
      resourceId: id,
      ipAddress: req.ip,
      details: { signer_email: resolvedEmail, title: resolvedTitle, emailSent },
    });

    res.status(201).json({ id, payload_sha256: payloadSha256, emailSent });
  });

  app.post('/api/esign/requests/:id/sign', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db.prepare('SELECT * FROM esign_requests WHERE id = ?').get(req.params['id']) as
      | {
          id: string;
          title: string;
          doc_category: string;
          document_text: string;
          payload_sha256: string;
          signer_user_id: string | null;
          signer_name: string;
          signer_email: string;
          employee_id: string | null;
          workflow_id: string | null;
          workflow_step_id: string | null;
          status: string;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Signature request not found' });
      return;
    }
    if (row.status !== 'pending') {
      res.status(400).json({ error: `Document is already ${row.status}` });
      return;
    }

    const isDesignatedSigner =
      row.signer_user_id === req.authUser?.id ||
      row.signer_email.toLowerCase() === (req.authUser?.email || '').toLowerCase() ||
      (row.employee_id !== null && row.employee_id === req.authUser?.employee_id);
    if (!isDesignatedSigner) {
      res.status(403).json({ error: 'Only the designated recipient may sign this document' });
      return;
    }

    const { signature_mode, signed_name, signature_data_url, consent_accepted } = req.body as {
      signature_mode?: 'draw' | 'type' | 'upload';
      signed_name?: string;
      signature_data_url?: string;
      consent_accepted?: boolean;
    };

    if (!consent_accepted || !signed_name?.trim()) {
      res.status(400).json({ error: 'Printed legal name and electronic signature consent are required' });
      return;
    }

    let cleanDataUrl: string;
    try {
      cleanDataUrl = validateSignatureDataUrl(signature_data_url);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid signature image' });
      return;
    }

    const now = new Date().toISOString();
    const signatureImageHash = sha256Hex(cleanDataUrl);
    const sealHmac = computeEsignSealHmac({
      id: row.id,
      payloadSha256: row.payload_sha256,
      signerEmail: row.signer_email,
      signedName: signed_name.trim(),
      signedAt: now,
      signatureImageHash,
    });

    const tx = db.transaction(() => {
      let vaultDocId: string | null = null;
      if (row.employee_id) {
        vaultDocId = storeSignedDocumentInVault({
          employeeId: row.employee_id,
          workflowId: row.workflow_id,
          title: row.title,
          docCategory: row.doc_category,
          documentText: row.document_text,
          signedName: signed_name.trim(),
          signerEmail: req.authUser!.email,
          signedAt: now,
          esignId: row.id,
          payloadSha256: row.payload_sha256,
          sealHmac,
        });
      }

      db.prepare(
        `UPDATE esign_requests
         SET status = 'signed',
             signature_mode = ?,
             signed_name = ?,
             signature_image_enc = ?,
             consent_accepted = 1,
             signed_at = ?,
             signer_ip = ?,
             signer_user_agent = ?,
             seal_hmac = ?,
             vault_document_id = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(
        signature_mode === 'type' ? 'type' : signature_mode === 'upload' ? 'upload' : 'draw',
        signed_name.trim(),
        encryptField(cleanDataUrl),
        now,
        req.ip || null,
        typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        sealHmac,
        vaultDocId,
        now,
        row.id,
      );

      // Auto-complete linked workflow step if attached
      if (row.workflow_id && row.workflow_step_id) {
        const wf = db.prepare('SELECT id, steps_json FROM workflows WHERE id = ?').get(row.workflow_id) as
          | { id: string; steps_json: string }
          | undefined;
        if (wf) {
          const steps = JSON.parse(wf.steps_json || '[]') as WorkflowStep[];
          const step = steps.find((s) => s.id === row.workflow_step_id);
          if (step) {
            step.completed = true;
            step.completedBy = req.authUser?.email;
            step.completedAt = now;
            step.esignRequestId = row.id;
            const allDone = steps.every((s) => s.completed);
            db.prepare('UPDATE workflows SET steps_json = ?, status = ?, updated_at = ? WHERE id = ?').run(
              JSON.stringify(steps),
              allDone ? 'completed' : 'in_progress',
              now,
              wf.id,
            );
          }
        }
      }

      writeAuditLog({
        actorUserId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        actorRole: req.authUser?.role_name,
        action: 'ESIGN_DOCUMENT_SIGNED',
        resourceType: 'esign_request',
        resourceId: row.id,
        ipAddress: req.ip,
        details: { seal_hmac: sealHmac, vault_document_id: vaultDocId },
      });

      return { vaultDocId };
    });

    const result = tx();
    res.json({ ok: true, status: 'signed', seal_hmac: sealHmac, vault_document_id: result.vaultDocId });
  });

  app.post('/api/esign/requests/:id/decline', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db
      .prepare('SELECT id, signer_user_id, signer_email, employee_id, status FROM esign_requests WHERE id = ?')
      .get(req.params['id']) as
      | { id: string; signer_user_id: string | null; signer_email: string; employee_id: string | null; status: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Signature request not found' });
      return;
    }
    const isDesignatedSigner =
      row.signer_user_id === req.authUser?.id ||
      row.signer_email.toLowerCase() === (req.authUser?.email || '').toLowerCase() ||
      (row.employee_id !== null && row.employee_id === req.authUser?.employee_id);
    if (!isDesignatedSigner && !canManageEsign(req)) {
      res.status(403).json({ error: 'Not authorized to decline this request' });
      return;
    }
    const { reason } = req.body as { reason?: string };
    db.prepare("UPDATE esign_requests SET status = 'declined', decline_reason = ?, updated_at = ? WHERE id = ?").run(
      reason?.trim() || 'Declined by recipient',
      new Date().toISOString(),
      row.id,
    );
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ESIGN_DOCUMENT_DECLINED',
      resourceType: 'esign_request',
      resourceId: row.id,
      ipAddress: req.ip,
      details: { reason: reason?.trim() || '' },
    });
    res.json({ ok: true });
  });

  app.delete('/api/esign/requests/:id', requireAuth, requireEsignManage, (req: AuthenticatedRequest, res) => {
    db.prepare("UPDATE esign_requests SET status = 'voided', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      req.params['id'],
    );
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'ESIGN_REQUEST_VOIDED',
      resourceType: 'esign_request',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.get('/api/esign/requests/:id/verify', requireAuth, (req: AuthenticatedRequest, res) => {
    const row = db.prepare('SELECT * FROM esign_requests WHERE id = ?').get(req.params['id']) as
      | {
          id: string;
          title: string;
          doc_category: string;
          document_text: string;
          payload_sha256: string;
          signer_user_id: string | null;
          signer_name: string;
          signer_email: string;
          employee_id: string | null;
          status: string;
          signature_mode: string | null;
          signed_name: string | null;
          signature_image_enc: string | null;
          signed_at: string | null;
          signer_ip: string | null;
          seal_hmac: string | null;
        }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Signature request not found' });
      return;
    }

    const canSee =
      canManageEsign(req) ||
      req.authUser?.permissions.includes('directory:write') ||
      row.signer_user_id === req.authUser?.id ||
      row.signer_email.toLowerCase() === (req.authUser?.email || '').toLowerCase() ||
      (row.employee_id !== null && row.employee_id === req.authUser?.employee_id);
    if (!canSee) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const signatureDataUrl = row.signature_image_enc ? decryptField(row.signature_image_enc) : null;
    const recomputedPayloadHash = sha256Hex(row.document_text);
    let sealValid = false;
    if (row.status === 'signed' && signatureDataUrl && row.signed_name && row.signed_at && row.seal_hmac) {
      const expectedSeal = computeEsignSealHmac({
        id: row.id,
        payloadSha256: recomputedPayloadHash,
        signerEmail: row.signer_email,
        signedName: row.signed_name,
        signedAt: row.signed_at,
        signatureImageHash: sha256Hex(signatureDataUrl),
      });
      const a = Buffer.from(expectedSeal, 'utf8');
      const b = Buffer.from(row.seal_hmac, 'utf8');
      sealValid = a.length === b.length && crypto.timingSafeEqual(a, b) && recomputedPayloadHash === row.payload_sha256;
    }

    res.json({
      id: row.id,
      title: row.title,
      status: row.status,
      verified: sealValid,
      payload_sha256: row.payload_sha256,
      seal_hmac: row.seal_hmac,
      signed_name: row.signed_name,
      signer_email: row.signer_email,
      signed_at: row.signed_at,
      signer_ip: row.signer_ip,
      signature_mode: row.signature_mode,
      signature_data_url: signatureDataUrl,
    });
  });
}
