import crypto from 'node:crypto';
import type { Express } from 'express';
import { type AuthenticatedRequest, requireAuth, requirePermission } from './auth.ts';
import { db, writeAuditLog } from './db.ts';
import { sendTimeOffDecisionEmail } from './mailer.ts';
import type {
  BenefitCategory,
  BenefitCoverageTier,
  LeaveCategory,
} from './types.ts';

function roundHours(val: number): number {
  return Math.round(val * 100) / 100;
}

function roundMoney(val: number): number {
  return Math.round(val * 100) / 100;
}

const VALID_LEAVE_CATEGORIES = new Set<LeaveCategory>([
  'pto',
  'sick',
  'floating',
  'parental',
  'bereavement',
  'unpaid',
]);

const VALID_BENEFIT_CATEGORIES = new Set<BenefitCategory>([
  'medical',
  'dental',
  'vision',
  'retirement_401k',
  'life_disability',
  'hsa_fsa',
]);

const VALID_COVERAGE_TIERS = new Set<BenefitCoverageTier>([
  'employee',
  'employee_spouse',
  'employee_children',
  'family',
  'waived',
]);

export function computeTierCosts(
  baseEmployeeCost: number,
  baseEmployerCost: number,
  tier: BenefitCoverageTier,
): { employeeCost: number; employerCost: number } {
  const mult =
    tier === 'waived'
      ? 0
      : tier === 'employee'
        ? 1
        : tier === 'employee_children'
          ? 1.65
          : tier === 'employee_spouse'
            ? 1.85
            : 2.45;
  return {
    employeeCost: roundMoney(baseEmployeeCost * mult),
    employerCost: roundMoney(baseEmployerCost * mult),
  };
}

export function ensureEmployeeLeaveBalances(employeeId: string): void {
  const emp = db
    .prepare('SELECT id, employment_status FROM employees WHERE id = ?')
    .get(employeeId) as { id: string; employment_status: string } | undefined;
  if (!emp) return;

  const activePolicies = db
    .prepare('SELECT * FROM leave_policies WHERE active = 1 ORDER BY code ASC')
    .all() as Array<{
    id: string;
    code: string;
    accrual_hours_per_period: number;
    annual_max_hours: number;
    is_paid: number;
  }>;

  const now = new Date().toISOString();
  const existingStmt = db.prepare('SELECT id FROM leave_balances WHERE employee_id = ? AND policy_id = ?');
  const insertBal = db.prepare(
    `INSERT INTO leave_balances (id, employee_id, policy_id, accrued_hours, used_hours, pending_hours, carryover_hours, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, 0, ?)`,
  );
  const insertLedger = db.prepare(
    `INSERT INTO leave_ledger (id, employee_id, policy_id, entry_type, hours_delta, balance_after, reason, actor_email, reference_id, created_at)
     VALUES (?, ?, ?, 'initial_grant', ?, ?, ?, 'system', NULL, ?)`,
  );

  for (const pol of activePolicies) {
    const existing = existingStmt.get(employeeId, pol.id);
    if (!existing) {
      // Volunteers do not auto-receive paid leave grants; active paid staff get 1 starter accrual period so balances aren't 0 on day 1
      const initialHours =
        emp.employment_status !== 'volunteer' &&
        emp.employment_status !== 'terminated' &&
        pol.is_paid === 1 &&
        pol.accrual_hours_per_period > 0
          ? roundHours(pol.accrual_hours_per_period)
          : pol.code === 'FLOAT' && emp.employment_status === 'active'
            ? 8
            : 0;
      insertBal.run(`lb_${crypto.randomBytes(6).toString('hex')}`, employeeId, pol.id, initialHours, now);
      if (initialHours > 0) {
        insertLedger.run(
          `ll_${crypto.randomBytes(6).toString('hex')}`,
          employeeId,
          pol.id,
          initialHours,
          initialHours,
          'Initial policy enrollment balance',
          now,
        );
      }
    }
  }
}

export function getEmployeeLeaveBalances(employeeId: string): Array<Record<string, unknown>> {
  ensureEmployeeLeaveBalances(employeeId);
  const rows = db
    .prepare(
      `SELECT lb.*, lp.code AS policy_code, lp.name AS policy_name, lp.leave_category,
              lp.accrual_hours_per_period, lp.annual_max_hours, lp.max_carryover_hours, lp.is_paid, lp.requires_approval
       FROM leave_balances lb
       JOIN leave_policies lp ON lp.id = lb.policy_id
       WHERE lb.employee_id = ? AND lp.active = 1
       ORDER BY lp.code ASC`,
    )
    .all(employeeId) as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const accrued = Number(r['accrued_hours'] || 0);
    const carryover = Number(r['carryover_hours'] || 0);
    const used = Number(r['used_hours'] || 0);
    const pending = Number(r['pending_hours'] || 0);
    const available = roundHours(carryover + accrued - used - pending);
    return {
      ...r,
      available_hours: available,
    };
  });
}

export function syncEmployeePreTaxDeductionsFromBenefits(employeeId: string): number {
  const sumRow = db
    .prepare(
      `SELECT COALESCE(SUM(be.employee_cost_per_period), 0) AS total_pre_tax
       FROM benefit_enrollments be
       JOIN benefit_plans bp ON bp.id = be.plan_id
       WHERE be.employee_id = ? AND be.status = 'active' AND bp.is_pre_tax = 1`,
    )
    .get(employeeId) as { total_pre_tax: number };
  const totalPreTax = roundMoney(sumRow?.total_pre_tax || 0);

  const emp = db
    .prepare('SELECT id, classification_id FROM employees WHERE id = ?')
    .get(employeeId) as { id: string; classification_id: string | null } | undefined;
  if (!emp) return totalPreTax;

  const existingProfile = db
    .prepare('SELECT employee_id FROM payroll_profiles WHERE employee_id = ?')
    .get(employeeId);
  const now = new Date().toISOString();

  if (existingProfile) {
    db.prepare(
      'UPDATE payroll_profiles SET pre_tax_deduction_per_period = ?, updated_at = ? WHERE employee_id = ?',
    ).run(totalPreTax, now, employeeId);
  } else {
    db.prepare(
      `INSERT INTO payroll_profiles
       (employee_id, pay_basis, rate, pay_frequency, filing_status, federal_additional_withholding,
        oregon_allowances, pre_tax_deduction_per_period, post_tax_deduction_per_period,
        exempt_federal, exempt_oregon, updated_at)
       VALUES (?, 'salary', 0, 'biweekly', 'single', 0, 1, ?, 0, 0, 0, ?)`,
    ).run(employeeId, totalPreTax, now);
  }
  return totalPreTax;
}

export function registerTimeOffAndBenefitsRoutes(app: Express): void {
  // -------- Leave Policies (Read + Admin CRUD) --------
  app.get('/api/leave/policies', requireAuth, (req: AuthenticatedRequest, res) => {
    const includeInactive = req.authUser?.permissions.includes('admin:config') && req.query['all'] === '1';
    const rows = includeInactive
      ? db.prepare('SELECT * FROM leave_policies ORDER BY code ASC').all()
      : db.prepare('SELECT * FROM leave_policies WHERE active = 1 ORDER BY code ASC').all();
    res.json(rows);
  });

  app.post('/api/admin/leave-policies', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const {
      code,
      name,
      leave_category,
      accrual_hours_per_period,
      annual_max_hours,
      max_carryover_hours,
      is_paid,
      requires_approval,
      description,
    } = req.body as Record<string, unknown>;

    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) {
      res.status(400).json({ error: 'Policy code and name are required' });
      return;
    }

    const catRaw = String(leave_category || 'pto') as LeaveCategory;
    const category = VALID_LEAVE_CATEGORIES.has(catRaw) ? catRaw : 'pto';
    const accrual = Math.max(0, Number(accrual_hours_per_period || 0));
    const annualMax = Math.max(0, Number(annual_max_hours ?? 240));
    const carryover = Math.max(0, Number(max_carryover_hours ?? 80));
    const id = `lp_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    try {
      db.prepare(
        `INSERT INTO leave_policies
         (id, code, name, leave_category, accrual_hours_per_period, annual_max_hours, max_carryover_hours,
          is_paid, requires_approval, active, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(
        id,
        cleanCode,
        cleanName,
        category,
        roundHours(accrual),
        roundHours(annualMax),
        roundHours(carryover),
        is_paid === false || is_paid === 0 ? 0 : 1,
        requires_approval === false || requires_approval === 0 ? 0 : 1,
        String(description || '').trim().slice(0, 400),
        now,
        now,
      );
    } catch {
      res.status(409).json({ error: 'Leave policy code already exists' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'LEAVE_POLICY_CREATED',
      resourceType: 'leave_policy',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: cleanCode, name: cleanName, accrual_hours_per_period: accrual },
    });

    res.status(201).json(db.prepare('SELECT * FROM leave_policies WHERE id = ?').get(id));
  });

  app.put('/api/admin/leave-policies/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const existing = db.prepare('SELECT * FROM leave_policies WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Leave policy not found' });
      return;
    }

    const {
      code,
      name,
      leave_category,
      accrual_hours_per_period,
      annual_max_hours,
      max_carryover_hours,
      is_paid,
      requires_approval,
      active,
      description,
    } = req.body as Record<string, unknown>;

    const cleanCode = code !== undefined ? String(code).trim().toUpperCase() : String(existing['code']);
    const cleanName = name !== undefined ? String(name).trim() : String(existing['name']);
    if (!cleanCode || !cleanName) {
      res.status(400).json({ error: 'Policy code and name are required' });
      return;
    }

    const catRaw = (leave_category !== undefined ? String(leave_category) : String(existing['leave_category'])) as LeaveCategory;
    const category = VALID_LEAVE_CATEGORIES.has(catRaw) ? catRaw : 'pto';
    const accrual =
      accrual_hours_per_period !== undefined
        ? Math.max(0, Number(accrual_hours_per_period))
        : Number(existing['accrual_hours_per_period']);
    const annualMax =
      annual_max_hours !== undefined ? Math.max(0, Number(annual_max_hours)) : Number(existing['annual_max_hours']);
    const carryover =
      max_carryover_hours !== undefined
        ? Math.max(0, Number(max_carryover_hours))
        : Number(existing['max_carryover_hours']);
    const now = new Date().toISOString();

    try {
      db.prepare(
        `UPDATE leave_policies
         SET code = ?, name = ?, leave_category = ?, accrual_hours_per_period = ?,
             annual_max_hours = ?, max_carryover_hours = ?, is_paid = ?, requires_approval = ?,
             active = ?, description = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        cleanCode,
        cleanName,
        category,
        roundHours(accrual),
        roundHours(annualMax),
        roundHours(carryover),
        is_paid !== undefined ? (is_paid === false || is_paid === 0 ? 0 : 1) : Number(existing['is_paid']),
        requires_approval !== undefined
          ? requires_approval === false || requires_approval === 0
            ? 0
            : 1
          : Number(existing['requires_approval']),
        active !== undefined ? (active === false || active === 0 ? 0 : 1) : Number(existing['active']),
        description !== undefined ? String(description).trim().slice(0, 400) : String(existing['description'] || ''),
        now,
        id,
      );
    } catch {
      res.status(409).json({ error: 'Leave policy code already exists' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'LEAVE_POLICY_UPDATED',
      resourceType: 'leave_policy',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: cleanCode, name: cleanName },
    });

    res.json(db.prepare('SELECT * FROM leave_policies WHERE id = ?').get(id));
  });

  app.delete('/api/admin/leave-policies/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const reqCount = (db.prepare('SELECT COUNT(*) AS cnt FROM time_off_requests WHERE policy_id = ?').get(id) as { cnt: number }).cnt;
    if (reqCount > 0) {
      db.prepare('UPDATE leave_policies SET active = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
      res.json({ ok: true, archived: true });
      return;
    }
    db.prepare('DELETE FROM leave_policies WHERE id = ?').run(id);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'LEAVE_POLICY_DELETED',
      resourceType: 'leave_policy',
      resourceId: id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  // -------- Leave Balances & Accrual Ledger --------
  app.get('/api/leave/balances', requireAuth, (req: AuthenticatedRequest, res) => {
    const requestedEmpId = typeof req.query['employeeId'] === 'string' ? req.query['employeeId'].trim() : '';
    const targetEmpId = requestedEmpId || req.authUser?.employee_id || '';
    if (!targetEmpId) {
      res.json([]);
      return;
    }

    const perms = req.authUser?.permissions || [];
    const isSelf = req.authUser?.employee_id === targetEmpId;
    const isHrOrPayroll =
      perms.includes('directory:read') || perms.includes('payroll:read') || perms.includes('admin:config');
    const isManager = Boolean(
      req.authUser?.employee_id &&
        db
          .prepare('SELECT 1 FROM employees WHERE id = ? AND manager_id = ?')
          .get(targetEmpId, req.authUser.employee_id),
    );

    if (!isSelf && !isHrOrPayroll && !isManager) {
      res.status(403).json({ error: 'Not authorized to view leave balances for this employee' });
      return;
    }

    res.json(getEmployeeLeaveBalances(targetEmpId));
  });

  app.get('/api/leave/ledger', requireAuth, (req: AuthenticatedRequest, res) => {
    const requestedEmpId = typeof req.query['employeeId'] === 'string' ? req.query['employeeId'].trim() : '';
    const targetEmpId = requestedEmpId || req.authUser?.employee_id || '';
    if (!targetEmpId) {
      res.json([]);
      return;
    }

    const perms = req.authUser?.permissions || [];
    const isSelf = req.authUser?.employee_id === targetEmpId;
    const isHrOrPayroll =
      perms.includes('directory:read') || perms.includes('payroll:read') || perms.includes('admin:config');

    if (!isSelf && !isHrOrPayroll) {
      res.status(403).json({ error: 'Not authorized to view leave ledger for this employee' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT ll.*, lp.code AS policy_code, lp.name AS policy_name
         FROM leave_ledger ll
         JOIN leave_policies lp ON lp.id = ll.policy_id
         WHERE ll.employee_id = ?
         ORDER BY ll.created_at DESC
         LIMIT 100`,
      )
      .all(targetEmpId);
    res.json(rows);
  });

  app.post('/api/leave/balances/adjust', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    if (!perms.includes('admin:config') && !perms.includes('payroll:run') && !perms.includes('directory:write')) {
      res.status(403).json({ error: 'Insufficient permissions to adjust leave balances' });
      return;
    }

    const { employee_id, policy_id, hours_delta, reason } = req.body as {
      employee_id?: string;
      policy_id?: string;
      hours_delta?: number;
      reason?: string;
    };

    const cleanReason = (reason || '').trim();
    const delta = Number(hours_delta);
    if (!employee_id || !policy_id || !Number.isFinite(delta) || delta === 0 || !cleanReason) {
      res.status(400).json({ error: 'employee_id, policy_id, non-zero hours_delta, and reason are required' });
      return;
    }
    if (Math.abs(delta) > 1000) {
      res.status(400).json({ error: 'Adjustment magnitude exceeds single-entry safety limit (1000 hours)' });
      return;
    }

    ensureEmployeeLeaveBalances(employee_id);
    const bal = db
      .prepare('SELECT * FROM leave_balances WHERE employee_id = ? AND policy_id = ?')
      .get(employee_id, policy_id) as Record<string, unknown> | undefined;
    if (!bal) {
      res.status(404).json({ error: 'Leave balance record not found for active policy' });
      return;
    }

    const nextAccrued = roundHours(Number(bal['accrued_hours'] || 0) + delta);
    const availableAfter = roundHours(
      Number(bal['carryover_hours'] || 0) +
        nextAccrued -
        Number(bal['used_hours'] || 0) -
        Number(bal['pending_hours'] || 0),
    );
    if (availableAfter < -40) {
      res.status(400).json({ error: 'Adjustment would push available balance below -40 hours' });
      return;
    }

    const now = new Date().toISOString();
    const ledgerId = `ll_${crypto.randomBytes(6).toString('hex')}`;
    const tx = db.transaction(() => {
      db.prepare('UPDATE leave_balances SET accrued_hours = ?, updated_at = ? WHERE id = ?').run(
        nextAccrued,
        now,
        String(bal['id']),
      );
      db.prepare(
        `INSERT INTO leave_ledger
         (id, employee_id, policy_id, entry_type, hours_delta, balance_after, reason, actor_email, reference_id, created_at)
         VALUES (?, ?, ?, 'manual_adjustment', ?, ?, ?, ?, NULL, ?)`,
      ).run(
        ledgerId,
        employee_id,
        policy_id,
        roundHours(delta),
        availableAfter,
        cleanReason.slice(0, 300),
        req.authUser?.email || null,
        now,
      );
    });
    tx();

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'LEAVE_BALANCE_ADJUSTED',
      resourceType: 'employee',
      resourceId: employee_id,
      ipAddress: req.ip,
      details: { policy_id, hours_delta: roundHours(delta), available_after: availableAfter, reason: cleanReason },
    });

    res.json({ ok: true, available_after: availableAfter, balances: getEmployeeLeaveBalances(employee_id) });
  });

  app.post('/api/leave/accruals/run', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    if (!perms.includes('payroll:run') && !perms.includes('admin:config')) {
      res.status(403).json({ error: 'Payroll or Admin permission required to run leave accruals' });
      return;
    }

    const { period_label, employee_ids } = req.body as {
      period_label?: string;
      employee_ids?: string[];
    };
    const label = (period_label || `Accrual Cycle ${new Date().toISOString().slice(0, 10)}`).trim().slice(0, 120);

    const policies = db
      .prepare('SELECT * FROM leave_policies WHERE active = 1 AND accrual_hours_per_period > 0')
      .all() as Array<{
      id: string;
      code: string;
      name: string;
      accrual_hours_per_period: number;
      annual_max_hours: number;
    }>;

    const targetEmps = (
      db
        .prepare("SELECT id, employee_number, first_name, last_name, employment_status FROM employees WHERE employment_status = 'active'")
        .all() as Array<{
        id: string;
        employee_number: string;
        first_name: string;
        last_name: string;
        employment_status: string;
      }>
    ).filter((e) => !Array.isArray(employee_ids) || employee_ids.length === 0 || employee_ids.includes(e.id));

    const now = new Date().toISOString();
    let totalHoursAdded = 0;
    let creditsPosted = 0;

    const tx = db.transaction(() => {
      for (const emp of targetEmps) {
        ensureEmployeeLeaveBalances(emp.id);
        for (const pol of policies) {
          const bal = db
            .prepare('SELECT * FROM leave_balances WHERE employee_id = ? AND policy_id = ?')
            .get(emp.id, pol.id) as Record<string, unknown> | undefined;
          if (!bal) continue;

          const currentAccrued = Number(bal['accrued_hours'] || 0);
          const carryover = Number(bal['carryover_hours'] || 0);
          const used = Number(bal['used_hours'] || 0);
          const pending = Number(bal['pending_hours'] || 0);
          const currentAvailable = carryover + currentAccrued - used - pending;

          let delta = Number(pol.accrual_hours_per_period);
          if (pol.annual_max_hours > 0) {
            const room = Math.max(0, pol.annual_max_hours - currentAvailable);
            delta = Math.min(delta, room);
          }
          delta = roundHours(delta);
          if (delta <= 0) continue;

          const nextAccrued = roundHours(currentAccrued + delta);
          const balanceAfter = roundHours(currentAvailable + delta);

          db.prepare('UPDATE leave_balances SET accrued_hours = ?, updated_at = ? WHERE id = ?').run(
            nextAccrued,
            now,
            String(bal['id']),
          );
          db.prepare(
            `INSERT INTO leave_ledger
             (id, employee_id, policy_id, entry_type, hours_delta, balance_after, reason, actor_email, reference_id, created_at)
             VALUES (?, ?, ?, 'accrual_cycle', ?, ?, ?, ?, NULL, ?)`,
          ).run(
            `ll_${crypto.randomBytes(6).toString('hex')}`,
            emp.id,
            pol.id,
            delta,
            balanceAfter,
            label,
            req.authUser?.email || null,
            now,
          );

          totalHoursAdded = roundHours(totalHoursAdded + delta);
          creditsPosted += 1;
        }
      }
    });
    tx();

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'LEAVE_ACCRUAL_CYCLE_RUN',
      resourceType: 'leave_ledger',
      ipAddress: req.ip,
      details: { period_label: label, employees_processed: targetEmps.length, credits_posted: creditsPosted, total_hours_added: totalHoursAdded },
    });

    res.json({
      ok: true,
      period_label: label,
      employees_processed: targetEmps.length,
      credits_posted: creditsPosted,
      total_hours_added: totalHoursAdded,
    });
  });

  // -------- Time-Off Requests & Manager/HR Approvals --------
  app.get('/api/leave/requests', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const empId = req.authUser?.employee_id || null;
    const isHrOrPayroll =
      perms.includes('directory:write') || perms.includes('payroll:run') || perms.includes('admin:config');

    const myRequests = empId
      ? db
          .prepare(
            `SELECT tr.*, e.employee_number, e.first_name, e.last_name, e.manager_id,
                    d.name AS department_name, lp.code AS policy_code, lp.name AS policy_name, lp.leave_category
             FROM time_off_requests tr
             JOIN employees e ON e.id = tr.employee_id
             LEFT JOIN departments d ON d.id = e.department_id
             JOIN leave_policies lp ON lp.id = tr.policy_id
             WHERE tr.employee_id = ?
             ORDER BY tr.created_at DESC`,
          )
          .all(empId)
      : [];

    let teamRequests: unknown[] = [];
    if (isHrOrPayroll) {
      teamRequests = db
        .prepare(
          `SELECT tr.*, e.employee_number, e.first_name, e.last_name, e.manager_id,
                  d.name AS department_name, lp.code AS policy_code, lp.name AS policy_name, lp.leave_category
           FROM time_off_requests tr
           JOIN employees e ON e.id = tr.employee_id
           LEFT JOIN departments d ON d.id = e.department_id
           JOIN leave_policies lp ON lp.id = tr.policy_id
           ORDER BY CASE WHEN tr.status = 'pending' THEN 0 ELSE 1 END, tr.created_at DESC
           LIMIT 200`,
        )
        .all();
    } else if (empId) {
      teamRequests = db
        .prepare(
          `SELECT tr.*, e.employee_number, e.first_name, e.last_name, e.manager_id,
                  d.name AS department_name, lp.code AS policy_code, lp.name AS policy_name, lp.leave_category
           FROM time_off_requests tr
           JOIN employees e ON e.id = tr.employee_id
           LEFT JOIN departments d ON d.id = e.department_id
           JOIN leave_policies lp ON lp.id = tr.policy_id
           WHERE e.manager_id = ?
           ORDER BY CASE WHEN tr.status = 'pending' THEN 0 ELSE 1 END, tr.created_at DESC
           LIMIT 100`,
        )
        .all(empId);
    }

    res.json({ myRequests, teamRequests, canApproveAny: isHrOrPayroll });
  });

  app.post('/api/leave/requests', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const isHr = perms.includes('directory:write') || perms.includes('admin:config') || perms.includes('payroll:run');
    const { employee_id, policy_id, start_date, end_date, hours, reason } = req.body as {
      employee_id?: string;
      policy_id?: string;
      start_date?: string;
      end_date?: string;
      hours?: number;
      reason?: string;
    };

    const targetEmpId = employee_id && isHr ? employee_id : req.authUser?.employee_id || '';
    if (!targetEmpId) {
      res.status(400).json({ error: 'Employee profile link is required to submit a time-off request' });
      return;
    }
    if (targetEmpId !== req.authUser?.employee_id && !isHr) {
      res.status(403).json({ error: 'Not authorized to submit time-off requests for another employee' });
      return;
    }
    if (!policy_id || !start_date || !end_date) {
      res.status(400).json({ error: 'policy_id, start_date, and end_date are required' });
      return;
    }
    if (end_date < start_date) {
      res.status(400).json({ error: 'End date must be on or after start date' });
      return;
    }
    const reqHours = roundHours(Number(hours));
    if (!Number.isFinite(reqHours) || reqHours <= 0 || reqHours > 400) {
      res.status(400).json({ error: 'Requested hours must be between 0.25 and 400 hours' });
      return;
    }

    const policy = db
      .prepare('SELECT * FROM leave_policies WHERE id = ? AND active = 1')
      .get(policy_id) as { id: string; code: string; name: string; annual_max_hours: number; is_paid: number; requires_approval: number } | undefined;
    if (!policy) {
      res.status(404).json({ error: 'Selected leave policy not found or inactive' });
      return;
    }

    ensureEmployeeLeaveBalances(targetEmpId);
    const bal = db
      .prepare('SELECT * FROM leave_balances WHERE employee_id = ? AND policy_id = ?')
      .get(targetEmpId, policy_id) as Record<string, unknown> | undefined;
    if (!bal) {
      res.status(400).json({ error: 'Leave balance not initialized' });
      return;
    }

    const available = roundHours(
      Number(bal['carryover_hours'] || 0) +
        Number(bal['accrued_hours'] || 0) -
        Number(bal['used_hours'] || 0) -
        Number(bal['pending_hours'] || 0),
    );
    if (policy.is_paid === 1 && reqHours > available) {
      res.status(400).json({
        error: `Insufficient ${policy.name} balance (${available.toFixed(2)} hrs available, requested ${reqHours.toFixed(2)} hrs)`,
      });
      return;
    }

    const id = `tor_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const autoApprove = policy.requires_approval === 0;

    const tx = db.transaction(() => {
      if (autoApprove) {
        db.prepare('UPDATE leave_balances SET used_hours = used_hours + ?, updated_at = ? WHERE id = ?').run(
          reqHours,
          now,
          String(bal['id']),
        );
        db.prepare(
          `INSERT INTO leave_ledger
           (id, employee_id, policy_id, entry_type, hours_delta, balance_after, reason, actor_email, reference_id, created_at)
           VALUES (?, ?, ?, 'request_approved', ?, ?, ?, ?, ?, ?)`,
        ).run(
          `ll_${crypto.randomBytes(6).toString('hex')}`,
          targetEmpId,
          policy_id,
          -reqHours,
          roundHours(available - reqHours),
          `Auto-approved ${start_date} to ${end_date}`,
          req.authUser?.email || null,
          id,
          now,
        );
      } else {
        db.prepare('UPDATE leave_balances SET pending_hours = pending_hours + ?, updated_at = ? WHERE id = ?').run(
          reqHours,
          now,
          String(bal['id']),
        );
      }

      db.prepare(
        `INSERT INTO time_off_requests
         (id, employee_id, policy_id, start_date, end_date, hours, reason, status, reviewer_name, reviewed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        targetEmpId,
        policy_id,
        start_date.slice(0, 10),
        end_date.slice(0, 10),
        reqHours,
        String(reason || '').trim().slice(0, 500),
        autoApprove ? 'approved' : 'pending',
        autoApprove ? 'Policy Auto-Approval' : null,
        autoApprove ? now : null,
        now,
        now,
      );
    });
    tx();

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'TIME_OFF_REQUEST_SUBMITTED',
      resourceType: 'time_off_request',
      resourceId: id,
      ipAddress: req.ip,
      details: { employee_id: targetEmpId, policy_code: policy.code, start_date, end_date, hours: reqHours },
    });

    res.status(201).json(
      db
        .prepare(
          `SELECT tr.*, e.employee_number, e.first_name, e.last_name, lp.code AS policy_code, lp.name AS policy_name
           FROM time_off_requests tr
           JOIN employees e ON e.id = tr.employee_id
           JOIN leave_policies lp ON lp.id = tr.policy_id
           WHERE tr.id = ?`,
        )
        .get(id),
    );
  });

  app.post('/api/leave/requests/:id/decision', requireAuth, (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const { decision, comment } = req.body as { decision?: 'approve' | 'deny'; comment?: string };
    if (decision !== 'approve' && decision !== 'deny') {
      res.status(400).json({ error: 'decision must be approve or deny' });
      return;
    }

    const row = db
      .prepare(
        `SELECT tr.*, e.manager_id, e.first_name, e.last_name, e.work_email,
                lp.code AS policy_code, lp.name AS policy_name
         FROM time_off_requests tr
         JOIN employees e ON e.id = tr.employee_id
         JOIN leave_policies lp ON lp.id = tr.policy_id
         WHERE tr.id = ?`,
      )
      .get(id) as
      | {
          id: string;
          employee_id: string;
          policy_id: string;
          policy_code: string;
          policy_name: string;
          start_date: string;
          end_date: string;
          hours: number;
          status: string;
          manager_id: string | null;
          first_name: string;
          last_name: string;
          work_email: string;
        }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Time-off request not found' });
      return;
    }
    if (row.status !== 'pending') {
      res.status(400).json({ error: `Request is already ${row.status}` });
      return;
    }

    const perms = req.authUser?.permissions || [];
    const isAdminOrHr = perms.includes('directory:write') || perms.includes('payroll:run') || perms.includes('admin:config');
    const isDirectManager = Boolean(req.authUser?.employee_id && row.manager_id === req.authUser.employee_id);
    if (!isAdminOrHr && !isDirectManager) {
      res.status(403).json({ error: 'Only the employee manager, HR, Payroll, or Admin can approve/deny this request' });
      return;
    }
    if (row.employee_id === req.authUser?.employee_id && !perms.includes('admin:config')) {
      res.status(403).json({ error: 'Self-approval of your own time-off request is not permitted' });
      return;
    }

    const bal = db
      .prepare('SELECT * FROM leave_balances WHERE employee_id = ? AND policy_id = ?')
      .get(row.employee_id, row.policy_id) as Record<string, unknown> | undefined;
    const now = new Date().toISOString();
    const nextStatus = decision === 'approve' ? 'approved' : 'denied';
    const cleanComment = String(comment || '').trim().slice(0, 400);

    const tx = db.transaction(() => {
      if (bal) {
        const nextPending = Math.max(0, roundHours(Number(bal['pending_hours'] || 0) - row.hours));
        const nextUsed =
          decision === 'approve'
            ? roundHours(Number(bal['used_hours'] || 0) + row.hours)
            : Number(bal['used_hours'] || 0);
        const balAfter = roundHours(
          Number(bal['carryover_hours'] || 0) +
            Number(bal['accrued_hours'] || 0) -
            nextUsed -
            nextPending,
        );

        db.prepare('UPDATE leave_balances SET pending_hours = ?, used_hours = ?, updated_at = ? WHERE id = ?').run(
          nextPending,
          nextUsed,
          now,
          String(bal['id']),
        );

        if (decision === 'approve') {
          db.prepare(
            `INSERT INTO leave_ledger
             (id, employee_id, policy_id, entry_type, hours_delta, balance_after, reason, actor_email, reference_id, created_at)
             VALUES (?, ?, ?, 'request_approved', ?, ?, ?, ?, ?, ?)`,
          ).run(
            `ll_${crypto.randomBytes(6).toString('hex')}`,
            row.employee_id,
            row.policy_id,
            -roundHours(row.hours),
            balAfter,
            `${row.start_date} to ${row.end_date}`,
            req.authUser?.email || null,
            row.id,
            now,
          );
        }
      }

      db.prepare(
        `UPDATE time_off_requests
         SET status = ?, reviewer_user_id = ?, reviewer_name = ?, reviewer_comment = ?, reviewed_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextStatus,
        req.authUser?.id || null,
        req.authUser?.display_name || req.authUser?.email || 'Reviewer',
        cleanComment,
        now,
        now,
        row.id,
      );
    });
    tx();

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: decision === 'approve' ? 'TIME_OFF_REQUEST_APPROVED' : 'TIME_OFF_REQUEST_DENIED',
      resourceType: 'time_off_request',
      resourceId: row.id,
      ipAddress: req.ip,
      details: { employee_id: row.employee_id, hours: row.hours, policy_code: row.policy_code, comment: cleanComment },
    });

    if (row.work_email) {
      void sendTimeOffDecisionEmail({
        to: row.work_email,
        employeeName: `${row.first_name} ${row.last_name}`.trim(),
        policyName: row.policy_name,
        startDate: row.start_date,
        endDate: row.end_date,
        hours: row.hours,
        status: nextStatus,
        reviewerName: req.authUser?.display_name || req.authUser?.email || 'Manager / HR',
        comment: cleanComment,
      });
    }

    res.json({ ok: true, status: nextStatus });
  });

  app.post('/api/leave/requests/:id/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const row = db
      .prepare('SELECT * FROM time_off_requests WHERE id = ?')
      .get(id) as
      | { id: string; employee_id: string; policy_id: string; hours: number; status: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Request not found' });
      return;
    }

    const perms = req.authUser?.permissions || [];
    const isAdminOrHr = perms.includes('directory:write') || perms.includes('admin:config') || perms.includes('payroll:run');
    const isOwner = req.authUser?.employee_id === row.employee_id;
    if (!isOwner && !isAdminOrHr) {
      res.status(403).json({ error: 'Not authorized to cancel this request' });
      return;
    }
    if (row.status !== 'pending' && !(row.status === 'approved' && isAdminOrHr)) {
      res.status(400).json({ error: 'Only pending requests can be cancelled by employees' });
      return;
    }

    const bal = db
      .prepare('SELECT * FROM leave_balances WHERE employee_id = ? AND policy_id = ?')
      .get(row.employee_id, row.policy_id) as Record<string, unknown> | undefined;
    const now = new Date().toISOString();

    const tx = db.transaction(() => {
      if (bal) {
        if (row.status === 'pending') {
          const nextPending = Math.max(0, roundHours(Number(bal['pending_hours'] || 0) - row.hours));
          db.prepare('UPDATE leave_balances SET pending_hours = ?, updated_at = ? WHERE id = ?').run(
            nextPending,
            now,
            String(bal['id']),
          );
        } else if (row.status === 'approved') {
          const nextUsed = Math.max(0, roundHours(Number(bal['used_hours'] || 0) - row.hours));
          db.prepare('UPDATE leave_balances SET used_hours = ?, updated_at = ? WHERE id = ?').run(
            nextUsed,
            now,
            String(bal['id']),
          );
          const balAfter = roundHours(
            Number(bal['carryover_hours'] || 0) +
              Number(bal['accrued_hours'] || 0) -
              nextUsed -
              Number(bal['pending_hours'] || 0),
          );
          db.prepare(
            `INSERT INTO leave_ledger
             (id, employee_id, policy_id, entry_type, hours_delta, balance_after, reason, actor_email, reference_id, created_at)
             VALUES (?, ?, ?, 'manual_adjustment', ?, ?, ?, ?, ?, ?)`,
          ).run(
            `ll_${crypto.randomBytes(6).toString('hex')}`,
            row.employee_id,
            row.policy_id,
            roundHours(row.hours),
            balAfter,
            'Approved request cancelled & hours restored',
            req.authUser?.email || null,
            row.id,
            now,
          );
        }
      }
      db.prepare("UPDATE time_off_requests SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now, row.id);
    });
    tx();

    res.json({ ok: true });
  });

  // -------- Benefits Plans (Read + Admin CRUD) --------
  app.get('/api/benefits/plans', requireAuth, (req: AuthenticatedRequest, res) => {
    const includeInactive = req.authUser?.permissions.includes('admin:config') && req.query['all'] === '1';
    const rows = includeInactive
      ? db.prepare('SELECT * FROM benefit_plans ORDER BY category ASC, code ASC').all()
      : db.prepare('SELECT * FROM benefit_plans WHERE active = 1 ORDER BY category ASC, code ASC').all();
    res.json(rows);
  });

  app.post('/api/admin/benefit-plans', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const {
      code,
      name,
      category,
      carrier,
      description,
      employee_cost_per_period,
      employer_cost_per_period,
      is_pre_tax,
    } = req.body as Record<string, unknown>;

    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) {
      res.status(400).json({ error: 'Plan code and name are required' });
      return;
    }
    const catRaw = String(category || 'medical') as BenefitCategory;
    const resolvedCat = VALID_BENEFIT_CATEGORIES.has(catRaw) ? catRaw : 'medical';
    const id = `bp_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    try {
      db.prepare(
        `INSERT INTO benefit_plans
         (id, code, name, category, carrier, description, employee_cost_per_period, employer_cost_per_period, is_pre_tax, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(
        id,
        cleanCode,
        cleanName,
        resolvedCat,
        String(carrier || '').trim().slice(0, 120),
        String(description || '').trim().slice(0, 400),
        roundMoney(Math.max(0, Number(employee_cost_per_period || 0))),
        roundMoney(Math.max(0, Number(employer_cost_per_period || 0))),
        is_pre_tax === false || is_pre_tax === 0 ? 0 : 1,
        now,
        now,
      );
    } catch {
      res.status(409).json({ error: 'Benefit plan code already exists' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'BENEFIT_PLAN_CREATED',
      resourceType: 'benefit_plan',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: cleanCode, name: cleanName, category: resolvedCat },
    });

    res.status(201).json(db.prepare('SELECT * FROM benefit_plans WHERE id = ?').get(id));
  });

  app.put('/api/admin/benefit-plans/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const existing = db.prepare('SELECT * FROM benefit_plans WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Benefit plan not found' });
      return;
    }

    const {
      code,
      name,
      category,
      carrier,
      description,
      employee_cost_per_period,
      employer_cost_per_period,
      is_pre_tax,
      active,
    } = req.body as Record<string, unknown>;

    const cleanCode = code !== undefined ? String(code).trim().toUpperCase() : String(existing['code']);
    const cleanName = name !== undefined ? String(name).trim() : String(existing['name']);
    if (!cleanCode || !cleanName) {
      res.status(400).json({ error: 'Plan code and name are required' });
      return;
    }
    const catRaw = (category !== undefined ? String(category) : String(existing['category'])) as BenefitCategory;
    const resolvedCat = VALID_BENEFIT_CATEGORIES.has(catRaw) ? catRaw : 'medical';
    const now = new Date().toISOString();

    try {
      db.prepare(
        `UPDATE benefit_plans
         SET code = ?, name = ?, category = ?, carrier = ?, description = ?,
             employee_cost_per_period = ?, employer_cost_per_period = ?, is_pre_tax = ?, active = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        cleanCode,
        cleanName,
        resolvedCat,
        carrier !== undefined ? String(carrier).trim().slice(0, 120) : String(existing['carrier'] || ''),
        description !== undefined ? String(description).trim().slice(0, 400) : String(existing['description'] || ''),
        employee_cost_per_period !== undefined
          ? roundMoney(Math.max(0, Number(employee_cost_per_period)))
          : Number(existing['employee_cost_per_period']),
        employer_cost_per_period !== undefined
          ? roundMoney(Math.max(0, Number(employer_cost_per_period)))
          : Number(existing['employer_cost_per_period']),
        is_pre_tax !== undefined ? (is_pre_tax === false || is_pre_tax === 0 ? 0 : 1) : Number(existing['is_pre_tax']),
        active !== undefined ? (active === false || active === 0 ? 0 : 1) : Number(existing['active']),
        now,
        id,
      );
    } catch {
      res.status(409).json({ error: 'Benefit plan code already exists' });
      return;
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'BENEFIT_PLAN_UPDATED',
      resourceType: 'benefit_plan',
      resourceId: id,
      ipAddress: req.ip,
      details: { code: cleanCode, name: cleanName },
    });

    res.json(db.prepare('SELECT * FROM benefit_plans WHERE id = ?').get(id));
  });

  app.delete('/api/admin/benefit-plans/:id', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const count = (db.prepare('SELECT COUNT(*) AS cnt FROM benefit_enrollments WHERE plan_id = ?').get(id) as { cnt: number }).cnt;
    if (count > 0) {
      db.prepare('UPDATE benefit_plans SET active = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
      res.json({ ok: true, archived: true });
      return;
    }
    db.prepare('DELETE FROM benefit_plans WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // -------- Benefit Enrollments --------
  app.get('/api/benefits/enrollments', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const isHrOrPayroll =
      perms.includes('directory:write') || perms.includes('payroll:read') || perms.includes('admin:config');
    const requestedEmpId = typeof req.query['employeeId'] === 'string' ? req.query['employeeId'].trim() : '';
    const allFlag = req.query['all'] === '1';

    if (allFlag && isHrOrPayroll) {
      const rows = db
        .prepare(
          `SELECT be.*, e.employee_number, e.first_name, e.last_name, d.name AS department_name,
                  bp.code AS plan_code, bp.name AS plan_name, bp.category, bp.carrier, bp.is_pre_tax
           FROM benefit_enrollments be
           JOIN employees e ON e.id = be.employee_id
           LEFT JOIN departments d ON d.id = e.department_id
           JOIN benefit_plans bp ON bp.id = be.plan_id
           ORDER BY CASE WHEN be.status = 'pending' THEN 0 WHEN be.status = 'active' THEN 1 ELSE 2 END, be.updated_at DESC
           LIMIT 300`,
        )
        .all();
      res.json(rows);
      return;
    }

    const targetEmpId = requestedEmpId || req.authUser?.employee_id || '';
    if (!targetEmpId) {
      res.json([]);
      return;
    }
    const isSelf = req.authUser?.employee_id === targetEmpId;
    if (!isSelf && !isHrOrPayroll && !perms.includes('directory:read')) {
      res.status(403).json({ error: 'Not authorized to inspect benefit enrollments' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT be.*, e.employee_number, e.first_name, e.last_name, d.name AS department_name,
                bp.code AS plan_code, bp.name AS plan_name, bp.category, bp.carrier, bp.is_pre_tax
         FROM benefit_enrollments be
         JOIN employees e ON e.id = be.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         JOIN benefit_plans bp ON bp.id = be.plan_id
         WHERE be.employee_id = ?
         ORDER BY be.updated_at DESC`,
      )
      .all(targetEmpId);
    res.json(rows);
  });

  app.post('/api/benefits/enrollments', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const isHrOrPayroll =
      perms.includes('directory:write') || perms.includes('payroll:run') || perms.includes('admin:config');

    const {
      employee_id,
      plan_id,
      coverage_tier,
      effective_date,
      status,
      employee_cost_per_period,
      employer_cost_per_period,
      notes,
      sync_payroll,
    } = req.body as Record<string, unknown>;

    const targetEmpId = employee_id && isHrOrPayroll ? String(employee_id) : req.authUser?.employee_id || '';
    if (!targetEmpId || !plan_id) {
      res.status(400).json({ error: 'employee_id and plan_id are required' });
      return;
    }
    if (targetEmpId !== req.authUser?.employee_id && !isHrOrPayroll) {
      res.status(403).json({ error: 'Not authorized to enroll another employee' });
      return;
    }

    const plan = db.prepare('SELECT * FROM benefit_plans WHERE id = ? AND active = 1').get(String(plan_id)) as
      | {
          id: string;
          code: string;
          name: string;
          employee_cost_per_period: number;
          employer_cost_per_period: number;
        }
      | undefined;
    if (!plan) {
      res.status(404).json({ error: 'Benefit plan not found or inactive' });
      return;
    }

    const tierRaw = String(coverage_tier || 'employee') as BenefitCoverageTier;
    const tier = VALID_COVERAGE_TIERS.has(tierRaw) ? tierRaw : 'employee';
    const computed = computeTierCosts(plan.employee_cost_per_period, plan.employer_cost_per_period, tier);

    const resolvedEeCost =
      isHrOrPayroll && employee_cost_per_period !== undefined
        ? roundMoney(Math.max(0, Number(employee_cost_per_period)))
        : computed.employeeCost;
    const resolvedErCost =
      isHrOrPayroll && employer_cost_per_period !== undefined
        ? roundMoney(Math.max(0, Number(employer_cost_per_period)))
        : computed.employerCost;

    const resolvedStatus =
      tier === 'waived'
        ? 'waived'
        : isHrOrPayroll && status && ['pending', 'active', 'waived', 'terminated'].includes(String(status))
          ? String(status)
          : 'pending';

    const effDate = String(effective_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const id = `be_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO benefit_enrollments
       (id, employee_id, plan_id, coverage_tier, status, effective_date, end_date,
        employee_cost_per_period, employer_cost_per_period, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      targetEmpId,
      plan.id,
      tier,
      resolvedStatus,
      effDate,
      resolvedEeCost,
      resolvedErCost,
      String(notes || '').trim().slice(0, 400),
      now,
      now,
    );

    if (isHrOrPayroll && sync_payroll) {
      syncEmployeePreTaxDeductionsFromBenefits(targetEmpId);
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'BENEFIT_ENROLLMENT_CREATED',
      resourceType: 'benefit_enrollment',
      resourceId: id,
      ipAddress: req.ip,
      details: { employee_id: targetEmpId, plan_code: plan.code, coverage_tier: tier, status: resolvedStatus },
    });

    res.status(201).json(
      db
        .prepare(
          `SELECT be.*, bp.code AS plan_code, bp.name AS plan_name, bp.category, bp.carrier, bp.is_pre_tax
           FROM benefit_enrollments be
           JOIN benefit_plans bp ON bp.id = be.plan_id
           WHERE be.id = ?`,
        )
        .get(id),
    );
  });

  app.patch('/api/benefits/enrollments/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const perms = req.authUser?.permissions || [];
    const isHrOrPayroll =
      perms.includes('directory:write') || perms.includes('payroll:run') || perms.includes('admin:config');
    if (!isHrOrPayroll) {
      res.status(403).json({ error: 'HR, Payroll, or Admin permission required to update enrollments' });
      return;
    }

    const id = req.params['id'];
    const existing = db.prepare('SELECT * FROM benefit_enrollments WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Enrollment not found' });
      return;
    }

    const { coverage_tier, status, effective_date, end_date, employee_cost_per_period, employer_cost_per_period, notes, sync_payroll } =
      req.body as Record<string, unknown>;

    const tierRaw = (coverage_tier !== undefined ? String(coverage_tier) : String(existing['coverage_tier'])) as BenefitCoverageTier;
    const tier = VALID_COVERAGE_TIERS.has(tierRaw) ? tierRaw : 'employee';
    const nextStatus =
      status !== undefined && ['pending', 'active', 'waived', 'terminated'].includes(String(status))
        ? String(status)
        : String(existing['status']);

    const plan = db
      .prepare('SELECT employee_cost_per_period, employer_cost_per_period FROM benefit_plans WHERE id = ?')
      .get(String(existing['plan_id'])) as { employee_cost_per_period: number; employer_cost_per_period: number } | undefined;

    let nextEe = Number(existing['employee_cost_per_period'] || 0);
    let nextEr = Number(existing['employer_cost_per_period'] || 0);
    if (employee_cost_per_period !== undefined) {
      nextEe = roundMoney(Math.max(0, Number(employee_cost_per_period)));
    } else if (coverage_tier !== undefined && plan) {
      nextEe = computeTierCosts(plan.employee_cost_per_period, plan.employer_cost_per_period, tier).employeeCost;
    }
    if (employer_cost_per_period !== undefined) {
      nextEr = roundMoney(Math.max(0, Number(employer_cost_per_period)));
    } else if (coverage_tier !== undefined && plan) {
      nextEr = computeTierCosts(plan.employee_cost_per_period, plan.employer_cost_per_period, tier).employerCost;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE benefit_enrollments
       SET coverage_tier = ?, status = ?, effective_date = ?, end_date = ?,
           employee_cost_per_period = ?, employer_cost_per_period = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      tier,
      nextStatus,
      effective_date !== undefined ? String(effective_date).slice(0, 10) : String(existing['effective_date']),
      end_date !== undefined ? (end_date ? String(end_date).slice(0, 10) : null) : existing['end_date'],
      nextEe,
      nextEr,
      notes !== undefined ? String(notes).trim().slice(0, 400) : String(existing['notes'] || ''),
      now,
      id,
    );

    if (sync_payroll) {
      syncEmployeePreTaxDeductionsFromBenefits(String(existing['employee_id']));
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'BENEFIT_ENROLLMENT_UPDATED',
      resourceType: 'benefit_enrollment',
      resourceId: id,
      ipAddress: req.ip,
      details: { employee_id: existing['employee_id'], status: nextStatus, coverage_tier: tier },
    });

    res.json(
      db
        .prepare(
          `SELECT be.*, bp.code AS plan_code, bp.name AS plan_name, bp.category, bp.carrier, bp.is_pre_tax
           FROM benefit_enrollments be
           JOIN benefit_plans bp ON bp.id = be.plan_id
           WHERE be.id = ?`,
        )
        .get(id),
    );
  });

  app.delete('/api/benefits/enrollments/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const existing = db.prepare('SELECT * FROM benefit_enrollments WHERE id = ?').get(id) as
      | { id: string; employee_id: string; status: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Enrollment not found' });
      return;
    }

    const perms = req.authUser?.permissions || [];
    const isHrOrPayroll =
      perms.includes('directory:write') || perms.includes('payroll:run') || perms.includes('admin:config');
    const isSelfPending = req.authUser?.employee_id === existing.employee_id && existing.status === 'pending';

    if (!isHrOrPayroll && !isSelfPending) {
      res.status(403).json({ error: 'Not authorized to remove this enrollment' });
      return;
    }

    db.prepare('DELETE FROM benefit_enrollments WHERE id = ?').run(id);
    if (req.query['syncPayroll'] === '1' && isHrOrPayroll) {
      syncEmployeePreTaxDeductionsFromBenefits(existing.employee_id);
    }

    res.json({ ok: true });
  });
}
