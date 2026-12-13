import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileSignature, Printer, ShieldCheck, X, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type { EsignRequestRecord, EsignVerificationResult } from '../types.ts';
import { SignatureCapture, type SignaturePayload } from './SignatureCapture.tsx';

interface SignaturePadModalProps {
  request: EsignRequestRecord;
  defaultSignerName?: string;
  onClose: () => void;
  onCompleted: () => void;
}

export function SignaturePadModal({
  request,
  defaultSignerName,
  onClose,
  onCompleted,
}: SignaturePadModalProps) {
  const [sig, setSig] = useState<SignaturePayload>({
    signature_mode: 'draw',
    signed_name: defaultSignerName || request.signer_name || '',
    signature_data_url: '',
    consent_accepted: false,
  });
  const [declineMode, setDeclineMode] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEscapeKey(onClose);

  const handleSign = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!sig.signed_name.trim() || !sig.signature_data_url || !sig.consent_accepted) {
      setError('Please enter your legal name, draw or enter your signature, and accept electronic signature consent.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/esign/requests/${encodeURIComponent(request.id)}/sign`, {
        method: 'POST',
        body: JSON.stringify(sig),
      });
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sign document');
    } finally {
      setBusy(false);
    }
  };

  const handleDecline = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/api/esign/requests/${encodeURIComponent(request.id)}/decline`, {
        method: 'POST',
        body: JSON.stringify({ reason: declineReason }),
      });
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to decline document');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4 print:hidden">
      <div className="w-full max-w-3xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
        <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 text-xs font-semibold">
            <FileSignature className="w-4 h-4" />
            <span>Sign Document: {request.title}</span>
          </div>
          <button type="button" onClick={onClose} aria-label="Close signing dialog">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 bg-[#F6F8FA] border border-[#E2E8F0] font-mono text-[11px]">
            <div>
              <span className="text-[#4B5563]">Category:</span> {request.doc_category}
            </div>
            <div>
              <span className="text-[#4B5563]">Recipient:</span> {request.signer_email}
            </div>
            <div className="truncate" title={request.payload_sha256}>
              <span className="text-[#4B5563]">SHA-256:</span> {request.payload_sha256.slice(0, 16)}…
            </div>
          </div>

          <div className="border border-[#CBD5E1] bg-white p-4 max-h-60 overflow-y-auto font-mono text-xs whitespace-pre-wrap leading-relaxed text-[#111827]">
            {request.document_text}
          </div>

          {error && <div className="bg-red-50 border border-red-300 px-3 py-2 text-red-900">{error}</div>}

          {declineMode ? (
            <form onSubmit={handleDecline} className="border border-red-200 bg-red-50/40 p-3 space-y-2.5">
              <div className="font-semibold text-red-900">Decline Signature Request</div>
              <textarea
                rows={2}
                required
                placeholder="Provide a brief reason for declining..."
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                className="w-full p-2 border border-[#CBD5E1] bg-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeclineMode(false)}
                  className="px-3 h-8 border border-[#CBD5E1] bg-white"
                >
                  Back to Signing
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 h-8 bg-red-700 text-white font-semibold disabled:opacity-50"
                >
                  {busy ? 'Recording...' : 'Confirm Decline'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSign} className="space-y-3">
              <SignatureCapture
                defaultName={defaultSignerName || request.signer_name}
                onChange={setSig}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setDeclineMode(true)}
                  className="px-3 h-8 border border-red-300 text-red-700 hover:bg-red-50 font-medium flex items-center gap-1"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Decline to Sign</span>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 h-8 border border-[#CBD5E1] bg-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{busy ? 'Applying Seal...' : 'Apply Electronic Signature'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

interface EsignCertificateModalProps {
  request: EsignRequestRecord;
  onClose: () => void;
}

export function EsignCertificateModal({ request, onClose }: EsignCertificateModalProps) {
  const [verification, setVerification] = useState<EsignVerificationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEscapeKey(onClose);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<EsignVerificationResult>(`/api/esign/requests/${encodeURIComponent(request.id)}/verify`)
      .then((res) => {
        if (active) setVerification(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Verification failed');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request.id]);

  return (
    <>
      <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4 print:hidden">
        <div className="w-full max-w-3xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
          <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>Executed Document &amp; Cryptographic Certificate</span>
            </div>
            <button type="button" onClick={onClose} aria-label="Close certificate">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-4 overflow-y-auto space-y-3 text-xs">
            {loading && <div className="text-[#4B5563]">Verifying SHA-256 payload digest and HMAC-SHA256 seal...</div>}
            {error && <div className="bg-red-50 border border-red-300 p-3 text-red-900">{error}</div>}

            {verification && (
              <>
                <div
                  className={`p-3 border flex items-center justify-between gap-3 ${
                    verification.verified
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : 'bg-amber-50 border-amber-300 text-amber-900'
                  }`}
                >
                  <div className="flex items-center gap-2 font-semibold">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>
                      {verification.verified
                        ? 'Cryptographic Signature Seal Verified (Unmodified Document & Signature)'
                        : `Status: ${verification.status.toUpperCase()}`}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] uppercase">{verification.signature_mode || '—'}</span>
                </div>

                <div className="border border-[#CBD5E1] bg-white p-4 font-mono text-xs whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                  {request.document_text}
                </div>

                <div className="border border-[#CBD5E1] bg-[#F6F8FA] p-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                  <div className="md:col-span-7 space-y-1 font-mono text-[11px]">
                    <div>
                      <span className="text-[#4B5563]">Signed By:</span>{' '}
                      <strong className="text-[#111827]">{verification.signed_name || '—'}</strong> ({verification.signer_email})
                    </div>
                    <div>
                      <span className="text-[#4B5563]">Signed At (UTC):</span> {verification.signed_at || '—'}
                    </div>
                    <div>
                      <span className="text-[#4B5563]">Signer IP:</span> {verification.signer_ip || '—'}
                    </div>
                    <div className="break-all">
                      <span className="text-[#4B5563]">Payload SHA-256:</span> {verification.payload_sha256}
                    </div>
                    <div className="break-all">
                      <span className="text-[#4B5563]">HMAC Seal:</span> {verification.seal_hmac || '—'}
                    </div>
                  </div>
                  <div className="md:col-span-5 bg-white border border-[#CBD5E1] p-2 flex items-center justify-center min-h-[100px]">
                    {verification.signature_data_url ? (
                      <img
                        src={verification.signature_data_url}
                        alt="Executed electronic signature"
                        className="max-h-24 object-contain"
                      />
                    ) : (
                      <span className="text-[#4B5563]">No signature image stored</span>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="px-4 py-2.5 bg-[#F6F8FA] border-t border-[#CBD5E1] flex justify-between items-center text-xs shrink-0">
            <button type="button" onClick={onClose} className="px-4 h-8 border border-[#CBD5E1] bg-white">
              Close
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 h-8 bg-[#1D4E89] text-white font-semibold flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Signed Certificate</span>
            </button>
          </div>
        </div>
      </div>

      {/* Print Certificate Layout */}
      <div className="hidden print:block p-10 bg-white text-black text-xs space-y-6">
        <div className="border-b border-black pb-3">
          <div className="text-base font-bold">{request.title}</div>
          <div className="font-mono text-[11px]">
            Record ID: {request.id} · Category: {request.doc_category}
          </div>
        </div>
        <div className="font-serif text-sm whitespace-pre-wrap leading-relaxed">{request.document_text}</div>
        {verification && (
          <div className="border border-black p-4 space-y-2 font-mono text-[11px]">
            <div className="font-bold">ELECTRONIC SIGNATURE CERTIFICATE</div>
            <div>Signed Name: {verification.signed_name} &lt;{verification.signer_email}&gt;</div>
            <div>Signed At (UTC): {verification.signed_at}</div>
            <div>Payload SHA-256: {verification.payload_sha256}</div>
            <div>HMAC-SHA256 Seal: {verification.seal_hmac}</div>
            {verification.signature_data_url && (
              <div className="pt-2">
                <img src={verification.signature_data_url} alt="Signature" className="h-20 border border-gray-300" />
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
