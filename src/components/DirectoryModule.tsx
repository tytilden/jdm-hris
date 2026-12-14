import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Search,
  Eye,
  EyeOff,
  Link2,
  Trash2,
  X,
  Network,
  Table as TableIcon,
  FileText,
  Maximize2,
  Lock,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type { AuthUser, EmployeeRecord, LookupsData } from '../types.ts';
import { LetterGeneratorModal } from './LetterGeneratorModal.tsx';
import { EmployeeProfileModal } from './EmployeeProfileModal.tsx';
import { JobTitleSelect } from './JobTitleSelect.tsx';

interface DirectoryModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
  routeEmployeeId?: string | null;
  onSelectEmployeeRoute?: (employeeId: string | null) => void;
  onLookupsChanged?: () => Promise<void> | void;
  onImpersonateUser?: (userId: string) => Promise<void> | void;
}

interface AssociationRow {
  id: string;
  association_type_id: string;
  type_code: string;
  type_label: string;
  target_employee_id: string | null;
  target_employee_name: string | null;
  target_employee_number: string | null;
  target_label: string;
  notes: string;
}

function OrgTreeNode({
  emp,
  childrenMap,
  onSelect,
  depth = 0,
}: {
  emp: EmployeeRecord;
  childrenMap: Map<string, EmployeeRecord[]>;
  onSelect: (emp: EmployeeRecord) => void;
  depth?: number;
}) {
  const reports = childrenMap.get(emp.id) || [];
  return (
    <div className={depth > 0 ? 'ml-6 pl-4 border-l border-[#CBD5E1]' : ''}>
      <button
        type="button"
        onClick={() => onSelect(emp)}
        className="w-full max-w-md text-left my-1.5 px-3 py-2 bg-white border border-[#CBD5E1] hover:border-[#1D4E89] transition-colors flex items-center justify-between gap-3"
      >
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[#111827] truncate">
            {emp.first_name} {emp.last_name}
          </div>
          <div className="text-[11px] text-[#4B5563] truncate">
            {emp.job_title || 'No Title'} · {emp.department_name || 'No Dept'}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[11px] font-mono tabular-nums text-[#1D4E89]">{emp.employee_number}</div>
          <div className="text-[11px] font-mono text-[#4B5563]">{reports.length} reports</div>
        </div>
      </button>
      {reports.length > 0 && (
        <div className="space-y-0.5">
          {reports.map((child) => (
            <OrgTreeNode key={child.id} emp={child} childrenMap={childrenMap} onSelect={onSelect} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

export function DirectoryModule({
  user,
  lookups,
  routeEmployeeId,
  onSelectEmployeeRoute,
  onLookupsChanged,
  onImpersonateUser,
}: DirectoryModuleProps) {
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'table' | 'orgchart'>('table');

  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Selected employee drawer & Full 360 People Profile
  const [selected, setSelected] = useState<EmployeeRecord | null>(null);
  const [profileModalId, setProfileModalId] = useState<string | null>(null);
  const activeProfileId = onSelectEmployeeRoute ? routeEmployeeId || null : profileModalId;
  const setActiveProfileId = (empId: string | null) => {
    if (onSelectEmployeeRoute) {
      onSelectEmployeeRoute(empId);
    } else {
      setProfileModalId(empId);
    }
  };
  const [revealedPii, setRevealedPii] = useState<{
    ssn: string | null;
    bank_name: string | null;
    bank_routing: string | null;
    bank_account: string | null;
  } | null>(null);
  const [associations, setAssociations] = useState<AssociationRow[]>([]);
  const [assocTypeId, setAssocTypeId] = useState('');
  const [assocTargetEmpId, setAssocTargetEmpId] = useState('');
  const [assocLabel, setAssocLabel] = useState('');
  const [assocNotes, setAssocNotes] = useState('');
  const [editingAssocId, setEditingAssocId] = useState<string | null>(null);

  // Edit employee inside drawer
  const [editMode, setEditMode] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, unknown>>({});

  // Create modal
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<Record<string, unknown>>({
    employment_status: 'active',
    custom_fields: {},
  });
  const [letterTargetId, setLetterTargetId] = useState<string | null>(null);

  const canWrite = user.permissions.includes('directory:write');
  const isAdmin = user.permissions.includes('admin:config');
  const canReadPii = user.permissions.includes('pii:read');
  const canVaultWrite = user.permissions.includes('vault:write');

  const loadEmployees = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiFetch<EmployeeRecord[]>('/api/employees');
      setEmployees(list);
      setSelected((prev) => (prev ? list.find((x) => x.id === prev.id) || null : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load directory');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEmployees();
  }, [loadEmployees]);

  useEscapeKey(() => {
    setSelected(null);
    setEditMode(false);
  }, Boolean(selected) && !activeProfileId && !showCreate);
  useEscapeKey(() => setShowCreate(false), showCreate);

  const openDetail = async (emp: EmployeeRecord) => {
    setSelected(emp);
    setRevealedPii(null);
    setEditMode(false);
    setEditingAssocId(null);
    setEditForm({
      employee_number: emp.employee_number,
      first_name: emp.first_name,
      last_name: emp.last_name,
      work_email: emp.work_email,
      personal_email: emp.personal_email || '',
      phone: emp.phone || '',
      address_line1: emp.address_line1 || '',
      city: emp.city || '',
      state: emp.state || '',
      postal_code: emp.postal_code || '',
      job_title: emp.job_title || '',
      department_id: emp.department_id || '',
      cost_center_id: emp.cost_center_id || '',
      classification_id: emp.classification_id || '',
      manager_id: emp.manager_id || '',
      employment_status: emp.employment_status,
      hire_date: emp.hire_date || '',
      custom_fields: { ...emp.custom_fields },
    });
    try {
      const assoc = await apiFetch<AssociationRow[]>(`/api/employees/${encodeURIComponent(emp.id)}/associations`);
      setAssociations(assoc);
    } catch {
      setAssociations([]);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((e) => {
      if (deptFilter && e.department_id !== deptFilter) return false;
      if (statusFilter && e.employment_status !== statusFilter) return false;
      if (!q) return true;
      return (
        `${e.first_name} ${e.last_name}`.toLowerCase().includes(q) ||
        e.employee_number.toLowerCase().includes(q) ||
        e.work_email.toLowerCase().includes(q) ||
        (e.job_title || '').toLowerCase().includes(q)
      );
    });
  }, [employees, search, deptFilter, statusFilter]);

  const { roots, childrenMap } = useMemo(() => {
    const byId = new Map(employees.map((e) => [e.id, e]));
    const map = new Map<string, EmployeeRecord[]>();
    const topLevel: EmployeeRecord[] = [];
    for (const e of employees) {
      if (e.manager_id && byId.has(e.manager_id) && e.manager_id !== e.id) {
        const arr = map.get(e.manager_id) || [];
        arr.push(e);
        map.set(e.manager_id, arr);
      } else {
        topLevel.push(e);
      }
    }
    return { roots: topLevel, childrenMap: map };
  }, [employees]);

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/employees', {
        method: 'POST',
        body: JSON.stringify(createForm),
      });
      setShowCreate(false);
      setCreateForm({ employment_status: 'active', custom_fields: {} });
      await loadEmployees();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create employee');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setError(null);
    try {
      const payload = { ...editForm };
      if (!isAdmin) {
        delete payload['employee_number'];
      }
      await apiFetch(`/api/employees/${encodeURIComponent(selected.id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setEditMode(false);
      await loadEmployees();
      const updated = (await apiFetch<EmployeeRecord[]>('/api/employees')).find((x) => x.id === selected.id) || null;
      if (updated) setSelected(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update employee');
    }
  };

  const handleRevealPii = async () => {
    if (!selected) return;
    if (revealedPii) {
      setRevealedPii(null);
      return;
    }
    try {
      const pii = await apiFetch<{
        ssn: string | null;
        bank_name: string | null;
        bank_routing: string | null;
        bank_account: string | null;
      }>(`/api/employees/${encodeURIComponent(selected.id)}/reveal-sensitive`, { method: 'POST' });
      setRevealedPii(pii);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reveal sensitive data');
    }
  };

  const handleAddAssociation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !assocTypeId || !assocLabel.trim()) return;
    setError(null);
    try {
      if (editingAssocId) {
        await apiFetch(`/api/associations/${encodeURIComponent(editingAssocId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            association_type_id: assocTypeId,
            target_employee_id: assocTargetEmpId || null,
            target_label: assocLabel,
            notes: assocNotes,
          }),
        });
      } else {
        await apiFetch(`/api/employees/${encodeURIComponent(selected.id)}/associations`, {
          method: 'POST',
          body: JSON.stringify({
            association_type_id: assocTypeId,
            target_employee_id: assocTargetEmpId || null,
            target_label: assocLabel,
            notes: assocNotes,
          }),
        });
      }
      setEditingAssocId(null);
      setAssocTargetEmpId('');
      setAssocLabel('');
      setAssocNotes('');
      const assoc = await apiFetch<AssociationRow[]>(`/api/employees/${encodeURIComponent(selected.id)}/associations`);
      setAssociations(assoc);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save association');
    }
  };

  const handleDeleteAssociation = async (assocId: string) => {
    if (!selected) return;
    await apiFetch(`/api/associations/${encodeURIComponent(assocId)}`, { method: 'DELETE' });
    const assoc = await apiFetch<AssociationRow[]>(`/api/employees/${encodeURIComponent(selected.id)}/associations`);
    setAssociations(assoc);
  };

  if (activeProfileId && onSelectEmployeeRoute) {
    return (
      <>
        <div className={letterTargetId ? 'print:hidden' : ''}>
          <EmployeeProfileModal
            variant="page"
            employeeId={activeProfileId}
            allEmployees={employees}
            user={user}
            lookups={lookups}
            onClose={() => setActiveProfileId(null)}
            onSelectEmployee={(nextId) => setActiveProfileId(nextId)}
            onUpdated={loadEmployees}
            onLookupsChanged={onLookupsChanged}
            onGenerateLetter={(empId) => setLetterTargetId(empId)}
            onImpersonateUser={onImpersonateUser}
          />
        </div>
        {letterTargetId && (
          <LetterGeneratorModal
            employees={employees}
            templates={lookups?.letterTemplates || []}
            initialEmployeeId={letterTargetId}
            canSaveToVault={canVaultWrite}
            canSendEsign={
              user.permissions.includes('esign:manage') ||
              user.permissions.includes('vault:verify') ||
              user.permissions.includes('admin:config')
            }
            onClose={() => setLetterTargetId(null)}
          />
        )}
      </>
    );
  }

  return (
    <>
      <div className={letterTargetId ? 'space-y-4 print:hidden' : 'space-y-4'}>
        {/* Toolbar */}
        <div className="bg-white border border-[#CBD5E1] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#4B5563] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, ID, email, title..."
                className="h-8 pl-8 pr-3 w-64 text-xs border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
              />
            </div>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="h-8 px-2 text-xs border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
            >
              <option value="">All Departments</option>
              {lookups?.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.code} — {d.name}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 px-2 text-xs border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
            >
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="onboarding">Onboarding</option>
              <option value="volunteer">Unpaid Volunteer</option>
              <option value="inactive">Inactive</option>
              <option value="terminated">Terminated</option>
            </select>
          </div>

        <div className="flex items-center gap-2">
          <div className="flex border border-[#CBD5E1] bg-[#F6F8FA]">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap ${
                viewMode === 'table' ? 'bg-white text-[#1D4E89] font-semibold' : 'text-[#4B5563]'
              }`}
            >
              <TableIcon className="w-3.5 h-3.5" />
              <span>Directory</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('orgchart')}
              className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 border-l border-[#CBD5E1] whitespace-nowrap ${
                viewMode === 'orgchart' ? 'bg-white text-[#1D4E89] font-semibold' : 'text-[#4B5563]'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              <span>Org Chart</span>
            </button>
          </div>

          {canWrite && (
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="h-8 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Employee</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900">{error}</div>}

      {/* Main Content + Optional Detail Drawer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className={selected ? 'lg:col-span-7 bg-white border border-[#CBD5E1]' : 'lg:col-span-12 bg-white border border-[#CBD5E1]'}>
          {loading ? (
            <div className="p-6 text-xs text-[#4B5563]">Loading directory records...</div>
          ) : viewMode === 'table' ? (
            filtered.length === 0 ? (
              <div className="p-6 text-xs text-[#4B5563] flex items-center justify-between">
                <span>No employee records match your current filter.</span>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => setShowCreate(true)}
                    className="px-3 py-1.5 bg-[#1D4E89] text-white font-semibold"
                  >
                    Create Employee Record
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3 font-semibold">Employee ID</th>
                      <th className="py-2 px-3 font-semibold">Name</th>
                      <th className="py-2 px-3 font-semibold">Title</th>
                      <th className="py-2 px-3 font-semibold">Dept / Cost Center</th>
                      <th className="py-2 px-3 font-semibold">Classification</th>
                      <th className="py-2 px-3 font-semibold">Status</th>
                      <th className="py-2 px-3 font-semibold text-right">Profile</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {filtered.map((emp) => (
                      <tr
                        key={emp.id}
                        onClick={() => openDetail(emp)}
                        className={`cursor-pointer transition-colors ${
                          selected?.id === emp.id ? 'bg-[#E8F0FA]' : 'hover:bg-[#F6F8FA]'
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono tabular-nums text-[#1D4E89] font-medium whitespace-nowrap">
                          {emp.employee_number}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#111827]">
                            {emp.first_name} {emp.last_name}
                          </div>
                          <div className="text-[11px] text-[#4B5563]">{emp.work_email}</div>
                        </td>
                        <td className="py-2.5 px-3 text-[#374151]">{emp.job_title || '—'}</td>
                        <td className="py-2.5 px-3 text-[#374151]">
                          {emp.department_name || '—'}
                          {emp.cost_center_code ? ` · ${emp.cost_center_code}` : ''}
                        </td>
                        <td className="py-2.5 px-3 text-[#374151]">{emp.classification_name || '—'}</td>
                        <td className="py-2.5 px-3 font-mono text-[#111827]">{emp.employment_status}</td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveProfileId(emp.id);
                            }}
                            className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-accent font-semibold inline-flex items-center gap-1"
                          >
                            <Maximize2 className="w-3 h-3" />
                            <span>People Profile</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            <div className="p-4 bg-[#F6F8FA] min-h-[360px] overflow-x-auto">
              <div className="text-xs text-[#4B5563] mb-3">
                Reporting hierarchy visualization. Select any record to inspect details or reassign manager via Edit.
              </div>
              {roots.length === 0 ? (
                <div className="text-xs text-[#4B5563]">No employees in directory.</div>
              ) : (
                roots.map((root) => (
                  <OrgTreeNode key={root.id} emp={root} childrenMap={childrenMap} onSelect={openDetail} />
                ))
              )}
            </div>
          )}
        </div>

        {/* Employee Slide-Over Detail Panel */}
        {selected && (
          <div className="lg:col-span-5 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-chrome text-white flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">
                  {selected.first_name} {selected.last_name} ({selected.employee_number})
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveProfileId(selected.id)}
                  className="px-2 py-0.5 bg-accent border border-white/30 text-[11px] font-semibold hover:bg-accent-hover flex items-center gap-1"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>Full Profile</span>
                </button>
                {(lookups?.letterTemplates.length || 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => setLetterTargetId(selected.id)}
                    className="px-2 py-0.5 border border-slate-400 text-[11px] hover:bg-[#1E3A61] flex items-center gap-1"
                  >
                    <FileText className="w-3 h-3" />
                    <span>Letter</span>
                  </button>
                )}
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => setEditMode(!editMode)}
                    className="px-2 py-0.5 border border-slate-400 text-[11px] hover:bg-[#1E3A61]"
                  >
                    {editMode ? 'Cancel' : 'Edit'}
                  </button>
                )}
                <button type="button" onClick={() => setSelected(null)} aria-label="Close detail">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {editMode ? (
              <form onSubmit={handleSaveEdit} className="p-4 space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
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
                      value={String(editForm['employee_number'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, employee_number: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono disabled:bg-[#F6F8FA] disabled:text-[#4B5563]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Work Email</label>
                    <input
                      type="email"
                      required
                      value={String(editForm['work_email'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, work_email: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">First Name</label>
                    <input
                      type="text"
                      required
                      value={String(editForm['first_name'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, first_name: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Last Name</label>
                    <input
                      type="text"
                      required
                      value={String(editForm['last_name'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, last_name: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Standardized Job Title</label>
                  <JobTitleSelect
                    value={String(editForm['job_title'] || '')}
                    onChange={(val, rec) =>
                      setEditForm({
                        ...editForm,
                        job_title: val,
                        ...(rec?.department_id && !editForm['department_id'] ? { department_id: rec.department_id } : {}),
                      })
                    }
                    lookups={lookups}
                    user={user}
                    onLookupsChanged={onLookupsChanged}
                    defaultDepartmentId={String(editForm['department_id'] || '')}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Personal Email</label>
                    <input
                      type="email"
                      value={String(editForm['personal_email'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, personal_email: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Phone</label>
                    <input
                      type="tel"
                      value={String(editForm['phone'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <div className="col-span-2">
                    <label className="block font-medium mb-1">Street Address</label>
                    <input
                      type="text"
                      value={String(editForm['address_line1'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, address_line1: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">City</label>
                    <input
                      type="text"
                      value={String(editForm['city'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <div>
                      <label className="block font-medium mb-1">St</label>
                      <input
                        type="text"
                        maxLength={2}
                        value={String(editForm['state'] || '')}
                        onChange={(e) => setEditForm({ ...editForm, state: e.target.value.toUpperCase() })}
                        className="w-full h-8 px-1.5 border border-[#CBD5E1] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium mb-1">ZIP</label>
                      <input
                        type="text"
                        value={String(editForm['postal_code'] || '')}
                        onChange={(e) => setEditForm({ ...editForm, postal_code: e.target.value })}
                        className="w-full h-8 px-1.5 border border-[#CBD5E1] font-mono"
                      />
                    </div>
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Status</label>
                  <select
                    value={String(editForm['employment_status'] || 'active')}
                    onChange={(e) => setEditForm({ ...editForm, employment_status: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="active">active</option>
                    <option value="onboarding">onboarding</option>
                    <option value="volunteer">volunteer (unpaid)</option>
                    <option value="inactive">inactive</option>
                    <option value="terminated">terminated</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Department</label>
                    <select
                      value={String(editForm['department_id'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, department_id: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">Unassigned</option>
                      {lookups?.departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Cost Center</label>
                    <select
                      value={String(editForm['cost_center_id'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, cost_center_id: e.target.value })}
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
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Classification</label>
                    <select
                      value={String(editForm['classification_id'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, classification_id: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">Unassigned</option>
                      {lookups?.classifications.map((cl) => (
                        <option key={cl.id} value={cl.id}>
                          {cl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Reports To (Manager)</label>
                    <select
                      value={String(editForm['manager_id'] || '')}
                      onChange={(e) => setEditForm({ ...editForm, manager_id: e.target.value })}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">None (Top Level)</option>
                      {employees
                        .filter((e) => e.id !== selected.id)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.first_name} {m.last_name} ({m.employee_number})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                {lookups && lookups.customFields.length > 0 && (
                  <div className="border-t border-[#E2E8F0] pt-3 space-y-2">
                    <div className="font-semibold text-[#111827]">Custom Fields</div>
                    {lookups.customFields.map((cf) => {
                      const cfValues = (editForm['custom_fields'] as Record<string, unknown>) || {};
                      const val = String(cfValues[cf.field_key] ?? '');
                      return (
                        <div key={cf.id}>
                          <label className="block font-medium mb-1">{cf.label}</label>
                          {cf.field_type === 'select' ? (
                            <select
                              value={val}
                              onChange={(e) =>
                                setEditForm({
                                  ...editForm,
                                  custom_fields: { ...cfValues, [cf.field_key]: e.target.value },
                                })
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
                          ) : (
                            <input
                              type={cf.field_type === 'number' ? 'number' : cf.field_type === 'date' ? 'date' : 'text'}
                              value={val}
                              onChange={(e) =>
                                setEditForm({
                                  ...editForm,
                                  custom_fields: { ...cfValues, [cf.field_key]: e.target.value },
                                })
                              }
                              className="w-full h-8 px-2 border border-[#CBD5E1]"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <button type="submit" className="w-full h-8 bg-[#1D4E89] text-white font-semibold">
                  Save Record Updates
                </button>
              </form>
            ) : (
              <div className="p-4 space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-y-2 gap-x-4 border-b border-[#E2E8F0] pb-3">
                  <div>
                    <span className="text-[#4B5563] block">Work Email</span>
                    <span className="font-medium text-[#111827]">{selected.work_email}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Hire Date</span>
                    <span className="font-mono tabular-nums">{selected.hire_date || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Department</span>
                    <span>{selected.department_name || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Cost Center</span>
                    <span className="font-mono">{selected.cost_center_code || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Classification</span>
                    <span>{selected.classification_name || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Directory Sync</span>
                    <span className="font-mono">{selected.scim_active ? 'Active' : 'Inactive'}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Personal Email</span>
                    <span className="font-mono text-[#111827]">{selected.personal_email || '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#4B5563] block">Phone</span>
                    <span className="font-mono text-[#111827]">{selected.phone || '—'}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-[#4B5563] block">Mailing Address</span>
                    <span className="text-[#111827]">
                      {selected.address_line1 || selected.city || selected.state || selected.postal_code
                        ? [selected.address_line1, [selected.city, selected.state].filter(Boolean).join(', '), selected.postal_code]
                            .filter(Boolean)
                            .join(' · ')
                        : '—'}
                    </span>
                  </div>
                </div>

                {(() => {
                  const matchedPos = lookups?.positionDescriptions.find(
                    (pd) =>
                      (pd.job_title_name && pd.job_title_name.toLowerCase() === (selected.job_title || '').toLowerCase()) ||
                      pd.title.toLowerCase() === (selected.job_title || '').toLowerCase(),
                  );
                  if (!matchedPos) return null;
                  return (
                    <div className="border-b border-[#E2E8F0] pb-3">
                      <div className="font-semibold text-[#111827] mb-1">
                        Position Description: {matchedPos.code} — {matchedPos.title} ({matchedPos.flsa_status})
                      </div>
                      {matchedPos.summary && <p className="text-[#374151] whitespace-pre-wrap">{matchedPos.summary}</p>}
                    </div>
                  );
                })()}

                {/* Custom Fields Readout */}
                {lookups && lookups.customFields.length > 0 && (
                  <div className="border-b border-[#E2E8F0] pb-3">
                    <div className="font-semibold text-[#111827] mb-2">Custom Attributes</div>
                    <div className="grid grid-cols-2 gap-2">
                      {lookups.customFields.map((cf) => (
                        <div key={cf.id}>
                          <span className="text-[#4B5563] block">{cf.label}</span>
                          <span className="text-[#111827]">{String(selected.custom_fields[cf.field_key] ?? '—')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Encrypted Sensitive PII Section */}
                <div className="border-b border-[#E2E8F0] pb-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-semibold text-[#111827]">Protected Tax &amp; Banking Data</span>
                    {canReadPii && (selected.has_ssn || selected.has_bank_info) && (
                      <button
                        type="button"
                        onClick={handleRevealPii}
                        className="px-2 py-1 border border-[#CBD5E1] hover:bg-[#F6F8FA] flex items-center gap-1"
                      >
                        {revealedPii ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{revealedPii ? 'Mask' : 'Decrypt & Audit'}</span>
                      </button>
                    )}
                  </div>
                  <div className="p-2.5 bg-[#F6F8FA] border border-[#E2E8F0] font-mono tabular-nums space-y-1">
                    <div>SSN: {revealedPii?.ssn || selected.ssn_masked || 'Not on file'}</div>
                    <div>
                      Direct Deposit:{' '}
                      {revealedPii?.bank_account
                        ? `${revealedPii.bank_name} · RTN ${revealedPii.bank_routing} · ACCT ${revealedPii.bank_account}`
                        : selected.bank_account_masked
                          ? `${selected.bank_name || 'Bank'} ${selected.bank_account_masked}`
                          : 'Not on file'}
                    </div>
                  </div>
                </div>

                {/* Record Associations */}
                <div>
                  <div className="font-semibold text-[#111827] mb-2 flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5 text-[#1D4E89]" />
                    <span>Record Associations</span>
                  </div>
                  {associations.length === 0 ? (
                    <div className="text-[#4B5563] mb-2">No linked records.</div>
                  ) : (
                    <div className="space-y-1.5 mb-3">
                      {associations.map((a) => (
                        <div key={a.id} className="px-2.5 py-1.5 bg-[#F6F8FA] border border-[#E2E8F0] flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-semibold text-[#1D4E89]">{a.type_label}: </span>
                            <span className="text-[#111827]">{a.target_label}</span>
                            {a.notes && <span className="text-[#4B5563]"> · {a.notes}</span>}
                          </div>
                          {canWrite && (
                            <div className="inline-flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAssocId(a.id);
                                  setAssocTypeId(a.association_type_id);
                                  setAssocTargetEmpId(a.target_employee_id || '');
                                  setAssocLabel(a.target_label);
                                  setAssocNotes(a.notes || '');
                                }}
                                className="text-[#1D4E89] hover:underline text-[11px]"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteAssociation(a.id)}
                                className="text-[#4B5563] hover:text-red-700"
                                aria-label="Remove association"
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
                    <form onSubmit={handleAddAssociation} className="space-y-2 pt-2 border-t border-[#E2E8F0]">
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          required
                          value={assocTypeId}
                          onChange={(e) => setAssocTypeId(e.target.value)}
                          className="h-8 px-2 border border-[#CBD5E1] bg-white"
                        >
                          <option value="">Association Type...</option>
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
                            const found = employees.find((x) => x.id === val);
                            if (found) setAssocLabel(`${found.first_name} ${found.last_name} (${found.employee_number})`);
                          }}
                          className="h-8 px-2 border border-[#CBD5E1] bg-white"
                        >
                          <option value="">Optional Employee Link...</option>
                          {employees
                            .filter((e) => e.id !== selected.id)
                            .map((e) => (
                              <option key={e.id} value={e.id}>
                                {e.first_name} {e.last_name}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          required
                          placeholder="Linked record / asset / label"
                          value={assocLabel}
                          onChange={(e) => setAssocLabel(e.target.value)}
                          className="flex-1 h-8 px-2 border border-[#CBD5E1]"
                        />
                        <button type="submit" className="px-3 h-8 bg-[#162B49] text-white font-semibold shrink-0">
                          {editingAssocId ? 'Update' : 'Link'}
                        </button>
                        {editingAssocId && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAssocId(null);
                              setAssocTargetEmpId('');
                              setAssocLabel('');
                              setAssocNotes('');
                            }}
                            className="px-2 h-8 border border-[#CBD5E1]"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </form>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Employee Modal */}
      {showCreate && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <h3 className="text-xs font-semibold">Add Employee Record</h3>
              <button type="button" onClick={() => setShowCreate(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateEmployee} className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">First Name *</label>
                  <input
                    type="text"
                    required
                    value={String(createForm['first_name'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, first_name: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Last Name *</label>
                  <input
                    type="text"
                    required
                    value={String(createForm['last_name'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, last_name: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Work Email *</label>
                  <input
                    type="email"
                    required
                    value={String(createForm['work_email'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, work_email: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Standardized Job Title</label>
                  <JobTitleSelect
                    value={String(createForm['job_title'] || '')}
                    onChange={(val, rec) =>
                      setCreateForm({
                        ...createForm,
                        job_title: val,
                        ...(rec?.department_id && !createForm['department_id'] ? { department_id: rec.department_id } : {}),
                      })
                    }
                    lookups={lookups}
                    user={user}
                    onLookupsChanged={onLookupsChanged}
                    defaultDepartmentId={String(createForm['department_id'] || '')}
                  />
                </div>
              </div>
              {isAdmin && (
                <div>
                  <label className="block font-medium mb-1">Manual Employee ID # (optional — auto-generated if blank)</label>
                  <input
                    type="text"
                    placeholder="Leave blank to auto-assign next sequential ID"
                    value={String(createForm['employee_number'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, employee_number: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                  />
                </div>
              )}
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">Department</label>
                  <select
                    value={String(createForm['department_id'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, department_id: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Cost Center</label>
                  <select
                    value={String(createForm['cost_center_id'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, cost_center_id: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.costCenters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Classification</label>
                  <select
                    value={String(createForm['classification_id'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, classification_id: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.classifications.map((cl) => (
                      <option key={cl.id} value={cl.id}>
                        {cl.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">Employment Status</label>
                  <select
                    value={String(createForm['employment_status'] || 'active')}
                    onChange={(e) => setCreateForm({ ...createForm, employment_status: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="active">Active Employee</option>
                    <option value="onboarding">Onboarding</option>
                    <option value="volunteer">Unpaid Volunteer</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Reports To (Manager)</label>
                  <select
                    value={String(createForm['manager_id'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, manager_id: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">None</option>
                    {employees.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.first_name} {m.last_name} ({m.employee_number})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Initial Login Password (optional)</label>
                  <input
                    type="password"
                    minLength={10}
                    placeholder="Min 10 chars"
                    value={String(createForm['initial_password'] || '')}
                    onChange={(e) => setCreateForm({ ...createForm, initial_password: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button type="button" onClick={() => setShowCreate(false)} className="px-4 h-8 border border-[#CBD5E1]">
                  Cancel
                </button>
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  Create &amp; Generate Employee ID
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      </div>

      {activeProfileId && !onSelectEmployeeRoute && (
        <EmployeeProfileModal
          variant="modal"
          employeeId={activeProfileId}
          allEmployees={employees}
          user={user}
          lookups={lookups}
          onClose={() => setActiveProfileId(null)}
          onSelectEmployee={(nextId) => setActiveProfileId(nextId)}
          onUpdated={loadEmployees}
          onLookupsChanged={onLookupsChanged}
          onGenerateLetter={(empId) => {
            setActiveProfileId(null);
            setLetterTargetId(empId);
          }}
          onImpersonateUser={onImpersonateUser}
        />
      )}

      {letterTargetId && (
        <LetterGeneratorModal
          employees={employees}
          templates={lookups?.letterTemplates || []}
          initialEmployeeId={letterTargetId}
          canSaveToVault={canVaultWrite}
          canSendEsign={
            user.permissions.includes('esign:manage') ||
            user.permissions.includes('vault:verify') ||
            user.permissions.includes('admin:config')
          }
          onClose={() => setLetterTargetId(null)}
        />
      )}
    </>
  );
}
