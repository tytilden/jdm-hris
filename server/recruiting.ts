import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Express } from 'express';
import { type AuthenticatedRequest, requireAuth, requirePermission } from './auth.ts';
import { decryptBuffer, encryptBuffer, resolveVaultPath, sha256Hex } from './crypto.ts';
import { db, generateNextEmployeeNumber, getSetting, VAULT_DIR, writeAuditLog } from './db.ts';
import { createImmediateSignedEsignRecord, renderLetterTextForEmployee } from './formsAndEsign.ts';
import type { CompanyProfileConfig, FormFieldDef, WorkflowStep, WorkflowTemplateStep } from './types.ts';

function generateNextReqNumber(): string {
  const year = new Date().getFullYear();
  const count = (db.prepare('SELECT COUNT(*) AS cnt FROM job_postings').get() as { cnt: number }).cnt + 1;
  return `REQ-${year}-${String(count).padStart(3, '0')}`;
}

function generateNextApplicationNumber(): string {
  const year = new Date().getFullYear();
  const count = (db.prepare('SELECT COUNT(*) AS cnt FROM job_applications').get() as { cnt: number }).cnt + 1;
  return `APP-${year}-${String(count).padStart(4, '0')}`;
}

function getAttachedForm(formId: string | null | undefined) {
  if (!formId) return null;
  const row = db.prepare('SELECT * FROM custom_forms WHERE id = ?').get(formId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row['id']),
    code: String(row['code']),
    name: String(row['name']),
    requires_signature: Boolean(row['requires_signature']),
    signature_statement: String(row['signature_statement'] || ''),
    fields: JSON.parse(String(row['fields_json'] || '[]')) as FormFieldDef[],
  };
}

export function registerRecruitingRoutes(app: Express): void {
  // Applicant Profile Read & Update (used by external applicants and internal candidates)
  app.get('/api/recruiting/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    const existing = db
      .prepare('SELECT * FROM applicant_profiles WHERE user_id = ?')
      .get(authUser.id) as Record<string, unknown> | undefined;

    if (existing) {
      res.json({
        ...existing,
        work_authorized: Boolean(existing['work_authorized']),
      });
      return;
    }

    // Fall back to employee or user record defaults without exposing sensitive PII
    const emp = authUser.employee_id
      ? (db
          .prepare('SELECT first_name, last_name, work_email, personal_email, phone, address_line1, city, state, postal_code FROM employees WHERE id = ?')
          .get(authUser.employee_id) as Record<string, unknown> | undefined)
      : undefined;

    const parts = authUser.display_name.trim().split(/\s+/);
    res.json({
      user_id: authUser.id,
      first_name: emp ? String(emp['first_name'] || '') : parts[0] || '',
      last_name: emp ? String(emp['last_name'] || '') : parts.slice(1).join(' ') || '',
      email: authUser.email,
      phone: emp?.['phone'] ? String(emp['phone']) : '',
      address_line1: emp?.['address_line1'] ? String(emp['address_line1']) : '',
      city: emp?.['city'] ? String(emp['city']) : '',
      state: emp?.['state'] ? String(emp['state']) : '',
      postal_code: emp?.['postal_code'] ? String(emp['postal_code']) : '',
      headline: '',
      linkedin_url: '',
      portfolio_url: '',
      work_authorized: true,
      summary: '',
      updated_at: null,
    });
  });

  app.put('/api/recruiting/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    const {
      first_name,
      last_name,
      phone,
      address_line1,
      city,
      state,
      postal_code,
      headline,
      linkedin_url,
      portfolio_url,
      work_authorized,
      summary,
    } = req.body as {
      first_name?: string;
      last_name?: string;
      phone?: string;
      address_line1?: string;
      city?: string;
      state?: string;
      postal_code?: string;
      headline?: string;
      linkedin_url?: string;
      portfolio_url?: string;
      work_authorized?: boolean;
      summary?: string;
    };

    const cleanFirst = (first_name || '').trim();
    const cleanLast = (last_name || '').trim();
    if (!cleanFirst || !cleanLast) {
      res.status(400).json({ error: 'First name and last name are required' });
      return;
    }

    const validateSafeWebUrl = (raw?: string): string | null => {
      const trimmed = (raw || '').trim();
      if (!trimmed) return null;
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error('URL must begin with http:// or https://');
        }
        return parsed.toString();
      } catch {
        throw new Error('Profile links must be valid http:// or https:// URLs');
      }
    };

    let cleanLinkedin: string | null = null;
    let cleanPortfolio: string | null = null;
    try {
      cleanLinkedin = validateSafeWebUrl(linkedin_url);
      cleanPortfolio = validateSafeWebUrl(portfolio_url);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL' });
      return;
    }

    const now = new Date().toISOString();
    const fullName = `${cleanFirst} ${cleanLast}`;

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO applicant_profiles (
          user_id, first_name, last_name, email, phone, address_line1, city, state, postal_code,
          headline, linkedin_url, portfolio_url, work_authorized, summary, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          phone = excluded.phone,
          address_line1 = excluded.address_line1,
          city = excluded.city,
          state = excluded.state,
          postal_code = excluded.postal_code,
          headline = excluded.headline,
          linkedin_url = excluded.linkedin_url,
          portfolio_url = excluded.portfolio_url,
          work_authorized = excluded.work_authorized,
          summary = excluded.summary,
          updated_at = excluded.updated_at`,
      ).run(
        authUser.id,
        cleanFirst,
        cleanLast,
        authUser.email,
        phone?.trim() || null,
        address_line1?.trim() || null,
        city?.trim() || null,
        state?.trim().toUpperCase().slice(0, 12) || null,
        postal_code?.trim().slice(0, 16) || null,
        headline?.trim().slice(0, 140) || null,
        cleanLinkedin,
        cleanPortfolio,
        work_authorized === false ? 0 : 1,
        summary?.trim().slice(0, 2000) || '',
        now,
      );

      db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(fullName, authUser.id);
    });
    tx();

    writeAuditLog({
      actorUserId: authUser.id,
      actorEmail: authUser.email,
      actorRole: authUser.role_name,
      action: 'APPLICANT_PROFILE_UPDATED',
      resourceType: 'applicant_profile',
      resourceId: authUser.id,
      ipAddress: req.ip,
    });

    res.json({ ok: true, display_name: fullName });
  });

  // Public external career board (no auth required — strictly published external/both postings)
  app.get('/api/recruiting/public-jobs', (_req, res) => {
    const company = getSetting<CompanyProfileConfig>('company_profile', {
      name: 'JDM',
      legalName: 'JDM Enterprise',
      state: 'OR',
      feinLast4: '',
      oregonBin: '',
    });

    const rows = db
      .prepare(
        `SELECT jp.id, jp.req_number, jp.title, jp.location, jp.employment_type, jp.visibility,
                jp.compensation_display, jp.summary, jp.responsibilities, jp.qualifications,
                jp.application_form_id, jp.require_esign_on_apply, jp.closes_at, jp.created_at,
                d.name AS department_name, cl.name AS classification_name
         FROM job_postings jp
         LEFT JOIN departments d ON d.id = jp.department_id
         LEFT JOIN classifications cl ON cl.id = jp.classification_id
         WHERE jp.status = 'published' AND jp.visibility IN ('external', 'both')
         ORDER BY jp.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      companyName: company.legalName || company.name || 'JDM Enterprise',
      jobs: rows.map((r) => ({
        ...r,
        application_form: getAttachedForm(r['application_form_id'] ? String(r['application_form_id']) : null),
      })),
    });
  });

  // Authenticated job board & requisitions list
  app.get('/api/recruiting/jobs', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const canManage = perms.includes('recruiting:post') || perms.includes('recruiting:review') || perms.includes('admin:config');
    const isExternal = req.authUser?.role_id === 'external_applicant';

    let sql = `
      SELECT jp.*, d.name AS department_name, cc.code AS cost_center_code,
             cl.name AS classification_name, pg.code AS pay_grade_code, pg.title AS pay_grade_title,
             (SELECT COUNT(*) FROM job_applications ja WHERE ja.job_id = jp.id AND ja.stage != 'withdrawn') AS application_count
      FROM job_postings jp
      LEFT JOIN departments d ON d.id = jp.department_id
      LEFT JOIN cost_centers cc ON cc.id = jp.cost_center_id
      LEFT JOIN classifications cl ON cl.id = jp.classification_id
      LEFT JOIN pay_grades pg ON pg.id = jp.pay_grade_id
    `;
    if (!canManage) {
      sql += isExternal
        ? " WHERE jp.status = 'published' AND jp.visibility IN ('external', 'both')"
        : " WHERE jp.status = 'published' AND jp.visibility IN ('internal', 'both')";
    }
    sql += ' ORDER BY jp.created_at DESC';

    const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
    res.json(
      rows.map((r) => ({
        ...r,
        application_form: getAttachedForm(r['application_form_id'] ? String(r['application_form_id']) : null),
      })),
    );
  });

  // Create job posting (strictly requires recruiting:post)
  app.post('/api/recruiting/jobs', requireAuth, requirePermission('recruiting:post'), (req: AuthenticatedRequest, res) => {
    const body = req.body as Record<string, unknown>;
    const title = String(body['title'] || '').trim();
    if (!title) {
      res.status(400).json({ error: 'Job title is required' });
      return;
    }

    const visibility = ['external', 'internal', 'both'].includes(String(body['visibility']))
      ? String(body['visibility'])
      : 'both';
    const status = ['draft', 'pending_approval', 'published', 'closed'].includes(String(body['status']))
      ? String(body['status'])
      : 'draft';

    const id = `job_${crypto.randomBytes(6).toString('hex')}`;
    const reqNumber = generateNextReqNumber();
    const now = new Date().toISOString();
    let approvalWorkflowId: string | null = null;

    const tx = db.transaction(() => {
      if (status === 'pending_approval') {
        const approvalTplId = body['approval_template_id'] ? String(body['approval_template_id']) : 'wft_job_req_default';
        const tpl =
          (db.prepare('SELECT * FROM workflow_templates WHERE id = ?').get(approvalTplId) as
            | { id: string; steps_json: string; enforce_sequence: number }
            | undefined) ||
          (db
            .prepare("SELECT * FROM workflow_templates WHERE workflow_type = 'job_requisition' ORDER BY is_default DESC LIMIT 1")
            .get() as { id: string; steps_json: string; enforce_sequence: number } | undefined);

        const tplSteps = tpl ? (JSON.parse(tpl.steps_json || '[]') as WorkflowTemplateStep[]) : [];
        const steps: WorkflowStep[] =
          tplSteps.length > 0
            ? tplSteps.map((s) => ({
                id: s.id || `st_${crypto.randomBytes(4).toString('hex')}`,
                title: s.title,
                stepType: s.stepType || 'approval',
                assigneeRole: s.assigneeRole,
                assigneeRoleId: s.assigneeRoleId,
                assigneeUserId: s.assigneeUserId,
                assigneeDisplay: s.assigneeDisplay,
                completed: false,
              }))
            : [{ id: 'st_hr_req', title: 'HR requisition approval', stepType: 'approval', assigneeRole: 'hr', completed: false }];

        approvalWorkflowId = `wf_${crypto.randomBytes(8).toString('hex')}`;
        db.prepare(
          `INSERT INTO workflows (
            id, workflow_type, title, target_department_id, target_classification_id, target_job_title,
            effective_date, status, initiated_by, steps_json, notes, enforce_sequence, job_posting_id, created_at, updated_at
          ) VALUES (?, 'job_requisition', ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          approvalWorkflowId,
          `Requisition Approval: ${reqNumber} — ${title}`,
          body['department_id'] || null,
          body['classification_id'] || null,
          title,
          now.slice(0, 10),
          req.authUser?.id || null,
          JSON.stringify(steps),
          `Job requisition ${reqNumber} awaiting approval prior to publishing.`,
          tpl?.enforce_sequence ? 1 : 0,
          id,
          now,
          now,
        );
      }

      db.prepare(
        `INSERT INTO job_postings (
          id, req_number, title, job_title_id, department_id, cost_center_id,
          classification_id, pay_grade_id, position_description_id, location,
          employment_type, visibility, status, compensation_display, summary,
          responsibilities, qualifications, application_form_id, onboarding_template_id,
          offer_letter_template_id, approval_workflow_id, require_esign_on_apply,
          hiring_manager_id, created_by, closes_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        reqNumber,
        title,
        body['job_title_id'] || null,
        body['department_id'] || null,
        body['cost_center_id'] || null,
        body['classification_id'] || null,
        body['pay_grade_id'] || null,
        body['position_description_id'] || null,
        String(body['location'] || 'Oregon / Hybrid').trim(),
        String(body['employment_type'] || 'Full-Time').trim(),
        visibility,
        status,
        String(body['compensation_display'] || '').trim(),
        String(body['summary'] || '').trim(),
        String(body['responsibilities'] || '').trim(),
        String(body['qualifications'] || '').trim(),
        body['application_form_id'] || 'frm_job_app_standard',
        body['onboarding_template_id'] || 'wft_onboarding_default',
        body['offer_letter_template_id'] || 'lt_offer',
        approvalWorkflowId,
        body['require_esign_on_apply'] === false ? 0 : 1,
        body['hiring_manager_id'] || null,
        req.authUser?.email || null,
        body['closes_at'] || null,
        now,
        now,
      );
    });
    tx();

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_POSTING_CREATED',
      resourceType: 'job_posting',
      resourceId: id,
      ipAddress: req.ip,
      details: { req_number: reqNumber, title, visibility, status },
    });

    res.status(201).json({ id, req_number: reqNumber, approval_workflow_id: approvalWorkflowId });
  });

  app.put('/api/recruiting/jobs/:id', requireAuth, requirePermission('recruiting:post'), (req: AuthenticatedRequest, res) => {
    const existing = db.prepare('SELECT * FROM job_postings WHERE id = ?').get(req.params['id']) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Job posting not found' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const visibility = ['external', 'internal', 'both'].includes(String(body['visibility']))
      ? String(body['visibility'])
      : String(existing['visibility']);
    const status = ['draft', 'pending_approval', 'published', 'closed'].includes(String(body['status']))
      ? String(body['status'])
      : String(existing['status']);

    db.prepare(
      `UPDATE job_postings
       SET title = ?, job_title_id = ?, department_id = ?, cost_center_id = ?,
           classification_id = ?, pay_grade_id = ?, position_description_id = ?,
           location = ?, employment_type = ?, visibility = ?, status = ?,
           compensation_display = ?, summary = ?, responsibilities = ?, qualifications = ?,
           application_form_id = ?, onboarding_template_id = ?, offer_letter_template_id = ?,
           require_esign_on_apply = ?, hiring_manager_id = ?, closes_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      String(body['title'] || existing['title']).trim(),
      body['job_title_id'] !== undefined ? body['job_title_id'] || null : existing['job_title_id'],
      body['department_id'] !== undefined ? body['department_id'] || null : existing['department_id'],
      body['cost_center_id'] !== undefined ? body['cost_center_id'] || null : existing['cost_center_id'],
      body['classification_id'] !== undefined ? body['classification_id'] || null : existing['classification_id'],
      body['pay_grade_id'] !== undefined ? body['pay_grade_id'] || null : existing['pay_grade_id'],
      body['position_description_id'] !== undefined ? body['position_description_id'] || null : existing['position_description_id'],
      String(body['location'] ?? existing['location']).trim(),
      String(body['employment_type'] ?? existing['employment_type']).trim(),
      visibility,
      status,
      String(body['compensation_display'] ?? existing['compensation_display']).trim(),
      String(body['summary'] ?? existing['summary']).trim(),
      String(body['responsibilities'] ?? existing['responsibilities']).trim(),
      String(body['qualifications'] ?? existing['qualifications']).trim(),
      body['application_form_id'] !== undefined ? body['application_form_id'] || null : existing['application_form_id'],
      body['onboarding_template_id'] !== undefined ? body['onboarding_template_id'] || null : existing['onboarding_template_id'],
      body['offer_letter_template_id'] !== undefined ? body['offer_letter_template_id'] || null : existing['offer_letter_template_id'],
      body['require_esign_on_apply'] !== undefined ? (body['require_esign_on_apply'] ? 1 : 0) : existing['require_esign_on_apply'],
      body['hiring_manager_id'] !== undefined ? body['hiring_manager_id'] || null : existing['hiring_manager_id'],
      body['closes_at'] !== undefined ? body['closes_at'] || null : existing['closes_at'],
      new Date().toISOString(),
      req.params['id'],
    );

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_POSTING_UPDATED',
      resourceType: 'job_posting',
      resourceId: req.params['id'],
      ipAddress: req.ip,
      details: { status, visibility },
    });
    res.json({ ok: true });
  });

  app.delete('/api/recruiting/jobs/:id', requireAuth, requirePermission('recruiting:post'), (req: AuthenticatedRequest, res) => {
    db.prepare('DELETE FROM job_postings WHERE id = ?').run(req.params['id']);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_POSTING_DELETED',
      resourceType: 'job_posting',
      resourceId: req.params['id'],
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // Submit application (internal or external authenticated user)
  app.post('/api/recruiting/jobs/:id/apply', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    if (!perms.includes('recruiting:apply') && !perms.includes('recruiting:read')) {
      res.status(403).json({ error: 'Insufficient permissions (recruiting:apply)' });
      return;
    }

    const job = db.prepare('SELECT * FROM job_postings WHERE id = ?').get(req.params['id']) as
      | Record<string, unknown>
      | undefined;
    if (!job) {
      res.status(404).json({ error: 'Job posting not found' });
      return;
    }
    if (job['status'] !== 'published') {
      res.status(400).json({ error: 'This position is not currently accepting applications' });
      return;
    }

    const isExternal = req.authUser?.role_id === 'external_applicant';
    const vis = String(job['visibility']);
    if (isExternal && vis === 'internal') {
      res.status(403).json({ error: 'This posting is open to internal employees only' });
      return;
    }
    if (!isExternal && vis === 'external') {
      res.status(403).json({ error: 'This posting is restricted to external applicants' });
      return;
    }

    const existingApp = db
      .prepare("SELECT id FROM job_applications WHERE job_id = ? AND applicant_user_id = ? AND stage != 'withdrawn'")
      .get(job['id'], req.authUser!.id);
    if (existingApp) {
      res.status(409).json({ error: 'You have already submitted an active application for this position' });
      return;
    }

    const {
      first_name,
      last_name,
      email,
      phone,
      cover_note,
      answers,
      resume_filename,
      resume_mime_type,
      resume_base64,
      signature_mode,
      signed_name,
      signature_data_url,
      consent_accepted,
    } = req.body as {
      first_name?: string;
      last_name?: string;
      email?: string;
      phone?: string;
      cover_note?: string;
      answers?: Record<string, unknown>;
      resume_filename?: string;
      resume_mime_type?: string;
      resume_base64?: string;
      signature_mode?: 'draw' | 'type' | 'upload';
      signed_name?: string;
      signature_data_url?: string;
      consent_accepted?: boolean;
    };

    const cleanFirst = (first_name || req.authUser?.display_name.split(' ')[0] || '').trim();
    const cleanLast = (last_name || req.authUser?.display_name.split(' ').slice(1).join(' ') || '').trim();
    const cleanEmail = (email || req.authUser?.email || '').trim().toLowerCase();
    if (!cleanFirst || !cleanLast || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Applicant first name, last name, and email are required' });
      return;
    }

    const attachedForm = getAttachedForm(job['application_form_id'] ? String(job['application_form_id']) : null);
    const answerMap = answers || {};
    if (attachedForm) {
      for (const f of attachedForm.fields) {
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
            res.status(400).json({ error: `Required application question missing: ${f.label}` });
            return;
          }
        }
      }
    }

    const mustSign = Boolean(job['require_esign_on_apply']) || Boolean(attachedForm?.requires_signature);
    if (mustSign && (!consent_accepted || !signed_name?.trim() || !signature_data_url)) {
      res.status(400).json({ error: 'Applicant electronic signature and attestation consent are required' });
      return;
    }

    let resumeStorageKey: string | null = null;
    let resumeSizeBytes: number | null = null;
    if (resume_base64 && resume_filename) {
      const buf = Buffer.from(resume_base64, 'base64');
      if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'Resume file must be between 1 byte and 10 MB' });
        return;
      }
      resumeStorageKey = `res_${crypto.randomBytes(8).toString('hex')}.enc`;
      const targetPath = resolveVaultPath(VAULT_DIR, resumeStorageKey);
      fs.writeFileSync(targetPath, encryptBuffer(buf));
      resumeSizeBytes = buf.length;
    }

    const appId = `app_${crypto.randomBytes(8).toString('hex')}`;
    const appNumber = generateNextApplicationNumber();
    const now = new Date().toISOString();

    let esignId: string | null = null;
    try {
      const tx = db.transaction(() => {
        if (mustSign && signature_data_url && signed_name?.trim()) {
          const formLines = (attachedForm?.fields || [])
            .filter((f) => f.type !== 'section_header')
            .map((f) => `${f.label}: ${String(answerMap[f.key] ?? '')}`)
            .join('\n');
          const docText = `JOB APPLICATION ATTESTATION (${appNumber})\nPosition: ${job['title']} (${job['req_number']})\nApplicant: ${cleanFirst} ${cleanLast} <${cleanEmail}>\nType: ${isExternal ? 'External' : 'Internal'}\nSubmitted At: ${now}\n\n${formLines}\n\nStatement:\n${attachedForm?.signature_statement || 'I certify that all information provided is true and complete.'}`;
          const signedRes = createImmediateSignedEsignRecord({
            title: `Application Attestation — ${job['title']} (${appNumber})`,
            docCategory: 'Offer / Contract',
            documentText: docText,
            signerUserId: req.authUser!.id,
            signerName: `${cleanFirst} ${cleanLast}`,
            signerEmail: cleanEmail,
            employeeId: req.authUser?.employee_id,
            jobApplicationId: appId,
            signatureMode: signature_mode || 'draw',
            signedName: signed_name.trim(),
            signatureDataUrl: signature_data_url,
            ipAddress: req.ip,
            userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
          });
          esignId = signedRes.esignId;
        }

        if (attachedForm) {
          db.prepare(
            `INSERT INTO form_submissions (
              id, form_id, form_name, submitted_by_user_id, submitted_by_email,
              employee_id, job_application_id, answers_json, esign_request_id, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?)`,
          ).run(
            `fsub_${crypto.randomBytes(8).toString('hex')}`,
            attachedForm.id,
            attachedForm.name,
            req.authUser!.id,
            cleanEmail,
            req.authUser?.employee_id || null,
            appId,
            JSON.stringify(answerMap),
            esignId,
            now,
            now,
          );
        }

        db.prepare(
          `INSERT INTO job_applications (
            id, application_number, job_id, applicant_type, applicant_user_id, employee_id,
            first_name, last_name, email, phone, cover_note, answers_json,
            resume_storage_key, resume_filename, resume_mime_type, resume_size_bytes,
            esign_request_id, stage, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?)`,
        ).run(
          appId,
          appNumber,
          job['id'],
          isExternal ? 'external' : 'internal',
          req.authUser!.id,
          req.authUser?.employee_id || null,
          cleanFirst,
          cleanLast,
          cleanEmail,
          phone?.trim() || null,
          cover_note?.trim() || '',
          JSON.stringify(answerMap),
          resumeStorageKey,
          resume_filename || null,
          resume_mime_type || null,
          resumeSizeBytes,
          esignId,
          now,
          now,
        );
      });
      tx();
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit application' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_APPLICATION_SUBMITTED',
      resourceType: 'job_application',
      resourceId: appId,
      ipAddress: req.ip,
      details: { application_number: appNumber, job_id: job['id'], applicant_type: isExternal ? 'external' : 'internal' },
    });

    res.status(201).json({ id: appId, application_number: appNumber, esign_request_id: esignId });
  });

  app.get('/api/recruiting/my-applications', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows = db
      .prepare(
        `SELECT ja.*, jp.req_number, jp.title AS job_title, jp.location, jp.employment_type,
                d.name AS department_name, er.status AS esign_status, er.signed_at AS esign_signed_at
         FROM job_applications ja
         JOIN job_postings jp ON jp.id = ja.job_id
         LEFT JOIN departments d ON d.id = jp.department_id
         LEFT JOIN esign_requests er ON er.id = ja.esign_request_id
         WHERE ja.applicant_user_id = ?
         ORDER BY ja.created_at DESC`,
      )
      .all(req.authUser!.id) as Array<Record<string, unknown>>;

    res.json(
      rows.map((r) => ({
        ...r,
        answers: JSON.parse(String(r['answers_json'] || '{}')),
      })),
    );
  });

  app.post('/api/recruiting/applications/:id/withdraw', requireAuth, (req: AuthenticatedRequest, res) => {
    const appRow = db.prepare('SELECT id, applicant_user_id FROM job_applications WHERE id = ?').get(req.params['id']) as
      | { id: string; applicant_user_id: string }
      | undefined;
    if (!appRow) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }
    if (appRow.applicant_user_id !== req.authUser?.id) {
      res.status(403).json({ error: 'You can only withdraw your own application' });
      return;
    }
    db.prepare("UPDATE job_applications SET stage = 'withdrawn', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      appRow.id,
    );
    res.json({ ok: true });
  });

  app.get('/api/recruiting/jobs/:id/applications', requireAuth, requirePermission('recruiting:review'), (req, res) => {
    const rows = db
      .prepare(
        `SELECT ja.*, e.employee_number, er.status AS esign_status, er.signed_at AS esign_signed_at, er.seal_hmac
         FROM job_applications ja
         LEFT JOIN employees e ON e.id = ja.employee_id
         LEFT JOIN esign_requests er ON er.id = ja.esign_request_id
         WHERE ja.job_id = ?
         ORDER BY ja.created_at DESC`,
      )
      .all(req.params['id']) as Array<Record<string, unknown>>;

    res.json(
      rows.map((r) => ({
        ...r,
        answers: JSON.parse(String(r['answers_json'] || '{}')),
      })),
    );
  });

  app.get('/api/recruiting/applications/:id/resume', requireAuth, (req: AuthenticatedRequest, res) => {
    const appRow = db.prepare('SELECT * FROM job_applications WHERE id = ?').get(req.params['id']) as
      | {
          id: string;
          applicant_user_id: string;
          resume_storage_key: string | null;
          resume_filename: string | null;
          resume_mime_type: string | null;
        }
      | undefined;
    if (!appRow || !appRow.resume_storage_key) {
      res.status(404).json({ error: 'Resume not found' });
      return;
    }
    const isReviewer =
      req.authUser?.permissions.includes('recruiting:review') || req.authUser?.permissions.includes('admin:config');
    if (!isReviewer && appRow.applicant_user_id !== req.authUser?.id) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
    try {
      const filePath = resolveVaultPath(VAULT_DIR, appRow.resume_storage_key);
      const plaintext = decryptBuffer(fs.readFileSync(filePath));
      const safeName = (appRow.resume_filename || 'resume.pdf').replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', appRow.resume_mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(plaintext);
    } catch {
      res.status(500).json({ error: 'Failed to decrypt resume attachment' });
    }
  });

  app.patch('/api/recruiting/applications/:id/stage', requireAuth, requirePermission('recruiting:review'), (req: AuthenticatedRequest, res) => {
    const { stage, reviewer_notes } = req.body as { stage?: string; reviewer_notes?: string };
    const allowedStages = new Set(['submitted', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn']);
    if (stage && !allowedStages.has(stage)) {
      res.status(400).json({ error: 'Invalid application stage' });
      return;
    }
    const existing = db.prepare('SELECT id, stage, reviewer_notes FROM job_applications WHERE id = ?').get(req.params['id']) as
      | { id: string; stage: string; reviewer_notes: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }

    db.prepare('UPDATE job_applications SET stage = ?, reviewer_notes = ?, updated_at = ? WHERE id = ?').run(
      stage || existing.stage,
      reviewer_notes !== undefined ? reviewer_notes : existing.reviewer_notes,
      new Date().toISOString(),
      existing.id,
    );

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'JOB_APPLICATION_STAGE_UPDATED',
      resourceType: 'job_application',
      resourceId: existing.id,
      ipAddress: req.ip,
      details: { stage: stage || existing.stage },
    });
    res.json({ ok: true });
  });

  // Convert hired/selected applicant into Onboarding or Internal Position Change Workflow (+ optional E-Sign Offer Letter)
  app.post('/api/recruiting/applications/:id/convert-onboarding', requireAuth, requirePermission('recruiting:review'), (req: AuthenticatedRequest, res) => {
    const appRow = db.prepare('SELECT * FROM job_applications WHERE id = ?').get(req.params['id']) as
      | Record<string, unknown>
      | undefined;
    if (!appRow) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }
    if (appRow['workflow_id']) {
      res.status(409).json({ error: 'Applicant has already been converted to an active workflow' });
      return;
    }
    const job = db.prepare('SELECT * FROM job_postings WHERE id = ?').get(appRow['job_id']) as
      | Record<string, unknown>
      | undefined;
    if (!job) {
      res.status(404).json({ error: 'Associated job posting not found' });
      return;
    }

    const { send_offer_esign, start_date } = req.body as { send_offer_esign?: boolean; start_date?: string };
    const now = new Date().toISOString();
    const effectiveDate = start_date || now.slice(0, 10);

    const tx = db.transaction(() => {
      let employeeId = appRow['employee_id'] ? String(appRow['employee_id']) : null;
      const isInternal = appRow['applicant_type'] === 'internal' && Boolean(employeeId);
      const workflowType = isInternal ? 'position_change' : 'onboarding';

      if (!employeeId) {
        employeeId = `emp_${crypto.randomBytes(8).toString('hex')}`;
        const empNumber = generateNextEmployeeNumber();
        db.prepare(
          `INSERT INTO employees (
            id, employee_number, first_name, last_name, work_email, personal_email, phone,
            job_title, department_id, cost_center_id, classification_id, manager_id,
            employment_status, hire_date, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'onboarding', ?, ?, ?)`,
        ).run(
          employeeId,
          empNumber,
          appRow['first_name'],
          appRow['last_name'],
          String(appRow['email']).toLowerCase(),
          String(appRow['email']).toLowerCase(),
          appRow['phone'] || null,
          job['title'],
          job['department_id'] || null,
          job['cost_center_id'] || null,
          job['classification_id'] || null,
          job['hiring_manager_id'] || null,
          effectiveDate,
          now,
          now,
        );

        // Link external applicant user account to employee record and promote to Onboarding Candidate
        db.prepare("UPDATE users SET employee_id = ?, role_id = CASE WHEN role_id = 'external_applicant' THEN 'candidate' ELSE role_id END WHERE id = ?").run(
          employeeId,
          appRow['applicant_user_id'],
        );

        // Copy resume into encrypted Vault if present
        if (appRow['resume_storage_key']) {
          try {
            const srcPath = resolveVaultPath(VAULT_DIR, String(appRow['resume_storage_key']));
            const raw = decryptBuffer(fs.readFileSync(srcPath));
            const docId = `doc_${crypto.randomBytes(8).toString('hex')}`;
            const destKey = `${docId}.enc`;
            fs.writeFileSync(resolveVaultPath(VAULT_DIR, destKey), encryptBuffer(raw));
            db.prepare(
              `INSERT INTO secure_documents (
                id, employee_id, title, doc_category, original_filename, mime_type,
                size_bytes, storage_key, sha256_checksum, verification_status, uploaded_by, created_at
              ) VALUES (?, ?, ?, 'Offer / Contract', ?, ?, ?, ?, ?, 'pending', ?, ?)`,
            ).run(
              docId,
              employeeId,
              `Applicant Resume — ${appRow['first_name']} ${appRow['last_name']}`,
              appRow['resume_filename'] || 'resume.pdf',
              appRow['resume_mime_type'] || 'application/octet-stream',
              raw.length,
              destKey,
              sha256Hex(raw),
              String(appRow['email']),
              now,
            );
          } catch {
            // ignore resume copy error
          }
        }
      }

      const tplId =
        workflowType === 'onboarding'
          ? String(job['onboarding_template_id'] || 'wft_onboarding_default')
          : 'wft_position_default';
      const tpl =
        (db.prepare('SELECT * FROM workflow_templates WHERE id = ?').get(tplId) as
          | { steps_json: string; enforce_sequence: number }
          | undefined) ||
        (db
          .prepare('SELECT * FROM workflow_templates WHERE workflow_type = ? ORDER BY is_default DESC LIMIT 1')
          .get(workflowType) as { steps_json: string; enforce_sequence: number } | undefined);

      const tplSteps = tpl ? (JSON.parse(tpl.steps_json || '[]') as WorkflowTemplateStep[]) : [];
      const steps: WorkflowStep[] =
        tplSteps.length > 0
          ? tplSteps.map((s) => ({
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
            }))
          : [{ id: 'st_hr', title: 'Complete onboarding review', stepType: 'approval', assigneeRole: 'hr', completed: false }];

      const wfId = `wf_${crypto.randomBytes(8).toString('hex')}`;
      db.prepare(
        `INSERT INTO workflows (
          id, workflow_type, title, employee_id, applicant_name, applicant_email,
          target_department_id, target_classification_id, target_job_title,
          effective_date, status, initiated_by, steps_json, notes, enforce_sequence, job_posting_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        wfId,
        workflowType,
        `${workflowType === 'onboarding' ? 'Onboarding' : 'Internal Transfer'}: ${appRow['first_name']} ${appRow['last_name']} (${job['title']})`,
        employeeId,
        `${appRow['first_name']} ${appRow['last_name']}`,
        appRow['email'],
        job['department_id'] || null,
        job['classification_id'] || null,
        job['title'],
        effectiveDate,
        req.authUser?.id || null,
        JSON.stringify(steps),
        `Converted from application ${appRow['application_number']} for requisition ${job['req_number']}`,
        tpl?.enforce_sequence ? 1 : 0,
        job['id'],
        now,
        now,
      );

      let offerEsignId: string | null = null;
      if (send_offer_esign && job['offer_letter_template_id']) {
        const rendered = renderLetterTextForEmployee(String(job['offer_letter_template_id']), employeeId);
        if (rendered) {
          offerEsignId = `esg_${crypto.randomBytes(8).toString('hex')}`;
          db.prepare(
            `INSERT INTO esign_requests (
              id, title, doc_category, document_text, payload_sha256,
              signer_user_id, signer_name, signer_email, employee_id,
              workflow_id, job_application_id, requested_by_user_id, requested_by_email,
              status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          ).run(
            offerEsignId,
            rendered.title,
            rendered.docCategory,
            rendered.renderedText,
            sha256Hex(rendered.renderedText),
            appRow['applicant_user_id'],
            `${appRow['first_name']} ${appRow['last_name']}`,
            String(appRow['email']).toLowerCase(),
            employeeId,
            wfId,
            appRow['id'],
            req.authUser?.id || null,
            req.authUser?.email || null,
            now,
            now,
          );
        }
      }

      db.prepare("UPDATE job_applications SET stage = 'hired', employee_id = ?, workflow_id = ?, updated_at = ? WHERE id = ?").run(
        employeeId,
        wfId,
        now,
        appRow['id'],
      );

      return { employeeId, wfId, offerEsignId };
    });

    const result = tx();
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'APPLICANT_CONVERTED_TO_ONBOARDING',
      resourceType: 'job_application',
      resourceId: String(appRow['id']),
      ipAddress: req.ip,
      details: result,
    });

    res.status(201).json(result);
  });
}
