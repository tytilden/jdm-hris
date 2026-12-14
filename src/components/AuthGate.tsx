import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  KeyRound,
  Search,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch, setSessionToken } from '../lib/api.ts';
import { resolveBranding } from '../lib/branding.ts';
import type { AuthStatusResponse, AuthUser, JobPostingRecord } from '../types.ts';

interface AuthGateProps {
  status: AuthStatusResponse;
  onAuthenticated: (user: AuthUser, intendedJobId?: string | null) => void;
  onOpenJobsPage?: () => void;
}

interface VerifiedInviteInfo {
  valid: boolean;
  email: string;
  display_name: string;
  role_name: string;
  expires_at: string;
}

function extractInviteToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://') || trimmed.includes('invite=')) {
      const url = trimmed.includes('://') ? new URL(trimmed) : new URL(trimmed, window.location.origin);
      const param = url.searchParams.get('invite');
      if (param) return param.trim();
    }
  } catch {
    // fall back to raw token string
  }
  return trimmed;
}

export function AuthGate({ status, onAuthenticated, onOpenJobsPage }: AuthGateProps) {
  const [pathway, setPathway] = useState<'employee' | 'careers'>('employee');
  const [employeeView, setEmployeeView] = useState<'signin' | 'activate'>('signin');
  const [careersView, setCareersView] = useState<'jobs' | 'signin' | 'register' | 'verify_pending'>('jobs');

  // First-run admin claim state
  const [claimName, setClaimName] = useState('');
  const [claimEmail, setClaimEmail] = useState('');
  const [claimPassword, setClaimPassword] = useState('');

  // Employee / Staff login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Invite link activation state
  const [inviteTokenInput, setInviteTokenInput] = useState('');
  const [verifiedInvite, setVerifiedInvite] = useState<VerifiedInviteInfo | null>(null);
  const [inviteDisplayName, setInviteDisplayName] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [inviteConfirmPassword, setInviteConfirmPassword] = useState('');
  const [verifyingInvite, setVerifyingInvite] = useState(false);

  // Applicant sign-in & registration state
  const [appLoginEmail, setAppLoginEmail] = useState('');
  const [appLoginPassword, setAppLoginPassword] = useState('');
  const [regFirst, setRegFirst] = useState('');
  const [regLast, setRegLast] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedJobTitle, setSelectedJobTitle] = useState<string | null>(null);
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState('');
  const [pendingEmailSent, setPendingEmailSent] = useState<boolean | null>(null);
  const [pendingEmailError, setPendingEmailError] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState('');
  const [showResendBox, setShowResendBox] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Public career board jobs
  const [publicJobs, setPublicJobs] = useState<JobPostingRecord[]>([]);
  const [publicCompany, setPublicCompany] = useState('JDM Enterprise');
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [jobSearch, setJobSearch] = useState('');
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [ssoConnecting, setSsoConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const verifyInviteToken = useCallback(async (rawTokenOrUrl: string) => {
    const token = extractInviteToken(rawTokenOrUrl);
    if (!token) {
      setError('Enter the activation link or token sent to your email.');
      return;
    }
    setError(null);
    setVerifyingInvite(true);
    try {
      const info = await apiFetch<VerifiedInviteInfo>(`/api/auth/invite/${encodeURIComponent(token)}`);
      setInviteTokenInput(token);
      setVerifiedInvite(info);
      setInviteDisplayName(info.display_name || '');
      setPathway('employee');
      setEmployeeView('activate');
    } catch (err) {
      setVerifiedInvite(null);
      setError(err instanceof Error ? err.message : 'Unable to verify invitation link.');
    } finally {
      setVerifyingInvite(false);
    }
  }, []);

  useEffect(() => {
    if (!status.needsClaim) {
      const params = new URLSearchParams(window.location.search);
      const inviteParam = params.get('invite');
      const verifyParam = params.get('verify');
      if (inviteParam) {
        setPathway('employee');
        setEmployeeView('activate');
        setInviteTokenInput(inviteParam);
        void verifyInviteToken(inviteParam);
      } else if (verifyParam) {
        setPathway('careers');
        setCareersView('signin');
        apiFetch<{ ok: boolean; token: string; user: AuthUser }>('/api/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({ token: verifyParam }),
        })
          .then((res) => {
            window.history.replaceState({}, document.title, window.location.pathname);
            if (res.token && res.user) {
              setSessionToken(res.token);
              onAuthenticated(res.user);
            }
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : 'Unable to verify email address.');
            setShowResendBox(true);
          });
      }

      setLoadingJobs(true);
      apiFetch<{ companyName: string; jobs: JobPostingRecord[] }>('/api/recruiting/public-jobs')
        .then((res) => {
          setPublicCompany(res.companyName || 'JDM Enterprise');
          setPublicJobs(res.jobs || []);
        })
        .catch(() => {
          // ignore unauthenticated board fetch errors
        })
        .finally(() => setLoadingJobs(false));
    }
  }, [status.needsClaim, verifyInviteToken]);

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setSsoConnecting(false);
        try {
          const next = await apiFetch<AuthStatusResponse>('/api/auth/status');
          if (next.authenticated && next.user) {
            onAuthenticated(next.user);
          } else {
            setError('Sign-in completed, but session cookies appear blocked by your browser.');
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to complete single sign-on');
        }
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setSsoConnecting(false);
        setError(String(event.data.error || 'Single sign-on failed'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPolling();
    };
  }, [onAuthenticated]);

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({
          displayName: claimName,
          email: claimEmail,
          password: claimPassword,
        }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize administrator');
    } finally {
      setBusy(false);
    }
  };

  const handleEmployeeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (invitePassword.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    if (invitePassword !== inviteConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/accept-invite', {
        method: 'POST',
        body: JSON.stringify({
          token: extractInviteToken(inviteTokenInput),
          displayName: inviteDisplayName,
          password: invitePassword,
        }),
      });
      if (window.location.search.includes('invite=')) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      setSessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to activate account');
    } finally {
      setBusy(false);
    }
  };

  const handleApplicantLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: appLoginEmail, password: appLoginPassword }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user, selectedJobId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid email or password';
      setError(msg);
      if (msg.toLowerCase().includes('verify your email')) {
        setShowResendBox(true);
        setResendEmail(appLoginEmail.trim());
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApplicantRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{
        verificationRequired?: boolean;
        email?: string;
        emailSent?: boolean;
        emailError?: string | null;
        token?: string;
        user?: AuthUser;
      }>('/api/auth/applicant-register', {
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
        setCareersView('verify_pending');
      } else if (res.token && res.user) {
        setSessionToken(res.token);
        onAuthenticated(res.user, selectedJobId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create applicant account');
    } finally {
      setBusy(false);
    }
  };

  const handleResendApplicantVerification = async (targetEmail: string) => {
    if (!targetEmail.trim()) return;
    setError(null);
    setInfoMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({ email: targetEmail.trim() }),
      });
      setInfoMessage(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send verification email');
    } finally {
      setBusy(false);
    }
  };

  const handleCompanySso = async () => {
    setError(null);
    setSsoConnecting(true);
    try {
      const { url } = await apiFetch<{ url: string }>('/api/auth/okta/url');
      const popup = window.open(url, 'jdm_sso_login', 'width=600,height=720');
      if (!popup) {
        setSsoConnecting(false);
        setError('Popup window was blocked. Please allow popups for this site to continue with SSO.');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setSsoConnecting(false);
        try {
          const next = await apiFetch<AuthStatusResponse>('/api/auth/status');
          if (next.authenticated && next.user) {
            onAuthenticated(next.user);
          }
        } catch {
          // ignore
        }
      }, 500);
    } catch (err) {
      setSsoConnecting(false);
      setError(err instanceof Error ? err.message : 'Unable to start single sign-on');
    }
  };

  const filteredPublicJobs = publicJobs.filter((job) => {
    if (!jobSearch.trim()) return true;
    const q = jobSearch.trim().toLowerCase();
    return (
      job.title.toLowerCase().includes(q) ||
      job.req_number.toLowerCase().includes(q) ||
      (job.department_name || '').toLowerCase().includes(q) ||
      job.location.toLowerCase().includes(q)
    );
  });

  const brand = resolveBranding(status.branding);

  return (
    <div className="min-h-screen bg-[#EDF1F5] flex flex-col">
      <header className="h-12 bg-chrome text-white border-b border-black/20 px-6 flex items-center justify-between gap-8">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          {brand.logoDataUrl && (
            <img
              src={brand.logoDataUrl}
              alt={brand.portalName}
              className="h-7 w-auto max-w-[110px] object-contain bg-white/95 px-1.5 py-0.5"
            />
          )}
          <span className="font-semibold tracking-tight text-sm">{brand.portalName}</span>
        </div>
        <span className="text-xs text-slate-200 whitespace-nowrap shrink-0">
          {publicCompany} · {brand.tagline}
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-[1040px] bg-white border border-[#CBD5E1] grid grid-cols-1 md:grid-cols-12">
          {/* Left Institutional Summary Rail */}
          <div className="md:col-span-4 bg-[#F6F8FA] border-b md:border-b-0 md:border-r border-[#CBD5E1] p-6 flex flex-col justify-between gap-6">
            <div>
              <p className="text-xs font-medium text-accent mb-2">{publicCompany}</p>
              <h1 className="text-xl font-semibold text-[#111827] leading-snug mb-3">
                {status.needsClaim
                  ? 'Initial System Setup'
                  : pathway === 'employee'
                    ? 'Employee & Staff Portal'
                    : 'Careers & Candidate Portal'}
              </h1>
              <p className="text-xs text-[#4B5563] leading-relaxed">
                {status.needsClaim
                  ? 'Create the primary administrator account to configure your organization, departments, pay schedules, and portal access.'
                  : pathway === 'employee'
                    ? 'Sign in to view your employee profile, pay statements, onboarding tasks, and company documents, or activate an invited account.'
                    : 'Explore open positions at our organization, create a candidate account, update your profile, and track submitted applications.'}
              </p>
            </div>

            <div className="border-t border-[#CBD5E1] pt-4 space-y-2.5 text-xs text-[#374151]">
              <div className="flex items-start gap-2">
                <Building2 className="w-3.5 h-3.5 text-[#1D4E89] mt-0.5 shrink-0" />
                <span>Pay statements, direct deposit, and tax withholdings</span>
              </div>
              <div className="flex items-start gap-2">
                <FileText className="w-3.5 h-3.5 text-[#1D4E89] mt-0.5 shrink-0" />
                <span>Onboarding checklists, forms, and document signing</span>
              </div>
              <div className="flex items-start gap-2">
                <Briefcase className="w-3.5 h-3.5 text-[#1D4E89] mt-0.5 shrink-0" />
                <span>Open positions, candidate profiles, and application status</span>
              </div>
            </div>
          </div>

          {/* Right Form & Pathway Panel */}
          <div className="md:col-span-8 p-6">
            {status.needsClaim ? (
              <form onSubmit={handleClaimAdmin} className="space-y-4">
                <div className="border-b border-[#E2E8F0] pb-2">
                  <h2 className="text-sm font-semibold text-[#111827]">Create Initial Administrator Account</h2>
                </div>
                {error && (
                  <div role="alert" className="p-2.5 text-xs bg-red-50 border border-red-200 text-red-800">
                    {error}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-[#374151] mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={claimName}
                    onChange={(e) => setClaimName(e.target.value)}
                    placeholder="Jordan Mercer"
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#374151] mb-1">Work Email</label>
                  <input
                    type="email"
                    required
                    value={claimEmail}
                    onChange={(e) => setClaimEmail(e.target.value)}
                    placeholder="admin@company.org"
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#374151] mb-1">
                    Password (minimum 10 characters)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    value={claimPassword}
                    onChange={(e) => setClaimPassword(e.target.value)}
                    className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-9 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  <span>{busy ? 'Creating Account...' : 'Create Administrator & Continue'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <div>
                {/* Two Primary Portal Pathways */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
                  <button
                    type="button"
                    onClick={() => {
                      setPathway('employee');
                      setError(null);
                    }}
                    className={`p-3.5 border text-left transition-colors ${
                      pathway === 'employee'
                        ? 'border-[#1D4E89] bg-[#EDF1F5]'
                        : 'border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-semibold text-[#111827] flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-[#1D4E89]" />
                        <span>Employees &amp; Staff</span>
                      </span>
                      {pathway === 'employee' && (
                        <span className="text-[11px] font-mono text-[#1D4E89] font-semibold">Selected</span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#4B5563]">
                      Sign in with your work credentials or activate an emailed onboarding link.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPathway('careers');
                      setError(null);
                    }}
                    className={`p-3.5 border text-left transition-colors ${
                      pathway === 'careers'
                        ? 'border-[#1D4E89] bg-[#EDF1F5]'
                        : 'border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-semibold text-[#111827] flex items-center gap-1.5">
                        <Briefcase className="w-3.5 h-3.5 text-[#1D4E89]" />
                        <span>Careers &amp; Applicants</span>
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[#1D4E89] font-semibold">
                        {publicJobs.length} Open
                      </span>
                    </div>
                    <p className="text-[11px] text-[#4B5563]">
                      Browse open jobs, create an applicant account, and manage your profile.
                    </p>
                  </button>
                </div>

                {infoMessage && (
                  <div className="mb-4 p-2.5 text-xs bg-emerald-50 border border-emerald-200 text-emerald-900">
                    {infoMessage}
                  </div>
                )}

                {error && (
                  <div role="alert" className="mb-4 p-2.5 text-xs bg-red-50 border border-red-200 text-red-800">
                    {error}
                  </div>
                )}

                {/* PATHWAY 1: EMPLOYEES & STAFF */}
                {pathway === 'employee' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between border-b border-[#CBD5E1] pb-2">
                      <div className="flex gap-4">
                        <button
                          type="button"
                          onClick={() => {
                            setEmployeeView('signin');
                            setError(null);
                          }}
                          className={`text-xs font-semibold pb-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                            employeeView === 'signin'
                              ? 'border-[#1D4E89] text-[#1D4E89]'
                              : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                          }`}
                        >
                          Employee Sign-In
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEmployeeView('activate');
                            setError(null);
                          }}
                          className={`text-xs font-semibold pb-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                            employeeView === 'activate'
                              ? 'border-[#1D4E89] text-[#1D4E89]'
                              : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                          }`}
                        >
                          Activate Account with Invite Link
                        </button>
                      </div>
                    </div>

                    {employeeView === 'signin' && (
                      <div className="space-y-4">
                        {status.okta.enabled && (
                          <div className="pb-4 border-b border-[#E2E8F0]">
                            <button
                              type="button"
                              onClick={handleCompanySso}
                              disabled={ssoConnecting}
                              className="w-full h-9 px-4 bg-[#162B49] hover:bg-[#1E3A61] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>{ssoConnecting ? 'Connecting to Company SSO...' : 'Sign In with Company SSO'}</span>
                            </button>
                          </div>
                        )}

                        <form onSubmit={handleEmployeeLogin} className="space-y-3">
                          <div>
                            <label className="block text-xs font-medium text-[#374151] mb-1">Work Email</label>
                            <input
                              type="email"
                              required
                              autoComplete="username"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#374151] mb-1">Password</label>
                            <input
                              type="password"
                              required
                              autoComplete="current-password"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full h-9 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold transition-colors disabled:opacity-50"
                          >
                            {busy ? 'Signing In...' : 'Sign In'}
                          </button>
                        </form>

                        <div className="pt-2 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-xs text-[#4B5563]">
                          <span>New hire or staff member with an invitation email?</span>
                          <button
                            type="button"
                            onClick={() => {
                              setEmployeeView('activate');
                              setError(null);
                            }}
                            className="text-[#1D4E89] font-semibold hover:underline"
                          >
                            Activate invited account
                          </button>
                        </div>
                      </div>
                    )}

                    {employeeView === 'activate' && (
                      <div className="space-y-3">
                        <p className="text-xs text-[#4B5563]">
                          Employee and new-hire accounts are created via a secure setup link sent by HR. Paste your
                          invitation link or token below to set your password.
                        </p>

                        {!verifiedInvite ? (
                          <div className="space-y-3">
                            <div>
                              <label className="block text-xs font-medium text-[#374151] mb-1">
                                Activation Link or Token
                              </label>
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  value={inviteTokenInput}
                                  onChange={(e) => setInviteTokenInput(e.target.value)}
                                  placeholder="Paste full link or token..."
                                  className="flex-1 h-9 px-2.5 text-xs font-mono border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                                />
                                <button
                                  type="button"
                                  disabled={verifyingInvite || !inviteTokenInput.trim()}
                                  onClick={() => verifyInviteToken(inviteTokenInput)}
                                  className="px-4 h-9 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold disabled:opacity-50 shrink-0"
                                >
                                  {verifyingInvite ? 'Checking...' : 'Verify Link'}
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <form onSubmit={handleAcceptInvite} className="space-y-3">
                            <div className="p-3 bg-emerald-50 border border-emerald-300 text-xs text-emerald-950 flex items-start justify-between gap-3">
                              <div className="space-y-0.5">
                                <div className="font-semibold flex items-center gap-1.5">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                  <span>Invitation Verified</span>
                                </div>
                                <div className="font-mono text-[11px]">
                                  {verifiedInvite.email} · {verifiedInvite.role_name} · Expires{' '}
                                  {verifiedInvite.expires_at.slice(0, 10)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setVerifiedInvite(null);
                                  setInviteTokenInput('');
                                  setError(null);
                                }}
                                className="text-[11px] text-[#1D4E89] hover:underline shrink-0"
                              >
                                Change link
                              </button>
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-[#374151] mb-1">Display Name</label>
                              <input
                                type="text"
                                required
                                value={inviteDisplayName}
                                onChange={(e) => setInviteDisplayName(e.target.value)}
                                className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                              />
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs font-medium text-[#374151] mb-1">
                                  Choose Password (min 10 chars)
                                </label>
                                <input
                                  type="password"
                                  required
                                  minLength={10}
                                  value={invitePassword}
                                  onChange={(e) => setInvitePassword(e.target.value)}
                                  className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-[#374151] mb-1">
                                  Confirm Password
                                </label>
                                <input
                                  type="password"
                                  required
                                  minLength={10}
                                  value={inviteConfirmPassword}
                                  onChange={(e) => setInviteConfirmPassword(e.target.value)}
                                  className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                                />
                              </div>
                            </div>
                            <button
                              type="submit"
                              disabled={busy}
                              className="w-full h-9 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>{busy ? 'Activating Account...' : 'Set Password & Sign In'}</span>
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* PATHWAY 2: CAREERS & APPLICANTS */}
                {pathway === 'careers' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2 border-b border-[#CBD5E1]">
                      <div className="flex overflow-x-auto">
                        <button
                          type="button"
                          onClick={() => {
                            setCareersView('jobs');
                            setError(null);
                          }}
                          className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                            careersView === 'jobs'
                              ? 'border-[#1D4E89] text-[#1D4E89]'
                              : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                          }`}
                        >
                          Open Positions ({publicJobs.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCareersView('register');
                            setError(null);
                          }}
                          className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                            careersView === 'register'
                              ? 'border-[#1D4E89] text-[#1D4E89]'
                              : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                          }`}
                        >
                          Create Applicant Account
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCareersView('signin');
                            setError(null);
                          }}
                          className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                            careersView === 'signin'
                              ? 'border-[#1D4E89] text-[#1D4E89]'
                              : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                          }`}
                        >
                          Applicant Sign-In
                        </button>
                      </div>
                      {onOpenJobsPage && (
                        <button
                          type="button"
                          onClick={onOpenJobsPage}
                          className="text-[11px] font-semibold text-[#1D4E89] hover:underline whitespace-nowrap shrink-0 pb-1"
                        >
                          Open /jobs Board →
                        </button>
                      )}
                    </div>

                    {careersView === 'jobs' && (
                      <div className="space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="relative flex-1 min-w-[200px]">
                            <Search className="w-3.5 h-3.5 text-[#4B5563] absolute left-2.5 top-2.5" />
                            <input
                              type="text"
                              value={jobSearch}
                              onChange={(e) => setJobSearch(e.target.value)}
                              placeholder="Search title, department, or location..."
                              className="w-full h-8 pl-8 pr-3 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-[#4B5563]">
                            {filteredPublicJobs.length} opening{filteredPublicJobs.length === 1 ? '' : 's'}
                          </span>
                        </div>

                        {loadingJobs ? (
                          <div className="text-[#4B5563] py-4">Loading open positions...</div>
                        ) : filteredPublicJobs.length === 0 ? (
                          <div className="p-4 bg-[#F6F8FA] border border-[#E2E8F0] text-[#4B5563]">
                            {publicJobs.length === 0
                              ? 'No external openings are currently posted. You can still create an applicant account or sign in to update your profile.'
                              : 'No positions match your search filter.'}
                          </div>
                        ) : (
                          <div className="divide-y divide-[#E2E8F0] border border-[#CBD5E1] max-h-80 overflow-y-auto">
                            {filteredPublicJobs.map((job) => {
                              const isExpanded = expandedJobId === job.id;
                              return (
                                <div key={job.id} className="p-3.5 space-y-2">
                                  <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="min-w-0 flex-1">
                                      <div className="font-mono text-[11px] text-[#1D4E89] font-semibold">
                                        {job.req_number} · {job.employment_type}
                                      </div>
                                      <div className="font-semibold text-sm text-[#111827]">{job.title}</div>
                                      <div className="text-[#4B5563]">
                                        {job.department_name || 'General'} · {job.location}
                                        {job.compensation_display ? ` · ${job.compensation_display}` : ''}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => setExpandedJobId(isExpanded ? null : job.id)}
                                        className="px-2.5 h-8 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] text-[#111827] flex items-center gap-1"
                                      >
                                        <span>{isExpanded ? 'Hide' : 'Details'}</span>
                                        {isExpanded ? (
                                          <ChevronUp className="w-3.5 h-3.5" />
                                        ) : (
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedJobId(job.id);
                                          setSelectedJobTitle(`${job.req_number} — ${job.title}`);
                                          setCareersView('register');
                                        }}
                                        className="px-3 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5"
                                      >
                                        <Briefcase className="w-3.5 h-3.5" />
                                        <span>Apply</span>
                                      </button>
                                    </div>
                                  </div>
                                  {!isExpanded && job.summary && (
                                    <p className="text-[#374151] line-clamp-2">{job.summary}</p>
                                  )}
                                  {isExpanded && (
                                    <div className="pt-2 border-t border-[#E2E8F0] space-y-2 text-[#374151]">
                                      {job.summary && (
                                        <div>
                                          <div className="font-semibold text-[#111827]">Overview</div>
                                          <p className="whitespace-pre-wrap">{job.summary}</p>
                                        </div>
                                      )}
                                      {job.responsibilities && (
                                        <div>
                                          <div className="font-semibold text-[#111827]">Responsibilities</div>
                                          <p className="whitespace-pre-wrap">{job.responsibilities}</p>
                                        </div>
                                      )}
                                      {job.qualifications && (
                                        <div>
                                          <div className="font-semibold text-[#111827]">Qualifications</div>
                                          <p className="whitespace-pre-wrap">{job.qualifications}</p>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {careersView === 'register' && (
                      <form onSubmit={handleApplicantRegister} className="space-y-3">
                        <p className="text-xs text-[#4B5563]">
                          Create a candidate account to apply for open positions, upload your resume, and manage your
                          profile.
                          {selectedJobTitle ? (
                            <span className="block mt-1 font-medium text-[#1D4E89]">
                              Applying for: {selectedJobTitle}
                            </span>
                          ) : null}
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-[#374151] mb-1">First Name</label>
                            <input
                              type="text"
                              required
                              value={regFirst}
                              onChange={(e) => setRegFirst(e.target.value)}
                              className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#374151] mb-1">Last Name</label>
                            <input
                              type="text"
                              required
                              value={regLast}
                              onChange={(e) => setRegLast(e.target.value)}
                              className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-[#374151] mb-1">Email Address</label>
                            <input
                              type="email"
                              required
                              value={regEmail}
                              onChange={(e) => setRegEmail(e.target.value)}
                              className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#374151] mb-1">
                              Password (min 10 chars)
                            </label>
                            <input
                              type="password"
                              required
                              minLength={10}
                              value={regPassword}
                              onChange={(e) => setRegPassword(e.target.value)}
                              className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] focus:outline-none focus:border-[#1D4E89]"
                            />
                          </div>
                        </div>
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full h-9 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>{busy ? 'Creating Account...' : 'Create Applicant Account & Continue'}</span>
                        </button>
                        <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#4B5563]">
                          <span>Already created an applicant account?</span>
                          <button
                            type="button"
                            onClick={() => {
                              setCareersView('signin');
                              setError(null);
                            }}
                            className="text-[#1D4E89] font-semibold hover:underline"
                          >
                            Sign in to your applicant profile
                          </button>
                        </div>
                      </form>
                    )}

                    {careersView === 'verify_pending' && (
                      <div className="space-y-3 text-xs">
                        <div className="p-3 bg-emerald-50 border border-emerald-300 text-emerald-950">
                          <div className="font-semibold">Applicant account created for {pendingVerifyEmail}</div>
                          <p className="mt-1">
                            {pendingEmailSent
                              ? 'We emailed a verification link to your address. Click that link before signing in.'
                              : 'Email verification is required before signing in.'}
                          </p>
                        </div>
                        {pendingEmailSent === false && (
                          <div className="p-3 bg-amber-50 border border-amber-300 text-amber-950">
                            Verification email could not be sent automatically
                            {pendingEmailError ? ` (${pendingEmailError})` : ''}. Contact HR or try resending once
                            email delivery is configured.
                          </div>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleResendApplicantVerification(pendingVerifyEmail)}
                            className="px-3 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
                          >
                            {busy ? 'Sending...' : 'Resend Verification Email'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAppLoginEmail(pendingVerifyEmail);
                              setCareersView('signin');
                            }}
                            className="text-[#1D4E89] font-semibold hover:underline"
                          >
                            Go to Applicant Sign-In
                          </button>
                        </div>
                      </div>
                    )}

                    {careersView === 'signin' && (
                      <form onSubmit={handleApplicantLogin} className="space-y-3">
                        <p className="text-xs text-[#4B5563]">
                          Sign in to update your candidate profile, check application progress, or apply for new
                          openings.
                        </p>
                        <div>
                          <label className="block text-xs font-medium text-[#374151] mb-1">Applicant Email</label>
                          <input
                            type="email"
                            required
                            autoComplete="username"
                            value={appLoginEmail}
                            onChange={(e) => setAppLoginEmail(e.target.value)}
                            className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#374151] mb-1">Password</label>
                          <input
                            type="password"
                            required
                            autoComplete="current-password"
                            value={appLoginPassword}
                            onChange={(e) => setAppLoginPassword(e.target.value)}
                            className="w-full h-9 px-2.5 text-sm border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full h-9 px-4 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold transition-colors disabled:opacity-50"
                        >
                          {busy ? 'Signing In...' : 'Sign In as Applicant'}
                        </button>
                        {(showResendBox || status.applicantPortal?.requireEmailVerification) && (
                          <div className="pt-2 border-t border-[#E2E8F0] space-y-2 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setShowResendBox((v) => !v);
                                if (!resendEmail && appLoginEmail) setResendEmail(appLoginEmail);
                              }}
                              className="text-[#1D4E89] font-medium hover:underline"
                            >
                              Need a new verification email?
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
                                  onClick={() => handleResendApplicantVerification(resendEmail)}
                                  className="px-3 h-8 bg-[#162B49] text-white font-semibold disabled:opacity-50"
                                >
                                  Resend
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#4B5563]">
                          <span>New to our careers portal?</span>
                          <button
                            type="button"
                            onClick={() => {
                              setCareersView('register');
                              setError(null);
                            }}
                            className="text-[#1D4E89] font-semibold hover:underline"
                          >
                            Create an applicant account
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
