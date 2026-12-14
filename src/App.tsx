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
import { TimeAndBenefitsModule } from './components/TimeAndBenefitsModule.tsx';
import { WorkflowsModule } from './components/WorkflowsModule.tsx';
import { FormsAndEsignModule } from './components/FormsAndEsignModule.tsx';
import { VaultModule } from './components/VaultModule.tsx';
import { PayrollModule } from './components/PayrollModule.tsx';
import { ReportsModule } from './components/ReportsModule.tsx';
import { AdminModule } from './components/AdminModule.tsx';
import { apiFetch, setSessionToken } from './lib/api.ts';
import { applyBrandingTheme, resolveBranding } from './lib/branding.ts';
import type { AuthStatusResponse, AuthUser, LookupsData } from './types.ts';

export type TabId =
  | 'overview'
  | 'self'
  | 'recruiting'
  | 'directory'
  | 'time_benefits'
  | 'workflows'
  | 'esign'
  | 'vault'
  | 'payroll'
  | 'reports'
  | 'admin';

export interface ParsedRoute {
  isJobsPublic: boolean;
  tab: TabId | null;
  directoryEmployeeId: string | null;
  adminSubTab: string | null;
  selfSubTab: string | null;
}

const TAB_PATH_MAP: Record<TabId, string> = {
  overview: '/overview',
  self: '/my-portal',
  recruiting: '/recruiting',
  directory: '/directory',
  time_benefits: '/time-off',
  workflows: '/workflows',
  esign: '/forms-esign',
  vault: '/vault',
  payroll: '/payroll',
  reports: '/reports',
  admin: '/admin',
};

const TAB_TITLE_MAP: Record<TabId, string> = {
  overview: 'Home',
  self: 'My Portal',
  recruiting: 'Recruiting',
  directory: 'People',
  time_benefits: 'Time & Benefits',
  workflows: 'Workflows',
  esign: 'Forms & E-Sign',
  vault: 'Documents',
  payroll: 'Payroll',
  reports: 'Reports',
  admin: 'System Admin',
};

function parseRoute(pathname: string): ParsedRoute {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0) {
    return { isJobsPublic: false, tab: null, directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  const head = parts[0].toLowerCase();
  if (head === 'jobs' || head === 'careers') {
    return { isJobsPublic: true, tab: 'recruiting', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'overview') {
    return { isJobsPublic: false, tab: 'overview', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'my-portal') {
    return {
      isJobsPublic: false,
      tab: 'self',
      directoryEmployeeId: null,
      adminSubTab: null,
      selfSubTab: parts[1] || null,
    };
  }
  if (head === 'recruiting') {
    return { isJobsPublic: false, tab: 'recruiting', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'directory') {
    return {
      isJobsPublic: false,
      tab: 'directory',
      directoryEmployeeId: parts[1] ? decodeURIComponent(parts[1]) : null,
      adminSubTab: null,
      selfSubTab: null,
    };
  }
  if (head === 'time-off' || head === 'benefits') {
    return { isJobsPublic: false, tab: 'time_benefits', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'workflows') {
    return { isJobsPublic: false, tab: 'workflows', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'forms-esign') {
    return { isJobsPublic: false, tab: 'esign', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'vault') {
    return { isJobsPublic: false, tab: 'vault', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'payroll') {
    return { isJobsPublic: false, tab: 'payroll', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'reports') {
    return { isJobsPublic: false, tab: 'reports', directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
  }
  if (head === 'admin') {
    return {
      isJobsPublic: false,
      tab: 'admin',
      directoryEmployeeId: null,
      adminSubTab: parts[1] || null,
      selfSubTab: null,
    };
  }
  return { isJobsPublic: false, tab: null, directoryEmployeeId: null, adminSubTab: null, selfSubTab: null };
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [lookups, setLookups] = useState<LookupsData | null>(null);
  const [routeState, setRouteState] = useState<ParsedRoute>(() => parseRoute(window.location.pathname));
  const [activeTab, setActiveTab] = useState<TabId>(() => routeState.tab || 'overview');
  const [intendedJobId, setIntendedJobId] = useState<string | null>(null);

  const branding = useMemo(
    () => resolveBranding(lookups?.branding || authStatus?.branding),
    [authStatus?.branding, lookups?.branding],
  );

  useEffect(() => {
    applyBrandingTheme(branding);
    const sectionTitle = user
      ? TAB_TITLE_MAP[activeTab]
      : routeState.isJobsPublic
        ? 'Careers'
        : 'Sign In';
    document.title = `${branding.portalName} — ${sectionTitle}`;
  }, [activeTab, branding, routeState.isJobsPublic, user]);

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

  const navigateTo = useCallback(
    (
      tab: TabId,
      opts?: { employeeId?: string | null; adminSubTab?: string | null; selfSubTab?: string | null; replace?: boolean },
    ) => {
      let nextPath = TAB_PATH_MAP[tab] || '/overview';
      if (tab === 'directory' && opts?.employeeId) {
        nextPath = `/directory/${encodeURIComponent(opts.employeeId)}`;
      } else if (tab === 'admin' && opts?.adminSubTab && opts.adminSubTab !== 'org') {
        nextPath = `/admin/${encodeURIComponent(opts.adminSubTab)}`;
      } else if (tab === 'self' && opts?.selfSubTab && opts.selfSubTab !== 'profile') {
        nextPath = `/my-portal/${encodeURIComponent(opts.selfSubTab)}`;
      }

      if (window.location.pathname !== nextPath) {
        if (opts?.replace) {
          window.history.replaceState({}, '', nextPath);
        } else {
          window.history.pushState({}, '', nextPath);
        }
      }
      const nextParsed = parseRoute(nextPath);
      setRouteState(nextParsed);
      setActiveTab(tab);
    },
    [],
  );

  const checkSession = useCallback(async () => {
    try {
      const status = await apiFetch<AuthStatusResponse>('/api/auth/status');
      setAuthStatus(status);
      if (status.authenticated && status.user) {
        setUser(status.user);
        const parsed = parseRoute(window.location.pathname);
        if (parsed.tab) {
          setRouteState(parsed);
          setActiveTab(parsed.tab);
        } else {
          const defTab = routeDefaultTab(status.user);
          navigateTo(defTab, { replace: true });
        }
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
  }, [navigateTo, refreshLookups]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseRoute(window.location.pathname);
      setRouteState(parsed);
      if (parsed.tab) {
        setActiveTab(parsed.tab);
      } else if (user) {
        setActiveTab(routeDefaultTab(user));
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user]);

  const navigatePublicPath = (path: '/' | '/jobs') => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRouteState(parseRoute(path));
  };

  const handleAuthenticated = async (authedUser: AuthUser, selectedJobId?: string | null) => {
    setUser(authedUser);
    if (selectedJobId) {
      setIntendedJobId(selectedJobId);
      navigateTo('recruiting', { replace: true });
    } else {
      navigateTo(routeDefaultTab(authedUser), { replace: true });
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
      navigateTo(routeDefaultTab(res.user));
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
      navigateTo('admin', { adminSubTab: 'rbac' });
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
    navigatePublicPath('/');
    await checkSession();
  };

  const availableTabs = useMemo(() => {
    if (!user) return [];
    const perms = new Set(user.permissions);
    const tabs: Array<{ id: TabId; label: string }> = [];
    if (user.role_id !== 'external_applicant') {
      tabs.push({ id: 'overview', label: 'Home' });
      tabs.push({ id: 'self', label: 'My Portal' });
      tabs.push({ id: 'time_benefits', label: 'Time & Benefits' });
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
    if (perms.has('directory:read')) tabs.push({ id: 'directory', label: 'People' });
    if (perms.has('workflows:read')) tabs.push({ id: 'workflows', label: 'Workflows' });
    if (
      perms.has('self:read') ||
      perms.has('esign:manage') ||
      perms.has('forms:manage') ||
      perms.has('recruiting:apply')
    ) {
      tabs.push({ id: 'esign', label: 'Forms & E-Sign' });
    }
    if (perms.has('vault:read')) tabs.push({ id: 'vault', label: 'Documents' });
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
        Loading {branding.portalName}...
      </div>
    );
  }

  if (!user) {
    if (routeState.isJobsPublic) {
      return (
        <PublicJobsPage
          status={authStatus}
          onAuthenticated={handleAuthenticated}
          onSwitchToEmployeeLogin={() => navigatePublicPath('/')}
        />
      );
    }
    return (
      <AuthGate
        status={authStatus}
        onAuthenticated={handleAuthenticated}
        onOpenJobsPage={() => navigatePublicPath('/jobs')}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#EDF1F5] flex flex-col">
      {/* Three-Zone Institutional Dayforce-Inspired Top Bar */}
      <header className="h-12 bg-chrome text-white border-b border-black/20 px-5 flex items-center justify-between gap-6 shrink-0 print:hidden">
        {/* Zone 1: Brand Wordmark + Optional Custom Logo */}
        <button
          type="button"
          onClick={() => navigateTo(routeDefaultTab(user))}
          className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          {branding.logoDataUrl && (
            <img
              src={branding.logoDataUrl}
              alt={branding.portalName}
              className="h-7 w-auto max-w-[110px] object-contain bg-white/95 px-1.5 py-0.5"
            />
          )}
          <span>{branding.portalName}</span>
        </button>

        {/* Zone 2: Single-line Tabbed Operational Modules */}
        <nav className="flex items-center gap-4 overflow-x-auto h-full">
          {availableTabs.map((t) => {
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => navigateTo(t.id)}
                className={`h-full px-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-white text-white font-semibold'
                    : 'border-transparent text-slate-200/80 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Account Identity & Sign-Out */}
        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden lg:inline text-xs text-slate-200/90 whitespace-nowrap">
            {user.display_name} · {user.role_name}
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="px-3 py-1.5 bg-chrome-hover hover:bg-black/25 border border-white/25 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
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
              <strong>Impersonation Active:</strong> Viewing {branding.portalName} as{' '}
              <strong>{user.display_name}</strong> ({user.email} · {user.role_name}). Signed in by admin{' '}
              <span className="font-mono">{user.impersonated_by.display_name}</span>.
            </span>
          </div>
          <button
            type="button"
            disabled={impersonationBusy}
            onClick={() => void handleStopImpersonation()}
            className="px-3 py-1 bg-chrome hover:bg-chrome-hover text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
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
            onNavigate={(tab) => navigateTo(tab as TabId)}
          />
        )}
        {activeTab === 'self' && (
          <SelfServiceModule
            user={user}
            routeSubTab={routeState.selfSubTab}
            onChangeSubTab={(sub) => navigateTo('self', { selfSubTab: sub })}
          />
        )}
        {activeTab === 'time_benefits' && <TimeAndBenefitsModule user={user} />}
        {activeTab === 'recruiting' && (
          <RecruitingModule
            user={user}
            lookups={lookups}
            onLookupsChanged={refreshLookups}
            initialApplyJobId={intendedJobId}
            onConsumedInitialJob={() => setIntendedJobId(null)}
            onNavigate={(tab) => navigateTo(tab as TabId)}
          />
        )}
        {activeTab === 'directory' && (
          <DirectoryModule
            user={user}
            lookups={lookups}
            routeEmployeeId={routeState.directoryEmployeeId}
            onSelectEmployeeRoute={(empId) => navigateTo('directory', { employeeId: empId })}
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
            routeSubTab={routeState.adminSubTab}
            onChangeSubTab={(sub) => navigateTo('admin', { adminSubTab: sub })}
            onLookupsChanged={refreshLookups}
            onImpersonateUser={handleImpersonateUser}
          />
        )}
      </main>
    </div>
  );
}
