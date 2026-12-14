import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Building2,
  CheckCircle2,
  Mail,
  MapPin,
  Search,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { apiFetch, setSessionToken } from '../lib/api.ts';
import { resolveBranding } from '../lib/branding.ts';
import type { AuthStatusResponse, AuthUser, JobPostingRecord } from '../types.ts';

interface PublicJobsPageProps {
  status: AuthStatusResponse;
  onAuthenticated: (user: AuthUser, intendedJobId?: string | null) => void;
  onSwitchToEmployeeLogin: () => void;
}

interface ApplicantRegisterResponse {
  verificationRequired?: boolean;
  email?: string;
  emailSent?: boolean;
  emailError?: string | null;
  token?: string;
  user?: AuthUser;
}

export function PublicJobsPage({ status, onAuthenticated, onSwitchToEmployeeLogin }: PublicJobsPageProps) {
  const [jobs, setJobs] = useState<JobPostingRecord[]>([]);
  const [companyName, setCompanyName] = useState('JDM Enterprise');
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  // Panel / View mode: 'board' | 'register' | 'signin' | 'verify_pending'
  const [panelMode, setPanelMode] = useState<'board' | 'register' | 'signin' | 'verify_pending'>('board');
  const [applyTargetJob, setApplyTargetJob] = useState<JobPostingRecord | null>(null);

  // Registration state
  const [regFirst, setRegFirst] = useState('');
  const [regLast, setRegLast] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');

  // Sign-in state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Email verification state
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState('');
  const [pendingEmailSent, setPendingEmailSent] = useState<boolean | null>(null);
  const [pendingEmailError, setPendingEmailError] = useState<string | null>(null);
  const [verifyingToken, setVerifyingToken] = useState(false);
  const [showResendBox, setShowResendBox] = useState(false);
  const [resendEmail, setResendEmail] = useState('');

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const res = await apiFetch<{ companyName: string; jobs: JobPostingRecord[] }>('/api/recruiting/public-jobs');
      const list = res.jobs || [];
      setCompanyName(res.companyName || 'JDM Enterprise');
      setJobs(list);
      if (list.length > 0) {
        setSelectedJobId((prev) => prev || list[0].id);
      }
    } catch {
      // ignore fetch error on public board
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // Auto-verify email if ?verify=<token> is present in the URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const verifyToken = params.get('verify');
    if (!verifyToken) return;

    let active = true;
    setVerifyingToken(true);
    setError(null);
    setMessage(null);

    apiFetch<{ ok: boolean; token: string; user: AuthUser }>('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token: verifyToken }),
    })
      .then((res) => {
        if (!active) return;
        window.history.replaceState({}, document.title, window.location.pathname);
        if (res.token && res.user) {
          setSessionToken(res.token);
          onAuthenticated(res.user, null);
        } else {
          setMessage('Email verified. You can now sign in.');
          setPanelMode('signin');
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to verify email address.');
        setPanelMode('signin');
        setShowResendBox(true);
      })
      .finally(() => {
        if (active) setVerifyingToken(false);
      });

    return () => {
      active = false;
    };
  }, [onAuthenticated]);

  const departmentOptions = useMemo(() => {
    const set = new Set<string>();
    for (const j of jobs) {
      if (j.department_name) set.add(j.department_name);
    }
    return Array.from(set).sort();
  }, [jobs]);

  const typeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const j of jobs) {
      if (j.employment_type) set.add(j.employment_type);
    }
    return Array.from(set).sort();
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      if (deptFilter && (job.department_name || '') !== deptFilter) return false;
      if (typeFilter && job.employment_type !== typeFilter) return false;
      if (!q) return true;
      return (
        job.title.toLowerCase().includes(q) ||
        job.req_number.toLowerCase().includes(q) ||
        (job.department_name || '').toLowerCase().includes(q) ||
        job.location.toLowerCase().includes(q) ||
        (job.summary || '').toLowerCase().includes(q)
      );
    });
  }, [jobs, search, deptFilter, typeFilter]);

  const activeJob = useMemo(() => {
    return filteredJobs.find((j) => j.id === selectedJobId) || filteredJobs[0] || null;
  }, [filteredJobs, selectedJobId]);

  const handleStartApply = (job: JobPostingRecord) => {
    setApplyTargetJob(job);
    setError(null);
    setMessage(null);
    setPanelMode('register');
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (regPassword.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<ApplicantRegisterResponse>('/api/auth/applicant-register', {
        method: 'POST',
        body: JSON.stringify({
          firstName: regFirst,
          lastName: regLast,
          email: regEmail,
          password: regPassword,
        }),
      });

      if (res.verificationRequired) {
        setPendingVerifyEmail(res.email || regEmail.trim().toLowerCase());
        setPendingEmailSent(Boolean(res.emailSent));
        setPendingEmailError(res.emailError || null);
        setResendEmail(res.email || regEmail.trim().toLowerCase());
        setPanelMode('verify_pending');
      } else if (res.token && res.user) {
        setSessionToken(res.token);
        onAuthenticated(res.user, applyTargetJob?.id || null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create applicant account');
    } finally {
      setBusy(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user, applyTargetJob?.id || null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid email or password';
      setError(msg);
      if (msg.toLowerCase().includes('verify your email')) {
        setShowResendBox(true);
        setResendEmail(loginEmail.trim());
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async (targetEmail: string) => {
    const clean = targetEmail.trim();
    if (!clean) {
      setError('Enter your email address to resend the verification link.');
      return;
    }
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: clean }),
      });
      setMessage(res.message || 'Verification link sent. Please check your inbox.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send verification email');
    } finally {
      setBusy(false);
    }
  };

  const verificationEnabled = Boolean(status.applicantPortal?.requireEmailVerification);
  const brand = resolveBranding(status.branding);

  return (
    <div className="min-h-screen bg-[#EDF1F5] flex flex-col">
      {/* Top Institutional Bar */}
      <header className="h-12 bg-chrome text-white border-b border-black/20 px-6 flex items-center justify-between gap-6 shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={() => {
              setPanelMode('board');
              setError(null);
              setMessage(null);
            }}
            className="flex items-center gap-2 text-sm font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            {brand.logoDataUrl && (
              <img
                src={brand.logoDataUrl}
                alt={brand.portalName}
                className="h-7 w-auto max-w-[110px] object-contain bg-white/95 px-1.5 py-0.5"
              />
            )}
            <span>{companyName || brand.portalName}</span>
          </button>
          <span className="text-xs text-slate-200 border-l border-white/25 pl-4 whitespace-nowrap shrink-0">
            Careers &amp; Open Positions
          </span>
        </div>

        <nav className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setPanelMode('board');
              setError(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              panelMode === 'board'
                ? 'bg-accent text-white'
                : 'text-slate-200 hover:text-white hover:bg-chrome-hover'
            }`}
          >
            Open Positions ({jobs.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setPanelMode('signin');
              setError(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              panelMode === 'signin'
                ? 'bg-[#1D4E89] text-white'
                : 'text-slate-200 hover:text-white hover:bg-[#1E3A61]'
            }`}
          >
            Applicant Sign-In
          </button>
          <button
            type="button"
            onClick={() => {
              setPanelMode('register');
              setError(null);
            }}
            className={`px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 border ${
              panelMode === 'register'
                ? 'bg-white text-[#162B49] border-white'
                : 'bg-[#1E3A61] hover:bg-[#274B7D] border-[#32598F] text-white'
            }`}
          >
            Create Account
          </button>
          <button
            type="button"
            onClick={onSwitchToEmployeeLogin}
            className="hidden sm:inline-flex px-2.5 py-1.5 text-[11px] text-slate-300 hover:text-white whitespace-nowrap shrink-0 ml-1"
          >
            Employee Portal
          </button>
        </nav>
      </header>

      <main className="flex-1 w-full max-w-[1280px] mx-auto p-4 md:p-6 space-y-4">
        {verifyingToken && (
          <div className="bg-white border border-[#CBD5E1] px-4 py-3 text-xs text-[#111827]">
            Confirming your email verification link...
          </div>
        )}

        {message && (
          <div className="bg-emerald-50 border border-emerald-300 px-4 py-2.5 text-xs text-emerald-950">
            {message}
          </div>
        )}
        {error && (
          <div role="alert" className="bg-red-50 border border-red-300 px-4 py-2.5 text-xs text-red-900">
            {error}
          </div>
        )}

        {panelMode === 'board' && (
          <div className="space-y-4">
            {/* Careers Intro & Search Strip */}
            <div className="bg-white border border-[#CBD5E1] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h1 className="text-base font-semibold text-[#111827]">Open Positions at {companyName}</h1>
                <p className="text-xs text-[#4B5563] mt-0.5">
                  Explore current openings, review job qualifications, and apply online with an applicant account.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#4B5563] absolute left-2.5 top-2.5" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search title, location, keyword..."
                    className="h-8 pl-8 pr-3 border border-[#CBD5E1] bg-white w-64 focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                {departmentOptions.length > 0 && (
                  <select
                    value={deptFilter}
                    onChange={(e) => setDeptFilter(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                  >
                    <option value="">All Departments</option>
                    {departmentOptions.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
                {typeOptions.length > 0 && (
                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                  >
                    <option value="">All Types</option>
                    {typeOptions.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {status.needsClaim && (
              <div className="bg-amber-50 border border-amber-300 px-4 py-3 text-xs text-amber-950 flex items-center justify-between gap-4">
                <span>This organization portal has not completed initial setup yet.</span>
                <button
                  type="button"
                  onClick={onSwitchToEmployeeLogin}
                  className="px-3 py-1 bg-[#162B49] text-white font-semibold shrink-0"
                >
                  Open System Setup
                </button>
              </div>
            )}

            {loadingJobs ? (
              <div className="bg-white border border-[#CBD5E1] p-6 text-xs text-[#4B5563]">
                Loading open positions...
              </div>
            ) : filteredJobs.length === 0 ? (
              <div className="bg-white border border-[#CBD5E1] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
                <div className="space-y-1">
                  <div className="font-semibold text-[#111827]">
                    {jobs.length === 0 ? 'No external positions are currently open' : 'No positions match your filters'}
                  </div>
                  <p className="text-[#4B5563]">
                    {jobs.length === 0
                      ? 'You can still create an applicant profile or sign in to update your contact details and check past applications.'
                      : 'Try clearing your search term or filter selections.'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {jobs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setDeptFilter('');
                        setTypeFilter('');
                      }}
                      className="px-3 h-8 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]"
                    >
                      Clear Filters
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPanelMode('register')}
                    className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold"
                  >
                    Create Applicant Account
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Left Column: Open Positions List */}
                <div className="lg:col-span-5 bg-white border border-[#CBD5E1] divide-y divide-[#E2E8F0]">
                  <div className="px-4 py-2 bg-[#F6F8FA] text-[11px] font-mono tabular-nums text-[#4B5563] flex items-center justify-between">
                    <span>
                      Showing {filteredJobs.length} of {jobs.length} position{jobs.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  {filteredJobs.map((job) => {
                    const isSelected = activeJob?.id === job.id;
                    return (
                      <button
                        key={job.id}
                        type="button"
                        onClick={() => setSelectedJobId(job.id)}
                        className={`w-full text-left p-4 transition-colors block ${
                          isSelected ? 'bg-[#EDF4FB] ring-1 ring-inset ring-accent' : 'hover:bg-[#F6F8FA]'
                        }`}
                      >
                        <div className="font-mono text-[11px] text-[#1D4E89] font-semibold">
                          {job.req_number} · {job.employment_type}
                        </div>
                        <div className="text-sm font-semibold text-[#111827] mt-0.5">{job.title}</div>
                        <div className="text-xs text-[#4B5563] mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                          <span>{job.department_name || 'General'}</span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3" />
                            {job.location}
                          </span>
                        </div>
                        {job.compensation_display && (
                          <div className="text-[11px] font-mono text-[#374151] mt-1">{job.compensation_display}</div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Right Column: Selected Position Details */}
                {activeJob && (
                  <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
                    <div className="px-5 py-4 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <div className="font-mono text-xs text-[#1D4E89] font-semibold">
                          {activeJob.req_number} · {activeJob.employment_type}
                        </div>
                        <h2 className="text-lg font-semibold text-[#111827] mt-0.5">{activeJob.title}</h2>
                        <div className="text-xs text-[#4B5563] mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span className="inline-flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5" />
                            {activeJob.department_name || 'General'}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5" />
                            {activeJob.location}
                          </span>
                          {activeJob.compensation_display && (
                            <span className="font-mono text-[#111827]">{activeJob.compensation_display}</span>
                          )}
                          {activeJob.closes_at && (
                            <span className="font-mono tabular-nums">Closes {activeJob.closes_at}</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleStartApply(activeJob)}
                        className="px-4 h-9 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
                      >
                        <Briefcase className="w-3.5 h-3.5" />
                        <span>Apply for Position</span>
                      </button>
                    </div>

                    <div className="p-5 space-y-4 text-xs text-[#374151] leading-relaxed">
                      {activeJob.summary && (
                        <div>
                          <h3 className="text-xs font-semibold text-[#111827] mb-1">Position Overview</h3>
                          <p className="whitespace-pre-wrap">{activeJob.summary}</p>
                        </div>
                      )}
                      {activeJob.responsibilities && (
                        <div>
                          <h3 className="text-xs font-semibold text-[#111827] mb-1">Key Responsibilities</h3>
                          <p className="whitespace-pre-wrap">{activeJob.responsibilities}</p>
                        </div>
                      )}
                      {activeJob.qualifications && (
                        <div>
                          <h3 className="text-xs font-semibold text-[#111827] mb-1">Qualifications</h3>
                          <p className="whitespace-pre-wrap">{activeJob.qualifications}</p>
                        </div>
                      )}

                      <div className="pt-4 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
                        <div className="text-[#4B5563]">
                          Already have an applicant account?{' '}
                          <button
                            type="button"
                            onClick={() => {
                              setApplyTargetJob(activeJob);
                              setPanelMode('signin');
                            }}
                            className="text-[#1D4E89] font-semibold hover:underline"
                          >
                            Sign in to apply
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleStartApply(activeJob)}
                          className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5"
                        >
                          <span>Start Application</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {panelMode === 'register' && (
          <div className="max-w-xl mx-auto bg-white border border-[#CBD5E1]">
            <div className="px-5 py-3 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#1D4E89]" />
                <h2 className="text-sm font-semibold text-[#111827]">Create Applicant Account</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPanelMode('board');
                  setError(null);
                }}
                className="text-xs text-[#1D4E89] hover:underline flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Open Positions</span>
              </button>
            </div>
            <form onSubmit={handleRegister} className="p-5 space-y-3 text-xs">
              {applyTargetJob && (
                <div className="p-3 bg-[#EDF1F5] border border-[#CBD5E1] text-[#111827]">
                  Applying for:{' '}
                  <span className="font-semibold">
                    {applyTargetJob.req_number} — {applyTargetJob.title}
                  </span>
                </div>
              )}
              <p className="text-[#4B5563]">
                Create your candidate profile to submit applications, upload resumes, and track your review progress.
                {verificationEnabled
                  ? ' You will be asked to confirm your email address via a verification link before signing in.'
                  : ''}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">First Name</label>
                  <input
                    type="text"
                    required
                    value={regFirst}
                    onChange={(e) => setRegFirst(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Last Name</label>
                  <input
                    type="text"
                    required
                    value={regLast}
                    onChange={(e) => setRegLast(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-[#374151] mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Password (min 10 characters)</label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Confirm Password</label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={regConfirmPassword}
                    onChange={(e) => setRegConfirmPassword(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-9 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{busy ? 'Creating Account...' : 'Create Applicant Account'}</span>
              </button>
              <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-[#4B5563]">
                <span>Already have an applicant account?</span>
                <button
                  type="button"
                  onClick={() => {
                    setPanelMode('signin');
                    setError(null);
                  }}
                  className="text-[#1D4E89] font-semibold hover:underline"
                >
                  Sign in here
                </button>
              </div>
            </form>
          </div>
        )}

        {panelMode === 'verify_pending' && (
          <div className="max-w-xl mx-auto bg-white border border-[#CBD5E1]">
            <div className="px-5 py-3 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center gap-2">
              <Mail className="w-4 h-4 text-[#1D4E89]" />
              <h2 className="text-sm font-semibold text-[#111827]">Confirm Your Email Address</h2>
            </div>
            <div className="p-5 space-y-3 text-xs text-[#374151]">
              <div className="p-3 bg-emerald-50 border border-emerald-300 text-emerald-950 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Applicant account created for {pendingVerifyEmail}</div>
                  <p className="mt-1">
                    {pendingEmailSent
                      ? 'We sent a verification link to your inbox. Open the link to verify your email and continue your application.'
                      : 'Email verification is required before signing in.'}
                  </p>
                </div>
              </div>

              {pendingEmailSent === false && (
                <div className="p-3 bg-amber-50 border border-amber-300 text-amber-950">
                  We could not automatically deliver the verification message
                  {pendingEmailError ? ` (${pendingEmailError})` : ''}. Please contact the hiring team or try resending
                  below once email service is available.
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleResendVerification(pendingVerifyEmail)}
                  className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
                >
                  {busy ? 'Sending...' : 'Resend Verification Email'}
                </button>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setLoginEmail(pendingVerifyEmail);
                      setPanelMode('signin');
                    }}
                    className="text-[#1D4E89] font-semibold hover:underline"
                  >
                    Go to Applicant Sign-In
                  </button>
                  <button
                    type="button"
                    onClick={() => setPanelMode('board')}
                    className="text-[#4B5563] hover:underline"
                  >
                    Return to Jobs
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {panelMode === 'signin' && (
          <div className="max-w-md mx-auto bg-white border border-[#CBD5E1]">
            <div className="px-5 py-3 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-[#1D4E89]" />
                <h2 className="text-sm font-semibold text-[#111827]">Applicant Sign-In</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPanelMode('board');
                  setError(null);
                }}
                className="text-xs text-[#1D4E89] hover:underline flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Open Positions</span>
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              {applyTargetJob && (
                <div className="p-3 bg-[#EDF1F5] border border-[#CBD5E1] text-[#111827]">
                  Sign in to apply for:{' '}
                  <span className="font-semibold">
                    {applyTargetJob.req_number} — {applyTargetJob.title}
                  </span>
                </div>
              )}

              <form onSubmit={handleSignIn} className="space-y-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    autoComplete="username"
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Password</label>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-9 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
                >
                  {busy ? 'Signing In...' : 'Sign In'}
                </button>
              </form>

              {(showResendBox || verificationEnabled) && (
                <div className="pt-3 border-t border-[#E2E8F0] space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowResendBox((v) => !v);
                      if (!resendEmail && loginEmail) setResendEmail(loginEmail);
                    }}
                    className="text-[#1D4E89] font-medium hover:underline"
                  >
                    Need a new email verification link?
                  </button>
                  {showResendBox && (
                    <div className="flex gap-2">
                      <input
                        type="email"
                        value={resendEmail}
                        onChange={(e) => setResendEmail(e.target.value)}
                        placeholder="applicant@email.com"
                        className="flex-1 h-8 px-2.5 border border-[#CBD5E1] bg-white"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleResendVerification(resendEmail)}
                        className="px-3 h-8 bg-[#162B49] hover:bg-[#1E3A61] text-white font-semibold disabled:opacity-50 shrink-0"
                      >
                        Resend
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-[#4B5563]">
                <span>First time applying?</span>
                <button
                  type="button"
                  onClick={() => {
                    setPanelMode('register');
                    setError(null);
                  }}
                  className="text-[#1D4E89] font-semibold hover:underline"
                >
                  Create applicant account
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
