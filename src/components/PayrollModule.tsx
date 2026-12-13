import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Play, Download, Save, Pencil, Trash2, ExternalLink, RotateCcw, X } from 'lucide-react';
import { apiFetch, exportRowsToCsv } from '../lib/api.ts';
import type {
  AuthUser,
  LookupsData,
  PayrollProfileRow,
  PayrollRunRow,
  TaxConfigRow,
  TaxSyncSourceResult,
} from '../types.ts';

interface PayrollModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
}

interface EditableRunItemDraft {
  id: string;
  employee_id: string;
  employee_number: string;
  name: string;
  pay_basis: string;
  regular_hours: number;
  overtime_hours: number;
  pre_tax_deductions: number;
  post_tax_deductions: number;
  remove: boolean;
}

export function PayrollModule({ user, lookups }: PayrollModuleProps) {
  const [subTab, setSubTab] = useState<'runs' | 'profiles' | 'taxes'>('runs');
  const [runs, setRuns] = useState<PayrollRunRow[]>([]);
  const [profiles, setProfiles] = useState<PayrollProfileRow[]>([]);
  const [taxRates, setTaxRates] = useState<TaxConfigRow[]>([]);
  const [selectedRun, setSelectedRun] = useState<PayrollRunRow | null>(null);

  // Create run form
  const today = new Date().toISOString().slice(0, 10);
  const [periodStart, setPeriodStart] = useState(today);
  const [periodEnd, setPeriodEnd] = useState(today);
  const [payDate, setPayDate] = useState(today);
  const [payFrequency, setPayFrequency] = useState<'biweekly' | 'semimonthly' | 'monthly' | 'weekly'>('biweekly');
  const [includeUnpaid, setIncludeUnpaid] = useState(false);

  // Edit run state
  const [editingRun, setEditingRun] = useState(false);
  const [editRunPeriodStart, setEditRunPeriodStart] = useState('');
  const [editRunPeriodEnd, setEditRunPeriodEnd] = useState('');
  const [editRunPayDate, setEditRunPayDate] = useState('');
  const [editRunFrequency, setEditRunFrequency] = useState<'biweekly' | 'semimonthly' | 'monthly' | 'weekly'>('biweekly');
  const [editRunItems, setEditRunItems] = useState<EditableRunItemDraft[]>([]);
  const [confirmDeleteRunId, setConfirmDeleteRunId] = useState<string | null>(null);

  // Inline profile editing
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [profileForm, setProfileForm] = useState<Partial<PayrollProfileRow>>({});

  // Tax rate editing & sync diagnostics
  const [editingTaxKey, setEditingTaxKey] = useState<string | null>(null);
  const [taxJsonDraft, setTaxJsonDraft] = useState('');
  const [taxUrlDraft, setTaxUrlDraft] = useState('');
  const [syncResults, setSyncResults] = useState<TaxSyncSourceResult[] | null>(null);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMessage(null);
    setError(null);
  }, [subTab]);

  const canRun = user.permissions.includes('payroll:run');

  const loadAll = useCallback(async (keepRunId?: string) => {
    try {
      const [r, p, t] = await Promise.all([
        apiFetch<PayrollRunRow[]>('/api/payroll/runs'),
        apiFetch<PayrollProfileRow[]>('/api/payroll/profiles'),
        apiFetch<TaxConfigRow[]>('/api/payroll/tax-rates'),
      ]);
      setRuns(r);
      setProfiles(p);
      setTaxRates(t);
      setSelectedRun((prev) => {
        const targetId = keepRunId ?? prev?.id;
        if (targetId) {
          return r.find((x) => x.id === targetId) || r[0] || null;
        }
        return r[0] || null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load payroll data');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRunPayroll = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ id: string; run_number: string }>('/api/payroll/runs', {
        method: 'POST',
        body: JSON.stringify({ periodStart, periodEnd, payDate, payFrequency, includeUnpaid }),
      });
      setMessage(`Calculated draft payroll run ${res.run_number}.`);
      await loadAll(res.id);
      setEditingRun(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payroll calculation failed');
    } finally {
      setBusy(false);
    }
  };

  const startEditingRun = (run: PayrollRunRow) => {
    setEditingRun(true);
    setConfirmDeleteRunId(null);
    setEditRunPeriodStart(run.period_start);
    setEditRunPeriodEnd(run.period_end);
    setEditRunPayDate(run.pay_date);
    setEditRunFrequency(
      (['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(run.pay_frequency)
        ? run.pay_frequency
        : 'biweekly') as typeof editRunFrequency,
    );
    setEditRunItems(
      run.items.map((item) => ({
        id: item.id,
        employee_id: item.employee_id,
        employee_number: item.employee_number || '',
        name: `${item.first_name || ''} ${item.last_name || ''}`.trim(),
        pay_basis: item.pay_basis || 'salary',
        regular_hours: item.regular_hours,
        overtime_hours: item.overtime_hours,
        pre_tax_deductions: item.pre_tax_deductions,
        post_tax_deductions: item.post_tax_deductions,
        remove: false,
      })),
    );
  };

  const handleSaveRunEdits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRun) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiFetch(`/api/payroll/runs/${encodeURIComponent(selectedRun.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          periodStart: editRunPeriodStart,
          periodEnd: editRunPeriodEnd,
          payDate: editRunPayDate,
          payFrequency: editRunFrequency,
          items: editRunItems.map((it) => ({
            id: it.id,
            employee_id: it.employee_id,
            regular_hours: Number(it.regular_hours) || 0,
            overtime_hours: Number(it.overtime_hours) || 0,
            pre_tax_deductions: Number(it.pre_tax_deductions) || 0,
            post_tax_deductions: Number(it.post_tax_deductions) || 0,
            remove: it.remove,
          })),
        }),
      });
      setEditingRun(false);
      setMessage(`Recalculated and saved ${selectedRun.run_number}.`);
      await loadAll(selectedRun.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update payroll run');
    } finally {
      setBusy(false);
    }
  };

  const handleRunStatus = async (runId: string, status: 'draft' | 'approved' | 'paid') => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/payroll/runs/${encodeURIComponent(runId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setEditingRun(false);
      setConfirmDeleteRunId(null);
      setMessage(`Updated payroll run status to ${status}.`);
      await loadAll(runId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    }
  };

  const handleDeleteRun = async (runId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/payroll/runs/${encodeURIComponent(runId)}`, { method: 'DELETE' });
      setConfirmDeleteRunId(null);
      setEditingRun(false);
      setMessage('Deleted payroll run.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete payroll run');
    }
  };

  const handleSaveProfile = async (empId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/payroll/profiles/${encodeURIComponent(empId)}`, {
        method: 'PUT',
        body: JSON.stringify(profileForm),
      });
      setEditingProfileId(null);
      setMessage('Compensation profile updated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save compensation profile');
    }
  };

  const handleSyncTaxSources = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{
        syncedAt: string;
        results: TaxSyncSourceResult[];
      }>('/api/payroll/tax-rates/sync', { method: 'POST' });
      const okCount = res.results.filter((r) => r.reachable).length;
      setSyncResults(res.results);
      setMessage(
        `Checked ${res.results.length} official federal and Oregon sources (${okCount} reachable at ${res.syncedAt.slice(0, 19)}Z).`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Source check failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTaxJson = async (rateKey: string) => {
    setError(null);
    try {
      const parsed = JSON.parse(taxJsonDraft) as Record<string, unknown>;
      await apiFetch(`/api/payroll/tax-rates/${encodeURIComponent(rateKey)}`, {
        method: 'PUT',
        body: JSON.stringify({ config: parsed, source_url: taxUrlDraft }),
      });
      setEditingTaxKey(null);
      setMessage(`Updated ${rateKey} tax parameters.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON or failed update');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#CBD5E1] px-4 flex items-center justify-between gap-4">
        <div className="flex overflow-x-auto">
          {(
            [
              ['runs', 'Payroll Runs & Register'],
              ['profiles', 'Compensation Profiles'],
              ['taxes', 'Federal & Oregon Tax Tables'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === id ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {message && (
        <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-xs text-emerald-900 flex items-center justify-between gap-2">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="text-emerald-700 hover:text-emerald-900" aria-label="Dismiss message">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-700 hover:text-red-900" aria-label="Dismiss error">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {subTab === 'runs' && (
        <div className="space-y-4">
          {canRun && (
            <form onSubmit={handleRunPayroll} className="bg-white border border-[#CBD5E1] p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
                <div>
                  <label className="block font-medium mb-1">Period Start</label>
                  <input
                    type="date"
                    required
                    value={periodStart}
                    onChange={(e) => setPeriodStart(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Period End</label>
                  <input
                    type="date"
                    required
                    value={periodEnd}
                    onChange={(e) => setPeriodEnd(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Pay Date</label>
                  <input
                    type="date"
                    required
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Frequency</label>
                  <select
                    value={payFrequency}
                    onChange={(e) => setPayFrequency(e.target.value as typeof payFrequency)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="biweekly">Biweekly (26/yr)</option>
                    <option value="semimonthly">Semi-Monthly (24/yr)</option>
                    <option value="monthly">Monthly (12/yr)</option>
                    <option value="weekly">Weekly (52/yr)</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-8 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center justify-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Calculate Run</span>
                </button>
              </div>
              <label className="inline-flex items-center gap-2 text-[#374151]">
                <input
                  type="checkbox"
                  checked={includeUnpaid}
                  onChange={(e) => setIncludeUnpaid(e.target.checked)}
                />
                <span>Include unpaid volunteer records ($0.00 hours/service tracking)</span>
              </label>
            </form>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-4 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] text-xs font-semibold text-[#111827]">
                Payroll Runs
              </div>
              {runs.length === 0 ? (
                <div className="p-4 text-xs text-[#4B5563]">
                  No payroll runs calculated yet. Configure compensation rates under Compensation Profiles first.
                </div>
              ) : (
                <div className="divide-y divide-[#E2E8F0]">
                  {runs.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => {
                        setSelectedRun(run);
                        setEditingRun(false);
                        setConfirmDeleteRunId(null);
                      }}
                      className={`w-full text-left px-4 py-3 text-xs transition-colors ${
                        selectedRun?.id === run.id ? 'bg-[#E8F0FA]' : 'hover:bg-[#F6F8FA]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-semibold text-[#111827]">
                        <span className="font-mono">{run.run_number}</span>
                        <span className="font-mono uppercase text-[11px]">{run.status}</span>
                      </div>
                      <div className="text-[#4B5563] font-mono tabular-nums mt-0.5">
                        Pay Date {run.pay_date} · Gross ${run.total_gross.toFixed(2)} · Net ${run.total_net.toFixed(2)}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-8 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-[#111827]">
                    {selectedRun ? `Payroll Register — ${selectedRun.run_number}` : 'Payroll Register'}
                  </span>
                  {selectedRun && (
                    <div className="text-[11px] font-mono text-[#4B5563] tabular-nums">
                      Period {selectedRun.period_start} to {selectedRun.period_end} · Pay Date {selectedRun.pay_date} · {selectedRun.pay_frequency}
                    </div>
                  )}
                </div>
                {selectedRun && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {canRun && selectedRun.status === 'draft' && !editingRun && (
                      <button
                        type="button"
                        onClick={() => startEditingRun(selectedRun)}
                        className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit Run</span>
                      </button>
                    )}
                    {canRun && selectedRun.status === 'draft' && !editingRun && (
                      <button
                        type="button"
                        onClick={() => handleRunStatus(selectedRun.id, 'approved')}
                        className="px-2.5 py-1 bg-[#1D4E89] text-white font-semibold"
                      >
                        Approve Run
                      </button>
                    )}
                    {canRun && selectedRun.status === 'approved' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleRunStatus(selectedRun.id, 'draft')}
                          className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Revert to Draft</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRunStatus(selectedRun.id, 'paid')}
                          className="px-2.5 py-1 bg-[#15803D] text-white font-semibold"
                        >
                          Mark Paid
                        </button>
                      </>
                    )}
                    {canRun && selectedRun.status !== 'paid' && !editingRun && (
                      confirmDeleteRunId === selectedRun.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteRun(selectedRun.id)}
                            className="px-2.5 py-1 bg-red-700 text-white font-semibold"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteRunId(null)}
                            className="px-2 py-1 border border-[#CBD5E1] bg-white"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteRunId(selectedRun.id)}
                          className="px-2.5 py-1 border border-red-300 text-red-700 hover:bg-red-50 flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        exportRowsToCsv(
                          `${selectedRun.run_number}.csv`,
                          [
                            'employee_number',
                            'first_name',
                            'last_name',
                            'regular_hours',
                            'overtime_hours',
                            'gross_pay',
                            'federal_tax',
                            'social_security_tax',
                            'medicare_tax',
                            'oregon_income_tax',
                            'oregon_transit_tax',
                            'oregon_paid_leave',
                            'oregon_wbf_tax',
                            'pre_tax_deductions',
                            'post_tax_deductions',
                            'net_pay',
                          ],
                          selectedRun.items as unknown as Array<Record<string, unknown>>,
                        )
                      }
                      className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      <span>Export CSV</span>
                    </button>
                  </div>
                )}
              </div>

              {!selectedRun ? (
                <div className="p-6 text-xs text-[#4B5563]">
                  Select or calculate a payroll run to view Federal and Oregon withholdings.
                </div>
              ) : editingRun ? (
                <form onSubmit={handleSaveRunEdits} className="p-4 space-y-4 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-medium mb-1">Period Start</label>
                      <input
                        type="date"
                        required
                        value={editRunPeriodStart}
                        onChange={(e) => setEditRunPeriodStart(e.target.value)}
                        className="w-full h-8 px-2 border border-[#CBD5E1]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium mb-1">Period End</label>
                      <input
                        type="date"
                        required
                        value={editRunPeriodEnd}
                        onChange={(e) => setEditRunPeriodEnd(e.target.value)}
                        className="w-full h-8 px-2 border border-[#CBD5E1]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium mb-1">Pay Date</label>
                      <input
                        type="date"
                        required
                        value={editRunPayDate}
                        onChange={(e) => setEditRunPayDate(e.target.value)}
                        className="w-full h-8 px-2 border border-[#CBD5E1]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium mb-1">Frequency</label>
                      <select
                        value={editRunFrequency}
                        onChange={(e) => setEditRunFrequency(e.target.value as typeof editRunFrequency)}
                        className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                      >
                        <option value="biweekly">Biweekly</option>
                        <option value="semimonthly">Semi-Monthly</option>
                        <option value="monthly">Monthly</option>
                        <option value="weekly">Weekly</option>
                      </select>
                    </div>
                  </div>

                  <div className="overflow-x-auto border border-[#CBD5E1]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                          <th className="py-2 px-3">Employee</th>
                          <th className="py-2 px-2 text-right">Reg Hrs</th>
                          <th className="py-2 px-2 text-right">OT Hrs</th>
                          <th className="py-2 px-2 text-right">Pre-Tax Ded.</th>
                          <th className="py-2 px-2 text-right">Post-Tax Ded.</th>
                          <th className="py-2 px-2 text-center">Remove</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                        {editRunItems.map((it, idx) => (
                          <tr key={it.id} className={it.remove ? 'opacity-40 bg-red-50' : ''}>
                            <td className="py-2 px-3 font-sans">
                              <div className="font-semibold text-[#111827]">{it.name}</div>
                              <div className="text-[11px] font-mono text-[#4B5563]">
                                {it.employee_number} · {it.pay_basis}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                step="0.25"
                                min={0}
                                disabled={it.remove}
                                value={it.regular_hours}
                                onChange={(e) => {
                                  const next = [...editRunItems];
                                  next[idx] = { ...it, regular_hours: Number(e.target.value) };
                                  setEditRunItems(next);
                                }}
                                className="w-20 h-7 px-1.5 border border-[#CBD5E1] text-right"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                step="0.25"
                                min={0}
                                disabled={it.remove || it.pay_basis !== 'hourly'}
                                value={it.overtime_hours}
                                onChange={(e) => {
                                  const next = [...editRunItems];
                                  next[idx] = { ...it, overtime_hours: Number(e.target.value) };
                                  setEditRunItems(next);
                                }}
                                className="w-20 h-7 px-1.5 border border-[#CBD5E1] text-right disabled:bg-[#F6F8FA]"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                disabled={it.remove || it.pay_basis === 'unpaid'}
                                value={it.pre_tax_deductions}
                                onChange={(e) => {
                                  const next = [...editRunItems];
                                  next[idx] = { ...it, pre_tax_deductions: Number(e.target.value) };
                                  setEditRunItems(next);
                                }}
                                className="w-24 h-7 px-1.5 border border-[#CBD5E1] text-right disabled:bg-[#F6F8FA]"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                disabled={it.remove || it.pay_basis === 'unpaid'}
                                value={it.post_tax_deductions}
                                onChange={(e) => {
                                  const next = [...editRunItems];
                                  next[idx] = { ...it, post_tax_deductions: Number(e.target.value) };
                                  setEditRunItems(next);
                                }}
                                className="w-24 h-7 px-1.5 border border-[#CBD5E1] text-right disabled:bg-[#F6F8FA]"
                              />
                            </td>
                            <td className="py-2 px-2 text-center">
                              <input
                                type="checkbox"
                                checked={it.remove}
                                onChange={(e) => {
                                  const next = [...editRunItems];
                                  next[idx] = { ...it, remove: e.target.checked };
                                  setEditRunItems(next);
                                }}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingRun(false)}
                      className="px-4 h-8 border border-[#CBD5E1] flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancel</span>
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save &amp; Recalculate</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                        <th className="py-2 px-3">Employee</th>
                        <th className="py-2 px-3 text-right">Hrs</th>
                        <th className="py-2 px-3 text-right">Gross</th>
                        <th className="py-2 px-3 text-right">Federal</th>
                        <th className="py-2 px-3 text-right">FICA</th>
                        <th className="py-2 px-3 text-right">OR Income</th>
                        <th className="py-2 px-3 text-right">OR STT/PLO/WBF</th>
                        <th className="py-2 px-3 text-right">Net Pay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                      {selectedRun.items.map((item) => {
                        const fica = item.social_security_tax + item.medicare_tax;
                        const orLocal = item.oregon_transit_tax + item.oregon_paid_leave + item.oregon_wbf_tax;
                        return (
                          <tr key={item.id} className="hover:bg-[#F6F8FA]">
                            <td className="py-2 px-3 font-sans">
                              <div className="font-semibold text-[#111827]">
                                {item.first_name} {item.last_name}
                              </div>
                              <div className="text-[11px] font-mono text-[#4B5563]">
                                {item.employee_number} · {item.pay_basis || 'salary'}
                              </div>
                            </td>
                            <td className="py-2 px-3 text-right">{(item.regular_hours + item.overtime_hours).toFixed(1)}</td>
                            <td className="py-2 px-3 text-right">${item.gross_pay.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right">${item.federal_tax.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right">${fica.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right">${item.oregon_income_tax.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right">${orLocal.toFixed(2)}</td>
                            <td className="py-2 px-3 text-right font-semibold text-[#15803D]">${item.net_pay.toFixed(2)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'profiles' && (
        <div className="bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#111827]">Employee Compensation &amp; Withholding Profiles</span>
            {lookups && lookups.payGrades.length > 0 && (
              <span className="text-[#4B5563]">
                {lookups.payGrades.length} Pay Table(s) configured under Admin
              </span>
            )}
          </div>
          {profiles.length === 0 ? (
            <div className="p-6 text-xs text-[#4B5563]">No active, onboarding, or volunteer records found in Directory.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3">Employee</th>
                    <th className="py-2 px-3">Basis</th>
                    <th className="py-2 px-3 text-right">Rate (Annual / Hr)</th>
                    <th className="py-2 px-3">Frequency</th>
                    <th className="py-2 px-3">Filing / OR Allow.</th>
                    <th className="py-2 px-3 text-right">Pre/Post Ded.</th>
                    {canRun && <th className="py-2 px-3 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {profiles.map((p) => {
                    const isEditing = editingProfileId === p.employee_id;
                    return (
                      <tr key={p.employee_id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">
                            {p.first_name} {p.last_name}
                          </div>
                          <div className="text-[11px] font-mono text-[#4B5563]">
                            {p.employee_number} · {p.employment_status}
                            {p.bank_account_last4 ? ` · ACH ••••${p.bank_account_last4}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3">
                          {isEditing ? (
                            <select
                              value={profileForm.pay_basis || 'salary'}
                              onChange={(e) => {
                                const basis = e.target.value as 'salary' | 'hourly' | 'unpaid';
                                setProfileForm({
                                  ...profileForm,
                                  pay_basis: basis,
                                  rate: basis === 'unpaid' ? 0 : profileForm.rate,
                                });
                              }}
                              className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                            >
                              <option value="salary">salary</option>
                              <option value="hourly">hourly</option>
                              <option value="unpaid">unpaid (volunteer)</option>
                            </select>
                          ) : (
                            <span className="font-mono">{p.pay_basis}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {isEditing ? (
                            <div className="flex flex-col items-end gap-1">
                              <input
                                type="number"
                                step="0.01"
                                disabled={profileForm.pay_basis === 'unpaid'}
                                value={profileForm.pay_basis === 'unpaid' ? 0 : (profileForm.rate ?? 0)}
                                onChange={(e) => setProfileForm({ ...profileForm, rate: Number(e.target.value) })}
                                className="w-24 h-7 px-2 border border-[#CBD5E1] text-right disabled:bg-[#F6F8FA]"
                              />
                              {lookups && lookups.payGrades.length > 0 && (
                                <select
                                  value=""
                                  onChange={(e) => {
                                    const g = lookups.payGrades.find((x) => x.id === e.target.value);
                                    if (g) {
                                      setProfileForm({
                                        ...profileForm,
                                        pay_basis: g.pay_basis,
                                        rate: g.pay_basis === 'unpaid' ? 0 : g.mid_rate || g.min_rate,
                                      });
                                    }
                                  }}
                                  className="w-28 h-6 px-1 text-[11px] border border-[#CBD5E1] bg-white font-sans"
                                >
                                  <option value="">Apply Pay Grade...</option>
                                  {lookups.payGrades.map((g) => (
                                    <option key={g.id} value={g.id}>
                                      {g.code} (${g.mid_rate || g.min_rate})
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          ) : p.pay_basis === 'unpaid' ? (
                            'Unpaid ($0.00)'
                          ) : (
                            `$${p.rate.toFixed(2)}`
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {isEditing ? (
                            <select
                              value={profileForm.pay_frequency || 'biweekly'}
                              onChange={(e) =>
                                setProfileForm({ ...profileForm, pay_frequency: e.target.value as PayrollProfileRow['pay_frequency'] })
                              }
                              className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                            >
                              <option value="biweekly">biweekly</option>
                              <option value="semimonthly">semimonthly</option>
                              <option value="monthly">monthly</option>
                              <option value="weekly">weekly</option>
                            </select>
                          ) : (
                            p.pay_frequency
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono">
                          {isEditing ? (
                            <div className="flex gap-1">
                              <select
                                value={profileForm.filing_status || 'single'}
                                onChange={(e) =>
                                  setProfileForm({ ...profileForm, filing_status: e.target.value as 'single' | 'married' })
                                }
                                className="h-7 px-1 border border-[#CBD5E1] bg-white"
                              >
                                <option value="single">single</option>
                                <option value="married">married</option>
                              </select>
                              <input
                                type="number"
                                min={0}
                                value={profileForm.oregon_allowances ?? 1}
                                onChange={(e) => setProfileForm({ ...profileForm, oregon_allowances: Number(e.target.value) })}
                                className="w-12 h-7 px-1 border border-[#CBD5E1]"
                                title="OR-W-4 Allowances"
                              />
                            </div>
                          ) : (
                            `${p.filing_status} / ${p.oregon_allowances}`
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {isEditing ? (
                            <div className="flex justify-end gap-1">
                              <input
                                type="number"
                                step="0.01"
                                value={profileForm.pre_tax_deduction_per_period ?? 0}
                                onChange={(e) =>
                                  setProfileForm({ ...profileForm, pre_tax_deduction_per_period: Number(e.target.value) })
                                }
                                className="w-16 h-7 px-1 border border-[#CBD5E1] text-right"
                                title="Pre-tax per period"
                              />
                              <input
                                type="number"
                                step="0.01"
                                value={profileForm.post_tax_deduction_per_period ?? 0}
                                onChange={(e) =>
                                  setProfileForm({ ...profileForm, post_tax_deduction_per_period: Number(e.target.value) })
                                }
                                className="w-16 h-7 px-1 border border-[#CBD5E1] text-right"
                                title="Post-tax per period"
                              />
                            </div>
                          ) : (
                            `$${p.pre_tax_deduction_per_period.toFixed(0)} / $${p.post_tax_deduction_per_period.toFixed(0)}`
                          )}
                        </td>
                        {canRun && (
                          <td className="py-2 px-3 text-right">
                            {isEditing ? (
                              <div className="inline-flex gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleSaveProfile(p.employee_id)}
                                  className="px-2 py-1 bg-[#1D4E89] text-white font-semibold"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingProfileId(null)}
                                  className="px-2 py-1 border border-[#CBD5E1]"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingProfileId(p.employee_id);
                                  setProfileForm({ ...p });
                                }}
                                className="px-2.5 py-1 border border-[#CBD5E1] hover:bg-white"
                              >
                                Edit Rate
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'taxes' && (
        <div className="space-y-3">
          <div className="bg-white border border-[#CBD5E1] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[#374151]">
              Federal (IRS) and Oregon (DOR / Paid Leave Oregon / DCBS) tax tables. Syncing checks each official `.gov` page and updates flat statutory rates where published in text.
            </div>
            {canRun && (
              <button
                type="button"
                disabled={busy}
                onClick={handleSyncTaxSources}
                className="h-8 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>Check &amp; Sync Public Sources</span>
              </button>
            )}
          </div>

          {syncResults && (
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between text-xs font-semibold text-[#111827]">
                <span>Public Source Verification Results</span>
                <button
                  type="button"
                  onClick={() => setSyncResults(null)}
                  className="text-[#4B5563] hover:text-[#111827] font-normal"
                >
                  Dismiss
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Tax Rule</th>
                      <th className="py-2 px-3">HTTP Status</th>
                      <th className="py-2 px-3">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {syncResults.map((r) => (
                      <tr key={r.rate_key}>
                        <td className="py-2 px-3 font-medium text-[#111827]">{r.label}</td>
                        <td className="py-2 px-3 font-mono">
                          <span className={r.reachable ? 'text-[#15803D] font-semibold' : 'text-[#B91C1C] font-semibold'}>
                            {r.reachable ? `HTTP ${r.status || 200} OK` : `HTTP ${r.status || 'ERR'}`}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-[#374151]">{r.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {taxRates.map((t) => (
              <div key={t.id} className="bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[#111827]">{t.label}</div>
                    <div className="text-[11px] font-mono text-[#4B5563]">
                      {t.jurisdiction} · {t.source_name}
                    </div>
                  </div>
                  {canRun && (
                    <button
                      type="button"
                      onClick={() => {
                        if (editingTaxKey === t.rate_key) {
                          setEditingTaxKey(null);
                        } else {
                          setEditingTaxKey(t.rate_key);
                          setTaxJsonDraft(JSON.stringify(t.config, null, 2));
                          setTaxUrlDraft(t.source_url);
                        }
                      }}
                      className="px-2 py-1 border border-[#CBD5E1] bg-white text-[11px] font-medium shrink-0"
                    >
                      {editingTaxKey === t.rate_key ? 'Cancel' : 'Edit Parameters'}
                    </button>
                  )}
                </div>
                <div className="p-3 text-xs">
                  {editingTaxKey === t.rate_key ? (
                    <div className="space-y-2">
                      <div>
                        <label className="block font-medium text-[#374151] mb-1">Official .gov Reference URL</label>
                        <input
                          type="url"
                          value={taxUrlDraft}
                          onChange={(e) => setTaxUrlDraft(e.target.value)}
                          className="w-full h-8 px-2 font-mono text-[11px] border border-[#CBD5E1]"
                        />
                      </div>
                      <textarea
                        rows={7}
                        value={taxJsonDraft}
                        onChange={(e) => setTaxJsonDraft(e.target.value)}
                        className="w-full p-2 font-mono text-[11px] border border-[#CBD5E1]"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveTaxJson(t.rate_key)}
                        className="px-3 py-1.5 bg-[#1D4E89] text-white font-semibold inline-flex items-center gap-1"
                      >
                        <Save className="w-3 h-3" />
                        <span>Save Rate Table</span>
                      </button>
                    </div>
                  ) : (
                    <pre className="font-mono text-[11px] text-[#374151] bg-[#F6F8FA] p-2.5 border border-[#E2E8F0] overflow-x-auto">
                      {JSON.stringify(t.config, null, 2)}
                    </pre>
                  )}
                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-[#4B5563]">
                    <a
                      href={t.source_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#1D4E89] hover:underline inline-flex items-center gap-1 truncate max-w-[300px]"
                    >
                      <span className="truncate">{t.source_url}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                    <span className="font-mono whitespace-nowrap">Checked: {t.last_synced_at.slice(0, 10)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
