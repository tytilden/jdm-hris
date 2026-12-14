import React, { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api.ts';
import type { AuthUser, LookupsData } from '../types.ts';

interface OverviewResponse {
  counts: {
    totalEmployees: number;
    activeEmployees: number;
    onboardingEmployees: number;
    terminatedEmployees: number;
    openWorkflows: number;
    pendingDocs: number;
    departments: number;
    pendingTimeOffCount?: number;
  };
  myLeaveAvailableHours?: number;
  latestPayrollRun: {
    id: string;
    run_number: string;
    pay_date: string;
    status: string;
    total_gross: number;
    total_net: number;
  } | null;
  recentAudits: Array<{
    id: string;
    actor_email: string | null;
    action: string;
    resource_type: string;
    resource_id: string | null;
    created_at: string;
  }>;
  myWorkflows: Array<{
    id: string;
    workflow_type: string;
    title: string;
    status: string;
    effective_date: string | null;
  }>;
  encryptionKeyConfigured: boolean;
}

interface OverviewModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
  onNavigate: (tab: string) => void;
}

export function OverviewModule({ user, lookups, onNavigate }: OverviewModuleProps) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<OverviewResponse>('/api/overview')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load workspace overview');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="bg-white border border-[#CBD5E1] p-6 text-xs text-[#4B5563]">
        Loading workforce overview...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-red-300 p-4 text-xs text-red-800">
        {error || 'Unable to load workspace overview'}
      </div>
    );
  }

  const canDirectory = user.permissions.includes('directory:read');
  const canWorkflows = user.permissions.includes('workflows:read');
  const canVault = user.permissions.includes('vault:read');
  const canAdmin = user.permissions.includes('admin:config');

  const pendingTimeOff = data.counts.pendingTimeOffCount || 0;
  const myPaidLeave = data.myLeaveAvailableHours ?? 0;

  return (
    <div className="space-y-4">
      {!data.encryptionKeyConfigured && canAdmin && (
        <div className="bg-amber-50 border border-amber-300 px-4 py-2.5 flex items-center justify-between gap-4 text-xs text-amber-900">
          <span>
            A temporary encryption key is active. Configure <code className="font-mono font-semibold">HRIS_ENCRYPTION_KEY</code> in your server environment so encrypted tax, banking, and vault records persist safely across restarts.
          </span>
        </div>
      )}

      {/* Workforce Summary Strip */}
      <div className="bg-white border border-[#CBD5E1]">
        <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#111827]">
            {lookups?.companyProfile.legalName || lookups?.branding?.portalName || 'Workforce Operations'}
          </h2>
          <span className="text-xs text-[#4B5563] font-mono">
            Jurisdiction: {lookups?.companyProfile.state || 'OR'}
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-[#E2E8F0]">
          <button
            type="button"
            onClick={() => canDirectory && onNavigate('directory')}
            className="p-4 text-left hover:bg-[#F6F8FA] transition-colors"
          >
            <div className="text-xs text-[#4B5563] mb-1">Active Workforce</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-[#15803D]">
              {data.counts.activeEmployees}
            </div>
            <div className="text-[11px] text-[#4B5563] font-mono tabular-nums">
              of {data.counts.totalEmployees} total records
            </div>
          </button>

          <button
            type="button"
            onClick={() => canWorkflows && onNavigate('workflows')}
            className="p-4 text-left hover:bg-[#F6F8FA] transition-colors"
          >
            <div className="text-xs text-[#4B5563] mb-1">Open Workflows</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-[#111827]">
              {data.counts.openWorkflows}
            </div>
            <div className="text-[11px] text-[#4B5563] font-mono tabular-nums">
              {data.counts.onboardingEmployees} onboarding
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('time_benefits')}
            className="p-4 text-left hover:bg-[#F6F8FA] transition-colors"
          >
            <div className="text-xs text-[#4B5563] mb-1">Pending Time Off</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-accent">
              {pendingTimeOff}
            </div>
            <div className="text-[11px] text-[#4B5563]">Awaiting approval</div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('time_benefits')}
            className="p-4 text-left hover:bg-[#F6F8FA] transition-colors"
          >
            <div className="text-xs text-[#4B5563] mb-1">My Paid Leave Bank</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-[#111827]">
              {myPaidLeave.toFixed(1)}h
            </div>
            <div className="text-[11px] text-[#4B5563]">Available balance</div>
          </button>

          <button
            type="button"
            onClick={() => canVault && onNavigate('vault')}
            className="p-4 text-left hover:bg-[#F6F8FA] transition-colors"
          >
            <div className="text-xs text-[#4B5563] mb-1">Pending Vault Docs</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-[#B45309]">
              {data.counts.pendingDocs}
            </div>
            <div className="text-[11px] text-[#4B5563]">Verification queue</div>
          </button>

          <button
            type="button"
            onClick={() => canAdmin && onNavigate('admin')}
            className="p-4 text-left hover:bg-[#F6F8FA] transition-colors"
          >
            <div className="text-xs text-[#4B5563] mb-1">Org Departments</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-[#111827]">
              {data.counts.departments}
            </div>
            <div className="text-[11px] text-[#4B5563]">Active org units</div>
          </button>
        </div>
      </div>

      {/* Initial Setup Guidance when no departments exist */}
      {canAdmin && data.counts.departments === 0 && (
        <div className="bg-white border border-[#CBD5E1] p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#111827] mb-1">Organization Setup Required</h3>
            <p className="text-xs text-[#4B5563]">
              Configure your Employee ID format, portal branding, departments, leave policies, benefit plans, and sign-in rules in System Admin.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="px-4 py-2 bg-accent hover:bg-accent-hover text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            Open System Admin
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Column: My Action Items / Quick Navigation */}
        <div className="lg:col-span-5 bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#111827]">My Tasks &amp; Quick Navigation</h3>
            <button
              type="button"
              onClick={() => onNavigate('self')}
              className="text-xs font-medium text-accent hover:underline whitespace-nowrap shrink-0"
            >
              Open My Portal
            </button>
          </div>

          <div className="divide-y divide-[#E2E8F0]">
            {data.myWorkflows.length > 0 ? (
              data.myWorkflows.map((wf) => (
                <div key={wf.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#111827] truncate">{wf.title}</div>
                    <div className="text-xs text-[#4B5563] font-mono">
                      {wf.workflow_type} · {wf.status} · {wf.effective_date || 'No date'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('workflows')}
                    className="px-2.5 py-1 border border-[#CBD5E1] text-xs font-medium text-[#111827] hover:bg-[#F6F8FA] shrink-0"
                  >
                    Open
                  </button>
                </div>
              ))
            ) : (
              <div className="p-4 text-xs text-[#4B5563] space-y-3">
                <p>No active workflow tasks assigned to your profile right now.</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('time_benefits')}
                    className="px-3 py-1.5 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-xs font-medium text-[#111827]"
                  >
                    Time Off &amp; Benefits
                  </button>
                  {canDirectory && (
                    <button
                      type="button"
                      onClick={() => onNavigate('directory')}
                      className="px-3 py-1.5 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-xs font-medium text-[#111827]"
                    >
                      People Directory
                    </button>
                  )}
                  {(user.permissions.includes('recruiting:read') || user.permissions.includes('recruiting:post')) && (
                    <button
                      type="button"
                      onClick={() => onNavigate('recruiting')}
                      className="px-3 py-1.5 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-xs font-medium text-[#111827]"
                    >
                      Recruiting
                    </button>
                  )}
                  {canWorkflows && (
                    <button
                      type="button"
                      onClick={() => onNavigate('workflows')}
                      className="px-3 py-1.5 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-xs font-medium text-[#111827]"
                    >
                      Workflows
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('esign')}
                    className="px-3 py-1.5 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-xs font-medium text-[#111827]"
                  >
                    Forms &amp; E-Sign
                  </button>
                  {canVault && (
                    <button
                      type="button"
                      onClick={() => onNavigate('vault')}
                      className="px-3 py-1.5 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-xs font-medium text-[#111827]"
                    >
                      Documents
                    </button>
                  )}
                </div>
              </div>
            )}

            {data.latestPayrollRun && (
              <div className="px-4 py-3 bg-[#F6F8FA] flex items-center justify-between gap-4">
                <div>
                  <div className="text-xs font-semibold text-[#111827]">
                    Latest Payroll Run: <span className="font-mono">{data.latestPayrollRun.run_number}</span>
                  </div>
                  <div className="text-xs text-[#4B5563] font-mono tabular-nums">
                    Pay Date {data.latestPayrollRun.pay_date} · Status {data.latestPayrollRun.status} · Gross $
                    {data.latestPayrollRun.total_gross.toFixed(2)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('payroll')}
                  className="px-2.5 py-1 border border-[#CBD5E1] bg-white text-xs font-medium text-[#111827] hover:bg-[#EDF1F5] shrink-0"
                >
                  Open Payroll
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Recent Activity */}
        <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#111827]">Recent System Activity</h3>
            {user.permissions.includes('audit:read') && (
              <button
                type="button"
                onClick={() => onNavigate('admin')}
                className="text-xs font-medium text-accent hover:underline whitespace-nowrap shrink-0"
              >
                View Audit Log
              </button>
            )}
          </div>

          {data.recentAudits.length === 0 ? (
            <div className="p-4 text-xs text-[#4B5563]">
              {user.permissions.includes('audit:read')
                ? 'No recent system activity recorded.'
                : 'Audit activity is visible to HR and System Administrators.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3 font-semibold">Timestamp</th>
                    <th className="py-2 px-3 font-semibold">Actor</th>
                    <th className="py-2 px-3 font-semibold">Action</th>
                    <th className="py-2 px-3 font-semibold">Resource</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {data.recentAudits.map((row) => (
                    <tr key={row.id} className="hover:bg-[#F6F8FA]">
                      <td className="py-2 px-3 font-mono tabular-nums text-[#4B5563] whitespace-nowrap">
                        {row.created_at.replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="py-2 px-3 text-[#111827] truncate max-w-[160px]">{row.actor_email || 'system'}</td>
                      <td className="py-2 px-3 font-mono text-accent">{row.action}</td>
                      <td className="py-2 px-3 font-mono text-[#4B5563]">{row.resource_type}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
