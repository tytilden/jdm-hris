import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  CheckSquare,
  Download,
  Eye,
  EyeOff,
  FileSignature,
  HeartHandshake,
  Square,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadVaultDocument, fileToBase64 } from '../lib/api.ts';
import { computeTenure } from '../lib/branding.ts';
import type {
  AuthUser,
  EmployeeRecord,
  EsignRequestRecord,
  PayrollItemRow,
  VaultDocument,
  WorkflowRecord,
} from '../types.ts';
import { SignaturePadModal } from './SignaturePadModal.tsx';
import { TimeAndBenefitsModule } from './TimeAndBenefitsModule.tsx';

interface SelfProfileResponse {
  employee: EmployeeRecord | null;
  associations: Array<{ id: string; association_label: string; target_label: string; notes: string }>;
  workflows: Array<
    Omit<WorkflowRecord, 'steps'> & {
      steps_json: string;
    }
  >;
  documents: VaultDocument[];
}

export type SelfSubTab = 'profile' | 'time-off' | 'benefits' | 'pay' | 'documents';

interface SelfServiceModuleProps {
  user: AuthUser;
  routeSubTab?: string | null;
  onChangeSubTab?: (sub: string) => void;
}

const VALID_SELF_TABS = new Set<SelfSubTab>(['profile', 'time-off', 'benefits', 'pay', 'documents']);

export function SelfServiceModule({ user, routeSubTab, onChangeSubTab }: SelfServiceModuleProps) {
  const initialTab: SelfSubTab =
    routeSubTab && VALID_SELF_TABS.has(routeSubTab as SelfSubTab) ? (routeSubTab as SelfSubTab) : 'profile';
  const [subTab, setSubTabState] = useState<SelfSubTab>(initialTab);

  useEffect(() => {
    if (routeSubTab && VALID_SELF_TABS.has(routeSubTab as SelfSubTab)) {
      setSubTabState(routeSubTab as SelfSubTab);
    } else if (routeSubTab === null) {
      setSubTabState('profile');
    }
  }, [routeSubTab]);

  const setSubTab = (next: SelfSubTab) => {
    setSubTabState(next);
    onChangeSubTab?.(next);
  };

  const [profile, setProfile] = useState<SelfProfileResponse | null>(null);
  const [paystubs, setPaystubs] = useState<PayrollItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Contact form
  const [personalEmail, setPersonalEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [postalCode, setPostalCode] = useState('');

  // Sensitive SSN & ACH form
  const [ssnInput, setSsnInput] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankRouting, setBankRouting] = useState('');
  const [bankAccount, setBankAccount] = useState('');
  const [bankType, setBankType] = useState<'checking' | 'savings'>('checking');
  const [revealedPii, setRevealedPii] = useState<{
    ssn: string | null;
    bank_name: string | null;
    bank_routing: string | null;
    bank_account: string | null;
  } | null>(null);

  // Vault upload
  const [docTitle, setDocTitle] = useState('');
  const [docCategory, setDocCategory] = useState('Tax / W-4');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [pendingEsign, setPendingEsign] = useState<EsignRequestRecord[]>([]);
  const [signingReq, setSigningReq] = useState<EsignRequestRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [profRes, stubsRes, esignRes] = await Promise.all([
        apiFetch<SelfProfileResponse>('/api/self/profile'),
        apiFetch<PayrollItemRow[]>('/api/payroll/my-paystubs'),
        apiFetch<EsignRequestRecord[]>('/api/esign/requests'),
      ]);
      setProfile(profRes);
      setPaystubs(stubsRes);
      setPendingEsign(
        esignRes.filter(
          (r) =>
            r.status === 'pending' &&
            (r.signer_user_id === user.id ||
              r.signer_email.toLowerCase() === user.email.toLowerCase() ||
              (r.employee_id !== null && r.employee_id === user.employee_id)),
        ),
      );
      if (profRes.employee) {
        setPersonalEmail(profRes.employee.personal_email || '');
        setPhone(profRes.employee.phone || '');
        setAddress(profRes.employee.address_line1 || '');
        setCity(profRes.employee.city || '');
        setStateCode(profRes.employee.state || '');
        setPostalCode(profRes.employee.postal_code || '');
        setBankName(profRes.employee.bank_name || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load self-service portal');
    } finally {
      setLoading(false);
    }
  }, [user.email, user.employee_id, user.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiFetch('/api/self/profile', {
        method: 'PUT',
        body: JSON.stringify({
          personal_email: personalEmail,
          phone,
          address_line1: address,
          city,
          state: stateCode,
          postal_code: postalCode,
        }),
      });
      setMessage('Personal contact record saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSensitive = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiFetch('/api/self/sensitive', {
        method: 'PUT',
        body: JSON.stringify({
          ssn: ssnInput.trim() || undefined,
          bank_name: bankName.trim() || undefined,
          bank_routing: bankRouting.trim() || undefined,
          bank_account: bankAccount.trim() || undefined,
          bank_account_type: bankType,
        }),
      });
      setSsnInput('');
      setBankRouting('');
      setBankAccount('');
      setMessage('Tax ID and direct deposit information encrypted and stored.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleReveal = async () => {
    if (revealedPii) {
      setRevealedPii(null);
      return;
    }
    try {
      const data = await apiFetch<{
        ssn: string | null;
        bank_name: string | null;
        bank_routing: string | null;
        bank_account: string | null;
      }>('/api/self/reveal-sensitive', { method: 'POST' });
      setRevealedPii(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reveal failed');
    }
  };

  const handleToggleStep = async (wfId: string, stepId: string, completed: boolean) => {
    setError(null);
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(wfId)}/steps/${encodeURIComponent(stepId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ completed }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Step update failed');
    }
  };

  const handleUploadDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docFile || !profile?.employee) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const contentBase64 = await fileToBase64(docFile);
      await apiFetch('/api/documents', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: profile.employee.id,
          title: docTitle || docFile.name,
          docCategory,
          originalFilename: docFile.name,
          mimeType: docFile.type || 'application/octet-stream',
          contentBase64,
        }),
      });
      setDocTitle('');
      setDocFile(null);
      setMessage('Document uploaded to your encrypted Vault.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <div className="bg-white border border-[#CBD5E1] p-6 text-xs text-[#4B5563]">Loading your employee portal...</div>;
  }

  const emp = profile?.employee;
  if (!emp) {
    return (
      <div className="bg-white border border-[#CBD5E1] p-6 text-xs text-[#4B5563]">
        Your login account (<span className="font-mono">{user.email}</span>) is not currently linked to an employee profile.
      </div>
    );
  }

  const initials = `${emp.first_name?.[0] || ''}${emp.last_name?.[0] || ''}`.toUpperCase() || 'EE';

  return (
    <div className="space-y-4">
      {/* Dayforce-Style Personal Header Strip + Section Rail */}
      <div className="bg-white border border-[#CBD5E1]">
        <div className="px-4 py-3.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 bg-chrome text-white font-display font-bold text-sm flex items-center justify-center shrink-0">
              {initials}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#111827]">
                {emp.first_name} {emp.last_name}
              </h2>
              <div className="text-xs text-[#4B5563] font-mono tabular-nums mt-0.5 truncate">
                {emp.employee_number} · {emp.job_title || 'Role Unassigned'} · {emp.department_name || 'No Department'} · Tenure: {computeTenure(emp.hire_date)}
              </div>
            </div>
          </div>
          <div className="text-xs text-[#4B5563] font-mono whitespace-nowrap shrink-0">
            {user.role_name} · {emp.employment_status}
          </div>
        </div>

        <div className="px-4 flex overflow-x-auto gap-5 text-xs">
          {(
            [
              { id: 'profile', label: 'Personal Info & Onboarding' },
              { id: 'time-off', label: 'Time Off & Balances' },
              { id: 'benefits', label: 'Benefits & Coverage' },
              { id: 'pay', label: `Pay, Tax & Direct Deposit (${paystubs.length})` },
              { id: 'documents', label: `Vault & E-Sign (${profile.documents.length + pendingEsign.length})` },
            ] as Array<{ id: SelfSubTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === tab.id ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {message && <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-xs text-emerald-900">{message}</div>}
      {error && <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900">{error}</div>}

      {subTab === 'time-off' && <TimeAndBenefitsModule user={user} initialSubTab="leave" />}
      {subTab === 'benefits' && <TimeAndBenefitsModule user={user} initialSubTab="benefits" />}

      {subTab === 'profile' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Contact Form */}
          <form onSubmit={handleSaveContact} className="lg:col-span-6 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#111827]">Personal Contact &amp; Mailing Address</h3>
              <button
                type="submit"
                disabled={busy}
                className="px-3 py-1 bg-accent hover:bg-accent-hover text-white text-xs font-semibold disabled:opacity-50"
              >
                Save Contact
              </button>
            </div>
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-medium text-[#374151] mb-1">Personal Email</label>
                <input
                  type="email"
                  value={personalEmail}
                  onChange={(e) => setPersonalEmail(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1] focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block font-medium text-[#374151] mb-1">Phone</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1] focus:outline-none focus:border-accent"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#374151] mb-1">Street Address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1] focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block font-medium text-[#374151] mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1] focus:outline-none focus:border-accent"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">State</label>
                  <input
                    type="text"
                    maxLength={2}
                    value={stateCode}
                    onChange={(e) => setStateCode(e.target.value.toUpperCase())}
                    placeholder="OR"
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono focus:outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Postal Code</label>
                  <input
                    type="text"
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono focus:outline-none focus:border-accent"
                  />
                </div>
              </div>
            </div>
          </form>

          {/* Right: Quick Links + Pending E-Sign + My Onboarding Checklists */}
          <div className="lg:col-span-6 space-y-4">
            <div className="bg-white border border-[#CBD5E1] p-4 grid grid-cols-2 gap-3 text-xs">
              <button
                type="button"
                onClick={() => setSubTab('time-off')}
                className="p-3 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-left flex items-center gap-2.5"
              >
                <Calendar className="w-4 h-4 text-accent shrink-0" />
                <div>
                  <div className="font-semibold text-[#111827]">Request Time Off</div>
                  <div className="text-[11px] text-[#4B5563]">Check accruals &amp; submit leave</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setSubTab('benefits')}
                className="p-3 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] text-left flex items-center gap-2.5"
              >
                <HeartHandshake className="w-4 h-4 text-accent shrink-0" />
                <div>
                  <div className="font-semibold text-[#111827]">Benefits &amp; Elections</div>
                  <div className="text-[11px] text-[#4B5563]">Review active plans &amp; deductions</div>
                </div>
              </button>
            </div>

            {pendingEsign.length > 0 && (
              <div className="bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-amber-50 border-b border-[#CBD5E1]">
                  <h3 className="text-xs font-semibold text-amber-950">
                    Documents Awaiting Your Signature ({pendingEsign.length})
                  </h3>
                </div>
                <div className="divide-y divide-[#E2E8F0]">
                  {pendingEsign.map((req) => (
                    <div key={req.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-semibold text-[#111827]">{req.title}</div>
                        <div className="font-mono text-[11px] text-[#4B5563]">
                          {req.doc_category} · Sent {req.created_at.slice(0, 10)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSigningReq(req)}
                        className="px-3 h-7 bg-accent hover:bg-accent-hover text-white font-semibold flex items-center gap-1 shrink-0"
                      >
                        <FileSignature className="w-3 h-3" />
                        <span>Sign</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1]">
                <h3 className="text-xs font-semibold text-[#111827]">My Onboarding &amp; Lifecycle Tasks</h3>
              </div>
              {profile.workflows.length === 0 ? (
                <div className="p-4 text-xs text-[#4B5563]">No active workflows assigned to your record.</div>
              ) : (
                <div className="divide-y divide-[#E2E8F0]">
                  {profile.workflows.map((wf) => {
                    const steps = JSON.parse(wf.steps_json || '[]') as Array<{
                      id: string;
                      title: string;
                      assigneeRole: string;
                      completed: boolean;
                    }>;
                    return (
                      <div key={wf.id} className="p-4 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[#111827]">{wf.title}</span>
                          <span className="font-mono text-[#4B5563] uppercase">{wf.status}</span>
                        </div>
                        <div className="space-y-1.5">
                          {steps.map((st) => {
                            const selfEditable = st.assigneeRole === 'candidate' || st.assigneeRole === 'employee';
                            return (
                              <button
                                key={st.id}
                                type="button"
                                disabled={!selfEditable}
                                onClick={() => handleToggleStep(wf.id, st.id, !st.completed)}
                                className="w-full text-left flex items-center gap-2 text-xs py-1 px-2 border border-[#E2E8F0] hover:bg-[#F6F8FA] disabled:opacity-60"
                              >
                                {st.completed ? (
                                  <CheckSquare className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                                ) : (
                                  <Square className="w-3.5 h-3.5 text-[#4B5563] shrink-0" />
                                )}
                                <span className={st.completed ? 'line-through text-[#4B5563]' : 'text-[#111827]'}>
                                  {st.title}
                                </span>
                                <span className="ml-auto font-mono text-[11px] text-[#4B5563]">{st.assigneeRole}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'pay' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={handleSaveSensitive} className="lg:col-span-6 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[#111827]">Tax ID (SSN) &amp; Direct Deposit</h3>
              <div className="flex items-center gap-2">
                {(emp.has_ssn || emp.has_bank_info) && (
                  <button
                    type="button"
                    onClick={handleToggleReveal}
                    className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-xs font-medium text-[#111827] flex items-center gap-1"
                  >
                    {revealedPii ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{revealedPii ? 'Mask' : 'Reveal Stored'}</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3 py-1 bg-accent hover:bg-accent-hover text-white text-xs font-semibold disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div className="p-2.5 bg-[#F6F8FA] border border-[#E2E8F0] font-mono tabular-nums flex flex-wrap gap-x-6 gap-y-1">
                <span>
                  SSN on file:{' '}
                  <strong className="text-[#111827]">
                    {revealedPii?.ssn || emp.ssn_masked || 'Not submitted'}
                  </strong>
                </span>
                <span>
                  Direct Deposit:{' '}
                  <strong className="text-[#111827]">
                    {revealedPii?.bank_account
                      ? `${revealedPii.bank_name} (${revealedPii.bank_routing} / ${revealedPii.bank_account})`
                      : emp.bank_account_masked
                        ? `${emp.bank_name || 'Account'} ${emp.bank_account_masked}`
                        : 'Not configured'}
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Update SSN (9 digits)</label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={ssnInput}
                    onChange={(e) => setSsnInput(e.target.value)}
                    placeholder="XXX-XX-XXXX"
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono focus:outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Bank Name</label>
                  <input
                    type="text"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    placeholder="e.g. Umpqua Bank"
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] focus:outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Routing Number (9 digits)</label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={bankRouting}
                    onChange={(e) => setBankRouting(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono focus:outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Account Number</label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={bankAccount}
                    onChange={(e) => setBankAccount(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono focus:outline-none focus:border-accent"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Account Type</label>
                  <select
                    value={bankType}
                    onChange={(e) => setBankType(e.target.value === 'savings' ? 'savings' : 'checking')}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white focus:outline-none focus:border-accent"
                  >
                    <option value="checking">Checking</option>
                    <option value="savings">Savings</option>
                  </select>
                </div>
              </div>
            </div>
          </form>

          <div className="lg:col-span-6 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1]">
              <h3 className="text-xs font-semibold text-[#111827]">Pay Statements</h3>
            </div>
            {paystubs.length === 0 ? (
              <div className="p-4 text-xs text-[#4B5563]">No approved or paid pay statements available yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Run</th>
                      <th className="py-2 px-3">Pay Date</th>
                      <th className="py-2 px-3 text-right">Gross</th>
                      <th className="py-2 px-3 text-right">Fed + FICA</th>
                      <th className="py-2 px-3 text-right">OR Taxes</th>
                      <th className="py-2 px-3 text-right">Net Pay</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                    {paystubs.map((s) => {
                      const fedFica = s.federal_tax + s.social_security_tax + s.medicare_tax;
                      const orTax = s.oregon_income_tax + s.oregon_transit_tax + s.oregon_paid_leave + s.oregon_wbf_tax;
                      return (
                        <tr key={s.id} className="hover:bg-[#F6F8FA]">
                          <td className="py-2 px-3">{s.run_number}</td>
                          <td className="py-2 px-3">{s.pay_date}</td>
                          <td className="py-2 px-3 text-right">${s.gross_pay.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right">${fedFica.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right">${orTax.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right font-semibold text-[#15803D]">${s.net_pay.toFixed(2)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'documents' && (
        <div className="space-y-4">
          {pendingEsign.length > 0 && (
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-amber-50 border-b border-[#CBD5E1]">
                <h3 className="text-xs font-semibold text-amber-950">
                  Documents Awaiting Your Electronic Signature ({pendingEsign.length})
                </h3>
              </div>
              <div className="divide-y divide-[#E2E8F0]">
                {pendingEsign.map((req) => (
                  <div key={req.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-[#111827]">{req.title}</div>
                      <div className="font-mono text-[11px] text-[#4B5563]">
                        {req.doc_category} · Sent {req.created_at.slice(0, 10)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSigningReq(req)}
                      className="px-3 h-7 bg-accent hover:bg-accent-hover text-white font-semibold flex items-center gap-1 shrink-0"
                    >
                      <FileSignature className="w-3 h-3" />
                      <span>Sign</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1]">
              <h3 className="text-xs font-semibold text-[#111827]">My Vault Documents</h3>
            </div>
            <form onSubmit={handleUploadDoc} className="p-4 border-b border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <input
                type="text"
                required
                placeholder="Document title (e.g. Signed W-4)"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="h-8 px-2.5 border border-[#CBD5E1] focus:outline-none focus:border-accent"
              />
              <select
                value={docCategory}
                onChange={(e) => setDocCategory(e.target.value)}
                className="h-8 px-2 border border-[#CBD5E1] bg-white focus:outline-none focus:border-accent"
              >
                <option value="Tax / W-4">Tax / W-4 / OR-W-4</option>
                <option value="I-9 Verification">I-9 Verification</option>
                <option value="Direct Deposit Form">Direct Deposit Form</option>
                <option value="Offer / Contract">Offer / Contract</option>
                <option value="Policy Acknowledgment">Policy Acknowledgment</option>
              </select>
              <div className="flex gap-2">
                <input
                  type="file"
                  required
                  onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                  className="w-full text-[11px] file:mr-2 file:py-1 file:px-2 file:border file:border-[#CBD5E1] file:bg-[#F6F8FA] file:text-xs"
                />
                <button
                  type="submit"
                  disabled={busy || !docFile}
                  className="px-3 h-8 bg-accent text-white font-semibold flex items-center gap-1 shrink-0 disabled:opacity-50"
                >
                  <Upload className="w-3 h-3" />
                  <span>Upload</span>
                </button>
              </div>
            </form>

            {profile.documents.length === 0 ? (
              <div className="p-4 text-xs text-[#4B5563]">No documents uploaded yet.</div>
            ) : (
              <div className="divide-y divide-[#E2E8F0]">
                {profile.documents.map((doc) => (
                  <div key={doc.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#111827] truncate">{doc.title}</div>
                      <div className="text-[#4B5563] font-mono">
                        {doc.doc_category} · {doc.verification_status} · {(doc.size_bytes / 1024).toFixed(1)} KB
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => downloadVaultDocument(doc.id, doc.original_filename)}
                      className="px-2.5 py-1 border border-[#CBD5E1] hover:bg-[#F6F8FA] flex items-center gap-1 shrink-0"
                    >
                      <Download className="w-3 h-3" />
                      <span>Download</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {signingReq && (
        <SignaturePadModal
          request={signingReq}
          defaultSignerName={user.display_name}
          onClose={() => setSigningReq(null)}
          onCompleted={() => {
            setSigningReq(null);
            setMessage('Document signed and sealed into the Vault.');
            void loadData();
          }}
        />
      )}
    </div>
  );
}
