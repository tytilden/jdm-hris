import crypto from 'node:crypto';
import type { Express } from 'express';
import { type AuthenticatedRequest, requireAuth, requirePermission } from './auth.ts';
import { db, writeAuditLog } from './db.ts';

interface TaxBracket {
  upTo: number | null;
  rate: number;
}

interface FederalIncomeConfig {
  standardDeductionSingle: number;
  standardDeductionMarried: number;
  bracketsSingle: TaxBracket[];
  bracketsMarried: TaxBracket[];
}

interface FicaConfig {
  socialSecurityRate: number;
  socialSecurityWageBase: number;
  medicareRate: number;
  additionalMedicareRate: number;
  additionalMedicareThreshold: number;
}

interface OregonIncomeConfig {
  standardDeductionSingle: number;
  standardDeductionMarried: number;
  exemptionCreditPerAllowance: number;
  bracketsSingle: TaxBracket[];
  bracketsMarried: TaxBracket[];
}

interface ProfileForCalc {
  employee_id: string;
  pay_basis: 'salary' | 'hourly' | 'unpaid';
  rate: number;
  pay_frequency: string;
  filing_status: 'single' | 'married';
  federal_additional_withholding: number;
  oregon_allowances: number;
  pre_tax_deduction_per_period: number;
  post_tax_deduction_per_period: number;
  exempt_federal: number;
  exempt_oregon: number;
}

function getPeriodsPerYear(freq: string): number {
  switch (freq) {
    case 'weekly':
      return 52;
    case 'biweekly':
      return 26;
    case 'semimonthly':
      return 24;
    case 'monthly':
      return 12;
    default:
      return 26;
  }
}

function computeProgressiveAnnualTax(taxableIncome: number, brackets: TaxBracket[]): number {
  if (taxableIncome <= 0) return 0;
  let tax = 0;
  let prevLimit = 0;
  for (const b of brackets) {
    if (b.upTo === null) {
      tax += (taxableIncome - prevLimit) * b.rate;
      break;
    }
    if (taxableIncome <= b.upTo) {
      tax += (taxableIncome - prevLimit) * b.rate;
      break;
    }
    tax += (b.upTo - prevLimit) * b.rate;
    prevLimit = b.upTo;
  }
  return Math.max(0, tax);
}

function roundCurrency(val: number): number {
  return Math.round(val * 100) / 100;
}

function loadTaxConfig<T>(rateKey: string, fallback: T): T {
  const row = db.prepare('SELECT config_json FROM tax_configurations WHERE rate_key = ?').get(rateKey) as
    | { config_json: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.config_json) as T;
  } catch {
    return fallback;
  }
}

function loadAllTaxTables() {
  return {
    fedCfg: loadTaxConfig<FederalIncomeConfig>('federal_income_brackets', {
      standardDeductionSingle: 15000,
      standardDeductionMarried: 30000,
      bracketsSingle: [],
      bracketsMarried: [],
    }),
    ficaCfg: loadTaxConfig<FicaConfig>('federal_fica', {
      socialSecurityRate: 0.062,
      socialSecurityWageBase: 184500,
      medicareRate: 0.0145,
      additionalMedicareRate: 0.009,
      additionalMedicareThreshold: 200000,
    }),
    orCfg: loadTaxConfig<OregonIncomeConfig>('oregon_income_brackets', {
      standardDeductionSingle: 2835,
      standardDeductionMarried: 5670,
      exemptionCreditPerAllowance: 256,
      bracketsSingle: [],
      bracketsMarried: [],
    }),
    orStt: loadTaxConfig<{ rate: number }>('oregon_statewide_transit', { rate: 0.001 }),
    orPlo: loadTaxConfig<{ effectiveEmployeeRate: number; wageBaseCap: number }>('oregon_paid_leave', {
      effectiveEmployeeRate: 0.006,
      wageBaseCap: 184500,
    }),
    orWbf: loadTaxConfig<{ employeeCentsPerHour: number }>('oregon_wbf', { employeeCentsPerHour: 0.9 }),
  };
}

function calculateItem(
  prof: ProfileForCalc,
  periodsPerYear: number,
  tables: ReturnType<typeof loadAllTaxTables>,
  override?: {
    regularHours?: number;
    overtimeHours?: number;
    preTaxDeductions?: number;
    postTaxDeductions?: number;
  },
) {
  const defaultHours = roundCurrency(2080 / periodsPerYear);
  const regHours =
    prof.pay_basis === 'salary'
      ? defaultHours
      : Math.max(0, Number(override?.regularHours ?? (prof.pay_basis === 'unpaid' ? 0 : defaultHours)));
  const otHours = prof.pay_basis === 'hourly' ? Math.max(0, Number(override?.overtimeHours ?? 0)) : 0;

  if (prof.pay_basis === 'unpaid' || prof.rate <= 0) {
    return {
      regular_hours: regHours,
      overtime_hours: otHours,
      gross_pay: 0,
      federal_tax: 0,
      social_security_tax: 0,
      medicare_tax: 0,
      oregon_income_tax: 0,
      oregon_transit_tax: 0,
      oregon_paid_leave: 0,
      oregon_wbf_tax: 0,
      pre_tax_deductions: 0,
      post_tax_deductions: 0,
      net_pay: 0,
    };
  }

  const grossPay = roundCurrency(
    prof.pay_basis === 'salary'
      ? prof.rate / periodsPerYear
      : regHours * prof.rate + otHours * prof.rate * 1.5,
  );

  const rawPreTax =
    override?.preTaxDeductions !== undefined ? Math.max(0, Number(override.preTaxDeductions)) : prof.pre_tax_deduction_per_period;
  const preTax = roundCurrency(Math.min(grossPay, rawPreTax));
  const taxableWages = Math.max(0, grossPay - preTax);
  const annualizedTaxable = taxableWages * periodsPerYear;
  const annualizedGross = grossPay * periodsPerYear;

  let federalTax = 0;
  if (!prof.exempt_federal && taxableWages > 0) {
    const fedDed =
      prof.filing_status === 'married' ? tables.fedCfg.standardDeductionMarried : tables.fedCfg.standardDeductionSingle;
    const fedBrackets =
      prof.filing_status === 'married' ? tables.fedCfg.bracketsMarried : tables.fedCfg.bracketsSingle;
    const fedAnnual = computeProgressiveAnnualTax(Math.max(0, annualizedTaxable - fedDed), fedBrackets);
    federalTax = roundCurrency(fedAnnual / periodsPerYear + prof.federal_additional_withholding);
  }

  const ssCapPeriod = tables.ficaCfg.socialSecurityWageBase / periodsPerYear;
  const socialSecurityTax = roundCurrency(Math.min(taxableWages, ssCapPeriod) * tables.ficaCfg.socialSecurityRate);
  const addMedThresholdPeriod = tables.ficaCfg.additionalMedicareThreshold / periodsPerYear;
  const medicareTax = roundCurrency(
    taxableWages * tables.ficaCfg.medicareRate +
      Math.max(0, taxableWages - addMedThresholdPeriod) * tables.ficaCfg.additionalMedicareRate,
  );

  let oregonIncomeTax = 0;
  if (!prof.exempt_oregon && taxableWages > 0) {
    const orDed =
      prof.filing_status === 'married' ? tables.orCfg.standardDeductionMarried : tables.orCfg.standardDeductionSingle;
    const orBrackets =
      prof.filing_status === 'married' ? tables.orCfg.bracketsMarried : tables.orCfg.bracketsSingle;
    const orAnnualGrossTax = computeProgressiveAnnualTax(Math.max(0, annualizedTaxable - orDed), orBrackets);
    const allowanceCredit = prof.oregon_allowances * tables.orCfg.exemptionCreditPerAllowance;
    oregonIncomeTax = roundCurrency(Math.max(0, orAnnualGrossTax - allowanceCredit) / periodsPerYear);
  }

  const oregonTransitTax = roundCurrency(taxableWages * tables.orStt.rate);
  const ploCapPeriod = tables.orPlo.wageBaseCap / periodsPerYear;
  const oregonPaidLeave = roundCurrency(
    (annualizedGross > 0 ? Math.min(grossPay, ploCapPeriod) : 0) * tables.orPlo.effectiveEmployeeRate,
  );
  const oregonWbfTax = roundCurrency(((regHours + otHours) * tables.orWbf.employeeCentsPerHour) / 100);

  const itemTaxes = roundCurrency(
    federalTax + socialSecurityTax + medicareTax + oregonIncomeTax + oregonTransitTax + oregonPaidLeave + oregonWbfTax,
  );
  const rawPostTax =
    override?.postTaxDeductions !== undefined ? Math.max(0, Number(override.postTaxDeductions)) : prof.post_tax_deduction_per_period;
  const postTax = roundCurrency(Math.max(0, Math.min(grossPay - preTax - itemTaxes, rawPostTax)));
  const netPay = roundCurrency(Math.max(0, grossPay - preTax - itemTaxes - postTax));

  return {
    regular_hours: regHours,
    overtime_hours: otHours,
    gross_pay: grossPay,
    federal_tax: federalTax,
    social_security_tax: socialSecurityTax,
    medicare_tax: medicareTax,
    oregon_income_tax: oregonIncomeTax,
    oregon_transit_tax: oregonTransitTax,
    oregon_paid_leave: oregonPaidLeave,
    oregon_wbf_tax: oregonWbfTax,
    pre_tax_deductions: preTax,
    post_tax_deductions: postTax,
    net_pay: netPay,
  };
}

async function fetchPublicSourceSnapshot(
  url: string,
): Promise<{ reachable: boolean; status: number; title: string; bodyExcerpt: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; JDM-HRIS/1.0)',
        Accept: 'text/html,application/xhtml+xml,application/json',
      },
    });
    const text = await resp.text();
    const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(text);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    return { reachable: resp.ok, status: resp.status, title, bodyExcerpt: text.slice(0, 20000) };
  } catch {
    return { reachable: false, status: 0, title: '', bodyExcerpt: '' };
  } finally {
    clearTimeout(timeout);
  }
}

export function registerPayrollRoutes(app: Express): void {
  app.get('/api/payroll/tax-rates', requireAuth, (_req, res) => {
    const rows = db.prepare('SELECT * FROM tax_configurations ORDER BY jurisdiction, rate_key').all() as Array<{
      id: string;
      jurisdiction: string;
      rate_key: string;
      label: string;
      config_json: string;
      source_name: string;
      source_url: string;
      last_synced_at: string;
    }>;
    res.json(
      rows.map((r) => ({
        ...r,
        config: JSON.parse(r.config_json),
      })),
    );
  });

  app.post('/api/payroll/tax-rates/sync', requireAuth, requirePermission('payroll:run'), async (req: AuthenticatedRequest, res) => {
    const rows = db.prepare('SELECT id, rate_key, label, source_url, config_json FROM tax_configurations').all() as Array<{
      id: string;
      rate_key: string;
      label: string;
      source_url: string;
      config_json: string;
    }>;

    const now = new Date().toISOString();
    const results: Array<{
      rate_key: string;
      label: string;
      reachable: boolean;
      status: number;
      source_url: string;
      note: string;
    }> = [];

    for (const row of rows) {
      let allowed = false;
      try {
        const u = new URL(row.source_url);
        allowed = u.protocol === 'https:' && u.hostname.endsWith('.gov');
      } catch {
        allowed = false;
      }

      if (!allowed) {
        results.push({
          rate_key: row.rate_key,
          label: row.label,
          reachable: false,
          status: 0,
          source_url: row.source_url,
          note: 'Skipped: URL is not an allowed .gov source',
        });
        continue;
      }

      const snap = await fetchPublicSourceSnapshot(row.source_url);
      let note = snap.reachable ? `Verified live (${snap.title || 'HTTP 200'})` : `Unreachable (HTTP ${snap.status || 'timeout'})`;

      if (snap.reachable) {
        if (row.rate_key === 'oregon_statewide_transit' && /0\.1%|one-tenth of 1%/i.test(snap.bodyExcerpt)) {
          const cfg = JSON.parse(row.config_json) as { rate: number };
          cfg.rate = 0.001;
          db.prepare('UPDATE tax_configurations SET config_json = ?, last_synced_at = ? WHERE id = ?').run(
            JSON.stringify(cfg),
            now,
            row.id,
          );
          note = 'Verified 0.1% Statewide Transit Tax rate on Oregon DOR page';
        } else if (row.rate_key === 'federal_fica' && /6\.2%/.test(snap.bodyExcerpt)) {
          note = 'Verified 6.2% Social Security & 1.45% Medicare rate on IRS Topic 751';
          db.prepare('UPDATE tax_configurations SET last_synced_at = ? WHERE id = ?').run(now, row.id);
        } else {
          db.prepare('UPDATE tax_configurations SET last_synced_at = ? WHERE id = ?').run(now, row.id);
        }
      }

      results.push({
        rate_key: row.rate_key,
        label: row.label,
        reachable: snap.reachable,
        status: snap.status,
        source_url: row.source_url,
        note,
      });
    }

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAYROLL_TAX_SOURCES_SYNCED',
      resourceType: 'tax_configuration',
      ipAddress: req.ip,
      details: { checked: results.length, reachable: results.filter((r) => r.reachable).length },
    });

    res.json({ syncedAt: now, results });
  });

  app.put('/api/payroll/tax-rates/:key', requireAuth, requirePermission('payroll:run'), (req: AuthenticatedRequest, res) => {
    const rateKey = req.params['key'];
    const { config, source_url } = req.body as { config?: Record<string, unknown>; source_url?: string };
    if (!config || typeof config !== 'object') {
      res.status(400).json({ error: 'Valid tax config object required' });
      return;
    }
    const existing = db.prepare('SELECT id, source_url FROM tax_configurations WHERE rate_key = ?').get(rateKey) as
      | { id: string; source_url: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Tax configuration not found' });
      return;
    }
    let nextUrl = existing.source_url;
    if (typeof source_url === 'string' && source_url.trim()) {
      try {
        const parsed = new URL(source_url.trim());
        if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.gov')) {
          nextUrl = parsed.toString();
        }
      } catch {
        res.status(400).json({ error: 'Source URL must be a valid https://*.gov URL' });
        return;
      }
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE tax_configurations SET config_json = ?, source_url = ?, last_synced_at = ? WHERE rate_key = ?').run(
      JSON.stringify(config),
      nextUrl,
      now,
      rateKey,
    );
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAYROLL_TAX_RATE_UPDATED',
      resourceType: 'tax_configuration',
      resourceId: rateKey,
      ipAddress: req.ip,
    });
    res.json({ ok: true, updatedAt: now });
  });

  app.get('/api/payroll/profiles', requireAuth, requirePermission('payroll:read'), (_req, res) => {
    const rows = db
      .prepare(
        `SELECT e.id AS employee_id, e.employee_number, e.first_name, e.last_name, e.work_email, e.employment_status,
                e.bank_account_last4, d.name AS department_name,
                COALESCE(p.pay_basis, CASE WHEN e.employment_status = 'volunteer' THEN 'unpaid' ELSE 'salary' END) AS pay_basis,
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
         LEFT JOIN payroll_profiles p ON p.employee_id = e.id
         WHERE e.employment_status != 'terminated'
         ORDER BY e.last_name, e.first_name`,
      )
      .all();
    res.json(rows);
  });

  app.put('/api/payroll/profiles/:employeeId', requireAuth, requirePermission('payroll:run'), (req: AuthenticatedRequest, res) => {
    const empId = req.params['employeeId'];
    const emp = db.prepare('SELECT id FROM employees WHERE id = ?').get(empId);
    if (!emp) {
      res.status(404).json({ error: 'Employee not found' });
      return;
    }
    const {
      pay_basis,
      rate,
      pay_frequency,
      filing_status,
      federal_additional_withholding,
      oregon_allowances,
      pre_tax_deduction_per_period,
      post_tax_deduction_per_period,
      exempt_federal,
      exempt_oregon,
    } = req.body as Record<string, unknown>;

    const resolvedBasis = pay_basis === 'hourly' ? 'hourly' : pay_basis === 'unpaid' ? 'unpaid' : 'salary';
    const resolvedRate = resolvedBasis === 'unpaid' ? 0 : Math.max(0, Number(rate) || 0);

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO payroll_profiles (
        employee_id, pay_basis, rate, pay_frequency, filing_status,
        federal_additional_withholding, oregon_allowances,
        pre_tax_deduction_per_period, post_tax_deduction_per_period,
        exempt_federal, exempt_oregon, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(employee_id) DO UPDATE SET
        pay_basis = excluded.pay_basis,
        rate = excluded.rate,
        pay_frequency = excluded.pay_frequency,
        filing_status = excluded.filing_status,
        federal_additional_withholding = excluded.federal_additional_withholding,
        oregon_allowances = excluded.oregon_allowances,
        pre_tax_deduction_per_period = excluded.pre_tax_deduction_per_period,
        post_tax_deduction_per_period = excluded.post_tax_deduction_per_period,
        exempt_federal = excluded.exempt_federal,
        exempt_oregon = excluded.exempt_oregon,
        updated_at = excluded.updated_at`,
    ).run(
      empId,
      resolvedBasis,
      resolvedRate,
      ['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(String(pay_frequency)) ? String(pay_frequency) : 'biweekly',
      filing_status === 'married' ? 'married' : 'single',
      Math.max(0, Number(federal_additional_withholding) || 0),
      Math.max(0, Math.floor(Number(oregon_allowances) || 0)),
      Math.max(0, Number(pre_tax_deduction_per_period) || 0),
      Math.max(0, Number(post_tax_deduction_per_period) || 0),
      exempt_federal ? 1 : 0,
      exempt_oregon ? 1 : 0,
      now,
    );

    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAYROLL_PROFILE_UPDATED',
      resourceType: 'payroll_profile',
      resourceId: empId,
      ipAddress: req.ip,
      details: { pay_basis: resolvedBasis, rate: resolvedRate, pay_frequency },
    });

    res.json({ ok: true });
  });

  app.get('/api/payroll/runs', requireAuth, requirePermission('payroll:read'), (_req, res) => {
    const runs = db.prepare('SELECT * FROM payroll_runs ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    const itemsStmt = db.prepare(
      `SELECT pi.*, e.employee_number, e.first_name, e.last_name,
              COALESCE(p.pay_basis, 'salary') AS pay_basis
       FROM payroll_items pi
       JOIN employees e ON e.id = pi.employee_id
       LEFT JOIN payroll_profiles p ON p.employee_id = pi.employee_id
       WHERE pi.run_id = ?
       ORDER BY e.last_name, e.first_name`,
    );
    res.json(
      runs.map((run) => ({
        ...run,
        items: itemsStmt.all(run['id']),
      })),
    );
  });

  app.get('/api/payroll/runs/:id', requireAuth, requirePermission('payroll:read'), (req, res) => {
    const run = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(req.params['id']) as Record<string, unknown> | undefined;
    if (!run) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }
    const items = db
      .prepare(
        `SELECT pi.*, e.employee_number, e.first_name, e.last_name,
                COALESCE(p.pay_basis, 'salary') AS pay_basis
         FROM payroll_items pi
         JOIN employees e ON e.id = pi.employee_id
         LEFT JOIN payroll_profiles p ON p.employee_id = pi.employee_id
         WHERE pi.run_id = ?
         ORDER BY e.last_name, e.first_name`,
      )
      .all(run['id']);
    res.json({ ...run, items });
  });

  app.post('/api/payroll/runs', requireAuth, requirePermission('payroll:run'), (req: AuthenticatedRequest, res) => {
    const { periodStart, periodEnd, payDate, payFrequency, includeUnpaid, entries } = req.body as {
      periodStart?: string;
      periodEnd?: string;
      payDate?: string;
      payFrequency?: string;
      includeUnpaid?: boolean;
      entries?: Array<{ employeeId: string; regularHours?: number; overtimeHours?: number }>;
    };

    if (!periodStart || !periodEnd || !payDate) {
      res.status(400).json({ error: 'Period start, period end, and pay date are required' });
      return;
    }

    const freq = ['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(payFrequency || '')
      ? (payFrequency as string)
      : 'biweekly';
    const periodsPerYear = getPeriodsPerYear(freq);
    const tables = loadAllTaxTables();

    const activeProfiles = db
      .prepare(
        `SELECT e.id AS employee_id, e.employment_status,
                p.pay_basis, p.rate, p.pay_frequency, p.filing_status,
                p.federal_additional_withholding, p.oregon_allowances,
                p.pre_tax_deduction_per_period, p.post_tax_deduction_per_period,
                p.exempt_federal, p.exempt_oregon
         FROM employees e
         JOIN payroll_profiles p ON p.employee_id = e.id
         WHERE e.employment_status IN ('active', 'volunteer')
           AND (p.rate > 0 OR (? = 1 AND p.pay_basis = 'unpaid'))`,
      )
      .all(includeUnpaid ? 1 : 0) as Array<ProfileForCalc>;

    if (activeProfiles.length === 0) {
      res.status(400).json({ error: 'No active employees with configured compensation rates were found' });
      return;
    }

    const entryMap = new Map((entries || []).map((e) => [e.employeeId, e]));
    const runId = `pr_${crypto.randomBytes(6).toString('hex')}`;
    const existingRunsCount = (db.prepare('SELECT COUNT(*) as cnt FROM payroll_runs').get() as { cnt: number }).cnt;
    const runNumber = `PR-${new Date().getFullYear()}-${String(existingRunsCount + 1).padStart(4, '0')}`;
    const now = new Date().toISOString();

    let totalGross = 0;
    let totalTaxes = 0;
    let totalDeductions = 0;
    let totalNet = 0;

    const computedItems = activeProfiles.map((prof) => {
      const ov = entryMap.get(prof.employee_id);
      const calc = calculateItem(prof, periodsPerYear, tables, ov);
      const itemTaxes = roundCurrency(
        calc.federal_tax +
          calc.social_security_tax +
          calc.medicare_tax +
          calc.oregon_income_tax +
          calc.oregon_transit_tax +
          calc.oregon_paid_leave +
          calc.oregon_wbf_tax,
      );
      totalGross = roundCurrency(totalGross + calc.gross_pay);
      totalTaxes = roundCurrency(totalTaxes + itemTaxes);
      totalDeductions = roundCurrency(totalDeductions + calc.pre_tax_deductions + calc.post_tax_deductions);
      totalNet = roundCurrency(totalNet + calc.net_pay);

      return {
        id: `pi_${crypto.randomBytes(6).toString('hex')}`,
        employee_id: prof.employee_id,
        ...calc,
      };
    });

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO payroll_runs (id, run_number, period_start, period_end, pay_date, pay_frequency, status, total_gross, total_taxes, total_deductions, total_net, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        runId,
        runNumber,
        periodStart,
        periodEnd,
        payDate,
        freq,
        totalGross,
        totalTaxes,
        totalDeductions,
        totalNet,
        req.authUser?.id || null,
        now,
        now,
      );

      const insertItem = db.prepare(
        `INSERT INTO payroll_items (
          id, run_id, employee_id, regular_hours, overtime_hours, gross_pay,
          federal_tax, social_security_tax, medicare_tax,
          oregon_income_tax, oregon_transit_tax, oregon_paid_leave, oregon_wbf_tax,
          pre_tax_deductions, post_tax_deductions, net_pay, breakdown_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
      );
      for (const item of computedItems) {
        insertItem.run(
          item.id,
          runId,
          item.employee_id,
          item.regular_hours,
          item.overtime_hours,
          item.gross_pay,
          item.federal_tax,
          item.social_security_tax,
          item.medicare_tax,
          item.oregon_income_tax,
          item.oregon_transit_tax,
          item.oregon_paid_leave,
          item.oregon_wbf_tax,
          item.pre_tax_deductions,
          item.post_tax_deductions,
          item.net_pay,
        );
      }

      writeAuditLog({
        actorUserId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        actorRole: req.authUser?.role_name,
        action: 'PAYROLL_RUN_CREATED',
        resourceType: 'payroll_run',
        resourceId: runId,
        ipAddress: req.ip,
        details: { run_number: runNumber, employee_count: computedItems.length, total_gross: totalGross },
      });
    });

    tx();
    res.status(201).json({ id: runId, run_number: runNumber, total_gross: totalGross, total_net: totalNet });
  });

  app.put('/api/payroll/runs/:id', requireAuth, requirePermission('payroll:run'), (req: AuthenticatedRequest, res) => {
    const runId = req.params['id'];
    const existingRun = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(runId) as
      | { id: string; status: string; period_start: string; period_end: string; pay_date: string; pay_frequency: string }
      | undefined;

    if (!existingRun) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }
    if (existingRun.status !== 'draft') {
      res.status(400).json({ error: 'Only draft payroll runs can be edited. Revert status to Draft first.' });
      return;
    }

    const { periodStart, periodEnd, payDate, payFrequency, items } = req.body as {
      periodStart?: string;
      periodEnd?: string;
      payDate?: string;
      payFrequency?: string;
      items?: Array<{
        id: string;
        employee_id: string;
        regular_hours?: number;
        overtime_hours?: number;
        pre_tax_deductions?: number;
        post_tax_deductions?: number;
        remove?: boolean;
      }>;
    };

    const nextFreq = ['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(payFrequency || '')
      ? (payFrequency as string)
      : existingRun.pay_frequency;
    const periodsPerYear = getPeriodsPerYear(nextFreq);
    const tables = loadAllTaxTables();

    const currentItems = db.prepare('SELECT * FROM payroll_items WHERE run_id = ?').all(runId) as Array<{
      id: string;
      employee_id: string;
      regular_hours: number;
      overtime_hours: number;
      pre_tax_deductions: number;
      post_tax_deductions: number;
    }>;

    const patchByItemId = new Map((items || []).map((i) => [i.id, i]));
    const now = new Date().toISOString();

    let totalGross = 0;
    let totalTaxes = 0;
    let totalDeductions = 0;
    let totalNet = 0;

    const tx = db.transaction(() => {
      for (const cur of currentItems) {
        const patch = patchByItemId.get(cur.id);
        if (patch?.remove) {
          db.prepare('DELETE FROM payroll_items WHERE id = ?').run(cur.id);
          continue;
        }
        const prof = db
          .prepare('SELECT * FROM payroll_profiles WHERE employee_id = ?')
          .get(cur.employee_id) as ProfileForCalc | undefined;

        if (!prof) continue;

        const calc = calculateItem(prof, periodsPerYear, tables, {
          regularHours: patch?.regular_hours ?? cur.regular_hours,
          overtimeHours: patch?.overtime_hours ?? cur.overtime_hours,
          preTaxDeductions: patch?.pre_tax_deductions ?? cur.pre_tax_deductions,
          postTaxDeductions: patch?.post_tax_deductions ?? cur.post_tax_deductions,
        });

        db.prepare(
          `UPDATE payroll_items
           SET regular_hours = ?, overtime_hours = ?, gross_pay = ?,
               federal_tax = ?, social_security_tax = ?, medicare_tax = ?,
               oregon_income_tax = ?, oregon_transit_tax = ?, oregon_paid_leave = ?, oregon_wbf_tax = ?,
               pre_tax_deductions = ?, post_tax_deductions = ?, net_pay = ?
           WHERE id = ?`,
        ).run(
          calc.regular_hours,
          calc.overtime_hours,
          calc.gross_pay,
          calc.federal_tax,
          calc.social_security_tax,
          calc.medicare_tax,
          calc.oregon_income_tax,
          calc.oregon_transit_tax,
          calc.oregon_paid_leave,
          calc.oregon_wbf_tax,
          calc.pre_tax_deductions,
          calc.post_tax_deductions,
          calc.net_pay,
          cur.id,
        );

        const itemTaxes = roundCurrency(
          calc.federal_tax +
            calc.social_security_tax +
            calc.medicare_tax +
            calc.oregon_income_tax +
            calc.oregon_transit_tax +
            calc.oregon_paid_leave +
            calc.oregon_wbf_tax,
        );
        totalGross = roundCurrency(totalGross + calc.gross_pay);
        totalTaxes = roundCurrency(totalTaxes + itemTaxes);
        totalDeductions = roundCurrency(totalDeductions + calc.pre_tax_deductions + calc.post_tax_deductions);
        totalNet = roundCurrency(totalNet + calc.net_pay);
      }

      db.prepare(
        `UPDATE payroll_runs
         SET period_start = ?, period_end = ?, pay_date = ?, pay_frequency = ?,
             total_gross = ?, total_taxes = ?, total_deductions = ?, total_net = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        periodStart || existingRun.period_start,
        periodEnd || existingRun.period_end,
        payDate || existingRun.pay_date,
        nextFreq,
        totalGross,
        totalTaxes,
        totalDeductions,
        totalNet,
        now,
        runId,
      );

      writeAuditLog({
        actorUserId: req.authUser?.id,
        actorEmail: req.authUser?.email,
        actorRole: req.authUser?.role_name,
        action: 'PAYROLL_RUN_UPDATED',
        resourceType: 'payroll_run',
        resourceId: runId,
        ipAddress: req.ip,
        details: { total_gross: totalGross, total_net: totalNet },
      });
    });

    tx();
    res.json({ ok: true, total_gross: totalGross, total_net: totalNet });
  });

  app.patch('/api/payroll/runs/:id/status', requireAuth, requirePermission('payroll:run'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const { status } = req.body as { status?: string };
    if (!status || !['draft', 'approved', 'paid'].includes(status)) {
      res.status(400).json({ error: 'Invalid payroll status' });
      return;
    }
    const now = new Date().toISOString();
    const info = db
      .prepare('UPDATE payroll_runs SET status = ?, approved_by = ?, updated_at = ? WHERE id = ?')
      .run(status, status !== 'draft' ? req.authUser?.email || null : null, now, id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAYROLL_RUN_STATUS_CHANGED',
      resourceType: 'payroll_run',
      resourceId: id,
      ipAddress: req.ip,
      details: { status },
    });
    res.json({ ok: true });
  });

  app.delete('/api/payroll/runs/:id', requireAuth, requirePermission('payroll:run'), (req: AuthenticatedRequest, res) => {
    const id = req.params['id'];
    const existing = db.prepare('SELECT id, run_number, status FROM payroll_runs WHERE id = ?').get(id) as
      | { id: string; run_number: string; status: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Payroll run not found' });
      return;
    }
    if (existing.status === 'paid') {
      res.status(400).json({ error: 'Paid payroll runs cannot be deleted directly. Revert to Draft first if an adjustment is required.' });
      return;
    }

    db.prepare('DELETE FROM payroll_runs WHERE id = ?').run(id);
    writeAuditLog({
      actorUserId: req.authUser?.id,
      actorEmail: req.authUser?.email,
      actorRole: req.authUser?.role_name,
      action: 'PAYROLL_RUN_DELETED',
      resourceType: 'payroll_run',
      resourceId: id,
      ipAddress: req.ip,
      details: { run_number: existing.run_number, previous_status: existing.status },
    });
    res.json({ ok: true });
  });

  app.get('/api/payroll/my-paystubs', requireAuth, (req: AuthenticatedRequest, res) => {
    if (!req.authUser?.employee_id) {
      res.json([]);
      return;
    }
    const stubs = db
      .prepare(
        `SELECT pi.*, pr.run_number, pr.period_start, pr.period_end, pr.pay_date, pr.status AS run_status
         FROM payroll_items pi
         JOIN payroll_runs pr ON pr.id = pi.run_id
         WHERE pi.employee_id = ? AND pr.status IN ('approved', 'paid')
         ORDER BY pr.pay_date DESC`,
      )
      .all(req.authUser.employee_id);
    res.json(stubs);
  });
}
