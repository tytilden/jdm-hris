import React, { useState } from 'react';
import { Plus, X, Check } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { AuthUser, JobTitleRecord, LookupsData } from '../types.ts';

interface JobTitleSelectProps {
  /** Current job title text (when mode === 'title', default) or job_title_id (when mode === 'id') */
  value: string;
  onChange: (value: string, record: JobTitleRecord | null) => void;
  lookups: LookupsData | null;
  user?: AuthUser;
  onLookupsChanged?: () => Promise<void> | void;
  mode?: 'title' | 'id';
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  defaultDepartmentId?: string;
  className?: string;
}

export function JobTitleSelect({
  value,
  onChange,
  lookups,
  user,
  onLookupsChanged,
  mode = 'title',
  placeholder = 'Select standardized job title...',
  required = false,
  disabled = false,
  defaultDepartmentId = '',
  className = '',
}: JobTitleSelectProps) {
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newDeptId, setNewDeptId] = useState(defaultDepartmentId);
  const [newPayGradeId, setNewPayGradeId] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const jobTitles = lookups?.jobTitles || [];
  const canQuickAdd =
    !disabled &&
    (!user ||
      user.permissions.includes('admin:config') ||
      user.permissions.includes('directory:write') ||
      user.permissions.includes('recruiting:post'));

  const isKnownValue =
    !value ||
    (mode === 'id'
      ? jobTitles.some((jt) => jt.id === value)
      : jobTitles.some((jt) => jt.title.toLowerCase() === value.toLowerCase()));

  // Match case-insensitively to canonical option value when in title mode
  const matchedRecord =
    mode === 'id'
      ? jobTitles.find((jt) => jt.id === value) || null
      : jobTitles.find((jt) => jt.title.toLowerCase() === value.toLowerCase()) || null;

  const selectValue = matchedRecord ? (mode === 'id' ? matchedRecord.id : matchedRecord.title) : value;

  const handleQuickAdd = async () => {
    const trimmed = newTitle.trim();
    if (!trimmed) {
      setErr('Enter a job title name');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const created = await apiFetch<JobTitleRecord>('/api/admin/job-titles', {
        method: 'POST',
        body: JSON.stringify({
          title: trimmed,
          code: newCode.trim() || undefined,
          department_id: newDeptId || undefined,
          pay_grade_id: newPayGradeId || undefined,
        }),
      });
      await onLookupsChanged?.();
      onChange(mode === 'id' ? created.id : created.title, created);
      setAdding(false);
      setNewTitle('');
      setNewCode('');
      setNewPayGradeId('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create job title');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={className}>
      <div className="flex items-stretch gap-1">
        <select
          value={selectValue}
          required={required}
          disabled={disabled}
          onChange={(e) => {
            const nextVal = e.target.value;
            const rec =
              mode === 'id'
                ? jobTitles.find((jt) => jt.id === nextVal) || null
                : jobTitles.find((jt) => jt.title === nextVal) || null;
            onChange(nextVal, rec);
          }}
          className="flex-1 min-w-0 h-8 px-2 text-xs border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89] disabled:bg-[#F6F8FA]"
        >
          <option value="">{placeholder}</option>
          {!isKnownValue && value && (
            <option value={value}>{value} (Unstandardized)</option>
          )}
          {jobTitles.map((jt) => (
            <option key={jt.id} value={mode === 'id' ? jt.id : jt.title}>
              {jt.title} ({jt.code})
            </option>
          ))}
        </select>
        {canQuickAdd && (
          <button
            type="button"
            onClick={() => {
              setAdding((v) => !v);
              setErr(null);
              if (!adding && defaultDepartmentId) setNewDeptId(defaultDepartmentId);
            }}
            title={adding ? 'Close quick add' : 'Quick-add standardized job title'}
            className={`h-8 px-2 border text-xs font-medium inline-flex items-center gap-1 shrink-0 ${
              adding
                ? 'border-[#162B49] bg-[#162B49] text-white'
                : 'border-[#CBD5E1] bg-[#F6F8FA] text-[#111827] hover:bg-[#E2E8F0]'
            }`}
          >
            {adding ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">New</span>
          </button>
        )}
      </div>

      {adding && (
        <div className="mt-1.5 p-2.5 bg-[#F6F8FA] border border-[#CBD5E1] space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#162B49]">Quick-Add Standardized Job Title</span>
            <button type="button" onClick={() => setAdding(false)} className="text-[#4B5563] hover:text-[#111827]">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {err && <div className="text-[11px] text-red-700 bg-red-50 border border-red-200 px-2 py-1">{err}</div>}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="sm:col-span-2">
              <label className="block text-[11px] text-[#4B5563] mb-0.5">Title Name *</label>
              <input
                type="text"
                placeholder="e.g. Senior Systems Engineer"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleQuickAdd();
                  }
                }}
                className="w-full h-7 px-2 border border-[#CBD5E1] bg-white text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#4B5563] mb-0.5">Code (auto if blank)</label>
              <input
                type="text"
                placeholder="AUTO"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                className="w-full h-7 px-2 border border-[#CBD5E1] bg-white font-mono text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-[#4B5563] mb-0.5">Default Department</label>
              <select
                value={newDeptId}
                onChange={(e) => setNewDeptId(e.target.value)}
                className="w-full h-7 px-1.5 border border-[#CBD5E1] bg-white text-xs"
              >
                <option value="">Any Department</option>
                {lookups?.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#4B5563] mb-0.5">Linked Pay Grade</label>
              <select
                value={newPayGradeId}
                onChange={(e) => setNewPayGradeId(e.target.value)}
                className="w-full h-7 px-1.5 border border-[#CBD5E1] bg-white text-xs"
              >
                <option value="">None</option>
                {lookups?.payGrades.map((pg) => (
                  <option key={pg.id} value={pg.id}>
                    {pg.code} — {pg.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="h-7 px-2.5 border border-[#CBD5E1] bg-white text-[#374151]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || !newTitle.trim()}
              onClick={() => void handleQuickAdd()}
              className="h-7 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
            >
              <Check className="w-3 h-3" />
              <span>{saving ? 'Adding...' : 'Add & Select'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
