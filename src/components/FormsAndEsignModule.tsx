import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSignature,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch, downloadVaultDocument } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type {
  AuthUser,
  CustomFormRecord,
  EmployeeRecord,
  EsignRequestRecord,
  FormSubmissionRecord,
  LookupsData,
} from '../types.ts';
import { CustomFormRenderer } from './CustomFormRenderer.tsx';
import type { SignaturePayload } from './SignatureCapture.tsx';
import { EsignCertificateModal, SignaturePadModal } from './SignaturePadModal.tsx';

interface FormsAndEsignModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
}

export function FormsAndEsignModule({ user, lookups }: FormsAndEsignModuleProps) {
  const canManageEsign =
    user.permissions.includes('esign:manage') ||
    user.permissions.includes('vault:verify') ||
    user.permissions.includes('admin:config');
  const canApproveForms =
    user.permissions.includes('forms:manage') ||
    user.permissions.includes('directory:write') ||
    user.permissions.includes('admin:config');

  const [subTab, setSubTab] = useState<'esign' | 'forms' | 'submissions'>('esign');
  const [esignList, setEsignList] = useState<EsignRequestRecord[]>([]);
  const [submissions, setSubmissions] = useState<FormSubmissionRecord[]>([]);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMessage(null);
    setError(null);
  }, [subTab]);

  // Signing & viewing modals
  const [signingReq, setSigningReq] = useState<EsignRequestRecord | null>(null);
  const [certReq, setCertReq] = useState<EsignRequestRecord | null>(null);
  const [inspectSubmission, setInspectSubmission] = useState<FormSubmissionRecord | null>(null);

  // Fill form modal
  const [activeForm, setActiveForm] = useState<CustomFormRecord | null>(null);
  const [formAnswers, setFormAnswers] = useState<Record<string, unknown>>({});
  const [formSig, setFormSig] = useState<SignaturePayload>({
    signature_mode: 'draw',
    signed_name: user.display_name,
    signature_data_url: '',
    consent_accepted: false,
  });
  const [submittingForm, setSubmittingForm] = useState(false);

  // Send new E-Sign request modal
  const [showSendModal, setShowSendModal] = useState(false);
  const [sendEmpId, setSendEmpId] = useState('');
  const [sendLetterTplId, setSendLetterTplId] = useState('');
  const [sendSignerName, setSendSignerName] = useState('');
  const [sendSignerEmail, setSendSignerEmail] = useState('');
  const [sendTitle, setSendTitle] = useState('');
  const [sendCategory, setSendCategory] = useState('Policy Acknowledgment');
  const [sendDocText, setSendDocText] = useState('');
  const [sendingReq, setSendingReq] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [reqs, subs] = await Promise.all([
        apiFetch<EsignRequestRecord[]>('/api/esign/requests'),
        apiFetch<FormSubmissionRecord[]>('/api/form-submissions'),
      ]);
      setEsignList(reqs);
      setSubmissions(subs);
      if (user.permissions.includes('directory:read')) {
        const emps = await apiFetch<EmployeeRecord[]>('/api/employees');
        setEmployees(emps);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load forms & signatures');
    } finally {
      setLoading(false);
    }
  }, [user.permissions]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEscapeKey(() => setShowSendModal(false), showSendModal);
  useEscapeKey(() => setActiveForm(null), Boolean(activeForm));
  useEscapeKey(() => setInspectSubmission(null), Boolean(inspectSubmission));

  const handleLoadLetterIntoSend = async (empId: string, tplId: string) => {
    if (!empId || !tplId) return;
    try {
      const res = await apiFetch<{ title: string; doc_category: string; rendered_text: string }>('/api/letters/render', {
        method: 'POST',
        body: JSON.stringify({ employee_id: empId, template_id: tplId }),
      });
      setSendTitle(res.title);
      setSendCategory(res.doc_category);
      setSendDocText(res.rendered_text);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to merge letter template');
    }
  };

  const handleSendEsignRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSendingReq(true);
    try {
      await apiFetch('/api/esign/requests', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: sendEmpId || undefined,
          letter_template_id: sendLetterTplId || undefined,
          signer_name: sendSignerName || undefined,
          signer_email: sendSignerEmail || undefined,
          title: sendTitle,
          doc_category: sendCategory,
          document_text: sendDocText,
        }),
      });
      setShowSendModal(false);
      setSendTitle('');
      setSendDocText('');
      setSendSignerName('');
      setSendSignerEmail('');
      setSendEmpId('');
      setSendLetterTplId('');
      setMessage('E-signature request dispatched to recipient.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send signature request');
    } finally {
      setSendingReq(false);
    }
  };

  const handleVoidRequest = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/api/esign/requests/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setMessage('Signature request voided.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to void request');
    }
  };

  const openFillForm = (form: CustomFormRecord) => {
    setActiveForm(form);
    setFormAnswers({});
    setFormSig({
      signature_mode: 'draw',
      signed_name: user.display_name,
      signature_data_url: '',
      consent_accepted: false,
    });
    setError(null);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeForm) return;
    setError(null);
    setMessage(null);
    if (
      activeForm.requires_signature &&
      (!formSig.signed_name.trim() || !formSig.signature_data_url || !formSig.consent_accepted)
    ) {
      setError('Electronic signature and consent are required to submit this form.');
      return;
    }
    setSubmittingForm(true);
    try {
      const res = await apiFetch<{ id: string; workflow_id: string | null }>(
        `/api/forms/${encodeURIComponent(activeForm.id)}/submit`,
        {
          method: 'POST',
          body: JSON.stringify({
            answers: formAnswers,
            ...(activeForm.requires_signature ? formSig : {}),
          }),
        },
      );
      setActiveForm(null);
      setMessage(
        res.workflow_id
          ? 'Form submitted and approval workflow launched.'
          : 'Form submitted successfully.',
      );
      setSubTab('submissions');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Form submission failed');
    } finally {
      setSubmittingForm(false);
    }
  };

  const handleUpdateSubmissionStatus = async (subId: string, status: string) => {
    try {
      await apiFetch(`/api/form-submissions/${encodeURIComponent(subId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update submission status');
    }
  };

  const pendingMySignatures = esignList.filter(
    (r) =>
      r.status === 'pending' &&
      (r.signer_user_id === user.id ||
        r.signer_email.toLowerCase() === user.email.toLowerCase() ||
        (r.employee_id !== null && r.employee_id === user.employee_id)),
  );

  return (
    <div className="space-y-4 text-xs">
      <div className="bg-white border border-[#CBD5E1] px-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubTab('esign')}
            className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
              subTab === 'esign' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
            }`}
          >
            E-Signatures ({esignList.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('forms')}
            className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
              subTab === 'forms' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
            }`}
          >
            HR Forms &amp; Acknowledgments ({lookups?.customForms.length || 0})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('submissions')}
            className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
              subTab === 'submissions' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
            }`}
          >
            Form Submissions ({submissions.length})
          </button>
        </div>

        {canManageEsign && (
          <button
            type="button"
            onClick={() => setShowSendModal(true)}
            className="h-7 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Send Signature Request</span>
          </button>
        )}
      </div>

      {message && (
        <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-emerald-900 flex items-center justify-between gap-2">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="text-emerald-700 hover:text-emerald-900" aria-label="Dismiss message">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-300 px-4 py-2 text-red-900 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-700 hover:text-red-900" aria-label="Dismiss error">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {subTab === 'esign' && (
        <div className="space-y-4">
          {pendingMySignatures.length > 0 && (
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-amber-50 border-b border-[#CBD5E1] font-semibold text-amber-950">
                Action Required: Pending Your Electronic Signature ({pendingMySignatures.length})
              </div>
              <div className="divide-y divide-[#E2E8F0]">
                {pendingMySignatures.map((req) => (
                  <div key={req.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-[#111827]">{req.title}</div>
                      <div className="font-mono text-[11px] text-[#4B5563]">
                        {req.doc_category} · Requested {req.created_at.slice(0, 10)}
                        {req.requested_by_email ? ` by ${req.requested_by_email}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSigningReq(req)}
                      className="px-3.5 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5"
                    >
                      <FileSignature className="w-3.5 h-3.5" />
                      <span>Review &amp; Sign</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
              Electronic Signature Ledger
            </div>
            {loading ? (
              <div className="p-6 text-[#4B5563]">Loading electronic signature records...</div>
            ) : esignList.length === 0 ? (
              <div className="p-6 text-[#4B5563]">No signature requests found.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Document</th>
                      <th className="py-2 px-3">Recipient</th>
                      <th className="py-2 px-3">Category</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3">Signed At</th>
                      <th className="py-2 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {esignList.map((req) => {
                      const canISign =
                        req.status === 'pending' &&
                        (req.signer_user_id === user.id ||
                          req.signer_email.toLowerCase() === user.email.toLowerCase() ||
                          (req.employee_id !== null && req.employee_id === user.employee_id));
                      return (
                        <tr key={req.id} className="hover:bg-[#F6F8FA]">
                          <td className="py-2 px-3">
                            <div className="font-semibold text-[#111827]">{req.title}</div>
                            <div className="font-mono text-[11px] text-[#4B5563]">{req.id}</div>
                          </td>
                          <td className="py-2 px-3">
                            <div>{req.signer_name}</div>
                            <div className="font-mono text-[11px] text-[#4B5563]">{req.signer_email}</div>
                          </td>
                          <td className="py-2 px-3">{req.doc_category}</td>
                          <td className="py-2 px-3 font-mono uppercase font-semibold">
                            <span
                              className={
                                req.status === 'signed'
                                  ? 'text-[#15803D]'
                                  : req.status === 'pending'
                                    ? 'text-[#B45309]'
                                    : 'text-[#B91C1C]'
                              }
                            >
                              {req.status}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-[#4B5563]">
                            {req.signed_at ? req.signed_at.slice(0, 16).replace('T', ' ') : '—'}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                            {canISign && (
                              <button
                                type="button"
                                onClick={() => setSigningReq(req)}
                                className="px-2.5 py-1 bg-[#1D4E89] text-white font-semibold"
                              >
                                Sign
                              </button>
                            )}
                            {req.status === 'signed' && (
                              <button
                                type="button"
                                onClick={() => setCertReq(req)}
                                className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] inline-flex items-center gap-1"
                              >
                                <ShieldCheck className="w-3 h-3 text-[#15803D]" />
                                <span>Verify &amp; Print</span>
                              </button>
                            )}
                            {req.vault_document_id && user.permissions.includes('vault:read') && (
                              <button
                                type="button"
                                onClick={() =>
                                  downloadVaultDocument(req.vault_document_id!, `${req.id}-signed.txt`)
                                }
                                className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] inline-flex items-center gap-1"
                              >
                                <Download className="w-3 h-3" />
                                <span>Vault Copy</span>
                              </button>
                            )}
                            {canManageEsign && req.status === 'pending' && (
                              <button
                                type="button"
                                onClick={() => handleVoidRequest(req.id)}
                                className="p-1 text-[#4B5563] hover:text-red-700"
                                title="Void request"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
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

      {subTab === 'forms' && (
        <div className="bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
            <span className="font-semibold text-[#111827]">Available Custom Forms &amp; Acknowledgments</span>
            <span className="font-mono text-[11px] text-[#4B5563]">
              Configure forms under Admin → Custom Form Builder
            </span>
          </div>
          {!lookups?.customForms || lookups.customForms.length === 0 ? (
            <div className="p-6 text-[#4B5563]">No active custom forms are configured.</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 p-4">
              {lookups.customForms.map((form) => (
                <div key={form.id} className="border border-[#CBD5E1] p-4 flex flex-col justify-between gap-3">
                  <div>
                    <div className="font-mono text-[11px] text-[#1D4E89] font-semibold">
                      {form.code} · {form.form_type.replace('_', ' ')}
                    </div>
                    <div className="font-semibold text-sm text-[#111827] mt-0.5">{form.name}</div>
                    {form.description && <p className="text-[#4B5563] mt-1">{form.description}</p>}
                    <div className="font-mono text-[11px] text-[#4B5563] mt-2">
                      {form.fields.filter((f) => f.type !== 'section_header').length} fields
                      {form.requires_signature ? ' · Requires E-Signature' : ''}
                      {form.workflow_template_id ? ' · Triggers Approval Workflow' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openFillForm(form)}
                    className="h-8 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center justify-center gap-1.5"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" />
                    <span>Open &amp; Complete Form</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'submissions' && (
        <div className="bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
            Form Submission Records
          </div>
          {submissions.length === 0 ? (
            <div className="p-6 text-[#4B5563]">No form submissions recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3">Form</th>
                    <th className="py-2 px-3">Submitted By</th>
                    <th className="py-2 px-3">Submitted At</th>
                    <th className="py-2 px-3">E-Signature</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {submissions.map((sub) => (
                    <tr key={sub.id} className="hover:bg-[#F6F8FA]">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-[#111827]">{sub.form_name}</div>
                        <div className="font-mono text-[11px] text-[#4B5563]">{sub.form_code || sub.id}</div>
                      </td>
                      <td className="py-2 px-3 font-mono">{sub.submitted_by_email}</td>
                      <td className="py-2 px-3 font-mono tabular-nums">{sub.created_at.slice(0, 16).replace('T', ' ')}</td>
                      <td className="py-2 px-3 font-mono">
                        {sub.esign_request_id ? (
                          <span className="text-[#15803D] inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{sub.esign_status || 'signed'}</span>
                          </span>
                        ) : (
                          'None'
                        )}
                      </td>
                      <td className="py-2 px-3">
                        {canApproveForms ? (
                          <select
                            value={sub.status}
                            onChange={(e) => handleUpdateSubmissionStatus(sub.id, e.target.value)}
                            className="h-7 px-2 border border-[#CBD5E1] bg-white font-mono"
                          >
                            <option value="submitted">submitted</option>
                            <option value="in_review">in_review</option>
                            <option value="approved">approved</option>
                            <option value="rejected">rejected</option>
                          </select>
                        ) : (
                          <span className="font-mono uppercase">{sub.status}</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => setInspectSubmission(sub)}
                          className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]"
                        >
                          View Responses
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Fill Custom Form Modal */}
      {activeForm && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
              <span className="font-semibold">
                {activeForm.code} — {activeForm.name}
              </span>
              <button type="button" onClick={() => setActiveForm(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitForm} className="p-4 overflow-y-auto space-y-4">
              {activeForm.description && <p className="text-[#4B5563]">{activeForm.description}</p>}
              <CustomFormRenderer
                fields={activeForm.fields}
                answers={formAnswers}
                onAnswersChange={setFormAnswers}
                requiresSignature={Boolean(activeForm.requires_signature)}
                signatureStatement={activeForm.signature_statement}
                defaultSignerName={user.display_name}
                onSignatureChange={setFormSig}
              />
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setActiveForm(null)}
                  className="px-4 h-8 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingForm}
                  className="px-4 h-8 bg-[#1D4E89] text-white font-semibold disabled:opacity-50"
                >
                  {submittingForm ? 'Submitting...' : 'Submit Form'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inspect Submission Modal */}
      {inspectSubmission && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white border border-[#CBD5E1] flex flex-col max-h-[85vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <span className="font-semibold">{inspectSubmission.form_name}</span>
              <button type="button" onClick={() => setInspectSubmission(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto space-y-3">
              <div className="p-2.5 bg-[#F6F8FA] border border-[#E2E8F0] font-mono text-[11px] flex justify-between">
                <span>Submitted by {inspectSubmission.submitted_by_email}</span>
                <span>Status: {inspectSubmission.status}</span>
              </div>
              <div className="border border-[#E2E8F0] divide-y divide-[#E2E8F0]">
                {Object.entries(inspectSubmission.answers || {}).map(([k, v]) => (
                  <div key={k} className="px-3 py-2 flex justify-between gap-4">
                    <span className="font-mono text-[#4B5563]">{k}</span>
                    <span className="font-medium text-[#111827] text-right">
                      {Array.isArray(v) ? v.join(', ') : String(v)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Send New E-Signature Request Modal */}
      {showSendModal && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
              <span className="font-semibold">Send Document for Electronic Signature</span>
              <button type="button" onClick={() => setShowSendModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSendEsignRequest} className="p-4 overflow-y-auto space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Select Employee (optional)</label>
                  <select
                    value={sendEmpId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSendEmpId(id);
                      const emp = employees.find((x) => x.id === id);
                      if (emp) {
                        setSendSignerName(`${emp.first_name} ${emp.last_name}`);
                        setSendSignerEmail(emp.work_email);
                        if (sendLetterTplId) {
                          void handleLoadLetterIntoSend(id, sendLetterTplId);
                        }
                      }
                    }}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Manual external recipient...</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.first_name} {e.last_name} ({e.work_email})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Populate from Letter Template (optional)</label>
                  <select
                    value={sendLetterTplId}
                    onChange={(e) => {
                      const tplId = e.target.value;
                      setSendLetterTplId(tplId);
                      if (tplId && sendEmpId) {
                        void handleLoadLetterIntoSend(sendEmpId, tplId);
                      }
                    }}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Custom document text...</option>
                    {lookups?.letterTemplates.map((lt) => (
                      <option key={lt.id} value={lt.id}>
                        {lt.code} — {lt.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Recipient Full Name *</label>
                  <input
                    type="text"
                    required
                    value={sendSignerName}
                    onChange={(e) => setSendSignerName(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Recipient Email *</label>
                  <input
                    type="email"
                    required
                    value={sendSignerEmail}
                    onChange={(e) => setSendSignerEmail(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block font-medium mb-1">Document Title *</label>
                  <input
                    type="text"
                    required
                    value={sendTitle}
                    onChange={(e) => setSendTitle(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Vault Category</label>
                  <select
                    value={sendCategory}
                    onChange={(e) => setSendCategory(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="Policy Acknowledgment">Policy Acknowledgment</option>
                    <option value="Offer / Contract">Offer / Contract</option>
                    <option value="Tax / W-4">Tax / W-4</option>
                    <option value="I-9 Verification">I-9 Verification</option>
                    <option value="Termination Notice">Termination Notice</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-medium mb-1">Document Text to Be Signed *</label>
                <textarea
                  rows={8}
                  required
                  value={sendDocText}
                  onChange={(e) => setSendDocText(e.target.value)}
                  className="w-full p-2.5 border border-[#CBD5E1] font-mono text-[11px]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setShowSendModal(false)}
                  className="px-4 h-8 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sendingReq}
                  className="px-4 h-8 bg-[#1D4E89] text-white font-semibold disabled:opacity-50"
                >
                  {sendingReq ? 'Sending...' : 'Dispatch E-Sign Request'}
                </button>
              </div>
            </form>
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
            setMessage('Electronic signature action recorded.');
            void loadData();
          }}
        />
      )}

      {certReq && <EsignCertificateModal request={certReq} onClose={() => setCertReq(null)} />}
    </div>
  );
}
