import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  X,
  Pencil,
  Save,
  Eye,
  EyeOff,
  Download,
  FileText,
  UserCog,
  Shield,
  Link2,
  Trash2,
  Building2,
  Phone,
  MapPin,
  CreditCard,
  Briefcase,
  GitBranch,
  FileSignature,
  CheckCircle2,
  Lock,
  CalendarClock,
  HeartHandshake,
  LayoutDashboard,
} from 'lucide-react';
import { apiFetch, downloadVaultDocument } from '../lib/api.ts';
import { computeTenure } from '../lib/branding.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type {
  AuthUser,
  BenefitCoverageTier,
  BenefitPlanRecord,
  EmployeeAssociation,
  EmployeeFullProfileResponse,
  EmployeeRecord,
  LookupsData,
} from '../types.ts';
import { JobTitleSelect } from './JobTitleSelect.tsx';

interface EmployeeProfileModalProps {
  employeeId: string;
  allEmployees: EmployeeRecord[];
  user: AuthUser;
  lookups: LookupsData | null;
  variant?: 'modal' | 'page';
  onClose: () => void;
  onSelectEmployee: (employeeId: string) => void;
  onUpdated: () => Promise<void> | void;
  onLookupsChanged?: () => Promise<void> | void;
  onGenerateLetter?: (employeeId: string) => void;
  onImpersonateUser?: (userId: string) => Promise<void> | void;
}

type ProfileSection =
  | 'summary'
  | 'job_org'
  | 'personal'
  | 'pay_tax'
  | 'time_off'
  | 'benefits'
  | 'docs_esign'
  | 'workflows_assoc';

function getInitials(first: string, last: string): string {
  const f = (first || '').trim().charAt(0).toUpperCase();
  const l = (last || '').trim().charAt(0).toUpperCase();
  return `${f}${l}` || 'EE';
}

export function EmployeeProfileModal({
  employeeId,
  allEmployees,
  user,
  lookups,
  variant = 'modal',
  onClose,
  onSelectEmployee,
  onUpdated,
  onLookupsChanged,
  onGenerateLetter,
  onImpersonateUser,
}: EmployeeProfileModalProps) {
  const [data, setData] = useState<EmployeeFullProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState<ProfileSection>('summary');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Core + contact edit mode
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editEmpNumber, setEditEmpNumber] = useState('');
  const [editFirst, setEditFirst] = useState('');
  const [editLast, setEditLast] = useState('');
  const [editWorkEmail, setEditWorkEmail] = useState('');
  const [editPersonalEmail, setEditPersonalEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editState, setEditState] = useState('');
  const [editPostal, setEditPostal] = useState('');
  const [editJobTitle, setEditJobTitle] = useState('');
  const [editDeptId, setEditDeptId] = useState('');
  const [editCostCenterId, setEditCostCenterId] = useState('');
  const [editClassId, setEditClassId] = useState('');
  const [editManagerId, setEditManagerId] = useState('');
  const [editStatus, setEditStatus] = useState<EmployeeRecord['employment_status']>('active');
  const [editHireDate, setEditHireDate] = useState('');
  const [editTermDate, setEditTermDate] = useState('');
  const [editCustomFields, setEditCustomFields] = useState<Record<string, unknown>>({});

  // Sensitive PII reveal & edit
  const [revealedPii, setRevealedPii] = useState<{
    ssn: string | null;
    bank_name: string | null;
    bank_routing: string | null;
    bank_account: string | null;
    bank_account_type: string | null;
  } | null>(null);
  const [editingPii, setEditingPii] = useState(false);
  const [piiSsn, setPiiSsn] = useState('');
  const [piiBankName, setPiiBankName] = useState('');
  const [piiRouting, setPiiRouting] = useState('');
  const [piiAccount, setPiiAccount] = useState('');
  const [piiAccountType, setPiiAccountType] = useState<'checking' | 'savings'>('checking');
  const [savingPii, setSavingPii] = useState(false);

  // Inline Leave Balance Adjustment & Benefits Enrollment
  const [adjPolicyId, setAdjPolicyId] = useState('');
  const [adjHoursDelta, setAdjHoursDelta] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjBusy, setAdjBusy] = useState(false);

  const [benefitPlans, setBenefitPlans] = useState<BenefitPlanRecord[]>([]);
  const [enrollPlanId, setEnrollPlanId] = useState('');
  const [enrollTier, setEnrollTier] = useState<BenefitCoverageTier>('employee');
  const [enrollEffDate, setEnrollEffDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [enrollBusy, setEnrollBusy] = useState(false);

  // Associations CRUD
  const [assocTypeId, setAssocTypeId] = useState('');
  const [assocTargetEmpId, setAssocTargetEmpId] = useState('');
  const [assocTargetLabel, setAssocTargetLabel] = useState('');
  const [assocNotes, setAssocNotes] = useState('');
  const [editingAssocId, setEditingAssocId] = useState<string | null>(null);

  // Admin delete employee confirmation
  const [confirmDeleteEmp, setConfirmDeleteEmp] = useState(false);

  const canWrite = user.permissions.includes('directory:write');
  const canReadPii = user.permissions.includes('pii:read') || user.employee_id === employeeId;
  const canWritePii = user.permissions.includes('pii:write');
  const isAdmin = user.permissions.includes('admin:config');
  const isPayroll = user.permissions.includes('payroll:run');
  const canAdjustLeave = isAdmin || isPayroll || canWrite;
  const canManageBenefits = isAdmin || isPayroll || canWrite;

  const hydrateEditForm = (emp: EmployeeRecord) => {
    setEditEmpNumber(emp.employee_number || '');
    setEditFirst(emp.first_name || '');
    setEditLast(emp.last_name || '');
    setEditWorkEmail(emp.work_email || '');
    setEditPersonalEmail(emp.personal_email || '');
    setEditPhone(emp.phone || '');
    setEditAddress(emp.address_line1 || '');
    setEditCity(emp.city || '');
    setEditState(emp.state || '');
    setEditPostal(emp.postal_code || '');
    setEditJobTitle(emp.job_title || '');
    setEditDeptId(emp.department_id || '');
    setEditCostCenterId(emp.cost_center_id || '');
    setEditClassId(emp.classification_id || '');
    setEditManagerId(emp.manager_id || '');
    setEditStatus(emp.employment_status);
    setEditHireDate(emp.hire_date || '');
    setEditTermDate(emp.termination_date || '');
    setEditCustomFields({ ...(emp.custom_fields || {}) });
  };

  const loadFullProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    setRevealedPii(null);
    setEditing(false);
    setEditingPii(false);
    setConfirmDeleteEmp(false);
    try {
      const [res, plans] = await Promise.all([
        apiFetch<EmployeeFullProfileResponse>(`/api/employees/${encodeURIComponent(employeeId)}/full`),
        apiFetch<BenefitPlanRecord[]>('/api/benefits/plans').catch(() => [] as BenefitPlanRecord[]),
      ]);
      setData(res);
      setBenefitPlans(plans);
      hydrateEditForm(res.employee);
      setPiiBankName(res.employee.bank_name || '');
      setPiiAccountType(res.employee.bank_account_type === 'savings' ? 'savings' : 'checking');
      if (lookups?.associationTypes[0] && !assocTypeId) {
        setAssocTypeId(lookups.associationTypes[0].id);
      }
      if (res.leaveBalances && res.leaveBalances[0] && !adjPolicyId) {
        setAdjPolicyId(res.leaveBalances[0].policy_id);
      }
      if (plans[0] && !enrollPlanId) {
        setEnrollPlanId(plans[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load full employee profile');
    } finally {
      setLoading(false);
    }
  }, [employeeId, lookups?.associationTypes, assocTypeId, adjPolicyId, enrollPlanId]);

  useEffect(() => {
    void loadFullProfile();
  }, [loadFullProfile]);

  useEscapeKey(onClose, variant === 'modal');

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const payload: Record<string, unknown> = {
        first_name: editFirst,
        last_name: editLast,
        work_email: editWorkEmail,
        personal_email: editPersonalEmail,
        phone: editPhone,
        address_line1: editAddress,
        city: editCity,
        state: editState,
        postal_code: editPostal,
        job_title: editJobTitle,
        department_id: editDeptId || null,
        cost_center_id: editCostCenterId || null,
        classification_id: editClassId || null,
        manager_id: editManagerId || null,
        employment_status: editStatus,
        hire_date: editHireDate,
        termination_date: editTermDate || null,
        custom_fields: editCustomFields,
      };
      if (isAdmin) {
        payload['employee_number'] = editEmpNumber.trim();
      }
      await apiFetch(`/api/employees/${encodeURIComponent(data.employee.id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setMessage('Employee record updated.');
      setEditing(false);
      await loadFullProfile();
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save employee record');
    } finally {
      setSaving(false);
    }
  };

  const handleRevealPii = async () => {
    if (!data) return;
    setError(null);
    try {
      const res = await apiFetch<NonNullable<typeof revealedPii>>(
        `/api/employees/${encodeURIComponent(data.employee.id)}/reveal-sensitive`,
        { method: 'POST' },
      );
      setRevealedPii(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to decrypt sensitive data');
    }
  };

  const handleSavePii = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setSavingPii(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/employees/${encodeURIComponent(data.employee.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          ssn: piiSsn.trim() || undefined,
          bank_name: piiBankName.trim() || undefined,
          bank_routing: piiRouting.trim() || undefined,
          bank_account: piiAccount.trim() || undefined,
          bank_account_type: piiAccountType,
        }),
      });
      setPiiSsn('');
      setPiiRouting('');
      setPiiAccount('');
      setEditingPii(false);
      setMessage('Encrypted tax and direct deposit fields updated.');
      await loadFullProfile();
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update sensitive records');
    } finally {
      setSavingPii(false);
    }
  };

  const handleLeaveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !adjPolicyId || !adjHoursDelta) return;
    setAdjBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/leave/balances/adjust', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: data.employee.id,
          policy_id: adjPolicyId,
          hours_delta: Number(adjHoursDelta),
          reason: adjReason.trim() || 'HR Profile Adjustment',
        }),
      });
      setAdjHoursDelta('');
      setAdjReason('');
      setMessage('Leave balance adjustment recorded in ledger.');
      await loadFullProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to adjust leave balance');
    } finally {
      setAdjBusy(false);
    }
  };

  const handleDecideTimeOff = async (requestId: string, decision: 'approved' | 'denied') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/leave/requests/${encodeURIComponent(requestId)}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment: `${decision === 'approved' ? 'Approved' : 'Denied'} from People Profile` }),
      });
      setMessage(`Time-off request ${decision}.`);
      await loadFullProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process time-off decision');
    }
  };

  const handleQuickEnrollBenefit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !enrollPlanId) return;
    setEnrollBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/benefits/enrollments', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: data.employee.id,
          plan_id: enrollPlanId,
          coverage_tier: enrollTier,
          effective_date: enrollEffDate,
          status: 'active',
          notes: 'Enrolled via People Profile',
        }),
      });
      setMessage('Benefit enrollment added and pre-tax payroll deductions synced.');
      await loadFullProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to enroll employee in benefit plan');
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleUpdateEnrollmentStatus = async (enrollmentId: string, status: 'active' | 'terminated') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/benefits/enrollments/${encodeURIComponent(enrollmentId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setMessage(`Enrollment status updated to ${status}.`);
      await loadFullProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update enrollment status');
    }
  };

  const handleSaveAssociation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !assocTypeId || !assocTargetLabel.trim()) return;
    setError(null);
    setMessage(null);
    try {
      if (editingAssocId) {
        await apiFetch(`/api/associations/${encodeURIComponent(editingAssocId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            association_type_id: assocTypeId,
            target_employee_id: assocTargetEmpId || null,
            target_label: assocTargetLabel,
            notes: assocNotes,
          }),
        });
        setMessage('Association updated.');
      } else {
        await apiFetch(`/api/employees/${encodeURIComponent(data.employee.id)}/associations`, {
          method: 'POST',
          body: JSON.stringify({
            association_type_id: assocTypeId,
            target_employee_id: assocTargetEmpId || null,
            target_label: assocTargetLabel,
            notes: assocNotes,
          }),
        });
        setMessage('Association added.');
      }
      setEditingAssocId(null);
      setAssocTargetEmpId('');
      setAssocTargetLabel('');
      setAssocNotes('');
      await loadFullProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save association');
    }
  };

  const startEditAssociation = (a: EmployeeAssociation) => {
    setEditingAssocId(a.id);
    setAssocTypeId(a.association_type_id);
    setAssocTargetEmpId(a.target_employee_id || '');
    setAssocTargetLabel(a.target_label || '');
    setAssocNotes(a.notes || '');
  };

  const handleDeleteAssociation = async (assocId: string) => {
    setError(null);
    try {
      await apiFetch(`/api/associations/${encodeURIComponent(assocId)}`, { method: 'DELETE' });
      await loadFullProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete association');
    }
  };

  const handleDeleteEmployee = async () => {
    if (!data) return;
    setError(null);
    try {
      await apiFetch(`/api/employees/${encodeURIComponent(data.employee.id)}`, { method: 'DELETE' });
      await onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete employee record');
    }
  };

  const emp = data?.employee;
  const linkedUser = data?.linkedUser || null;
  const canImpersonate =
    isAdmin &&
    !user.impersonated_by &&
    Boolean(onImpersonateUser) &&
    Boolean(linkedUser) &&
    linkedUser!.status === 'active' &&
    linkedUser!.id !== user.id &&
    (linkedUser!.role_id !== 'super_admin' || user.role_id === 'super_admin');

  const canDecideLeave = Boolean(
    isAdmin ||
      isPayroll ||
      canWrite ||
      (emp?.manager_id && user.employee_id && emp.manager_id === user.employee_id),
  );

  const kpis = useMemo(() => {
    const leaveBalances = data?.leaveBalances || [];
    const paidLeaveHrs = leaveBalances
      .filter((b) => Number(b.is_paid ?? 1) === 1)
      .reduce((acc, b) => acc + Number(b.available_hours || 0), 0);

    const activeBenefits = (data?.benefitEnrollments || []).filter((b) => b.status === 'active');
    const benefitsEeCost = activeBenefits.reduce((acc, b) => acc + Number(b.employee_cost_per_period || 0), 0);

    const openWorkflowsCount = (data?.workflows || []).filter((w) => w.status !== 'completed').length;

    return {
      paidLeaveHrs,
      policyCount: leaveBalances.length,
      activeBenefitsCount: activeBenefits.length,
      benefitsEeCost,
      openWorkflowsCount,
      docsCount: (data?.documents || []).length,
    };
  }, [data]);

  const navItems: Array<{ id: ProfileSection; label: string; icon: React.ReactNode; badge?: string }> = [
    { id: 'summary', label: 'Executive Summary', icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
    { id: 'job_org', label: 'Work & Organization', icon: <Briefcase className="w-3.5 h-3.5" /> },
    { id: 'personal', label: 'Personal & Contact', icon: <Phone className="w-3.5 h-3.5" /> },
    { id: 'pay_tax', label: 'Compensation, Tax & Bank', icon: <CreditCard className="w-3.5 h-3.5" /> },
    {
      id: 'time_off',
      label: 'Time Off & Accruals',
      icon: <CalendarClock className="w-3.5 h-3.5" />,
      badge: `${kpis.paidLeaveHrs.toFixed(1)}h`,
    },
    {
      id: 'benefits',
      label: 'Benefits & Deductions',
      icon: <HeartHandshake className="w-3.5 h-3.5" />,
      badge: `${kpis.activeBenefitsCount}`,
    },
    {
      id: 'docs_esign',
      label: 'Documents & E-Sign',
      icon: <FileSignature className="w-3.5 h-3.5" />,
      badge: `${kpis.docsCount}`,
    },
    { id: 'workflows_assoc', label: 'Workflows & Links', icon: <GitBranch className="w-3.5 h-3.5" /> },
  ];

  const shellContent = (
    <div
      className={
        variant === 'modal'
          ? 'w-full max-w-6xl bg-[#EDF1F5] border border-[#CBD5E1] flex flex-col max-h-[94vh] overflow-hidden'
          : 'space-y-4'
      }
    >
      {/* Top Breadcrumb Bar for Routed Full-Page View */}
      {variant === 'page' && (
        <div className="bg-white border border-[#CBD5E1] px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="text-accent hover:underline font-semibold inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to People Directory</span>
          </button>
          <span className="text-[#4B5563] font-mono">
            People / {emp ? `${emp.first_name} ${emp.last_name} (${emp.employee_number})` : 'Loading...'}
          </span>
        </div>
      )}

      {/* Dayforce-Style People Profile Header */}
      <div className="bg-white border border-[#CBD5E1]">
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0]">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-12 h-12 bg-chrome text-white font-semibold text-base flex items-center justify-center border border-[#CBD5E1] shrink-0">
              {emp ? getInitials(emp.first_name, emp.last_name) : '..'}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <h2 className="text-base font-semibold text-[#111827] truncate">
                  {emp ? `${emp.first_name} ${emp.last_name}` : 'Loading Employee Profile...'}
                </h2>
                {emp && (
                  <span className="font-mono text-xs font-semibold text-accent">
                    #{emp.employee_number}
                  </span>
                )}
              </div>
              {emp && (
                <div className="text-xs text-[#4B5563] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-medium text-[#111827]">{emp.job_title || 'Unassigned Role'}</span>
                  <span>·</span>
                  <span>{emp.department_name || 'Unassigned Department'}</span>
                  <span>·</span>
                  <span className="font-mono uppercase text-[11px] font-semibold text-[#111827]">
                    {emp.employment_status}
                  </span>
                  {emp.hire_date && (
                    <>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        Hired {emp.hire_date} ({computeTenure(emp.hire_date)})
                      </span>
                    </>
                  )}
                </div>
              )}
              {emp && (
                <div className="text-[11px] text-[#4B5563] mt-0.5 flex flex-wrap items-center gap-x-3">
                  <span className="font-mono">{emp.work_email}</span>
                  {data?.manager && (
                    <span>
                      Reports to:{' '}
                      <button
                        type="button"
                        onClick={() => onSelectEmployee(data.manager!.id)}
                        className="text-accent hover:underline font-medium"
                      >
                        {data.manager.first_name} {data.manager.last_name}
                      </button>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
            {canWrite && emp && !editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(true);
                  setMessage(null);
                  setError(null);
                }}
                className="h-8 px-3 bg-accent hover:bg-accent-hover text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit Record</span>
              </button>
            )}
            {onGenerateLetter && emp && (
              <button
                type="button"
                onClick={() => onGenerateLetter(emp.id)}
                className="h-8 px-3 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] text-[#111827] font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileText className="w-3.5 h-3.5 text-accent" />
                <span>Generate Letter</span>
              </button>
            )}
            {canImpersonate && linkedUser && (
              <button
                type="button"
                onClick={() => void onImpersonateUser?.(linkedUser.id)}
                className="h-8 px-3 bg-amber-100 hover:bg-amber-200 border border-amber-400 text-amber-950 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <UserCog className="w-3.5 h-3.5" />
                <span>Impersonate</span>
              </button>
            )}
            {isAdmin && emp && user.employee_id !== emp.id && (
              confirmDeleteEmp ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDeleteEmployee()}
                    className="h-8 px-2.5 bg-red-700 text-white font-semibold whitespace-nowrap"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteEmp(false)}
                    className="h-8 px-2.5 border border-[#CBD5E1] bg-white whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteEmp(true)}
                  className="h-8 px-2.5 border border-[#CBD5E1] bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-300 text-[#4B5563] inline-flex items-center gap-1 whitespace-nowrap"
                  title="Delete employee record"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )
            )}
            {variant === 'modal' && (
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 text-[#4B5563] hover:text-[#111827] border border-[#CBD5E1]"
                aria-label="Close profile"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* 4-Cell Dayforce KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0] bg-[#F6F8FA]">
          <button
            type="button"
            onClick={() => setSection('time_off')}
            className="p-3.5 text-left hover:bg-[#EDF1F5] transition-colors"
          >
            <div className="text-[11px] font-medium text-[#4B5563]">Paid Leave Available</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              {kpis.paidLeaveHrs.toFixed(1)} hrs
            </div>
            <div className="text-[11px] text-[#4B5563]">{kpis.policyCount} accrual policies</div>
          </button>

          <button
            type="button"
            onClick={() => setSection('benefits')}
            className="p-3.5 text-left hover:bg-[#EDF1F5] transition-colors"
          >
            <div className="text-[11px] font-medium text-[#4B5563]">Active Benefits</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              ${kpis.benefitsEeCost.toFixed(2)} / pd
            </div>
            <div className="text-[11px] text-[#4B5563]">{kpis.activeBenefitsCount} active elections</div>
          </button>

          <button
            type="button"
            onClick={() => setSection('pay_tax')}
            className="p-3.5 text-left hover:bg-[#EDF1F5] transition-colors"
          >
            <div className="text-[11px] font-medium text-[#4B5563]">Compensation Rate</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              {data?.payrollProfile
                ? data.payrollProfile.pay_basis === 'unpaid'
                  ? 'Unpaid'
                  : data.payrollProfile.pay_basis === 'hourly'
                    ? `$${data.payrollProfile.rate.toFixed(2)}/hr`
                    : `$${data.payrollProfile.rate.toLocaleString('en-US')}/yr`
                : 'Restricted'}
            </div>
            <div className="text-[11px] text-[#4B5563]">
              {data?.payrollProfile ? `${data.payrollProfile.pay_frequency} schedule` : 'Payroll access required'}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSection('workflows_assoc')}
            className="p-3.5 text-left hover:bg-[#EDF1F5] transition-colors"
          >
            <div className="text-[11px] font-medium text-[#4B5563]">Workflows &amp; Vault Docs</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-[#111827] mt-0.5">
              {kpis.openWorkflowsCount} Open · {kpis.docsCount} Docs
            </div>
            <div className="text-[11px] text-[#4B5563]">
              {(data?.directReports || []).length} direct reports
            </div>
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className={variant === 'modal' ? 'flex-1 overflow-y-auto p-4 space-y-4 text-xs' : 'space-y-4 text-xs'}>
        {message && (
          <div className="bg-emerald-50 border border-emerald-300 px-3 py-2 text-emerald-900 flex items-center justify-between">
            <span>{message}</span>
            <button type="button" onClick={() => setMessage(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {error && (
          <div className="bg-red-50 border border-red-300 px-3 py-2 text-red-900 flex items-center justify-between">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {loading || !data || !emp ? (
          <div className="bg-white border border-[#CBD5E1] p-6 text-[#4B5563]">
            Loading complete employee profile...
          </div>
        ) : editing ? (
          <form onSubmit={handleSaveProfile} className="bg-white border border-[#CBD5E1] divide-y divide-[#E2E8F0]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">
                Editing Employee Record — {emp.first_name} {emp.last_name}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    hydrateEditForm(emp);
                    setEditing(false);
                  }}
                  className="h-7 px-3 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-7 px-3 bg-accent hover:bg-accent-hover text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </div>

            <div className="p-4 space-y-3">
              <div className="font-semibold text-[#111827] flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-accent" />
                <span>Identity, Employment &amp; Organization</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-medium mb-1 flex items-center gap-1">
                    <span>Employee ID #</span>
                    {isAdmin ? (
                      <span className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-300 px-1">
                        ADMIN
                      </span>
                    ) : (
                      <Lock className="w-3 h-3 text-[#4B5563]" />
                    )}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!isAdmin}
                    value={editEmpNumber}
                    onChange={(e) => setEditEmpNumber(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono disabled:bg-[#F6F8FA] disabled:text-[#4B5563]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">First Name *</label>
                  <input
                    type="text"
                    required
                    value={editFirst}
                    onChange={(e) => setEditFirst(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Last Name *</label>
                  <input
                    type="text"
                    required
                    value={editLast}
                    onChange={(e) => setEditLast(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Work Email *</label>
                  <input
                    type="email"
                    required
                    value={editWorkEmail}
                    onChange={(e) => setEditWorkEmail(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">Standardized Job Title</label>
                  <JobTitleSelect
                    value={editJobTitle}
                    onChange={(val, rec) => {
                      setEditJobTitle(val);
                      if (rec?.department_id && !editDeptId) setEditDeptId(rec.department_id);
                    }}
                    lookups={lookups}
                    user={user}
                    onLookupsChanged={onLookupsChanged}
                    defaultDepartmentId={editDeptId}
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Department</label>
                  <select
                    value={editDeptId}
                    onChange={(e) => setEditDeptId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Cost Center</label>
                  <select
                    value={editCostCenterId}
                    onChange={(e) => setEditCostCenterId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.costCenters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} — {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                <div>
                  <label className="block font-medium mb-1">Classification</label>
                  <select
                    value={editClassId}
                    onChange={(e) => setEditClassId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.classifications.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.pay_basis})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Reports To (Manager)</label>
                  <select
                    value={editManagerId}
                    onChange={(e) => setEditManagerId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">None (Top Level)</option>
                    {allEmployees
                      .filter((other) => other.id !== emp.id)
                      .map((other) => (
                        <option key={other.id} value={other.id}>
                          {other.first_name} {other.last_name} ({other.employee_number})
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Employment Status</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as EmployeeRecord['employment_status'])}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="active">Active</option>
                    <option value="onboarding">Onboarding</option>
                    <option value="volunteer">Volunteer (Unpaid)</option>
                    <option value="leave">Leave of Absence</option>
                    <option value="terminated">Terminated</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Hire Date</label>
                  <input
                    type="date"
                    value={editHireDate}
                    onChange={(e) => setEditHireDate(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Termination Date</label>
                  <input
                    type="date"
                    value={editTermDate}
                    onChange={(e) => setEditTermDate(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="p-4 space-y-3">
              <div className="font-semibold text-[#111827] flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-accent" />
                <span>Personal Contact &amp; Mailing Address</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Personal Email</label>
                  <input
                    type="email"
                    value={editPersonalEmail}
                    onChange={(e) => setEditPersonalEmail(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Phone Number</label>
                  <input
                    type="tel"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                <div className="sm:col-span-3">
                  <label className="block font-medium mb-1">Street Address</label>
                  <input
                    type="text"
                    value={editAddress}
                    onChange={(e) => setEditAddress(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className="block font-medium mb-1">City</label>
                  <input
                    type="text"
                    value={editCity}
                    onChange={(e) => setEditCity(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className="block font-medium mb-1">State</label>
                  <input
                    type="text"
                    maxLength={2}
                    value={editState}
                    onChange={(e) => setEditState(e.target.value.toUpperCase())}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className="block font-medium mb-1">ZIP / Postal</label>
                  <input
                    type="text"
                    value={editPostal}
                    onChange={(e) => setEditPostal(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
              </div>
            </div>

            {lookups && lookups.customFields.length > 0 && (
              <div className="p-4 space-y-3">
                <div className="font-semibold text-[#111827]">Organization Custom Fields</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {lookups.customFields.map((cf) => (
                    <div key={cf.id}>
                      <label className="block font-medium mb-1">{cf.label}</label>
                      {cf.field_type === 'select' ? (
                        <select
                          value={String(editCustomFields[cf.field_key] || '')}
                          onChange={(e) =>
                            setEditCustomFields({ ...editCustomFields, [cf.field_key]: e.target.value })
                          }
                          className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                        >
                          <option value="">Select...</option>
                          {cf.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : cf.field_type === 'boolean' ? (
                        <label className="h-8 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(editCustomFields[cf.field_key])}
                            onChange={(e) =>
                              setEditCustomFields({ ...editCustomFields, [cf.field_key]: e.target.checked })
                            }
                          />
                          <span>Yes</span>
                        </label>
                      ) : (
                        <input
                          type={cf.field_type === 'number' ? 'number' : cf.field_type === 'date' ? 'date' : 'text'}
                          value={String(editCustomFields[cf.field_key] || '')}
                          onChange={(e) =>
                            setEditCustomFields({ ...editCustomFields, [cf.field_key]: e.target.value })
                          }
                          className="w-full h-8 px-2 border border-[#CBD5E1]"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>
        ) : (
          /* Dayforce Two-Column Profile Workspace: Left Rail + Structured Content */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left Section Rail */}
            <aside className="lg:col-span-3 bg-white border border-[#CBD5E1] divide-y divide-[#E2E8F0] lg:sticky lg:top-4">
              <div className="px-3.5 py-2.5 bg-[#F6F8FA] font-semibold text-[#111827] text-[11px] uppercase tracking-wider">
                Employee Dossier Sections
              </div>
              <nav className="flex lg:flex-col overflow-x-auto divide-x lg:divide-x-0 lg:divide-y divide-[#E2E8F0]">
                {navItems.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSection(item.id);
                        setMessage(null);
                        setError(null);
                      }}
                      className={`px-3.5 py-2.5 text-left flex items-center justify-between gap-2 whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'bg-[#EDF3FA] text-accent font-semibold'
                          : 'bg-white text-[#374151] hover:bg-[#F6F8FA]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        {item.icon}
                        <span>{item.label}</span>
                      </span>
                      {item.badge && (
                        <span className="font-mono text-[11px] text-[#4B5563] tabular-nums">{item.badge}</span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </aside>

            {/* Right Workspace Panels */}
            <div className="lg:col-span-9 space-y-4">
              {section === 'summary' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-white border border-[#CBD5E1]">
                      <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                        <span className="font-semibold text-[#111827]">Work &amp; Reporting Snapshot</span>
                        <button
                          type="button"
                          onClick={() => setSection('job_org')}
                          className="text-accent hover:underline font-medium"
                        >
                          Open Full Section
                        </button>
                      </div>
                      <div className="p-4 grid grid-cols-2 gap-3">
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Standardized Title</div>
                          <div className="font-semibold text-[#111827]">{emp.job_title || 'Unassigned'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Department</div>
                          <div>{emp.department_name || 'Unassigned'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Cost Center</div>
                          <div className="font-mono">{emp.cost_center_code || '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Classification</div>
                          <div>{emp.classification_name || '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Tenure</div>
                          <div className="font-mono">{computeTenure(emp.hire_date)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Portal Role</div>
                          <div className="font-semibold">{linkedUser?.role_name || 'No Account'}</div>
                        </div>
                      </div>
                    </div>

                    <div className="bg-white border border-[#CBD5E1]">
                      <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                        <span className="font-semibold text-[#111827]">Contact &amp; Address Snapshot</span>
                        <button
                          type="button"
                          onClick={() => setSection('personal')}
                          className="text-accent hover:underline font-medium"
                        >
                          Open Full Section
                        </button>
                      </div>
                      <div className="p-4 space-y-2">
                        <div>
                          <span className="text-[#4B5563]">Work Email: </span>
                          <span className="font-mono text-[#111827]">{emp.work_email}</span>
                        </div>
                        <div>
                          <span className="text-[#4B5563]">Personal Email: </span>
                          <span className="font-mono text-[#111827]">{emp.personal_email || 'Not provided'}</span>
                        </div>
                        <div>
                          <span className="text-[#4B5563]">Phone: </span>
                          <span className="font-mono text-[#111827]">{emp.phone || 'Not provided'}</span>
                        </div>
                        <div>
                          <span className="text-[#4B5563]">Mailing Address: </span>
                          <span className="text-[#111827]">
                            {emp.address_line1 || emp.city || emp.state || emp.postal_code
                              ? [emp.address_line1, [emp.city, emp.state].filter(Boolean).join(', '), emp.postal_code]
                                  .filter(Boolean)
                                  .join(' · ')
                              : 'Not provided'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Quick Time-Off Balances + Benefit Elections Summary */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-white border border-[#CBD5E1]">
                      <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                        <span className="font-semibold text-[#111827]">Leave Balances</span>
                        <button
                          type="button"
                          onClick={() => setSection('time_off')}
                          className="text-accent hover:underline font-medium"
                        >
                          Manage Leave
                        </button>
                      </div>
                      <div className="divide-y divide-[#E2E8F0]">
                        {(data.leaveBalances || []).length === 0 ? (
                          <div className="p-4 text-[#4B5563]">No leave policies initialized.</div>
                        ) : (
                          (data.leaveBalances || []).map((lb) => (
                            <div key={lb.id} className="px-4 py-2.5 flex items-center justify-between">
                              <div>
                                <div className="font-semibold text-[#111827]">{lb.policy_name}</div>
                                <div className="text-[11px] text-[#4B5563] font-mono">
                                  {lb.accrual_hours_per_period?.toFixed(2)}h / period · {lb.used_hours.toFixed(1)}h used
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums font-semibold text-accent">
                                {lb.available_hours.toFixed(1)}h avail
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="bg-white border border-[#CBD5E1]">
                      <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                        <span className="font-semibold text-[#111827]">Benefit Coverage Summary</span>
                        <button
                          type="button"
                          onClick={() => setSection('benefits')}
                          className="text-accent hover:underline font-medium"
                        >
                          Manage Benefits
                        </button>
                      </div>
                      <div className="divide-y divide-[#E2E8F0]">
                        {(data.benefitEnrollments || []).length === 0 ? (
                          <div className="p-4 text-[#4B5563]">No benefit elections on file.</div>
                        ) : (
                          (data.benefitEnrollments || []).slice(0, 4).map((enr) => (
                            <div key={enr.id} className="px-4 py-2.5 flex items-center justify-between">
                              <div>
                                <div className="font-semibold text-[#111827]">{enr.plan_name}</div>
                                <div className="text-[11px] font-mono text-[#4B5563] uppercase">
                                  {enr.coverage_tier.replace('_', '+')} · {enr.status}
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums font-semibold">
                                ${enr.employee_cost_per_period.toFixed(2)} / pd
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {section === 'job_org' && (
                <div className="bg-white border border-[#CBD5E1]">
                  <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                    <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                      <Briefcase className="w-3.5 h-3.5 text-accent" />
                      <span>Identity &amp; Organizational Placement</span>
                    </span>
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => setEditing(true)}
                        className="text-accent hover:underline font-medium"
                      >
                        Edit Details {isAdmin ? '/ ID #' : ''}
                      </button>
                    )}
                  </div>
                  <div className="p-4 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Employee ID</div>
                      <div className="font-mono font-semibold text-accent">{emp.employee_number}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Job Title</div>
                      <div className="font-semibold text-[#111827]">{emp.job_title || 'Unassigned'}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Status</div>
                      <div className="font-mono uppercase">{emp.employment_status}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Department</div>
                      <div>{emp.department_name || 'Unassigned'}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Cost Center</div>
                      <div className="font-mono">
                        {emp.cost_center_code
                          ? `${emp.cost_center_code}${emp.cost_center_name ? ` — ${emp.cost_center_name}` : ''}`
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Classification</div>
                      <div>
                        {emp.classification_name || '—'}
                        {emp.classification_pay_basis ? ` (${emp.classification_pay_basis})` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Hire Date &amp; Tenure</div>
                      <div className="font-mono tabular-nums">
                        {emp.hire_date || '—'} {emp.hire_date ? `(${computeTenure(emp.hire_date)})` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Termination Date</div>
                      <div className="font-mono tabular-nums">{emp.termination_date || '—'}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Reports To</div>
                      <div>
                        {data.manager ? (
                          <button
                            type="button"
                            onClick={() => onSelectEmployee(data.manager!.id)}
                            className="text-accent hover:underline font-medium text-left"
                          >
                            {data.manager.first_name} {data.manager.last_name} ({data.manager.employee_number})
                          </button>
                        ) : (
                          'Top Level / None'
                        )}
                      </div>
                    </div>
                  </div>

                  {data.directReports.length > 0 && (
                    <div className="px-4 pb-3 border-t border-[#E2E8F0] pt-3">
                      <div className="text-[11px] font-semibold text-[#4B5563] mb-1.5">
                        Direct Reports ({data.directReports.length})
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {data.directReports.map((dr) => (
                          <button
                            key={dr.id}
                            type="button"
                            onClick={() => onSelectEmployee(dr.id)}
                            className="px-2.5 py-1 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#E8F0FA] text-left"
                          >
                            <span className="font-semibold text-[#111827]">
                              {dr.first_name} {dr.last_name}
                            </span>{' '}
                            <span className="font-mono text-[11px] text-[#4B5563]">{dr.employee_number}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {data.positionDescription && (
                    <div className="px-4 pb-3 border-t border-[#E2E8F0] pt-3">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[11px] font-semibold text-[#4B5563]">
                          Position Description ({data.positionDescription.code})
                        </span>
                        <span className="font-mono text-[11px] uppercase text-accent">
                          FLSA: {data.positionDescription.flsa_status}
                        </span>
                      </div>
                      {data.positionDescription.summary && (
                        <p className="text-[#374151] leading-relaxed">{data.positionDescription.summary}</p>
                      )}
                    </div>
                  )}

                  <div className="px-4 py-3 bg-[#F6F8FA] border-t border-[#CBD5E1]">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                        <Shield className="w-3.5 h-3.5 text-accent" />
                        <span>Linked Portal Account</span>
                      </span>
                    </div>
                    {linkedUser ? (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
                        <div>
                          <span className="text-[#4B5563]">Login:</span>{' '}
                          <span className="font-mono text-[#111827]">{linkedUser.email}</span>
                        </div>
                        <div>
                          <span className="text-[#4B5563]">Role:</span>{' '}
                          <span className="font-semibold text-[#111827]">{linkedUser.role_name}</span>
                        </div>
                        <div>
                          <span className="text-[#4B5563]">Status:</span>{' '}
                          <span className="font-mono uppercase">{linkedUser.status}</span>
                        </div>
                        <div>
                          <span className="text-[#4B5563]">Last Login:</span>{' '}
                          <span className="font-mono">
                            {linkedUser.last_login_at ? linkedUser.last_login_at.slice(0, 10) : 'Never'}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="text-[11px] text-[#4B5563]">
                        No login account linked to this employee record.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {section === 'personal' && (
                <div className="bg-white border border-[#CBD5E1]">
                  <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                    <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5 text-accent" />
                      <span>Personal Contact, Mailing Address &amp; Custom Fields</span>
                    </span>
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => setEditing(true)}
                        className="text-accent hover:underline font-medium"
                      >
                        Edit Contact Info
                      </button>
                    )}
                  </div>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Work Email</div>
                      <div className="font-mono text-[#111827]">{emp.work_email}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Personal Email (Self-Entered / Admin)</div>
                      <div className="font-mono text-[#111827]">{emp.personal_email || 'Not provided'}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Phone Number</div>
                      <div className="font-mono text-[#111827]">{emp.phone || 'Not provided'}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#4B5563]">Mailing Address</div>
                      {emp.address_line1 || emp.city || emp.state || emp.postal_code ? (
                        <div className="text-[#111827]">
                          {emp.address_line1 && <div>{emp.address_line1}</div>}
                          <div>
                            {[emp.city, emp.state].filter(Boolean).join(', ')} {emp.postal_code || ''}
                          </div>
                        </div>
                      ) : (
                        <div className="text-[#4B5563]">No mailing address entered yet.</div>
                      )}
                    </div>
                  </div>

                  {lookups && lookups.customFields.length > 0 && (
                    <div className="px-4 pb-4 border-t border-[#E2E8F0] pt-3">
                      <div className="font-semibold text-[#111827] mb-2">Custom Organization Fields</div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        {lookups.customFields.map((cf) => {
                          const rawVal = emp.custom_fields?.[cf.field_key];
                          const display =
                            rawVal === undefined || rawVal === '' || rawVal === null
                              ? '—'
                              : typeof rawVal === 'boolean'
                                ? rawVal
                                  ? 'Yes'
                                  : 'No'
                                : String(rawVal);
                          return (
                            <div key={cf.id}>
                              <div className="text-[11px] text-[#4B5563]">{cf.label}</div>
                              <div className="font-medium text-[#111827]">{display}</div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {section === 'pay_tax' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                        <CreditCard className="w-3.5 h-3.5 text-accent" />
                        <span>Protected Tax ID (SSN) &amp; Direct Deposit</span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        {canReadPii && (
                          <button
                            type="button"
                            onClick={() => (revealedPii ? setRevealedPii(null) : void handleRevealPii())}
                            className="px-2 py-0.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] inline-flex items-center gap-1"
                          >
                            {revealedPii ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                            <span>{revealedPii ? 'Hide' : 'Decrypt & Audit'}</span>
                          </button>
                        )}
                        {canWritePii && (
                          <button
                            type="button"
                            onClick={() => setEditingPii((v) => !v)}
                            className="px-2 py-0.5 border border-accent text-accent bg-white hover:bg-[#EDF3FA] font-medium"
                          >
                            {editingPii ? 'Cancel' : 'Edit SSN / ACH'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="p-4 space-y-3">
                      <div className="grid grid-cols-2 gap-3 font-mono">
                        <div>
                          <div className="font-sans text-[11px] text-[#4B5563]">Social Security Number</div>
                          <div className="font-semibold text-[#111827]">
                            {revealedPii?.ssn ? revealedPii.ssn : emp.ssn_masked ? emp.ssn_masked : 'Not on file'}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[11px] text-[#4B5563]">Direct Deposit Bank</div>
                          <div className="font-sans font-semibold text-[#111827]">
                            {emp.bank_name || 'Not configured'}
                            {emp.bank_account_type ? ` (${emp.bank_account_type})` : ''}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[11px] text-[#4B5563]">Routing Number</div>
                          <div>
                            {revealedPii?.bank_routing
                              ? revealedPii.bank_routing
                              : emp.has_bank_info
                                ? '•••••••••'
                                : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="font-sans text-[11px] text-[#4B5563]">Account Number</div>
                          <div>
                            {revealedPii?.bank_account
                              ? revealedPii.bank_account
                              : emp.bank_account_masked
                                ? emp.bank_account_masked
                                : '—'}
                          </div>
                        </div>
                      </div>

                      {editingPii && canWritePii && (
                        <form onSubmit={handleSavePii} className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
                          <div className="text-[11px] text-[#4B5563]">
                            Leave any field blank to keep the existing encrypted value unchanged.
                          </div>
                          <div>
                            <label className="block font-medium mb-1">Replace SSN (9 digits)</label>
                            <input
                              type="password"
                              autoComplete="off"
                              placeholder="XXX-XX-XXXX"
                              value={piiSsn}
                              onChange={(e) => setPiiSsn(e.target.value)}
                              className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block font-medium mb-1">Bank Name</label>
                              <input
                                type="text"
                                value={piiBankName}
                                onChange={(e) => setPiiBankName(e.target.value)}
                                className="w-full h-8 px-2 border border-[#CBD5E1]"
                              />
                            </div>
                            <div>
                              <label className="block font-medium mb-1">Account Type</label>
                              <select
                                value={piiAccountType}
                                onChange={(e) => setPiiAccountType(e.target.value as 'checking' | 'savings')}
                                className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                              >
                                <option value="checking">Checking</option>
                                <option value="savings">Savings</option>
                              </select>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block font-medium mb-1">ABA Routing (9 digits)</label>
                              <input
                                type="text"
                                inputMode="numeric"
                                placeholder="9 digits"
                                value={piiRouting}
                                onChange={(e) => setPiiRouting(e.target.value)}
                                className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                              />
                            </div>
                            <div>
                              <label className="block font-medium mb-1">Account Number</label>
                              <input
                                type="password"
                                autoComplete="off"
                                placeholder="Enter new account #"
                                value={piiAccount}
                                onChange={(e) => setPiiAccount(e.target.value)}
                                className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                              />
                            </div>
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingPii(false)}
                              className="h-7 px-3 border border-[#CBD5E1]"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={savingPii}
                              className="h-7 px-3 bg-accent text-white font-semibold disabled:opacity-50"
                            >
                              {savingPii ? 'Encrypting...' : 'Save Encrypted PII'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  </div>

                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                      Compensation Profile &amp; Recent Pay Stubs
                    </div>
                    <div className="p-4 space-y-3">
                      {data.payrollProfile ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          <div>
                            <div className="text-[11px] text-[#4B5563]">Pay Basis &amp; Rate</div>
                            <div className="font-mono font-semibold text-[#111827]">
                              {data.payrollProfile.pay_basis === 'unpaid'
                                ? 'Unpaid ($0.00)'
                                : data.payrollProfile.pay_basis === 'hourly'
                                  ? `$${data.payrollProfile.rate.toFixed(2)} / hr`
                                  : `$${data.payrollProfile.rate.toLocaleString('en-US', { minimumFractionDigits: 2 })} / yr`}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-[#4B5563]">Frequency</div>
                            <div className="font-mono">{data.payrollProfile.pay_frequency}</div>
                          </div>
                          <div>
                            <div className="text-[11px] text-[#4B5563]">Pre-Tax Deductions</div>
                            <div className="font-mono tabular-nums">
                              ${data.payrollProfile.pre_tax_deduction_per_period.toFixed(2)} / pd
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="text-[#4B5563]">
                          Compensation details are restricted to Payroll roles or not configured.
                        </div>
                      )}

                      {data.recentPaystubs.length > 0 && (
                        <div className="border-t border-[#E2E8F0] pt-2.5 overflow-x-auto">
                          <table className="w-full text-left border-collapse text-[11px]">
                            <thead>
                              <tr className="border-b border-[#CBD5E1] text-[#4B5563]">
                                <th className="py-1 pr-2">Run</th>
                                <th className="py-1 px-2">Pay Date</th>
                                <th className="py-1 px-2 text-right">Gross</th>
                                <th className="py-1 pl-2 text-right">Net</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                              {data.recentPaystubs.slice(0, 6).map((stub) => (
                                <tr key={stub.id}>
                                  <td className="py-1.5 pr-2 text-accent">{stub.run_number}</td>
                                  <td className="py-1.5 px-2">{stub.pay_date}</td>
                                  <td className="py-1.5 px-2 text-right">${stub.gross_pay.toFixed(2)}</td>
                                  <td className="py-1.5 pl-2 text-right font-semibold text-[#15803D]">
                                    ${stub.net_pay.toFixed(2)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {section === 'time_off' && (
                <div className="space-y-4">
                  {/* Leave Balances Table */}
                  <div className="bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-accent" />
                      <span>Accrual Balances</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                            <th className="py-2 px-3">Policy</th>
                            <th className="py-2 px-3 text-right">Accrual / Pd</th>
                            <th className="py-2 px-3 text-right">Accrued</th>
                            <th className="py-2 px-3 text-right">Carryover</th>
                            <th className="py-2 px-3 text-right">Used</th>
                            <th className="py-2 px-3 text-right">Pending</th>
                            <th className="py-2 px-3 text-right">Available</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                          {(data.leaveBalances || []).map((b) => (
                            <tr key={b.id}>
                              <td className="py-2 px-3 font-sans">
                                <span className="font-semibold text-[#111827]">{b.policy_name}</span>{' '}
                                <span className="font-mono text-[11px] text-accent">({b.policy_code})</span>
                              </td>
                              <td className="py-2 px-3 text-right">{(b.accrual_hours_per_period || 0).toFixed(2)}h</td>
                              <td className="py-2 px-3 text-right">{b.accrued_hours.toFixed(2)}h</td>
                              <td className="py-2 px-3 text-right">{b.carryover_hours.toFixed(2)}h</td>
                              <td className="py-2 px-3 text-right">{b.used_hours.toFixed(2)}h</td>
                              <td className="py-2 px-3 text-right text-[#B45309]">{b.pending_hours.toFixed(2)}h</td>
                              <td className="py-2 px-3 text-right font-semibold text-[#15803D]">
                                {b.available_hours.toFixed(2)}h
                              </td>
                            </tr>
                          ))}
                          {(data.leaveBalances || []).length === 0 && (
                            <tr>
                              <td colSpan={7} className="py-4 px-3 font-sans text-[#4B5563]">
                                No leave balances initialized yet.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {canAdjustLeave && (data.leaveBalances || []).length > 0 && (
                      <form
                        onSubmit={handleLeaveAdjustment}
                        className="px-4 py-3 bg-[#F6F8FA] border-t border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                      >
                        <div className="sm:col-span-4">
                          <label className="block text-[11px] font-medium mb-1">Adjust Leave Bank</label>
                          <select
                            value={adjPolicyId}
                            onChange={(e) => setAdjPolicyId(e.target.value)}
                            className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                          >
                            {(data.leaveBalances || []).map((b) => (
                              <option key={b.policy_id} value={b.policy_id}>
                                {b.policy_code} — {b.policy_name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-medium mb-1">Hours (+/-)</label>
                          <input
                            type="number"
                            step="0.5"
                            required
                            placeholder="+8 or -4"
                            value={adjHoursDelta}
                            onChange={(e) => setAdjHoursDelta(e.target.value)}
                            className="w-full h-8 px-2 border border-[#CBD5E1] font-mono tabular-nums"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <label className="block text-[11px] font-medium mb-1">Audit Reason</label>
                          <input
                            type="text"
                            placeholder="Carryover, manual credit, correction..."
                            value={adjReason}
                            onChange={(e) => setAdjReason(e.target.value)}
                            className="w-full h-8 px-2 border border-[#CBD5E1]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <button
                            type="submit"
                            disabled={adjBusy}
                            className="w-full h-8 bg-accent hover:bg-accent-hover text-white font-semibold disabled:opacity-50"
                          >
                            {adjBusy ? 'Saving...' : 'Apply'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Requests & Ledger */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                      <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                        Time-Off Requests ({(data.timeOffRequests || []).length})
                      </div>
                      <div className="divide-y divide-[#E2E8F0]">
                        {(data.timeOffRequests || []).length === 0 ? (
                          <div className="p-4 text-[#4B5563]">No time-off requests on record.</div>
                        ) : (
                          (data.timeOffRequests || []).map((req) => (
                            <div key={req.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                              <div>
                                <div className="font-semibold text-[#111827]">
                                  {req.policy_name} · <span className="font-mono tabular-nums">{req.hours}h</span>
                                </div>
                                <div className="text-[11px] font-mono text-[#4B5563]">
                                  {req.start_date} to {req.end_date} · {req.status.toUpperCase()}
                                </div>
                              </div>
                              {req.status === 'pending' && canDecideLeave && (
                                <div className="inline-flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => void handleDecideTimeOff(req.id, 'approved')}
                                    className="px-2 py-1 bg-[#15803D] text-white font-semibold text-[11px]"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDecideTimeOff(req.id, 'denied')}
                                    className="px-2 py-1 border border-red-300 text-red-700 font-semibold text-[11px]"
                                  >
                                    Deny
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                      <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                        Leave Ledger Activity ({(data.leaveLedger || []).length})
                      </div>
                      <div className="divide-y divide-[#E2E8F0]">
                        {(data.leaveLedger || []).length === 0 ? (
                          <div className="p-4 text-[#4B5563]">No accrual or leave ledger transactions yet.</div>
                        ) : (
                          (data.leaveLedger || []).slice(0, 12).map((entry) => (
                            <div key={entry.id} className="px-4 py-2 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-medium text-[#111827] truncate">
                                  {entry.policy_code} · {entry.reason || entry.entry_type}
                                </div>
                                <div className="text-[11px] font-mono text-[#4B5563]">
                                  {entry.created_at.slice(0, 10)} · {entry.entry_type}
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums shrink-0">
                                <div className={entry.hours_delta >= 0 ? 'text-[#15803D] font-semibold' : 'text-[#B45309] font-semibold'}>
                                  {entry.hours_delta >= 0 ? `+${entry.hours_delta.toFixed(2)}` : entry.hours_delta.toFixed(2)}h
                                </div>
                                <div className="text-[11px] text-[#4B5563]">Bal {entry.balance_after.toFixed(2)}h</div>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {section === 'benefits' && (
                <div className="bg-white border border-[#CBD5E1]">
                  <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                    <HeartHandshake className="w-3.5 h-3.5 text-accent" />
                    <span>Benefit Elections &amp; Payroll Deductions</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                          <th className="py-2 px-3">Plan / Carrier</th>
                          <th className="py-2 px-3">Tier</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3 text-right">EE / Pd</th>
                          <th className="py-2 px-3 text-right">ER / Pd</th>
                          <th className="py-2 px-3">Effective</th>
                          {canManageBenefits && <th className="py-2 px-3 text-right">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {(data.benefitEnrollments || []).map((enr) => (
                          <tr key={enr.id} className="hover:bg-[#F6F8FA]">
                            <td className="py-2 px-3">
                              <div className="font-semibold text-[#111827]">{enr.plan_name}</div>
                              <div className="text-[11px] font-mono text-[#4B5563]">
                                {enr.plan_code} · {enr.carrier || 'Carrier'} · {enr.is_pre_tax ? 'Pre-Tax' : 'Post-Tax'}
                              </div>
                            </td>
                            <td className="py-2 px-3 font-mono uppercase text-[11px]">
                              {enr.coverage_tier.replace('_', ' + ')}
                            </td>
                            <td className="py-2 px-3 font-mono uppercase text-[11px] font-semibold">
                              {enr.status}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                              ${enr.employee_cost_per_period.toFixed(2)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">
                              ${enr.employer_cost_per_period.toFixed(2)}
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums">{enr.effective_date}</td>
                            {canManageBenefits && (
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                {enr.status === 'pending' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleUpdateEnrollmentStatus(enr.id, 'active')}
                                    className="text-[#15803D] hover:underline font-semibold mr-2"
                                  >
                                    Activate
                                  </button>
                                )}
                                {enr.status !== 'terminated' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleUpdateEnrollmentStatus(enr.id, 'terminated')}
                                    className="text-red-700 hover:underline font-medium"
                                  >
                                    End
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                        {(data.benefitEnrollments || []).length === 0 && (
                          <tr>
                            <td colSpan={canManageBenefits ? 7 : 6} className="py-4 px-3 text-[#4B5563]">
                              No benefit elections recorded for this employee.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {canManageBenefits && benefitPlans.length > 0 && (
                    <form
                      onSubmit={handleQuickEnrollBenefit}
                      className="px-4 py-3 bg-[#F6F8FA] border-t border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                    >
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-medium mb-1">Enroll in Benefit Plan</label>
                        <select
                          value={enrollPlanId}
                          onChange={(e) => setEnrollPlanId(e.target.value)}
                          className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                        >
                          {benefitPlans.map((bp) => (
                            <option key={bp.id} value={bp.id}>
                              {bp.code} — {bp.name} (${bp.employee_cost_per_period.toFixed(2)}/pd)
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-medium mb-1">Coverage Tier</label>
                        <select
                          value={enrollTier}
                          onChange={(e) => setEnrollTier(e.target.value as BenefitCoverageTier)}
                          className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                        >
                          <option value="employee">Employee Only (1.0x)</option>
                          <option value="employee_spouse">Employee + Spouse (1.6x)</option>
                          <option value="employee_children">Employee + Children (1.5x)</option>
                          <option value="family">Family Coverage (2.1x)</option>
                          <option value="waived">Waived ($0.00)</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-medium mb-1">Effective Date</label>
                        <input
                          type="date"
                          required
                          value={enrollEffDate}
                          onChange={(e) => setEnrollEffDate(e.target.value)}
                          className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <button
                          type="submit"
                          disabled={enrollBusy}
                          className="w-full h-8 bg-accent hover:bg-accent-hover text-white font-semibold disabled:opacity-50"
                        >
                          {enrollBusy ? 'Saving...' : 'Enroll'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {section === 'docs_esign' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-accent" />
                      <span>Vault Documents ({data.documents.length})</span>
                    </div>
                    {data.documents.length === 0 ? (
                      <div className="p-4 text-[#4B5563]">No vault documents stored for this employee.</div>
                    ) : (
                      <div className="divide-y divide-[#E2E8F0]">
                        {data.documents.map((doc) => (
                          <div key={doc.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-semibold text-[#111827] truncate">{doc.title}</div>
                              <div className="text-[11px] font-mono text-[#4B5563]">
                                {doc.doc_category} · {doc.verification_status}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => downloadVaultDocument(doc.id, doc.original_filename)}
                              className="px-2 py-1 border border-[#CBD5E1] hover:bg-[#F6F8FA] inline-flex items-center gap-1 shrink-0"
                            >
                              <Download className="w-3 h-3" />
                              <span>Download</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <FileSignature className="w-3.5 h-3.5 text-accent" />
                      <span>
                        E-Sign Requests ({data.esignRequests.length}) &amp; Forms ({data.formSubmissions.length})
                      </span>
                    </div>
                    <div className="divide-y divide-[#E2E8F0]">
                      {data.esignRequests.length === 0 && data.formSubmissions.length === 0 ? (
                        <div className="p-4 text-[#4B5563]">No signature requests or form submissions recorded.</div>
                      ) : (
                        <>
                          {data.esignRequests.map((er) => (
                            <div key={er.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                              <div>
                                <div className="font-semibold text-[#111827]">{er.title}</div>
                                <div className="text-[11px] font-mono text-[#4B5563]">
                                  E-SIGN · {er.doc_category} ·{' '}
                                  {er.signed_at ? `Signed ${er.signed_at.slice(0, 10)}` : `Requested ${er.created_at.slice(0, 10)}`}
                                </div>
                              </div>
                              <span
                                className={`font-mono text-[11px] uppercase inline-flex items-center gap-1 ${
                                  er.status === 'signed' ? 'text-[#15803D] font-semibold' : 'text-[#B45309]'
                                }`}
                              >
                                {er.status === 'signed' && <CheckCircle2 className="w-3 h-3" />}
                                {er.status}
                              </span>
                            </div>
                          ))}
                          {data.formSubmissions.map((fs) => (
                            <div key={fs.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                              <div>
                                <div className="font-semibold text-[#111827]">{fs.form_name}</div>
                                <div className="text-[11px] font-mono text-[#4B5563]">
                                  FORM · Submitted {fs.created_at.slice(0, 10)}
                                </div>
                              </div>
                              <span className="font-mono text-[11px] uppercase">{fs.status}</span>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {section === 'workflows_assoc' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <GitBranch className="w-3.5 h-3.5 text-accent" />
                      <span>Lifecycle Workflows ({data.workflows.length})</span>
                    </div>
                    {data.workflows.length === 0 ? (
                      <div className="p-4 text-[#4B5563]">No workflows associated with this employee.</div>
                    ) : (
                      <div className="divide-y divide-[#E2E8F0]">
                        {data.workflows.map((wf) => {
                          const done = wf.steps.filter((s) => s.completed).length;
                          return (
                            <div key={wf.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                              <div>
                                <div className="font-semibold text-[#111827]">{wf.title}</div>
                                <div className="text-[11px] font-mono text-[#4B5563]">
                                  {wf.workflow_type} · {done}/{wf.steps.length} steps · eff. {wf.effective_date || '—'}
                                </div>
                              </div>
                              <span className="font-mono text-[11px] uppercase px-2 py-0.5 bg-[#F6F8FA] border border-[#CBD5E1]">
                                {wf.status}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-accent" />
                      <span>Record Associations ({data.associations.length})</span>
                    </div>
                    <div className="p-3 space-y-2.5">
                      {data.associations.length === 0 ? (
                        <div className="text-[#4B5563]">No associations recorded.</div>
                      ) : (
                        <div className="space-y-1.5">
                          {data.associations.map((a) => (
                            <div
                              key={a.id}
                              className="flex items-center justify-between border border-[#E2E8F0] px-2.5 py-1.5 bg-[#F6F8FA]"
                            >
                              <div>
                                <span className="font-mono text-[11px] text-accent font-semibold">{a.type_label}:</span>{' '}
                                <span className="font-medium text-[#111827]">{a.target_label}</span>
                                {a.notes && <span className="text-[#4B5563]"> — {a.notes}</span>}
                              </div>
                              {canWrite && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => startEditAssociation(a)}
                                    className="text-accent hover:underline text-[11px]"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteAssociation(a.id)}
                                    className="text-[#4B5563] hover:text-red-700"
                                    title="Remove association"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {canWrite && lookups && lookups.associationTypes.length > 0 && (
                        <form onSubmit={handleSaveAssociation} className="pt-2 border-t border-[#E2E8F0] space-y-1.5">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={assocTypeId}
                              onChange={(e) => setAssocTypeId(e.target.value)}
                              className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                            >
                              {lookups.associationTypes.map((at) => (
                                <option key={at.id} value={at.id}>
                                  {at.label}
                                </option>
                              ))}
                            </select>
                            <select
                              value={assocTargetEmpId}
                              onChange={(e) => {
                                const val = e.target.value;
                                setAssocTargetEmpId(val);
                                const target = allEmployees.find((e2) => e2.id === val);
                                if (target) setAssocTargetLabel(`${target.first_name} ${target.last_name}`);
                              }}
                              className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                            >
                              <option value="">External / Asset / Custom</option>
                              {allEmployees
                                .filter((e2) => e2.id !== emp.id)
                                .map((e2) => (
                                  <option key={e2.id} value={e2.id}>
                                    {e2.first_name} {e2.last_name}
                                  </option>
                                ))}
                            </select>
                          </div>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              required
                              placeholder="Target label (e.g. MacBook #412)"
                              value={assocTargetLabel}
                              onChange={(e) => setAssocTargetLabel(e.target.value)}
                              className="flex-1 h-7 px-2 border border-[#CBD5E1]"
                            />
                            <input
                              type="text"
                              placeholder="Notes (optional)"
                              value={assocNotes}
                              onChange={(e) => setAssocNotes(e.target.value)}
                              className="w-32 h-7 px-2 border border-[#CBD5E1]"
                            />
                            <button
                              type="submit"
                              className="h-7 px-2.5 bg-accent text-white font-semibold shrink-0"
                            >
                              {editingAssocId ? 'Update' : 'Link'}
                            </button>
                            {editingAssocId && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAssocId(null);
                                  setAssocTargetEmpId('');
                                  setAssocTargetLabel('');
                                  setAssocNotes('');
                                }}
                                className="h-7 px-2 border border-[#CBD5E1]"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </form>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (variant === 'page') {
    return shellContent;
  }

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-3 sm:p-5">
      {shellContent}
    </div>
  );
}
