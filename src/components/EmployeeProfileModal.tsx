import React, { useCallback, useEffect, useState } from 'react';
import {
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
} from 'lucide-react';
import { apiFetch, downloadVaultDocument } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type {
  AuthUser,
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
  onClose: () => void;
  onSelectEmployee: (employeeId: string) => void;
  onUpdated: () => Promise<void> | void;
  onLookupsChanged?: () => Promise<void> | void;
  onGenerateLetter?: (employeeId: string) => void;
  onImpersonateUser?: (userId: string) => Promise<void> | void;
}

type ProfileSection = 'all' | 'identity' | 'contact' | 'sensitive' | 'records';

export function EmployeeProfileModal({
  employeeId,
  allEmployees,
  user,
  lookups,
  onClose,
  onSelectEmployee,
  onUpdated,
  onLookupsChanged,
  onGenerateLetter,
  onImpersonateUser,
}: EmployeeProfileModalProps) {
  const [data, setData] = useState<EmployeeFullProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState<ProfileSection>('all');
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
      const res = await apiFetch<EmployeeFullProfileResponse>(
        `/api/employees/${encodeURIComponent(employeeId)}/full`,
      );
      setData(res);
      hydrateEditForm(res.employee);
      setPiiBankName(res.employee.bank_name || '');
      setPiiAccountType(res.employee.bank_account_type === 'savings' ? 'savings' : 'checking');
      if (lookups?.associationTypes[0] && !assocTypeId) {
        setAssocTypeId(lookups.associationTypes[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load full employee profile');
    } finally {
      setLoading(false);
    }
  }, [employeeId, lookups?.associationTypes, assocTypeId]);

  useEffect(() => {
    void loadFullProfile();
  }, [loadFullProfile]);

  useEscapeKey(onClose);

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
      setMessage('Encrypted tax / direct deposit fields updated.');
      await loadFullProfile();
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update sensitive records');
    } finally {
      setSavingPii(false);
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

  const showSection = (target: ProfileSection) => section === 'all' || section === target;

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-6xl bg-[#EDF1F5] border border-[#CBD5E1] flex flex-col max-h-[94vh] overflow-hidden">
        {/* Top Header */}
        <div className="bg-[#162B49] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs bg-white/15 px-2 py-0.5 border border-white/25">
                {emp?.employee_number || '...'}
              </span>
              <h2 className="text-sm font-semibold truncate">
                {emp ? `${emp.first_name} ${emp.last_name}` : 'Loading Employee Record...'}
              </h2>
              {emp && (
                <span className="font-mono text-[11px] uppercase px-1.5 py-0.5 bg-white/10 border border-white/20">
                  {emp.employment_status}
                </span>
              )}
            </div>
            {emp && (
              <div className="text-[11px] text-white/80 mt-0.5 truncate">
                {emp.job_title || 'No Job Title'} · {emp.department_name || 'Unassigned Department'} ·{' '}
                <span className="font-mono">{emp.work_email}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {canWrite && emp && !editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(true);
                  setMessage(null);
                  setError(null);
                }}
                className="h-7 px-2.5 bg-[#1D4E89] hover:bg-[#2563A8] text-white font-semibold inline-flex items-center gap-1 border border-white/25"
              >
                <Pencil className="w-3 h-3" />
                <span>Edit Profile</span>
              </button>
            )}
            {onGenerateLetter && emp && (
              <button
                type="button"
                onClick={() => onGenerateLetter(emp.id)}
                className="h-7 px-2.5 bg-white/10 hover:bg-white/20 text-white inline-flex items-center gap-1 border border-white/20"
              >
                <FileText className="w-3 h-3" />
                <span>Letter / Form</span>
              </button>
            )}
            {canImpersonate && linkedUser && (
              <button
                type="button"
                onClick={() => void onImpersonateUser?.(linkedUser.id)}
                className="h-7 px-2.5 bg-amber-500 hover:bg-amber-600 text-[#111827] font-semibold inline-flex items-center gap-1"
              >
                <UserCog className="w-3 h-3" />
                <span>Impersonate</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-white/80 hover:text-white hover:bg-white/10"
              aria-label="Close profile"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Section Filter Bar */}
        <div className="bg-white border-b border-[#CBD5E1] px-4 flex items-center justify-between gap-2 shrink-0">
          <div className="flex overflow-x-auto text-xs">
            {(
              [
                ['all', 'Unified 360° View'],
                ['identity', 'Identity & Org'],
                ['contact', 'Personal Contact & Address'],
                ['sensitive', 'Tax, Banking & Payroll'],
                ['records', 'Workflows, Vault & Links'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSection(id);
                  setMessage(null);
                  setError(null);
                }}
                className={`px-3.5 py-2 font-semibold border-b-2 whitespace-nowrap ${
                  section === id
                    ? 'border-[#1D4E89] text-[#1D4E89]'
                    : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {isAdmin && emp && user.employee_id !== emp.id && (
            <div className="py-1.5 shrink-0 text-xs">
              {confirmDeleteEmp ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDeleteEmployee()}
                    className="px-2 py-0.5 bg-red-700 text-white font-semibold"
                  >
                    Confirm Delete Record
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteEmp(false)}
                    className="px-2 py-0.5 border border-[#CBD5E1] bg-white"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteEmp(true)}
                  className="text-[#4B5563] hover:text-red-700 inline-flex items-center gap-1 text-[11px]"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Delete Employee</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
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
              Loading complete employee dossier...
            </div>
          ) : editing ? (
            /* Full Unified Edit Form (Identity + Org + Personal Contact & Mailing Address + Custom Fields) */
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
                    className="h-7 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving...' : 'Save All Changes'}</span>
                  </button>
                </div>
              </div>

              {/* Section 1: Identity & Admin Employee ID */}
              <div className="p-4 space-y-3">
                <div className="font-semibold text-[#162B49] flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5" />
                  <span>Identity, Employment &amp; Organization</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block font-medium mb-1 flex items-center gap-1">
                      <span>Employee ID #</span>
                      {isAdmin ? (
                        <span className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-300 px-1">
                          ADMIN EDITABLE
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

              {/* Section 2: Personal Contact & Mailing Address */}
              <div className="p-4 space-y-3">
                <div className="font-semibold text-[#162B49] flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Personal Contact &amp; Mailing Address (Self-Service &amp; Admin Editable)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium mb-1">Personal Email</label>
                    <input
                      type="email"
                      value={editPersonalEmail}
                      onChange={(e) => setEditPersonalEmail(e.target.value)}
                      placeholder="personal@example.com"
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Phone Number</label>
                    <input
                      type="tel"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      placeholder="(503) 555-0100"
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
                      placeholder="OR"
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

              {/* Section 3: Custom Fields */}
              {lookups && lookups.customFields.length > 0 && (
                <div className="p-4 space-y-3">
                  <div className="font-semibold text-[#162B49]">Organization Custom Fields</div>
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
            /* Read-Only Unified 360° Dashboard with Inline Actions */
            <div className="space-y-4">
              {/* Row 1: Identity & Org + Personal Contact & Address */}
              {(showSection('identity') || showSection('contact')) && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {showSection('identity') && (
                    <div
                      className={`${
                        section === 'identity' ? 'lg:col-span-12' : 'lg:col-span-7'
                      } bg-white border border-[#CBD5E1]`}
                    >
                      <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                        <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                          <Briefcase className="w-3.5 h-3.5 text-[#1D4E89]" />
                          <span>Identity &amp; Organizational Placement</span>
                        </span>
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => setEditing(true)}
                            className="text-[#1D4E89] hover:underline font-medium"
                          >
                            Edit Details {isAdmin ? '/ ID #' : ''}
                          </button>
                        )}
                      </div>
                      <div className="p-4 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Employee ID</div>
                          <div className="font-mono font-semibold text-[#1D4E89]">{emp.employee_number}</div>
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
                          <div className="text-[11px] text-[#4B5563]">Hire Date</div>
                          <div className="font-mono tabular-nums">{emp.hire_date || '—'}</div>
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
                                className="text-[#1D4E89] hover:underline font-medium text-left"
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
                        <div className="px-4 pb-3 border-t border-[#E2E8F0] pt-2.5">
                          <div className="text-[11px] font-semibold text-[#4B5563] mb-1.5">
                            Direct Reports ({data.directReports.length})
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {data.directReports.map((dr) => (
                              <button
                                key={dr.id}
                                type="button"
                                onClick={() => onSelectEmployee(dr.id)}
                                className="px-2 py-1 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#E8F0FA] text-left"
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

                      {lookups && lookups.customFields.length > 0 && (
                        <div className="px-4 pb-3 border-t border-[#E2E8F0] pt-2.5">
                          <div className="text-[11px] font-semibold text-[#4B5563] mb-1.5">Custom Fields</div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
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

                      {data.positionDescription && (
                        <div className="px-4 pb-3 border-t border-[#E2E8F0] pt-2.5">
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[11px] font-semibold text-[#4B5563]">
                              Matched Position Description ({data.positionDescription.code})
                            </span>
                            <span className="font-mono text-[11px] uppercase text-[#1D4E89]">
                              FLSA: {data.positionDescription.flsa_status}
                            </span>
                          </div>
                          {data.positionDescription.summary && (
                            <p className="text-[#374151] leading-relaxed">{data.positionDescription.summary}</p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {showSection('contact') && (
                    <div
                      className={`${
                        section === 'contact' ? 'lg:col-span-12' : 'lg:col-span-5'
                      } bg-white border border-[#CBD5E1] flex flex-col`}
                    >
                      <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                        <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                          <Phone className="w-3.5 h-3.5 text-[#1D4E89]" />
                          <span>Contact &amp; Mailing Address</span>
                        </span>
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => setEditing(true)}
                            className="text-[#1D4E89] hover:underline font-medium"
                          >
                            Edit Contact
                          </button>
                        )}
                      </div>
                      <div className="p-4 space-y-2.5 flex-1">
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Work Email</div>
                          <div className="font-mono text-[#111827]">{emp.work_email}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Personal Email (Self-Entered)</div>
                          <div className="font-mono text-[#111827]">{emp.personal_email || 'Not provided'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#4B5563]">Phone Number</div>
                          <div className="font-mono text-[#111827]">{emp.phone || 'Not provided'}</div>
                        </div>
                        <div className="pt-2 border-t border-[#E2E8F0]">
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

                      {/* Linked User Account Footer */}
                      <div className="px-4 py-3 bg-[#F6F8FA] border-t border-[#CBD5E1]">
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-semibold text-[#162B49] flex items-center gap-1.5">
                            <Shield className="w-3.5 h-3.5 text-[#1D4E89]" />
                            <span>Linked Portal Account</span>
                          </span>
                          {canImpersonate && linkedUser && (
                            <button
                              type="button"
                              onClick={() => void onImpersonateUser?.(linkedUser.id)}
                              className="px-2 py-0.5 bg-amber-100 border border-amber-400 text-amber-950 font-semibold hover:bg-amber-200 inline-flex items-center gap-1"
                            >
                              <UserCog className="w-3 h-3" />
                              <span>Impersonate</span>
                            </button>
                          )}
                        </div>
                        {linkedUser ? (
                          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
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
                </div>
              )}

              {/* Row 2: Tax, Banking & Payroll */}
              {showSection('sensitive') && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                        <CreditCard className="w-3.5 h-3.5 text-[#1D4E89]" />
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
                            className="px-2 py-0.5 border border-[#1D4E89] text-[#1D4E89] bg-white hover:bg-[#E8F0FA] font-medium"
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
                            {revealedPii?.ssn
                              ? revealedPii.ssn
                              : emp.ssn_masked
                                ? emp.ssn_masked
                                : 'Not on file'}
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
                              className="h-7 px-3 bg-[#1D4E89] text-white font-semibold disabled:opacity-50"
                            >
                              {savingPii ? 'Encrypting...' : 'Save Encrypted PII'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  </div>

                  {/* Compensation & Recent Pay Stubs */}
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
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
                            <div className="text-[11px] text-[#4B5563]">Filing / OR Allow.</div>
                            <div className="font-mono">
                              {data.payrollProfile.filing_status} / {data.payrollProfile.oregon_allowances}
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
                              {data.recentPaystubs.slice(0, 5).map((stub) => (
                                <tr key={stub.id}>
                                  <td className="py-1 pr-2 text-[#1D4E89]">{stub.run_number}</td>
                                  <td className="py-1 px-2">{stub.pay_date}</td>
                                  <td className="py-1 px-2 text-right">${stub.gross_pay.toFixed(2)}</td>
                                  <td className="py-1 pl-2 text-right font-semibold text-[#15803D]">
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

              {/* Row 3: Workflows, Vault Documents, E-Sign/Forms, Associations */}
              {showSection('records') && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {/* Workflows */}
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <GitBranch className="w-3.5 h-3.5 text-[#1D4E89]" />
                        <span>Lifecycle Workflows ({data.workflows.length})</span>
                      </span>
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

                  {/* Vault Documents */}
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-[#1D4E89]" />
                      <span>Vault Documents ({data.documents.length})</span>
                    </div>
                    {data.documents.length === 0 ? (
                      <div className="p-4 text-[#4B5563]">No vault documents stored for this employee.</div>
                    ) : (
                      <div className="divide-y divide-[#E2E8F0]">
                        {data.documents.map((doc) => (
                          <div key={doc.id} className="px-4 py-2 flex items-center justify-between gap-2">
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

                  {/* E-Sign & Form Submissions */}
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <FileSignature className="w-3.5 h-3.5 text-[#1D4E89]" />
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
                            <div key={er.id} className="px-4 py-2 flex items-center justify-between gap-2">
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
                            <div key={fs.id} className="px-4 py-2 flex items-center justify-between gap-2">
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

                  {/* Record Associations (Full CRUD) */}
                  <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                    <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-[#1D4E89]" />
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
                                <span className="font-mono text-[11px] text-[#1D4E89] font-semibold">{a.type_label}:</span>{' '}
                                <span className="font-medium text-[#111827]">{a.target_label}</span>
                                {a.notes && <span className="text-[#4B5563]"> — {a.notes}</span>}
                              </div>
                              {canWrite && (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => startEditAssociation(a)}
                                    className="text-[#1D4E89] hover:underline text-[11px]"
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
                              className="h-7 px-2.5 bg-[#1D4E89] text-white font-semibold shrink-0"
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
          )}
        </div>
      </div>
    </div>
  );
}
