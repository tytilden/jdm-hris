import React, { useEffect, useState } from 'react';
import { FileText, Printer, Download, Lock, X, FileSignature } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type { BrandingConfig, EmployeeRecord, LetterTemplateRecord } from '../types.ts';

interface LetterBranding extends BrandingConfig {
  legalName?: string;
}

interface LetterGeneratorModalProps {
  employees: EmployeeRecord[];
  templates: LetterTemplateRecord[];
  initialEmployeeId?: string;
  canSaveToVault: boolean;
  canSendEsign?: boolean;
  onClose: () => void;
  onSavedToVault?: () => void;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function LetterGeneratorModal({
  employees,
  templates,
  initialEmployeeId,
  canSaveToVault,
  canSendEsign = false,
  onClose,
  onSavedToVault,
}: LetterGeneratorModalProps) {
  const [employeeId, setEmployeeId] = useState(initialEmployeeId || employees[0]?.id || '');
  const [templateId, setTemplateId] = useState(templates[0]?.id || '');
  const [docTitle, setDocTitle] = useState('');
  const [docCategory, setDocCategory] = useState('Offer / Contract');
  const [bodyText, setBodyText] = useState('');
  const [letterBranding, setLetterBranding] = useState<LetterBranding | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingVault, setSavingVault] = useState(false);
  const [sendingEsign, setSendingEsign] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEscapeKey(onClose);

  useEffect(() => {
    if (!employeeId && employees.length > 0) setEmployeeId(employees[0].id);
  }, [employeeId, employees]);

  useEffect(() => {
    if (!templateId && templates.length > 0) setTemplateId(templates[0].id);
  }, [templateId, templates]);

  const handleGenerate = async () => {
    if (!employeeId || !templateId) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{
        title: string;
        doc_category: string;
        rendered_text: string;
        branding?: LetterBranding;
      }>('/api/letters/render', {
        method: 'POST',
        body: JSON.stringify({ employee_id: employeeId, template_id: templateId }),
      });
      setDocTitle(res.title);
      setDocCategory(res.doc_category);
      setBodyText(res.rendered_text);
      if (res.branding) setLetterBranding(res.branding);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate document');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (employeeId && templateId) {
      void handleGenerate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, templateId]);

  const handleDownloadTxt = () => {
    const safeName = (docTitle || 'letter')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([bodyText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName || 'document'}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSaveToVault = async () => {
    if (!employeeId || !bodyText.trim()) return;
    setError(null);
    setMessage(null);
    setSavingVault(true);
    try {
      const safeName = (docTitle || 'letter')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      await apiFetch('/api/documents', {
        method: 'POST',
        body: JSON.stringify({
          employeeId,
          title: docTitle || 'Generated Letter',
          docCategory,
          originalFilename: `${safeName || 'letter'}.txt`,
          mimeType: 'text/plain',
          contentBase64: utf8ToBase64(bodyText),
        }),
      });
      setMessage('Saved copy to Document Vault.');
      onSavedToVault?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save letter to Vault');
    } finally {
      setSavingVault(false);
    }
  };

  const handleSendEsign = async () => {
    if (!employeeId || !bodyText.trim()) return;
    setError(null);
    setMessage(null);
    setSendingEsign(true);
    try {
      await apiFetch('/api/esign/requests', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: employeeId,
          title: docTitle || 'Employee Letter',
          doc_category: docCategory,
          document_text: bodyText,
        }),
      });
      setMessage('E-signature request sent to employee.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch e-signature request');
    } finally {
      setSendingEsign(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4 print:hidden">
        <div className="w-full max-w-3xl bg-white border border-[#CBD5E1] flex flex-col max-h-[90vh]">
          <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <FileText className="w-4 h-4" />
              <span>Generate Employee Letter / Form</span>
            </div>
            <button type="button" onClick={onClose} aria-label="Close letter generator">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-4 space-y-3 overflow-y-auto text-xs">
            {templates.length === 0 || employees.length === 0 ? (
              <div className="p-4 bg-[#F6F8FA] border border-[#E2E8F0] text-[#4B5563]">
                {employees.length === 0
                  ? 'Add an employee record in the Directory first to generate letters.'
                  : 'No letter templates configured. Add templates under Admin.'}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Employee / Volunteer</label>
                    <select
                      value={employeeId}
                      onChange={(e) => setEmployeeId(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      {employees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.first_name} {emp.last_name} ({emp.employee_number})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Letter / Form Template</label>
                    <select
                      value={templateId}
                      onChange={(e) => setTemplateId(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      {templates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.code} — {tpl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="md:col-span-2">
                    <label className="block font-medium text-[#374151] mb-1">Document Title</label>
                    <input
                      type="text"
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-[#374151] mb-1">Vault Category</label>
                    <select
                      value={docCategory}
                      onChange={(e) => setDocCategory(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="Offer / Contract">Offer / Contract</option>
                      <option value="Tax / W-4">Tax / W-4 / OR-W-4</option>
                      <option value="I-9 Verification">I-9 Verification</option>
                      <option value="Direct Deposit Form">Direct Deposit Form</option>
                      <option value="Termination Notice">Termination Notice</option>
                      <option value="Policy Acknowledgment">Policy Acknowledgment</option>
                    </select>
                  </div>
                </div>

                {message && <div className="bg-emerald-50 border border-emerald-300 px-3 py-2 text-emerald-900">{message}</div>}
                {error && <div className="bg-red-50 border border-red-300 px-3 py-2 text-red-900">{error}</div>}

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-medium text-[#374151]">Merged Document Preview (Editable)</label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleGenerate}
                      className="text-accent hover:underline font-medium"
                    >
                      {busy ? 'Merging...' : 'Re-merge from Record'}
                    </button>
                  </div>
                  {letterBranding?.showLetterhead && (
                    <div className="px-4 py-2.5 border border-b-0 border-[#CBD5E1] bg-white flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        {letterBranding.logoDataUrl && (
                          <img
                            src={letterBranding.logoDataUrl}
                            alt={letterBranding.portalName}
                            className="h-7 w-auto max-w-[100px] object-contain"
                          />
                        )}
                        <div>
                          <div className="text-xs font-bold text-[#111827]">
                            {letterBranding.legalName || letterBranding.portalName}
                          </div>
                          <div className="text-[11px] text-[#4B5563]">{letterBranding.tagline}</div>
                        </div>
                      </div>
                      <div className="text-[10px] font-mono text-[#6B7280] uppercase">{docCategory}</div>
                    </div>
                  )}
                  <textarea
                    rows={13}
                    value={bodyText}
                    onChange={(e) => setBodyText(e.target.value)}
                    className="w-full p-3 border border-[#CBD5E1] font-mono text-xs leading-relaxed bg-[#F6F8FA] focus:bg-white focus:outline-none focus:border-accent"
                  />
                </div>
              </>
            )}
          </div>

          <div className="px-4 py-3 bg-[#F6F8FA] border-t border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <button type="button" onClick={onClose} className="px-4 h-8 border border-[#CBD5E1] bg-white">
              Close
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!bodyText.trim()}
                onClick={handlePrint}
                className="px-3 h-8 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1.5 disabled:opacity-50"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print / Save PDF</span>
              </button>
              <button
                type="button"
                disabled={!bodyText.trim()}
                onClick={handleDownloadTxt}
                className="px-3 h-8 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1.5 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Text</span>
              </button>
              {canSaveToVault && (
                <button
                  type="button"
                  disabled={!bodyText.trim() || !employeeId || savingVault}
                  onClick={handleSaveToVault}
                  className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>{savingVault ? 'Saving...' : 'Save to Vault'}</span>
                </button>
              )}
              {canSendEsign && (
                <button
                  type="button"
                  disabled={!bodyText.trim() || !employeeId || sendingEsign}
                  onClick={handleSendEsign}
                  className="px-4 h-8 bg-[#162B49] hover:bg-[#1E3A61] text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <FileSignature className="w-3.5 h-3.5" />
                  <span>{sendingEsign ? 'Sending...' : 'Send for E-Sign'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Print-only clean letter layout with optional letterhead */}
      <div className="hidden print:block p-10 bg-white text-black font-serif text-sm leading-relaxed">
        {letterBranding?.showLetterhead && (
          <div className="border-b-2 border-[#CBD5E1] pb-4 mb-6 flex items-center justify-between gap-4 font-sans">
            <div className="flex items-center gap-3">
              {letterBranding.logoDataUrl && (
                <img
                  src={letterBranding.logoDataUrl}
                  alt={letterBranding.portalName}
                  className="h-10 w-auto max-w-[140px] object-contain"
                />
              )}
              <div>
                <div className="text-base font-bold text-[#111827]">
                  {letterBranding.legalName || letterBranding.portalName}
                </div>
                <div className="text-xs text-[#4B5563]">{letterBranding.tagline}</div>
              </div>
            </div>
            <div className="text-right text-xs text-[#4B5563]">
              <div>{docTitle}</div>
              <div>{new Date().toISOString().slice(0, 10)}</div>
            </div>
          </div>
        )}
        <div className="whitespace-pre-wrap">{bodyText}</div>
      </div>
    </>
  );
}
