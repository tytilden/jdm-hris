import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  HeartHandshake,
  History,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type {
  AuthUser,
  BenefitCoverageTier,
  BenefitEnrollmentRecord,
  BenefitPlanRecord,
  EmployeeRecord,
  LeaveBalanceRecord,
  LeaveLedgerRecord,
  LeavePolicyRecord,
  TimeOffRequestRecord,
} from '../types.ts';

interface TimeAndBenefitsModuleProps {
  user: AuthUser;
  initialSubTab?: 'leave' | 'approvals' | 'benefits';
}

const TIER_LABELS: Record<BenefitCoverageTier, string> = {
  employee: 'Employee Only (1.0x)',
  employee_children: 'Employee + Children (1.65x)',
  employee_spouse: 'Employee + Spouse (1.85x)',
  family: 'Family Coverage (2.45x)',
  waived: 'Waive Coverage ($0)',
};

function computeTierMultiplier(tier: BenefitCoverageTier): number {
  if (tier === 'waived') return 0;
  if (tier === 'employee') return 1;
  if (tier === 'employee_children') return 1.65;
  if (tier === 'employee_spouse') return 1.85;
  return 2.45;
}

function estimateBusinessHours(startDate: string, endDate: string): number {
  if (!startDate || !endDate || endDate < startDate) return 8;
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  let days = 0;
  const cursor = new Date(start);
  while (cursor <= end && days < 60) {
    const dow = cursor.getDay();
    if (dow !== 0 && dow !== 6) days += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return Math.max(1, days) * 8;
}

export function TimeAndBenefitsModule({ user, initialSubTab = 'leave' }: TimeAndBenefitsModuleProps) {
  const [subTab, setSubTab] = useState<'leave' | 'approvals' | 'benefits'>(initialSubTab);

  // Leave state
  const [policies, setPolicies] = useState<LeavePolicyRecord[]>([]);
  const [balances, setBalances] = useState<LeaveBalanceRecord[]>([]);
  const [ledger, setLedger] = useState<LeaveLedgerRecord[]>([]);
  const [myRequests, setMyRequests] = useState<TimeOffRequestRecord[]>([]);
  const [teamRequests, setTeamRequests] = useState<TimeOffRequestRecord[]>([]);
  const [canApproveAny, setCanApproveAny] = useState(false);

  // Leave request form
  const [reqPolicyId, setReqPolicyId] = useState('');
  const [reqStartDate, setReqStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reqEndDate, setReqEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reqHours, setReqHours] = useState('8');
  const [reqReason, setReqReason] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);

  // HR/Payroll accrual & manual adjustment controls
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [accrualLabel, setAccrualLabel] = useState(
    `Biweekly Accrual — ${new Date().toISOString().slice(0, 10)}`,
  );
  const [runningAccrual, setRunningAccrual] = useState(false);
  const [adjEmployeeId, setAdjEmployeeId] = useState('');
  const [adjPolicyId, setAdjPolicyId] = useState('');
  const [adjDelta, setAdjDelta] = useState('8');
  const [adjReason, setAdjReason] = useState('');
  const [savingAdj, setSavingAdj] = useState(false);
  const [reviewCommentById, setReviewCommentById] = useState<Record<string, string>>({});

  // Benefits state
  const [plans, setPlans] = useState<BenefitPlanRecord[]>([]);
  const [myEnrollments, setMyEnrollments] = useState<BenefitEnrollmentRecord[]>([]);
  const [allEnrollments, setAllEnrollments] = useState<BenefitEnrollmentRecord[]>([]);
  const [electPlanId, setElectPlanId] = useState('');
  const [electTier, setElectTier] = useState<BenefitCoverageTier>('employee');
  const [electDate, setElectDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [electNotes, setElectNotes] = useState('');
  const [adminEnrollEmpId, setAdminEnrollEmpId] = useState('');
  const [syncPayrollOnBenefit, setSyncPayrollOnBenefit] = useState(true);

  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isHrOrPayroll =
    user.permissions.includes('directory:write') ||
    user.permissions.includes('payroll:run') ||
    user.permissions.includes('admin:config');
  const canRunAccruals =
    user.permissions.includes('payroll:run') || user.permissions.includes('admin:config');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [polRes, balRes, ledRes, reqRes, planRes, myBenRes] = await Promise.all([
        apiFetch<LeavePolicyRecord[]>('/api/leave/policies'),
        apiFetch<LeaveBalanceRecord[]>('/api/leave/balances'),
        apiFetch<LeaveLedgerRecord[]>('/api/leave/ledger'),
        apiFetch<{
          myRequests: TimeOffRequestRecord[];
          teamRequests: TimeOffRequestRecord[];
          canApproveAny: boolean;
        }>('/api/leave/requests'),
        apiFetch<BenefitPlanRecord[]>('/api/benefits/plans'),
        apiFetch<BenefitEnrollmentRecord[]>('/api/benefits/enrollments'),
      ]);
      setPolicies(polRes);
      setBalances(balRes);
      setLedger(ledRes);
      setMyRequests(reqRes.myRequests || []);
      setTeamRequests(reqRes.teamRequests || []);
      setCanApproveAny(Boolean(reqRes.canApproveAny));
      setPlans(planRes);
      setMyEnrollments(myBenRes);

      if (polRes[0] && !reqPolicyId) setReqPolicyId(polRes[0].id);
      if (polRes[0] && !adjPolicyId) setAdjPolicyId(polRes[0].id);
      if (planRes[0] && !electPlanId) setElectPlanId(planRes[0].id);

      if (isHrOrPayroll || user.permissions.includes('directory:read')) {
        const [emps, allBen] = await Promise.all([
          apiFetch<EmployeeRecord[]>('/api/employees').catch(() => [] as EmployeeRecord[]),
          isHrOrPayroll
            ? apiFetch<BenefitEnrollmentRecord[]>('/api/benefits/enrollments?all=1').catch(() => [] as BenefitEnrollmentRecord[])
            : Promise.resolve([] as BenefitEnrollmentRecord[]),
        ]);
        setEmployees(emps);
        setAllEnrollments(allBen);
        if (emps[0] && !adjEmployeeId) setAdjEmployeeId(emps[0].id);
        if (emps[0] && !adminEnrollEmpId) setAdminEnrollEmpId(emps[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load time off and benefits data');
    } finally {
      setLoading(false);
    }
  }, [adjEmployeeId, adjPolicyId, adminEnrollEmpId, electPlanId, isHrOrPayroll, reqPolicyId, user.permissions]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    setMessage(null);
    setError(null);
  }, [subTab]);

  const totalPaidAvailable = useMemo(
    () =>
      balances
        .filter((b) => Number(b.is_paid || 0) === 1)
        .reduce((sum, b) => sum + Number(b.available_hours || 0), 0),
    [balances],
  );

  const pendingApprovals = useMemo(
    () => teamRequests.filter((r) => r.status === 'pending'),
    [teamRequests],
  );

  const myActiveBenefitPerPeriod = useMemo(
    () =>
      myEnrollments
        .filter((e) => e.status === 'active')
        .reduce((sum, e) => sum + Number(e.employee_cost_per_period || 0), 0),
    [myEnrollments],
  );

  const myEmployerBenefitPerPeriod = useMemo(
    () =>
      myEnrollments
        .filter((e) => e.status === 'active')
        .reduce((sum, e) => sum + Number(e.employer_cost_per_period || 0), 0),
    [myEnrollments],
  );

  const selectedPlan = useMemo(() => plans.find((p) => p.id === electPlanId) || null, [plans, electPlanId]);
  const estimatedElectEmployeeCost = selectedPlan
    ? Math.round(selectedPlan.employee_cost_per_period * computeTierMultiplier(electTier) * 100) / 100
    : 0;
  const estimatedElectEmployerCost = selectedPlan
    ? Math.round(selectedPlan.employer_cost_per_period * computeTierMultiplier(electTier) * 100) / 100
    : 0;

  const handleSubmitTimeOff = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingReq(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/leave/requests', {
        method: 'POST',
        body: JSON.stringify({
          policy_id: reqPolicyId,
          start_date: reqStartDate,
          end_date: reqEndDate,
          hours: Number(reqHours),
          reason: reqReason,
        }),
      });
      setReqReason('');
      setMessage('Time-off request submitted for review.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit time-off request');
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleDecision = async (reqId: string, decision: 'approve' | 'deny') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/leave/requests/${encodeURIComponent(reqId)}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: reviewCommentById[reqId] || '',
        }),
      });
      setMessage(`Time-off request ${decision === 'approve' ? 'approved' : 'denied'}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed');
    }
  };

  const handleCancelRequest = async (reqId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/leave/requests/${encodeURIComponent(reqId)}/cancel`, { method: 'POST' });
      setMessage('Time-off request cancelled and hours restored.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const handleRunAccrualCycle = async () => {
    setRunningAccrual(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{
        employees_processed: number;
        credits_posted: number;
        total_hours_added: number;
      }>('/api/leave/accruals/run', {
        method: 'POST',
        body: JSON.stringify({ period_label: accrualLabel }),
      });
      setMessage(
        `Accrual run posted ${res.credits_posted} policy credits (+${res.total_hours_added} hrs) across ${res.employees_processed} active employees.`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Accrual cycle failed');
    } finally {
      setRunningAccrual(false);
    }
  };

  const handleManualAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAdj(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/leave/balances/adjust', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: adjEmployeeId,
          policy_id: adjPolicyId,
          hours_delta: Number(adjDelta),
          reason: adjReason,
        }),
      });
      setAdjReason('');
      setMessage('Leave balance adjustment recorded in ledger.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to adjust balance');
    } finally {
      setSavingAdj(false);
    }
  };

  const handleElectBenefit = async (e: React.FormEvent, forEmployeeId?: string) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/benefits/enrollments', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: forEmployeeId || user.employee_id,
          plan_id: electPlanId,
          coverage_tier: electTier,
          effective_date: electDate,
          status: forEmployeeId && isHrOrPayroll ? 'active' : 'pending',
          notes: electNotes,
          sync_payroll: Boolean(forEmployeeId && isHrOrPayroll && syncPayrollOnBenefit),
        }),
      });
      setElectNotes('');
      setMessage(
        forEmployeeId
          ? 'Employee benefit enrollment recorded.'
          : 'Benefit election submitted for HR confirmation.',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save benefit election');
    }
  };

  const handleUpdateEnrollmentStatus = async (
    id: string,
    status: 'active' | 'waived' | 'terminated',
  ) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/benefits/enrollments/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          end_date: status === 'terminated' ? new Date().toISOString().slice(0, 10) : null,
          sync_payroll: syncPayrollOnBenefit,
        }),
      });
      setMessage(`Benefit enrollment marked ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update enrollment');
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* Dayforce-Style Workspace Summary Strip */}
      <div className="bg-white border border-[#CBD5E1]">
        <div className="px-4 py-3 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#111827]">Time Off, Accruals &amp; Benefits</h2>
            <p className="text-[11px] text-[#4B5563]">
              Track paid leave balances, submit absence requests, review team approvals, and manage benefit coverage.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              className="px-3 h-8 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] inline-flex items-center gap-1.5 font-medium whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
          <div className="p-4">
            <div className="text-[11px] text-[#4B5563]">My Paid Leave Available</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              {totalPaidAvailable.toFixed(2)} hrs
            </div>
            <div className="text-[11px] text-[#6B7280] mt-0.5">
              {balances.length} active leave {balances.length === 1 ? 'plan' : 'plans'}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-[#4B5563]">Pending My / Team Approvals</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-accent mt-0.5">
              {myRequests.filter((r) => r.status === 'pending').length} mine · {pendingApprovals.length} team
            </div>
            <div className="text-[11px] text-[#6B7280] mt-0.5">Awaiting manager or HR action</div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-[#4B5563]">My Active Benefits / Paycheck</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              ${myActiveBenefitPerPeriod.toFixed(2)}
            </div>
            <div className="text-[11px] text-[#15803D] mt-0.5">
              Employer contributes ${myEmployerBenefitPerPeriod.toFixed(2)}/period
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-[#4B5563]">Active Benefit Enrollments</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              {myEnrollments.filter((e) => e.status === 'active').length} enrolled
            </div>
            <div className="text-[11px] text-[#6B7280] mt-0.5">
              {myEnrollments.filter((e) => e.status === 'pending').length} pending confirmation
            </div>
          </div>
        </div>

        {/* Sub-navigation tabs */}
        <div className="px-4 border-t border-[#E2E8F0] flex overflow-x-auto gap-5">
          <button
            type="button"
            onClick={() => setSubTab('leave')}
            className={`py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              subTab === 'leave' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>My Time Off &amp; Balances</span>
          </button>
          {(teamRequests.length > 0 || canApproveAny || canRunAccruals) && (
            <button
              type="button"
              onClick={() => setSubTab('approvals')}
              className={`py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                subTab === 'approvals' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Team Approvals &amp; Accrual Engine ({pendingApprovals.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubTab('benefits')}
            className={`py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              subTab === 'benefits' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
            }`}
          >
            <HeartHandshake className="w-3.5 h-3.5" />
            <span>Benefits Plans &amp; Elections</span>
          </button>
        </div>
      </div>

      {message && (
        <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-emerald-900">{message}</div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-300 px-4 py-2 text-red-900">{error}</div>
      )}

      {loading ? (
        <div className="bg-white border border-[#CBD5E1] p-6 text-[#4B5563]">Loading time-off and benefits records...</div>
      ) : null}

      {/* TAB 1: MY TIME OFF & BALANCES */}
      {!loading && subTab === 'leave' && (
        <div className="space-y-4">
          {/* Policy Balance Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {balances.map((bal) => (
              <div key={bal.id} className="bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                  <span className="font-semibold text-[#111827]">{bal.policy_name}</span>
                  <span className="font-mono text-[11px] text-accent">{bal.policy_code}</span>
                </div>
                <div className="p-4 space-y-2">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[#4B5563]">Available Balance</span>
                    <span className="text-xl font-semibold font-mono tabular-nums text-[#111827]">
                      {Number(bal.available_hours).toFixed(2)} hrs
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E2E8F0] text-[11px]">
                    <div>
                      <div className="text-[#6B7280]">Accrued</div>
                      <div className="font-mono tabular-nums font-medium">{Number(bal.accrued_hours).toFixed(2)}</div>
                    </div>
                    <div>
                      <div className="text-[#6B7280]">Used</div>
                      <div className="font-mono tabular-nums font-medium">{Number(bal.used_hours).toFixed(2)}</div>
                    </div>
                    <div>
                      <div className="text-[#6B7280]">Pending</div>
                      <div className="font-mono tabular-nums font-medium text-[#B45309]">
                        {Number(bal.pending_hours).toFixed(2)}
                      </div>
                    </div>
                  </div>
                  <div className="text-[11px] text-[#6B7280] pt-1">
                    Rate: +{Number(bal.accrual_hours_per_period || 0).toFixed(2)} hrs/period · Max{' '}
                    {Number(bal.annual_max_hours || 0)} hrs
                  </div>
                </div>
              </div>
            ))}
            {balances.length === 0 && (
              <div className="md:col-span-3 bg-white border border-[#CBD5E1] p-4 text-[#4B5563]">
                Your account is not linked to an employee record with leave policies yet. Contact HR to link your employee profile.
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Submit Request Form */}
            <form onSubmit={handleSubmitTimeOff} className="lg:col-span-5 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                Request Time Off
              </div>
              <div className="p-4 space-y-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Leave Type / Policy</label>
                  <select
                    required
                    value={reqPolicyId}
                    onChange={(e) => setReqPolicyId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    {policies.map((p) => {
                      const b = balances.find((x) => x.policy_id === p.id);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.code}) — {b ? `${b.available_hours.toFixed(1)} hrs avail` : '0 hrs'}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Start Date</label>
                    <input
                      type="date"
                      required
                      value={reqStartDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReqStartDate(val);
                        const nextEnd = reqEndDate < val ? val : reqEndDate;
                        setReqEndDate(nextEnd);
                        setReqHours(String(estimateBusinessHours(val, nextEnd)));
                      }}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">End Date</label>
                    <input
                      type="date"
                      required
                      min={reqStartDate}
                      value={reqEndDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReqEndDate(val);
                        setReqHours(String(estimateBusinessHours(reqStartDate, val)));
                      }}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Total Hours</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      max="400"
                      required
                      value={reqHours}
                      onChange={(e) => setReqHours(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Reason / Coverage Notes</label>
                  <textarea
                    rows={2}
                    placeholder="Optional notes for your manager (coverage plan, travel dates)..."
                    value={reqReason}
                    onChange={(e) => setReqReason(e.target.value)}
                    className="w-full p-2 border border-[#CBD5E1]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submittingReq || !user.employee_id || policies.length === 0}
                  className="px-4 h-8 bg-accent hover:bg-accent-hover text-white font-semibold disabled:opacity-50"
                >
                  {submittingReq ? 'Submitting...' : 'Submit Time-Off Request'}
                </button>
              </div>
            </form>

            {/* Request History */}
            <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                My Request History ({myRequests.length})
              </div>
              {myRequests.length === 0 ? (
                <div className="p-6 text-[#4B5563]">No time-off requests submitted yet.</div>
              ) : (
                <div className="divide-y divide-[#E2E8F0]">
                  {myRequests.map((r) => (
                    <div key={r.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#111827]">
                          {r.policy_name} ({r.policy_code}) · {Number(r.hours).toFixed(1)} hrs
                        </div>
                        <div className="text-[11px] font-mono text-[#4B5563] mt-0.5">
                          {r.start_date} to {r.end_date}
                          {r.reason ? ` · ${r.reason}` : ''}
                        </div>
                        {r.reviewer_name && (
                          <div className="text-[11px] text-[#4B5563] mt-0.5">
                            Reviewed by {r.reviewer_name}
                            {r.reviewer_comment ? ` — "${r.reviewer_comment}"` : ''}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        <span
                          className={`font-mono uppercase text-[11px] font-semibold ${
                            r.status === 'approved'
                              ? 'text-[#15803D]'
                              : r.status === 'denied' || r.status === 'cancelled'
                                ? 'text-[#B91C1C]'
                                : 'text-[#B45309]'
                          }`}
                        >
                          {r.status}
                        </span>
                        {r.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => void handleCancelRequest(r.id)}
                            className="px-2 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] text-[11px]"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Leave Ledger History */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-accent" />
              <span>Accrual &amp; Balance Ledger</span>
            </div>
            {ledger.length === 0 ? (
              <div className="p-4 text-[#4B5563]">No accrual transactions recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Policy</th>
                      <th className="py-2 px-3">Type</th>
                      <th className="py-2 px-3 text-right">Hours</th>
                      <th className="py-2 px-3 text-right">Balance After</th>
                      <th className="py-2 px-3">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] font-mono text-[11px]">
                    {ledger.slice(0, 20).map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-1.5 px-3 text-[#4B5563] whitespace-nowrap">
                          {entry.created_at.slice(0, 10)}
                        </td>
                        <td className="py-1.5 px-3 font-sans font-medium">{entry.policy_name || entry.policy_code}</td>
                        <td className="py-1.5 px-3 text-[#4B5563]">{entry.entry_type}</td>
                        <td
                          className={`py-1.5 px-3 text-right font-semibold tabular-nums ${
                            entry.hours_delta >= 0 ? 'text-[#15803D]' : 'text-[#B91C1C]'
                          }`}
                        >
                          {entry.hours_delta >= 0 ? '+' : ''}
                          {Number(entry.hours_delta).toFixed(2)}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums">{Number(entry.balance_after).toFixed(2)}</td>
                        <td className="py-1.5 px-3 font-sans text-[#4B5563]">{entry.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: TEAM APPROVALS & ACCRUAL ENGINE */}
      {!loading && subTab === 'approvals' && (
        <div className="space-y-4">
          {canRunAccruals && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                  <Play className="w-3.5 h-3.5 text-accent" />
                  <span>Run Pay-Period Leave Accrual Cycle</span>
                </div>
                <div className="p-4 space-y-3">
                  <p className="text-[#4B5563]">
                    Posts one pay-period accrual grant across all active employees for every active leave policy (respecting annual caps) and logs each transaction in the audit ledger.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={accrualLabel}
                      onChange={(e) => setAccrualLabel(e.target.value)}
                      placeholder="Period Label (e.g. Biweekly PPE 2026-12-13)"
                      className="flex-1 min-w-[200px] h-8 px-2.5 border border-[#CBD5E1]"
                    />
                    <button
                      type="button"
                      disabled={runningAccrual}
                      onClick={() => void handleRunAccrualCycle()}
                      className="px-4 h-8 bg-accent hover:bg-accent-hover text-white font-semibold disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {runningAccrual ? 'Posting...' : 'Post Accruals Now'}
                    </button>
                  </div>
                </div>
              </div>

              <form onSubmit={handleManualAdjustment} className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                  Manual Balance Adjustment / Initial Grant
                </div>
                <div className="p-4 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      required
                      value={adjEmployeeId}
                      onChange={(e) => setAdjEmployeeId(e.target.value)}
                      className="h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      {employees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.first_name} {emp.last_name} ({emp.employee_number})
                        </option>
                      ))}
                    </select>
                    <select
                      required
                      value={adjPolicyId}
                      onChange={(e) => setAdjPolicyId(e.target.value)}
                      className="h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      {policies.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.code} · {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="number"
                      step="0.5"
                      required
                      value={adjDelta}
                      onChange={(e) => setAdjDelta(e.target.value)}
                      placeholder="+/- Hours"
                      className="h-8 px-2 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                    <input
                      type="text"
                      required
                      value={adjReason}
                      onChange={(e) => setAdjReason(e.target.value)}
                      placeholder="Reason (e.g. Carryover correction)"
                      className="col-span-2 h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingAdj}
                    className="px-4 h-8 bg-chrome hover:bg-chrome-hover text-white font-semibold disabled:opacity-50"
                  >
                    {savingAdj ? 'Recording...' : 'Record Balance Adjustment'}
                  </button>
                </div>
              </form>
            </div>
          )}

          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
              Time-Off Requests Queue ({teamRequests.length})
            </div>
            {teamRequests.length === 0 ? (
              <div className="p-6 text-[#4B5563]">No team or direct-report time-off requests found.</div>
            ) : (
              <div className="divide-y divide-[#E2E8F0]">
                {teamRequests.map((tr) => (
                  <div key={tr.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#111827]">
                        {tr.first_name} {tr.last_name}{' '}
                        <span className="font-mono text-[11px] text-[#4B5563]">({tr.employee_number})</span> ·{' '}
                        <span className="text-accent">{tr.policy_name}</span>
                      </div>
                      <div className="font-mono text-[11px] text-[#4B5563]">
                        {tr.start_date} to {tr.end_date} · {Number(tr.hours).toFixed(1)} hrs ·{' '}
                        {tr.department_name || 'Unassigned Dept'}
                      </div>
                      {tr.reason && <div className="text-[#374151]">Note: {tr.reason}</div>}
                    </div>
                    {tr.status === 'pending' ? (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <input
                          type="text"
                          placeholder="Reviewer comment (optional)"
                          value={reviewCommentById[tr.id] || ''}
                          onChange={(e) =>
                            setReviewCommentById({ ...reviewCommentById, [tr.id]: e.target.value })
                          }
                          className="h-8 px-2 border border-[#CBD5E1] w-48"
                        />
                        <button
                          type="button"
                          onClick={() => void handleDecision(tr.id, 'approve')}
                          className="px-3 h-8 bg-[#15803D] text-white font-semibold inline-flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDecision(tr.id, 'deny')}
                          className="px-3 h-8 border border-red-300 text-red-700 hover:bg-red-50 font-semibold inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Deny</span>
                        </button>
                      </div>
                    ) : (
                      <div className="text-right font-mono text-[11px] shrink-0">
                        <span
                          className={`uppercase font-semibold ${
                            tr.status === 'approved' ? 'text-[#15803D]' : 'text-[#4B5563]'
                          }`}
                        >
                          {tr.status}
                        </span>
                        {tr.reviewer_name && (
                          <div className="text-[#6B7280] font-sans">by {tr.reviewer_name}</div>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: BENEFITS PLANS & ENROLLMENTS */}
      {!loading && subTab === 'benefits' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Available Plans & Election Form */}
            <form
              onSubmit={(e) => void handleElectBenefit(e)}
              className="lg:col-span-5 bg-white border border-[#CBD5E1]"
            >
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5 text-accent" />
                <span>Request / Elect Benefit Coverage</span>
              </div>
              <div className="p-4 space-y-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Benefit Plan</label>
                  <select
                    required
                    value={electPlanId}
                    onChange={(e) => setElectPlanId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.carrier || p.category})
                      </option>
                    ))}
                  </select>
                </div>
                {selectedPlan && (
                  <div className="p-3 bg-[#F6F8FA] border border-[#E2E8F0] space-y-1">
                    <div className="font-semibold text-[#111827]">
                      {selectedPlan.code} · {selectedPlan.name}
                    </div>
                    <p className="text-[11px] text-[#4B5563]">{selectedPlan.description}</p>
                    <div className="font-mono text-[11px] text-accent pt-1">
                      Estimated Employee Cost: ${estimatedElectEmployeeCost.toFixed(2)}/period · Employer: $
                      {estimatedElectEmployerCost.toFixed(2)}/period{' '}
                      {selectedPlan.is_pre_tax ? '(Pre-Tax)' : '(Post-Tax)'}
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Coverage Tier</label>
                    <select
                      value={electTier}
                      onChange={(e) => setElectTier(e.target.value as BenefitCoverageTier)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      {(Object.keys(TIER_LABELS) as BenefitCoverageTier[]).map((t) => (
                        <option key={t} value={t}>
                          {TIER_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Effective Date</label>
                    <input
                      type="date"
                      required
                      value={electDate}
                      onChange={(e) => setElectDate(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Notes / Dependent Info (optional)</label>
                  <input
                    type="text"
                    value={electNotes}
                    onChange={(e) => setElectNotes(e.target.value)}
                    placeholder="e.g. Open enrollment 2026 election or qualifying life event"
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!user.employee_id || plans.length === 0}
                  className="px-4 h-8 bg-accent hover:bg-accent-hover text-white font-semibold disabled:opacity-50"
                >
                  Submit Coverage Election
                </button>
              </div>
            </form>

            {/* My Current Benefit Enrollments */}
            <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-accent" />
                <span>My Benefit Elections &amp; Coverage Summary ({myEnrollments.length})</span>
              </div>
              {myEnrollments.length === 0 ? (
                <div className="p-6 text-[#4B5563]">No benefit elections recorded for your profile yet.</div>
              ) : (
                <div className="divide-y divide-[#E2E8F0]">
                  {myEnrollments.map((enr) => (
                    <div key={enr.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#111827]">
                          {enr.plan_name}{' '}
                          <span className="font-mono text-[11px] text-[#4B5563]">({enr.carrier || enr.plan_code})</span>
                        </div>
                        <div className="text-[11px] text-[#4B5563] mt-0.5">
                          {TIER_LABELS[enr.coverage_tier] || enr.coverage_tier} · Effective{' '}
                          <span className="font-mono">{enr.effective_date}</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono font-semibold tabular-nums text-[#111827]">
                          ${Number(enr.employee_cost_per_period).toFixed(2)} / period
                        </div>
                        <div
                          className={`font-mono uppercase text-[11px] font-semibold ${
                            enr.status === 'active'
                              ? 'text-[#15803D]'
                              : enr.status === 'pending'
                                ? 'text-[#B45309]'
                                : 'text-[#4B5563]'
                          }`}
                        >
                          {enr.status}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* HR / Payroll Benefits Administration */}
          {isHrOrPayroll && (
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">
                  HR &amp; Payroll Benefit Administration ({allEnrollments.length})
                </span>
                <label className="flex items-center gap-2 text-[11px] text-[#374151] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncPayrollOnBenefit}
                    onChange={(e) => setSyncPayrollOnBenefit(e.target.checked)}
                  />
                  <span>Auto-sync active pre-tax deductions to employee Payroll Profile</span>
                </label>
              </div>
              <form
                onSubmit={(e) => void handleElectBenefit(e, adminEnrollEmpId)}
                className="p-3 border-b border-[#E2E8F0] bg-[#FAFBFD] flex flex-wrap items-center gap-2"
              >
                <span className="font-medium text-[#374151]">Direct HR Enroll:</span>
                <select
                  value={adminEnrollEmpId}
                  onChange={(e) => setAdminEnrollEmpId(e.target.value)}
                  className="h-8 px-2 border border-[#CBD5E1] bg-white"
                >
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.first_name} {emp.last_name} ({emp.employee_number})
                    </option>
                  ))}
                </select>
                <select
                  value={electPlanId}
                  onChange={(e) => setElectPlanId(e.target.value)}
                  className="h-8 px-2 border border-[#CBD5E1] bg-white"
                >
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {p.name}
                    </option>
                  ))}
                </select>
                <select
                  value={electTier}
                  onChange={(e) => setElectTier(e.target.value as BenefitCoverageTier)}
                  className="h-8 px-2 border border-[#CBD5E1] bg-white"
                >
                  {(Object.keys(TIER_LABELS) as BenefitCoverageTier[]).map((t) => (
                    <option key={t} value={t}>
                      {TIER_LABELS[t]}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="px-3 h-8 bg-chrome hover:bg-chrome-hover text-white font-semibold whitespace-nowrap shrink-0"
                >
                  Enroll Immediately
                </button>
              </form>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Employee</th>
                      <th className="py-2 px-3">Plan</th>
                      <th className="py-2 px-3">Coverage Tier</th>
                      <th className="py-2 px-3 text-right">EE / Period</th>
                      <th className="py-2 px-3 text-right">ER / Period</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {allEnrollments.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-4 px-3 text-[#4B5563]">
                          No employee benefit enrollments recorded yet.
                        </td>
                      </tr>
                    )}
                    {allEnrollments.map((enr) => (
                      <tr key={enr.id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">
                            {enr.first_name} {enr.last_name}
                          </div>
                          <div className="font-mono text-[11px] text-[#4B5563]">{enr.employee_number}</div>
                        </td>
                        <td className="py-2 px-3">
                          <div className="font-medium">{enr.plan_name}</div>
                          <div className="text-[11px] text-[#4B5563]">{enr.carrier}</div>
                        </td>
                        <td className="py-2 px-3">{TIER_LABELS[enr.coverage_tier] || enr.coverage_tier}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          ${Number(enr.employee_cost_per_period).toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-[#15803D]">
                          ${Number(enr.employer_cost_per_period).toFixed(2)}
                        </td>
                        <td className="py-2 px-3 font-mono uppercase text-[11px] font-semibold">
                          {enr.status}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                          {enr.status !== 'active' && enr.coverage_tier !== 'waived' && (
                            <button
                              type="button"
                              onClick={() => void handleUpdateEnrollmentStatus(enr.id, 'active')}
                              className="px-2 py-1 bg-[#15803D] text-white font-semibold"
                            >
                              Approve
                            </button>
                          )}
                          {enr.status === 'active' && (
                            <button
                              type="button"
                              onClick={() => void handleUpdateEnrollmentStatus(enr.id, 'terminated')}
                              className="px-2 py-1 border border-red-300 text-red-700 hover:bg-red-50"
                            >
                              End Coverage
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
