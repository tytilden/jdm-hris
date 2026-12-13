import React, { useState } from 'react';
import { Play, Download, Plus, Trash2 } from 'lucide-react';
import { apiFetch, exportRowsToCsv, exportRowsToJson } from '../lib/api.ts';
import type { AuthUser } from '../types.ts';

interface ReportsModuleProps {
  user: AuthUser;
}

interface ReportResult {
  entity: string;
  columns: string[];
  availableColumns: string[];
  rows: Array<Record<string, unknown>>;
}

export function ReportsModule({ user }: ReportsModuleProps) {
  const [entity, setEntity] = useState<'employees' | 'workflows' | 'documents' | 'payroll_items' | 'audit_logs'>('employees');
  const [selectedCols, setSelectedCols] = useState<string[]>([]);
  const [filters, setFilters] = useState<Array<{ field: string; op: 'equals' | 'contains'; value: string }>>([]);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canExport = user.permissions.includes('reports:export');

  const runReport = async (overrideCols?: string[]) => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<ReportResult>('/api/reports/run', {
        method: 'POST',
        body: JSON.stringify({
          entity,
          columns: overrideCols ?? selectedCols,
          filters,
        }),
      });
      setResult(res);
      if ((!overrideCols || overrideCols.length === 0) && selectedCols.length === 0 && res.availableColumns.length > 0) {
        setSelectedCols(res.availableColumns);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to execute report');
    } finally {
      setBusy(false);
    }
  };

  const toggleCol = (col: string) => {
    const next = selectedCols.includes(col) ? selectedCols.filter((c) => c !== col) : [...selectedCols, col];
    setSelectedCols(next);
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#CBD5E1] p-4 space-y-4 text-xs">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#E2E8F0] pb-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block font-medium text-[#374151] mb-1">Data Source</label>
              <select
                value={entity}
                onChange={(e) => {
                  setEntity(e.target.value as typeof entity);
                  setSelectedCols([]);
                  setFilters([]);
                  setResult(null);
                }}
                className="h-8 px-2.5 border border-[#CBD5E1] bg-white font-medium"
              >
                <option value="employees">Employee Directory &amp; Custom Fields</option>
                <option value="workflows">Lifecycle Workflows</option>
                <option value="documents">Secure Vault Metadata</option>
                {user.permissions.includes('payroll:read') && <option value="payroll_items">Payroll Line Items</option>}
                {user.permissions.includes('audit:read') && <option value="audit_logs">Security Audit Logs</option>}
              </select>
            </div>
            <button
              type="button"
              onClick={() => runReport()}
              disabled={busy}
              className="h-8 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{busy ? 'Running...' : 'Run Report'}</span>
            </button>
          </div>

          {result && canExport && result.rows.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => exportRowsToCsv(`jdm-hris-${result.entity}.csv`, result.columns, result.rows)}
                className="h-8 px-3 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] font-medium flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
              <button
                type="button"
                onClick={() => exportRowsToJson(`jdm-hris-${result.entity}.json`, result.rows)}
                className="h-8 px-3 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] font-medium flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export JSON</span>
              </button>
            </div>
          )}
        </div>

        {/* Column Selector (populated after schema discovery / run) */}
        {result && result.availableColumns.length > 0 && (
          <div>
            <div className="font-semibold text-[#111827] mb-1.5">Visible Columns</div>
            <div className="flex flex-wrap gap-2">
              {result.availableColumns.map((col) => (
                <label key={col} className="inline-flex items-center gap-1.5 px-2 py-1 border border-[#E2E8F0] bg-[#F6F8FA] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedCols.includes(col)}
                    onChange={() => toggleCol(col)}
                  />
                  <span className="font-mono text-[11px]">{col}</span>
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Dynamic Filter Rules */}
        {result && result.availableColumns.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#111827]">Filters</span>
              <button
                type="button"
                onClick={() =>
                  setFilters([
                    ...filters,
                    { field: result.availableColumns[0] || '', op: 'contains', value: '' },
                  ])
                }
                className="px-2 py-1 border border-[#CBD5E1] hover:bg-[#F6F8FA] flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>Add Filter</span>
              </button>
            </div>
            {filters.map((f, idx) => (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <select
                  value={f.field}
                  onChange={(e) => {
                    const copy = [...filters];
                    copy[idx] = { ...f, field: e.target.value };
                    setFilters(copy);
                  }}
                  className="h-7 px-2 border border-[#CBD5E1] bg-white font-mono"
                >
                  {result.availableColumns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
                <select
                  value={f.op}
                  onChange={(e) => {
                    const copy = [...filters];
                    copy[idx] = { ...f, op: e.target.value === 'equals' ? 'equals' : 'contains' };
                    setFilters(copy);
                  }}
                  className="h-7 px-2 border border-[#CBD5E1] bg-white"
                >
                  <option value="contains">contains</option>
                  <option value="equals">equals</option>
                </select>
                <input
                  type="text"
                  value={f.value}
                  onChange={(e) => {
                    const copy = [...filters];
                    copy[idx] = { ...f, value: e.target.value };
                    setFilters(copy);
                  }}
                  placeholder="Match value..."
                  className="h-7 px-2 border border-[#CBD5E1] w-56"
                />
                <button
                  type="button"
                  onClick={() => setFilters(filters.filter((_, i) => i !== idx))}
                  className="p-1 text-[#4B5563] hover:text-red-700"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {error && <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900">{error}</div>}

      {result && (
        <div className="bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] text-xs font-mono text-[#4B5563]">
            {result.rows.length} record(s) returned
          </div>
          {result.rows.length === 0 ? (
            <div className="p-6 text-xs text-[#4B5563]">No records matched the report criteria.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    {result.columns.map((c) => (
                      <th key={c} className="py-2 px-3 font-mono font-semibold whitespace-nowrap">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {result.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[#F6F8FA]">
                      {result.columns.map((c) => (
                        <td key={c} className="py-2 px-3 font-mono tabular-nums whitespace-nowrap">
                          {String(row[c] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
