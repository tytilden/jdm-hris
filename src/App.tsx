/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { LogOut, UserCog, Undo2 } from 'lucide-react';
import { AuthGate } from './components/AuthGate.tsx';
import { PublicJobsPage } from './components/PublicJobsPage.tsx';
import { OverviewModule } from './components/OverviewModule.tsx';
import { SelfServiceModule } from './components/SelfServiceModule.tsx';
import { RecruitingModule } from './components/RecruitingModule.tsx';
import { DirectoryModule } from './components/DirectoryModule.tsx';
import { WorkflowsModule } from './components/WorkflowsModule.tsx';
import { FormsAndEsignModule } from './components/FormsAndEsignModule.tsx';
import { VaultModule } from './components/VaultModule.tsx';
import { PayrollModule } from './components/PayrollModule.tsx';
import { ReportsModule } from './components/ReportsModule.tsx';
import { AdminModule } from './components/AdminModule.tsx';
import { apiFetch, setSessionToken } from './lib/api.ts';
import type { AuthStatusResponse, AuthUser, LookupsData } from './types.ts';

type TabId =
  | 'overview'
  | 'self'
  | 'recruiting'
  | 'directory'
  | 'workflows'
  | 'esign'
  | 'vault'
  | 'payroll'
  | 'reports'
  | 'admin';

function isJobsPathname(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === '/jobs' || normalized === '/careers';
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [lookups, setLookups] = useState<LookupsData | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [isJobsRoute, setIsJobsRoute] = useState<boolean>(() => isJobsPathname(window.location.pathname));
  const [intendedJobId, setIntendedJobId] = useState<string | null>(null);

  const refreshLookups = useCallback(async () => {
    try {
      const data = await apiFetch<LookupsData>('/api/lookups');
      setLookups(data);
    } catch {
      // ignore if unauthenticated
    }
  }, []);

  const routeDefaultTab = (authedUser: AuthUser): TabId => {
    if (authedUser.role_id === 'external_applicant') return 'recruiting';
    if (authedUser.role_id === 'candidate' || authedUser.role_id === 'employee') return 'self';
    return 'overview';
  };

  const checkSession = useCallback(async () => {
    try {
      const status = await apiFetch<AuthStatusResponse>('/api/auth/status');
      setAuthStatus(status);
      if (status.authenticated && status.user) {
        setUser(status.user);
        setActiveTab(routeDefaultTab(status.user));
        await refreshLookups();
      } else {
        setUser(null);
      }
    } catch {
      setAuthStatus({
        needsClaim: false,
        authenticated: false,
        user: null,
        okta: { configured: false, enabled: false, redirectUri: `${window.location.origin}/auth/callback` },
      });
    }
  }, [refreshLookups]);

  useEffect(() => {
    checkSession();
  }, [checkSession]);

  useEffect(() => {
    const onPopState = () => {
      setIsJobsRoute(isJobsPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigatePath = (path: '/' | '/jobs') => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setIsJobsRoute(isJobsPathname(path));
  };

  const handleAuthenticated = async (authedUser: AuthUser, selectedJobId?: string | null) => {
    setUser(authedUser);
    if (selectedJobId) {
      setIntendedJobId(selectedJobId);
      setActiveTab('recruiting');
    } else {
      setActiveTab(routeDefaultTab(authedUser));
    }
    await refreshLookups();
  };

  const [impersonationBusy, setImpersonationBusy] = useState(false);

  const handleImpersonateUser = async (targetUserId: string) => {
    setImpersonationBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/impersonate', {
        method: 'POST',
        body: JSON.stringify({ userId: targetUserId }),
      });
      setSessionToken(res.token);
      setUser(res.user);
      setActiveTab(routeDefaultTab(res.user));
      await refreshLookups();
    } finally {
      setImpersonationBusy(false);
    }
  };

  const handleStopImpersonation = async () => {
    setImpersonationBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/stop-impersonation', {
        method: 'POST',
      });
      setSessionToken(res.token);
      setUser(res.user);
      setActiveTab('admin');
      await refreshLookups();
    } finally {
      setImpersonationBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setSessionToken(null);
    setUser(null);
    setLookups(null);
    await checkSession();
  };

  const availableTabs = useMemo(() => {
    if (!user) return [];
    const perms = new Set(user.permissions);
    const tabs: Array<{ id: TabId; label: string }> = [];
    if (user.role_id !== 'external_applicant') {
      tabs.push({ id: 'overview', label: 'Overview' });
      tabs.push({ id: 'self', label: 'My Portal' });
    }
    if (
      perms.has('recruiting:read') ||
      perms.has('recruiting:apply') ||
      perms.has('recruiting:post') ||
      perms.has('recruiting:review')
    ) {
      tabs.push({
        id: 'recruiting',
        label: user.role_id === 'external_applicant' ? 'Careers' : 'Recruiting',
      });
    }
    if (perms.has('directory:read')) tabs.push({ id: 'directory', label: 'Directory' });
    if (perms.has('workflows:read')) tabs.push({ id: 'workflows', label: 'Workflows' });
    if (
      perms.has('self:read') ||
      perms.has('esign:manage') ||
      perms.has('forms:manage') ||
      perms.has('recruiting:apply')
    ) {
      tabs.push({ id: 'esign', label: 'Forms & E-Sign' });
    }
    if (perms.has('vault:read')) tabs.push({ id: 'vault', label: 'Vault' });
    if (perms.has('payroll:read')) tabs.push({ id: 'payroll', label: 'Payroll' });
    if (perms.has('reports:read')) tabs.push({ id: 'reports', label: 'Reports' });
    if (
      perms.has('admin:config') ||
      perms.has('audit:read') ||
      perms.has('integrations:manage') ||
      perms.has('forms:manage')
    ) {
      tabs.push({ id: 'admin', label: 'Admin' });
    }
    return tabs;
  }, [user]);

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-[#EDF1F5] flex items-center justify-center text-xs text-[#4B5563]">
        Loading JDM HRIS...
      </div>
    );
  }

  if (!user) {
    if (isJobsRoute) {
      return (
        <PublicJobsPage
          status={authStatus}
          onAuthenticated={handleAuthenticated}
          onSwitchToEmployeeLogin={() => navigatePath('/')}
        />
      );
    }
    return (
      <AuthGate
        status={authStatus}
        onAuthenticated={handleAuthenticated}
        onOpenJobsPage={() => navigatePath('/jobs')}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#EDF1F5] flex flex-col">
      {/* Three-Zone Institutional Top Bar */}
      <header className="h-12 bg-[#162B49] text-white border-b border-[#0F1F36] px-6 flex items-center justify-between gap-8 shrink-0 print:hidden">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab(routeDefaultTab(user))}
          className="text-sm font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          JDM HRIS
        </button>

        {/* Zone 2: Single-line Tabbed Operational Modules */}
        <nav className="flex items-center gap-5 overflow-x-auto h-full">
          {availableTabs.map((t) => {
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`h-full px-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-white text-white font-semibold'
                    : 'border-transparent text-slate-300 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Account Sign-Out Action */}
        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden lg:inline text-xs text-slate-300 whitespace-nowrap">
            {user.display_name} · {user.role_name}
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="px-3 py-1.5 bg-[#1E3A61] hover:bg-[#274B7D] border border-[#32598F] text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Auditable Admin Impersonation Banner */}
      {user.impersonated_by && (
        <div className="bg-amber-100 border-b border-amber-400 px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950 shrink-0 print:hidden">
          <div className="flex items-center gap-2">
            <UserCog className="w-4 h-4 text-amber-800 shrink-0" />
            <span>
              <strong>Impersonation Active:</strong> Viewing JDM HRIS as{' '}
              <strong>{user.display_name}</strong> ({user.email} · {user.role_name}). Original admin:{' '}
              <span className="font-mono">{user.impersonated_by.display_name}</span>.
            </span>
          </div>
          <button
            type="button"
            disabled={impersonationBusy}
            onClick={() => void handleStopImpersonation()}
            className="px-3 py-1 bg-[#162B49] hover:bg-[#1E3A61] text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span>{impersonationBusy ? 'Returning...' : 'Return to Admin'}</span>
          </button>
        </div>
      )}

      {/* Main Operational Viewport */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto p-4 md:p-5 print:p-0">
        {activeTab === 'overview' && (
          <OverviewModule
            user={user}
            lookups={lookups}
            onNavigate={(tab) => setActiveTab(tab as TabId)}
          />
        )}
        {activeTab === 'self' && <SelfServiceModule user={user} />}
        {activeTab === 'recruiting' && (
          <RecruitingModule
            user={user}
            lookups={lookups}
            onLookupsChanged={refreshLookups}
            initialApplyJobId={intendedJobId}
            onConsumedInitialJob={() => setIntendedJobId(null)}
            onNavigate={(tab) => setActiveTab(tab as TabId)}
          />
        )}
        {activeTab === 'directory' && (
          <DirectoryModule
            user={user}
            lookups={lookups}
            onLookupsChanged={refreshLookups}
            onImpersonateUser={handleImpersonateUser}
          />
        )}
        {activeTab === 'workflows' && (
          <WorkflowsModule user={user} lookups={lookups} onLookupsChanged={refreshLookups} />
        )}
        {activeTab === 'esign' && <FormsAndEsignModule user={user} lookups={lookups} />}
        {activeTab === 'vault' && <VaultModule user={user} lookups={lookups} />}
        {activeTab === 'payroll' && <PayrollModule user={user} lookups={lookups} />}
        {activeTab === 'reports' && <ReportsModule user={user} />}
        {activeTab === 'admin' && (
          <AdminModule
            user={user}
            lookups={lookups}
            onLookupsChanged={refreshLookups}
            onImpersonateUser={handleImpersonateUser}
          />
        )}
      </main>
    </div>
  );
}
