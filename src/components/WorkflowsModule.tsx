import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  ClipboardCheck,
  Copy,
  FileSignature,
  Lock,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type {
  AuthUser,
  CustomFormRecord,
  EmployeeRecord,
  LookupsData,
  WorkflowRecord,
  WorkflowStep,
  WorkflowType,
} from '../types.ts';
import { CustomFormRenderer } from './CustomFormRenderer.tsx';
import { JobTitleSelect } from './JobTitleSelect.tsx';
import type { SignaturePayload } from './SignatureCapture.tsx';

interface WorkflowsModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
  onLookupsChanged?: () => Promise<void> | void;
}

function canUserActOnStep(user: AuthUser, step: WorkflowStep, wfEmployeeId: string | null): boolean {
  const perms = user.permissions;
  const isAdminOrHr = perms.includes('directory:write') || perms.includes('admin:config');
  if (isAdminOrHr) return true;

  switch (step.assigneeRole) {
    case 'candidate':
    case 'employee':
    case 'applicant':
      return Boolean(wfEmployeeId && wfEmployeeId === user.employee_id);
    case 'specific_user':
      return Boolean(step.assigneeUserId && step.assigneeUserId === user.id);
    case 'specific_role':
      return Boolean(step.assigneeRoleId && step.assigneeRoleId === user.role_id);
    case 'manager':
      return user.role_id === 'dept_manager' || perms.includes('recruiting:review');
    case 'payroll':
      return perms.includes('payroll:run');
    case 'it':
      return perms.includes('integrations:manage');
    case 'hr':
    default:
      return isAdminOrHr;
  }
}

export function WorkflowsModule({ user, lookups, onLookupsChanged }: WorkflowsModuleProps) {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [filterType, setFilterType] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [onlyPendingMe, setOnlyPendingMe] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);

  // Edit/delete workflow state
  const [editingWf, setEditingWf] = useState<WorkflowRecord | null>(null);
  const [editWfTitle, setEditWfTitle] = useState('');
  const [editWfEffectiveDate, setEditWfEffectiveDate] = useState('');
  const [editWfDeptId, setEditWfDeptId] = useState('');
  const [editWfClassId, setEditWfClassId] = useState('');
  const [editWfTitleTarget, setEditWfTitleTarget] = useState('');
  const [editWfStatus, setEditWfStatus] = useState<WorkflowRecord['status']>('open');
  const [editWfNotes, setEditWfNotes] = useState('');
  const [editWfEnforceSeq, setEditWfEnforceSeq] = useState(false);
  const [confirmDeleteWfId, setConfirmDeleteWfId] = useState<string | null>(null);

  // New workflow form
  const [wfType, setWfType] = useState<WorkflowType>('onboarding');
  const [templateId, setTemplateId] = useState('');
  const [title, setTitle] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [applicantName, setApplicantName] = useState('');
  const [applicantEmail, setApplicantEmail] = useState('');
  const [sendInvite, setSendInvite] = useState(true);
  const [createdInviteBanner, setCreatedInviteBanner] = useState<{
    url: string;
    emailStatus: string | null;
    emailError: string | null;
  } | null>(null);
  const [targetDeptId, setTargetDeptId] = useState('');
  const [targetClassId, setTargetClassId] = useState('');
  const [targetTitle, setTargetTitle] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');

  // Approval comment drawer state keyed by wfId:stepId
  const [approvalComments, setApprovalComments] = useState<Record<string, string>>({});

  // Attached custom form step modal
  const [stepFormTarget, setStepFormTarget] = useState<{
    wfId: string;
    stepId: string;
    form: CustomFormRecord;
  } | null>(null);
  const [stepFormAnswers, setStepFormAnswers] = useState<Record<string, unknown>>({});
  const [stepFormSig, setStepFormSig] = useState<SignaturePayload>({
    signature_mode: 'draw',
    signed_name: user.display_name,
    signature_data_url: '',
    consent_accepted: false,
  });

  const availableTemplates = (lookups?.workflowTemplates || []).filter((t) => t.workflow_type === wfType);
  const previewTemplate =
    (templateId ? availableTemplates.find((t) => t.id === templateId) : null) ||
    availableTemplates.find((t) => Boolean(t.is_default)) ||
    availableTemplates[0] ||
    null;
  const canManage = user.permissions.includes('directory:write') || user.permissions.includes('admin:config');
  const canInitiate = user.permissions.includes('workflows:write') && (canManage || user.role_id === 'dept_manager');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const wfList = await apiFetch<WorkflowRecord[]>('/api/workflows');
      setWorkflows(wfList);
      if (user.permissions.includes('directory:read')) {
        const emps = await apiFetch<EmployeeRecord[]>('/api/employees');
        setEmployees(emps);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workflows');
    } finally {
      setLoading(false);
    }
  }, [user.permissions]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEscapeKey(() => setShowModal(false), showModal);
  useEscapeKey(() => setEditingWf(null), Boolean(editingWf));
  useEscapeKey(() => setStepFormTarget(null), Boolean(stepFormTarget));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setCreatedInviteBanner(null);
    try {
      const res = await apiFetch<{
        id: string;
        inviteUrl: string | null;
        inviteEmailStatus: string | null;
        inviteEmailError: string | null;
      }>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          workflow_type: wfType,
          template_id: templateId || undefined,
          title: title || undefined,
          employee_id: employeeId || undefined,
          applicant_name: applicantName || undefined,
          applicant_email: applicantEmail || undefined,
          send_invite: wfType === 'onboarding' ? sendInvite : false,
          target_department_id: targetDeptId || undefined,
          target_classification_id: targetClassId || undefined,
          target_job_title: targetTitle || undefined,
          effective_date: effectiveDate,
          notes,
        }),
      });
      setShowModal(false);
      setTemplateId('');
      setTitle('');
      setApplicantName('');
      setApplicantEmail('');
      setSendInvite(true);
      setTargetTitle('');
      setNotes('');
      if (res.inviteUrl) {
        setCreatedInviteBanner({
          url: res.inviteUrl,
          emailStatus: res.inviteEmailStatus,
          emailError: res.inviteEmailError,
        });
      }
      setMessage('Workflow launched.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workflow');
    }
  };

  const handleToggleStep = async (wfId: string, stepId: string, completed: boolean) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(wfId)}/steps/${encodeURIComponent(stepId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ completed }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update step');
    }
  };

  const handleApprovalDecision = async (
    wfId: string,
    stepId: string,
    decision: 'approved' | 'rejected' | 'changes_requested',
  ) => {
    setError(null);
    setMessage(null);
    const comment = approvalComments[`${wfId}:${stepId}`] || '';
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(wfId)}/steps/${encodeURIComponent(stepId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ decision, comment }),
      });
      setMessage(`Approval decision recorded: ${decision.replace('_', ' ')}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record approval decision');
    }
  };

  const handleDispatchEsign = async (wfId: string, stepId: string, letterTemplateId?: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(wfId)}/steps/${encodeURIComponent(stepId)}/request-esign`, {
        method: 'POST',
        body: JSON.stringify({ letter_template_id: letterTemplateId }),
      });
      setMessage('Electronic signature request dispatched to employee.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch e-signature request');
    }
  };

  const handleSubmitStepForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stepFormTarget) return;
    setError(null);
    setMessage(null);
    const { form, wfId, stepId } = stepFormTarget;
    if (
      form.requires_signature &&
      (!stepFormSig.signed_name.trim() || !stepFormSig.signature_data_url || !stepFormSig.consent_accepted)
    ) {
      setError('Electronic signature and consent are required.');
      return;
    }
    try {
      await apiFetch(`/api/forms/${encodeURIComponent(form.id)}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          answers: stepFormAnswers,
          workflow_id: wfId,
          workflow_step_id: stepId,
          ...(form.requires_signature ? stepFormSig : {}),
        }),
      });
      setStepFormTarget(null);
      setMessage('Form submitted and workflow step completed.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit step form');
    }
  };

  const openEditWorkflow = (wf: WorkflowRecord) => {
    setEditingWf(wf);
    setEditWfTitle(wf.title);
    setEditWfEffectiveDate(wf.effective_date || '');
    setEditWfDeptId(wf.target_department_id || '');
    setEditWfClassId(wf.target_classification_id || '');
    setEditWfTitleTarget(wf.target_job_title || '');
    setEditWfStatus(wf.status);
    setEditWfNotes(wf.notes || '');
    setEditWfEnforceSeq(Boolean(wf.enforce_sequence));
  };

  const handleSaveEditWorkflow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingWf) return;
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(editingWf.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: editWfTitle,
          effective_date: editWfEffectiveDate || null,
          target_department_id: editWfDeptId || null,
          target_classification_id: editWfClassId || null,
          target_job_title: editWfTitleTarget || null,
          status: editWfStatus,
          notes: editWfNotes,
          enforce_sequence: editWfEnforceSeq,
        }),
      });
      setEditingWf(null);
      setMessage('Workflow updated.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update workflow');
    }
  };

  const handleDeleteWorkflow = async (wfId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(wfId)}`, { method: 'DELETE' });
      setConfirmDeleteWfId(null);
      setMessage('Workflow deleted.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete workflow');
    }
  };

  const filtered = workflows.filter((w) => {
    if (filterType && w.workflow_type !== filterType) return false;
    if (filterStatus && w.status !== filterStatus) return false;
    if (onlyPendingMe) {
      const hasMyPending = w.steps.some((st, idx) => {
        if (st.completed) return false;
        if (!canUserActOnStep(user, st, w.employee_id)) return false;
        if (w.enforce_sequence && w.steps.slice(0, idx).some((p) => !p.completed)) return false;
        return true;
      });
      if (!hasMyPending) return false;
    }
    return true;
  });

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-[#CBD5E1] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="h-8 px-2 text-xs border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
          >
            <option value="">All Workflow Types</option>
            <option value="onboarding">Onboarding</option>
            <option value="position_change">Position Change / Transfer</option>
            <option value="termination">Termination / Offboarding</option>
            <option value="leave_of_absence">Leave of Absence</option>
            <option value="job_requisition">Job Requisition Approval</option>
            <option value="custom_approval">Custom Approval Process</option>
          </select>
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="h-8 px-2 text-xs border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
          >
            <option value="">All Statuses</option>
            <option value="open">Open</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-xs text-[#374151] px-2 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyPendingMe}
              onChange={(e) => setOnlyPendingMe(e.target.checked)}
            />
            <span>Pending My Action / Approval</span>
          </label>
        </div>

        {canInitiate && (
          <button
            type="button"
            onClick={() => setShowModal(true)}
            className="h-8 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Workflow</span>
          </button>
        )}
      </div>

      {message && <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-xs text-emerald-900">{message}</div>}
      {error && <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900">{error}</div>}
      {createdInviteBanner && (
        <div className="bg-[#F6F8FA] border border-[#1D4E89] px-4 py-3 text-xs space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[#111827]">
              Onboarding account activation link generated (
              {createdInviteBanner.emailStatus === 'sent'
                ? 'emailed automatically'
                : createdInviteBanner.emailStatus === 'failed'
                  ? `email delivery failed: ${createdInviteBanner.emailError || 'check SMTP'}`
                  : 'copy and send to new hire'}
              ):
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(createdInviteBanner.url)}
                className="px-2.5 py-1 bg-[#1D4E89] text-white font-semibold flex items-center gap-1"
              >
                <Copy className="w-3 h-3" />
                <span>Copy Link</span>
              </button>
              <button
                type="button"
                onClick={() => setCreatedInviteBanner(null)}
                className="px-2 py-1 border border-[#CBD5E1] bg-white"
              >
                Dismiss
              </button>
            </div>
          </div>
          <div className="font-mono text-[11px] break-all select-all text-[#1D4E89]">
            {createdInviteBanner.url}
          </div>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-[#CBD5E1] p-6 text-xs text-[#4B5563]">Loading workflows...</div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-[#CBD5E1] p-6 text-xs text-[#4B5563] flex items-center justify-between">
          <span>No workflows found for the selected filter.</span>
          {canInitiate && (
            <button
              type="button"
              onClick={() => setShowModal(true)}
              className="px-3 py-1.5 bg-[#1D4E89] text-white font-semibold"
            >
              New Workflow
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((wf) => {
            const doneCount = wf.steps.filter((s) => s.completed).length;
            return (
              <div key={wf.id} className="bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[#111827]">{wf.title}</div>
                    <div className="text-[11px] text-[#4B5563] font-mono">
                      {wf.workflow_type.replace(/_/g, ' ')} ·{' '}
                      {wf.first_name
                        ? `${wf.first_name} ${wf.last_name} (${wf.employee_number})`
                        : wf.applicant_name || 'Organization / Requisition'}{' '}
                      · Effective {wf.effective_date || 'TBD'}
                      {wf.enforce_sequence ? ' · Sequential Order Enforced' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-[#111827]">
                    <span>
                      {doneCount}/{wf.steps.length} steps · <span className="uppercase">{wf.status}</span>
                    </span>
                    {canManage && (
                      <div className="inline-flex items-center gap-1 font-sans">
                        <button
                          type="button"
                          onClick={() => openEditWorkflow(wf)}
                          className="px-2 py-0.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] inline-flex items-center gap-1 text-[11px]"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        {confirmDeleteWfId === wf.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDeleteWorkflow(wf.id)}
                              className="px-2 py-0.5 bg-red-700 text-white font-semibold text-[11px]"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteWfId(null)}
                              className="px-2 py-0.5 border border-[#CBD5E1] bg-white text-[11px]"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteWfId(wf.id)}
                            className="p-1 text-[#4B5563] hover:text-red-700"
                            title="Delete workflow"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {wf.steps.map((step, idx) => {
                    const hasPriorIncomplete = Boolean(wf.enforce_sequence) && wf.steps.slice(0, idx).some((p) => !p.completed);
                    const editable = canUserActOnStep(user, step, wf.employee_id) && !hasPriorIncomplete;
                    const assigneeLabel =
                      step.assigneeDisplay ||
                      (step.assigneeRole === 'specific_role'
                        ? step.assigneeRoleId || 'Role'
                        : step.assigneeRole.toUpperCase());
                    const linkedForm = step.requiredFormId
                      ? lookups?.customForms.find((f) => f.id === step.requiredFormId)
                      : undefined;
                    const commentKey = `${wf.id}:${step.id}`;

                    return (
                      <div
                        key={step.id}
                        className={`p-3 border text-xs flex flex-col justify-between gap-2 ${
                          hasPriorIncomplete && !step.completed
                            ? 'border-[#E2E8F0] bg-[#F6F8FA] opacity-75'
                            : 'border-[#CBD5E1] bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          {step.stepType === 'approval' ? (
                            step.decision === 'approved' ? (
                              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                            ) : step.decision === 'rejected' ? (
                              <XCircle className="w-4 h-4 text-[#B91C1C] shrink-0 mt-0.5" />
                            ) : (
                              <Square className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                            )
                          ) : (
                            <button
                              type="button"
                              disabled={!editable}
                              onClick={() => handleToggleStep(wf.id, step.id, !step.completed)}
                              className="shrink-0 mt-0.5 disabled:opacity-50"
                              title={step.completed ? 'Mark incomplete' : 'Mark complete'}
                            >
                              {step.completed ? (
                                <CheckSquare className="w-4 h-4 text-[#15803D]" />
                              ) : (
                                <Square className="w-4 h-4 text-[#4B5563]" />
                              )}
                            </button>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className={step.completed ? 'line-through text-[#4B5563]' : 'text-[#111827] font-semibold'}>
                              {idx + 1}. {step.title}
                            </div>
                            <div className="text-[11px] font-mono text-[#4B5563] mt-0.5">
                              Type: {(step.stepType || 'task').toUpperCase()} · Assignee: {assigneeLabel}
                              {hasPriorIncomplete && !step.completed ? ' · Waiting on prior step' : ''}
                            </div>
                            {step.completedBy && (
                              <div className="text-[11px] font-mono text-[#15803D] mt-0.5">
                                {step.decision ? `${step.decision.toUpperCase()} by ` : 'Completed by '}
                                {step.completedBy}
                                {step.decisionComment ? ` — "${step.decisionComment}"` : ''}
                              </div>
                            )}
                            {!step.completed && step.decision && (
                              <div className="text-[11px] font-mono text-[#B91C1C] mt-0.5">
                                {step.decision.toUpperCase()} by {step.completedBy}
                                {step.decisionComment ? ` — "${step.decisionComment}"` : ''}
                              </div>
                            )}
                          </div>

                          {hasPriorIncomplete && !step.completed && <Lock className="w-3.5 h-3.5 text-[#4B5563] shrink-0" />}
                        </div>

                        {/* Interactive step controls */}
                        {!step.completed && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#E2E8F0]">
                            {step.stepType === 'approval' && editable && (
                              <div className="w-full space-y-1.5">
                                <input
                                  type="text"
                                  placeholder="Optional approval/rejection note..."
                                  value={approvalComments[commentKey] || ''}
                                  onChange={(e) =>
                                    setApprovalComments({ ...approvalComments, [commentKey]: e.target.value })
                                  }
                                  className="w-full h-7 px-2 border border-[#CBD5E1] text-[11px]"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleApprovalDecision(wf.id, step.id, 'approved')}
                                    className="px-2.5 h-7 bg-[#15803D] text-white font-semibold"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleApprovalDecision(wf.id, step.id, 'changes_requested')}
                                    className="px-2.5 h-7 border border-[#CBD5E1] bg-[#F6F8FA] text-[#111827]"
                                  >
                                    Request Changes
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleApprovalDecision(wf.id, step.id, 'rejected')}
                                    className="px-2.5 h-7 border border-red-300 text-red-700 hover:bg-red-50"
                                  >
                                    Reject
                                  </button>
                                </div>
                              </div>
                            )}

                            {linkedForm && editable && (
                              <button
                                type="button"
                                onClick={() => {
                                  setStepFormAnswers({});
                                  setStepFormSig({
                                    signature_mode: 'draw',
                                    signed_name: user.display_name,
                                    signature_data_url: '',
                                    consent_accepted: false,
                                  });
                                  setStepFormTarget({ wfId: wf.id, stepId: step.id, form: linkedForm });
                                }}
                                className="px-2.5 h-7 bg-[#1D4E89] text-white font-semibold flex items-center gap-1"
                              >
                                <ClipboardCheck className="w-3 h-3" />
                                <span>Complete Form: {linkedForm.name}</span>
                              </button>
                            )}

                            {(step.stepType === 'esign' || step.letterTemplateId) &&
                              wf.employee_id &&
                              (step.esignRequestId ? (
                                <span className="font-mono text-[11px] text-[#1D4E89]">
                                  E-Sign Sent ({step.esignRequestId})
                                </span>
                              ) : (
                                (canManage || user.permissions.includes('esign:manage')) && (
                                  <button
                                    type="button"
                                    onClick={() => handleDispatchEsign(wf.id, step.id, step.letterTemplateId)}
                                    className="px-2.5 h-7 bg-[#162B49] text-white font-semibold flex items-center gap-1"
                                  >
                                    <FileSignature className="w-3 h-3" />
                                    <span>Send E-Sign Request</span>
                                  </button>
                                )
                              ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* New Workflow Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
              <h3 className="text-xs font-semibold">Launch Workflow / Approval Process</h3>
              <button type="button" onClick={() => setShowModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="p-4 space-y-3 text-xs overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">Process Type</label>
                  <select
                    value={wfType}
                    onChange={(e) => {
                      setWfType(e.target.value as WorkflowType);
                      setTemplateId('');
                    }}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="onboarding">New Hire Onboarding</option>
                    <option value="position_change">Position Change / Transfer</option>
                    <option value="termination">Termination / Offboarding</option>
                    <option value="leave_of_absence">Leave of Absence</option>
                    <option value="job_requisition">Job Requisition Approval</option>
                    <option value="custom_approval">Custom Approval Process</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Process Template</label>
                  <select
                    value={templateId}
                    onChange={(e) => setTemplateId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Default Checklist</option>
                    {availableTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} ({tpl.steps.length} steps)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Effective Date</label>
                  <input
                    type="date"
                    required
                    value={effectiveDate}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              {/* Live Template Preview Panel */}
              <div className="bg-[#F6F8FA] border border-[#CBD5E1] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-[#162B49]">
                      Template Preview: {previewTemplate ? previewTemplate.name : 'Standard Built-In Checklist'}
                    </span>
                    {previewTemplate?.description && (
                      <div className="text-[11px] text-[#4B5563] mt-0.5">{previewTemplate.description}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[10px]">
                    <span className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] text-[#111827]">
                      {previewTemplate ? `${previewTemplate.steps.length} STEPS` : 'BUILT-IN'}
                    </span>
                    {previewTemplate && (
                      <span
                        className={`px-1.5 py-0.5 border ${
                          previewTemplate.enforce_sequence
                            ? 'bg-amber-50 border-amber-300 text-amber-900'
                            : 'bg-white border-[#CBD5E1] text-[#4B5563]'
                        }`}
                      >
                        {previewTemplate.enforce_sequence ? 'SEQUENTIAL ORDER' : 'FLEXIBLE ORDER'}
                      </span>
                    )}
                  </div>
                </div>

                {previewTemplate && previewTemplate.steps.length > 0 ? (
                  <ol className="space-y-1 max-h-40 overflow-y-auto pr-1">
                    {previewTemplate.steps.map((st, idx) => {
                      const assignee =
                        st.assigneeDisplay ||
                        (st.assigneeRole === 'specific_role'
                          ? st.assigneeRoleId || 'Role'
                          : st.assigneeRole.toUpperCase());
                      const linkedForm = st.requiredFormId
                        ? lookups?.customForms.find((f) => f.id === st.requiredFormId)
                        : null;
                      const linkedLetter = st.letterTemplateId
                        ? lookups?.letterTemplates.find((l) => l.id === st.letterTemplateId)
                        : null;
                      return (
                        <li
                          key={st.id || idx}
                          className="bg-white border border-[#E2E8F0] px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-[#1D4E89] mr-1.5">{idx + 1}.</span>
                            <span className="font-medium text-[#111827]">{st.title}</span>
                            {linkedForm && (
                              <span className="ml-1.5 text-[#4B5563]">· Form: {linkedForm.name}</span>
                            )}
                            {linkedLetter && (
                              <span className="ml-1.5 text-[#4B5563]">· Letter: {linkedLetter.name}</span>
                            )}
                            {st.requiredDocCategory && (
                              <span className="ml-1.5 text-[#4B5563]">· Doc: {st.requiredDocCategory}</span>
                            )}
                          </div>
                          <span className="font-mono text-[10px] text-[#4B5563] shrink-0">
                            {(st.stepType || 'task').toUpperCase()} · {assignee}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <div className="text-[11px] text-[#4B5563]">
                    Uses the standard default steps for {wfType.replace(/_/g, ' ')}. Configure custom templates under Admin &gt; Workflow Templates.
                  </div>
                )}
              </div>

              {wfType === 'onboarding' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium mb-1">Candidate Full Name *</label>
                      <input
                        type="text"
                        required
                        value={applicantName}
                        onChange={(e) => setApplicantName(e.target.value)}
                        className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium mb-1">Candidate Email *</label>
                      <input
                        type="email"
                        required
                        value={applicantEmail}
                        onChange={(e) => setApplicantEmail(e.target.value)}
                        className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                      />
                    </div>
                  </div>
                  <label className="flex items-start gap-2 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={sendInvite}
                      onChange={(e) => setSendInvite(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      Generate a secure one-time account setup link for this new hire (emailed automatically if SMTP is
                      configured)
                    </span>
                  </label>
                </>
              ) : (
                <div>
                  <label className="block font-medium mb-1">
                    Target Employee {wfType === 'custom_approval' || wfType === 'job_requisition' ? '(optional)' : '*'}
                  </label>
                  <select
                    required={wfType !== 'custom_approval' && wfType !== 'job_requisition'}
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">
                      {wfType === 'custom_approval' || wfType === 'job_requisition'
                        ? 'Organization-wide / None...'
                        : 'Select employee...'}
                    </option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.first_name} {e.last_name} ({e.employee_number})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {(wfType === 'onboarding' || wfType === 'position_change') && (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Target Department</label>
                    <select
                      value={targetDeptId}
                      onChange={(e) => setTargetDeptId(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">Unchanged</option>
                      {lookups?.departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Target Classification</label>
                    <select
                      value={targetClassId}
                      onChange={(e) => setTargetClassId(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">Unchanged</option>
                      {lookups?.classifications.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Target Job Title</label>
                    <JobTitleSelect
                      value={targetTitle}
                      onChange={(val, rec) => {
                        setTargetTitle(val);
                        if (rec?.department_id && !targetDeptId) setTargetDeptId(rec.department_id);
                      }}
                      lookups={lookups}
                      user={user}
                      onLookupsChanged={onLookupsChanged}
                      placeholder="Unchanged"
                      defaultDepartmentId={targetDeptId}
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block font-medium mb-1">Workflow Title (optional)</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Auto-generated if left blank"
                  className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                />
              </div>

              <div>
                <label className="block font-medium mb-1">Process Notes</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 h-8 border border-[#CBD5E1]">
                  Cancel
                </button>
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  Create Workflow
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Workflow Step Custom Form Modal */}
      {stepFormTarget && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-[#CBD5E1] flex flex-col max-h-[90vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <span className="text-xs font-semibold">
                {stepFormTarget.form.code} — {stepFormTarget.form.name}
              </span>
              <button type="button" onClick={() => setStepFormTarget(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitStepForm} className="p-4 overflow-y-auto space-y-4">
              <CustomFormRenderer
                fields={stepFormTarget.form.fields}
                answers={stepFormAnswers}
                onAnswersChange={setStepFormAnswers}
                requiresSignature={Boolean(stepFormTarget.form.requires_signature)}
                signatureStatement={stepFormTarget.form.signature_statement}
                defaultSignerName={user.display_name}
                onSignatureChange={setStepFormSig}
              />
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0] text-xs">
                <button
                  type="button"
                  onClick={() => setStepFormTarget(null)}
                  className="px-4 h-8 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  Submit &amp; Complete Step
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Workflow Modal */}
      {editingWf && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <span className="text-xs font-semibold">Edit Workflow — {editingWf.title}</span>
              <button type="button" onClick={() => setEditingWf(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEditWorkflow} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-medium mb-1">Workflow Title *</label>
                <input
                  type="text"
                  required
                  value={editWfTitle}
                  onChange={(e) => setEditWfTitle(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Status</label>
                  <select
                    value={editWfStatus}
                    onChange={(e) => setEditWfStatus(e.target.value as WorkflowRecord['status'])}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="open">Open</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Effective Date</label>
                  <input
                    type="date"
                    value={editWfEffectiveDate}
                    onChange={(e) => setEditWfEffectiveDate(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
              </div>
              {(editingWf.workflow_type === 'onboarding' || editingWf.workflow_type === 'position_change') && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Target Department</label>
                    <select
                      value={editWfDeptId}
                      onChange={(e) => setEditWfDeptId(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">Unchanged</option>
                      {lookups?.departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Target Classification</label>
                    <select
                      value={editWfClassId}
                      onChange={(e) => setEditWfClassId(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="">Unchanged</option>
                      {lookups?.classifications.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Target Job Title</label>
                    <JobTitleSelect
                      value={editWfTitleTarget}
                      onChange={(val) => setEditWfTitleTarget(val)}
                      lookups={lookups}
                      user={user}
                      onLookupsChanged={onLookupsChanged}
                      placeholder="Unchanged"
                    />
                  </div>
                </div>
              )}
              <div>
                <label className="block font-medium mb-1">Process Notes</label>
                <textarea
                  rows={2}
                  value={editWfNotes}
                  onChange={(e) => setEditWfNotes(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editWfEnforceSeq}
                  onChange={(e) => setEditWfEnforceSeq(e.target.checked)}
                />
                <span>Enforce sequential step order</span>
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setEditingWf(null)}
                  className="px-4 h-8 border border-[#CBD5E1]"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  Save Workflow
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
