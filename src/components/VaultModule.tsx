import React, { useCallback, useEffect, useState } from 'react';
import { Upload, Download, CheckCircle2, XCircle, Trash2, Lock, FileText, Pencil, Check, X } from 'lucide-react';
import { apiFetch, downloadVaultDocument, fileToBase64 } from '../lib/api.ts';
import type { AuthUser, EmployeeRecord, LookupsData, VaultDocument } from '../types.ts';
import { LetterGeneratorModal } from './LetterGeneratorModal.tsx';

interface VaultModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
}

export function VaultModule({ user, lookups }: VaultModuleProps) {
  const [docs, setDocs] = useState<VaultDocument[]>([]);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [employeeId, setEmployeeId] = useState(user.employee_id || '');
  const [title, setTitle] = useState('');
  const [docCategory, setDocCategory] = useState('Tax / W-4');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [showLetterModal, setShowLetterModal] = useState(false);

  // Edit metadata state
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState('Tax / W-4');
  const [editEmployeeId, setEditEmployeeId] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const canVerify = user.permissions.includes('vault:verify');
  const canWrite = user.permissions.includes('vault:write');
  const canReadDir = user.permissions.includes('directory:read');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiFetch<VaultDocument[]>('/api/documents');
      setDocs(list);
      if (canReadDir) {
        const emps = await apiFetch<EmployeeRecord[]>('/api/employees');
        setEmployees(emps);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load document vault');
    } finally {
      setLoading(false);
    }
  }, [canReadDir]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const contentBase64 = await fileToBase64(file);
      await apiFetch('/api/documents', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: employeeId || undefined,
          title: title || file.name,
          docCategory,
          originalFilename: file.name,
          mimeType: file.type || 'application/octet-stream',
          contentBase64,
        }),
      });
      setTitle('');
      setFile(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleVerify = async (docId: string, status: 'verified' | 'rejected') => {
    setError(null);
    try {
      await apiFetch(`/api/documents/${encodeURIComponent(docId)}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification update failed');
    }
  };

  const startEditingDoc = (d: VaultDocument) => {
    setEditingDocId(d.id);
    setEditTitle(d.title);
    setEditCategory(d.doc_category);
    setEditEmployeeId(d.employee_id || '');
    setConfirmDeleteId(null);
    setError(null);
    setMessage(null);
  };

  const handleSaveEditDoc = async (docId: string) => {
    if (!editTitle.trim()) return;
    setError(null);
    setMessage(null);
    setSavingEdit(true);
    try {
      await apiFetch(`/api/documents/${encodeURIComponent(docId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          doc_category: editCategory,
          employee_id: editEmployeeId || null,
        }),
      });
      setEditingDocId(null);
      setMessage('Document metadata updated.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update document metadata');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (docId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/documents/${encodeURIComponent(docId)}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setMessage('Document removed from vault.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const filtered = docs.filter((d) => !categoryFilter || d.doc_category === categoryFilter);

  return (
    <>
      <div className={showLetterModal ? 'space-y-4 print:hidden' : 'space-y-4'}>
        <div className="bg-white border border-[#CBD5E1] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-[#111827] font-semibold">
            <Lock className="w-3.5 h-3.5 text-[#1D4E89]" />
            <span>Encrypted Document Vault</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-8 px-2 text-xs border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
            >
              <option value="">All Document Categories</option>
              <option value="Tax / W-4">Tax / W-4 / OR-W-4</option>
              <option value="I-9 Verification">I-9 Verification</option>
              <option value="Direct Deposit Form">Direct Deposit Form</option>
              <option value="Offer / Contract">Offer / Contract</option>
              <option value="Termination Notice">Termination Notice</option>
              <option value="Policy Acknowledgment">Policy Acknowledgment</option>
            </select>
            {(canReadDir || Boolean(user.employee_id)) && (lookups?.letterTemplates.length || 0) > 0 && (
              <button
                type="button"
                onClick={() => setShowLetterModal(true)}
                className="h-8 px-3 bg-[#162B49] hover:bg-[#1E3A61] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Generate Letter / Form</span>
              </button>
            )}
          </div>
        </div>

        {message && (
          <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-xs text-emerald-900 flex items-center justify-between gap-2">
            <span>{message}</span>
            <button type="button" onClick={() => setMessage(null)} className="text-emerald-700 hover:text-emerald-900" aria-label="Dismiss message">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {error && (
          <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="text-red-700 hover:text-red-900" aria-label="Dismiss error">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {canWrite && (
          <form onSubmit={handleUpload} className="bg-white border border-[#CBD5E1] p-4 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs items-end">
            {canVerify && (
              <div className="md:col-span-3">
                <label className="block font-medium text-[#374151] mb-1">Employee Record</label>
                <select
                  value={employeeId}
                  onChange={(e) => setEmployeeId(e.target.value)}
                  className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                >
                  <option value="">My Record / Unassigned</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.first_name} {e.last_name} ({e.employee_number})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className={canVerify ? 'md:col-span-3' : 'md:col-span-4'}>
              <label className="block font-medium text-[#374151] mb-1">Document Title *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. 2026 OR-W-4 Signed"
                className="w-full h-8 px-2.5 border border-[#CBD5E1]"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block font-medium text-[#374151] mb-1">Category</label>
              <select
                value={docCategory}
                onChange={(e) => setDocCategory(e.target.value)}
                className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
              >
                <option value="Tax / W-4">Tax / W-4 / OR-W-4</option>
                <option value="I-9 Verification">I-9 Verification</option>
                <option value="Direct Deposit Form">Direct Deposit Form</option>
                <option value="Offer / Contract">Offer / Contract</option>
                <option value="Termination Notice">Termination Notice</option>
                <option value="Policy Acknowledgment">Policy Acknowledgment</option>
              </select>
            </div>
            <div className={canVerify ? 'md:col-span-4' : 'md:col-span-6'}>
              <label className="block font-medium text-[#374151] mb-1">File (max 10 MB)</label>
              <div className="flex gap-2">
                <input
                  type="file"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="flex-1 text-[11px] file:mr-2 file:py-1 file:px-2 file:border file:border-[#CBD5E1] file:bg-[#F6F8FA]"
                />
                <button
                  type="submit"
                  disabled={uploading || !file}
                  className="h-8 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploading ? 'Uploading...' : 'Upload'}</span>
                </button>
              </div>
            </div>
          </form>
        )}

        <div className="bg-white border border-[#CBD5E1]">
          {loading ? (
            <div className="p-6 text-xs text-[#4B5563]">Loading documents...</div>
          ) : filtered.length === 0 ? (
            <div className="p-6 text-xs text-[#4B5563]">No documents stored in the vault.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3 font-semibold">Document</th>
                    <th className="py-2 px-3 font-semibold">Employee</th>
                    <th className="py-2 px-3 font-semibold">Category</th>
                    <th className="py-2 px-3 font-semibold">SHA-256 Digest</th>
                    <th className="py-2 px-3 font-semibold">Verification</th>
                    <th className="py-2 px-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {filtered.map((d) => {
                    const isEditing = editingDocId === d.id;
                    return (
                      <tr key={d.id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2.5 px-3">
                          {isEditing ? (
                            <input
                              type="text"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="w-full h-7 px-2 border border-[#1D4E89] bg-white text-xs"
                              aria-label="Edit document title"
                            />
                          ) : (
                            <div className="font-semibold text-[#111827]">{d.title}</div>
                          )}
                          <div className="text-[11px] font-mono text-[#4B5563] mt-0.5">
                            {d.original_filename} · {(d.size_bytes / 1024).toFixed(1)} KB
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          {isEditing ? (
                            <select
                              value={editEmployeeId}
                              onChange={(e) => setEditEmployeeId(e.target.value)}
                              className="h-7 px-1.5 border border-[#1D4E89] bg-white text-xs max-w-[180px]"
                              aria-label="Edit assigned employee"
                            >
                              <option value="">Unassigned</option>
                              {employees.map((e) => (
                                <option key={e.id} value={e.id}>
                                  {e.first_name} {e.last_name} ({e.employee_number})
                                </option>
                              ))}
                            </select>
                          ) : d.first_name ? (
                            `${d.first_name} ${d.last_name} (${d.employee_number})`
                          ) : (
                            d.uploaded_by
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          {isEditing ? (
                            <select
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              className="h-7 px-1.5 border border-[#1D4E89] bg-white text-xs"
                              aria-label="Edit document category"
                            >
                              <option value="Tax / W-4">Tax / W-4 / OR-W-4</option>
                              <option value="I-9 Verification">I-9 Verification</option>
                              <option value="Direct Deposit Form">Direct Deposit Form</option>
                              <option value="Offer / Contract">Offer / Contract</option>
                              <option value="Termination Notice">Termination Notice</option>
                              <option value="Policy Acknowledgment">Policy Acknowledgment</option>
                              <option value="Signed Document">Signed Document</option>
                            </select>
                          ) : (
                            d.doc_category
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-[#4B5563]">{d.sha256_checksum.slice(0, 16)}…</td>
                        <td className="py-2.5 px-3 font-mono">
                          <span
                            className={
                              d.verification_status === 'verified'
                                ? 'text-[#15803D] font-semibold'
                                : d.verification_status === 'rejected'
                                  ? 'text-[#B91C1C] font-semibold'
                                  : 'text-[#B45309]'
                            }
                          >
                            {d.verification_status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {isEditing ? (
                              <>
                                <button
                                  type="button"
                                  disabled={savingEdit || !editTitle.trim()}
                                  onClick={() => handleSaveEditDoc(d.id)}
                                  className="px-2 py-1 bg-[#1D4E89] text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>{savingEdit ? 'Saving...' : 'Save'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingDocId(null)}
                                  className="px-2 py-1 border border-[#CBD5E1] bg-white inline-flex items-center gap-1"
                                >
                                  <X className="w-3 h-3" />
                                  <span>Cancel</span>
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => downloadVaultDocument(d.id, d.original_filename)}
                                  className="px-2 py-1 border border-[#CBD5E1] hover:bg-white inline-flex items-center gap-1"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Download</span>
                                </button>
                                {canVerify && (
                                  <button
                                    type="button"
                                    onClick={() => startEditingDoc(d)}
                                    className="px-2 py-1 border border-[#CBD5E1] hover:bg-white inline-flex items-center gap-1"
                                    title="Edit document metadata"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    <span>Edit</span>
                                  </button>
                                )}
                                {canVerify && d.verification_status !== 'verified' && (
                                  <button
                                    type="button"
                                    onClick={() => handleVerify(d.id, 'verified')}
                                    className="px-2 py-1 border border-emerald-300 text-emerald-800 hover:bg-emerald-50 inline-flex items-center gap-1"
                                  >
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>Verify</span>
                                  </button>
                                )}
                                {canVerify && d.verification_status === 'pending' && (
                                  <button
                                    type="button"
                                    onClick={() => handleVerify(d.id, 'rejected')}
                                    className="px-2 py-1 border border-amber-300 text-amber-800 hover:bg-amber-50 inline-flex items-center gap-1"
                                  >
                                    <XCircle className="w-3 h-3" />
                                    <span>Reject</span>
                                  </button>
                                )}
                                {canVerify &&
                                  (confirmDeleteId === d.id ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleDelete(d.id)}
                                        className="px-2 py-1 bg-red-700 text-white font-semibold"
                                      >
                                        Confirm
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteId(null)}
                                        className="px-1.5 py-1 border border-[#CBD5E1] bg-white"
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(d.id)}
                                      className="p-1 border border-[#CBD5E1] text-[#4B5563] hover:text-red-700"
                                      aria-label="Delete document"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  ))}
                              </>
                            )}
                          </div>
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

      {showLetterModal && (
        <LetterGeneratorModal
          employees={employees}
          templates={lookups?.letterTemplates || []}
          initialEmployeeId={employeeId || user.employee_id || employees[0]?.id}
          canSaveToVault={canWrite}
          canSendEsign={
            user.permissions.includes('esign:manage') ||
            user.permissions.includes('vault:verify') ||
            user.permissions.includes('admin:config')
          }
          onClose={() => setShowLetterModal(false)}
          onSavedToVault={() => void loadData()}
        />
      )}
    </>
  );
}
