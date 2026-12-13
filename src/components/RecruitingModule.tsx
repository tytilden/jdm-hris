import React, { useCallback, useEffect, useState } from 'react';
import {
  Briefcase,
  CheckCircle2,
  Copy,
  Download,
  FileSignature,
  KeyRound,
  Plus,
  Search,
  Trash2,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import { apiFetch, downloadApplicantResume, fileToBase64 } from '../lib/api.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type {
  ApplicantProfileRecord,
  AuthUser,
  EmployeeRecord,
  JobApplicationRecord,
  JobPostingRecord,
  LookupsData,
} from '../types.ts';
import { CustomFormRenderer } from './CustomFormRenderer.tsx';
import { JobTitleSelect } from './JobTitleSelect.tsx';
import { SignatureCapture, type SignaturePayload } from './SignatureCapture.tsx';

interface RecruitingModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
  initialApplyJobId?: string | null;
  onConsumedInitialJob?: () => void;
  onNavigate?: (tab: string) => void;
  onLookupsChanged?: () => Promise<void> | void;
}

export function RecruitingModule({
  user,
  lookups,
  initialApplyJobId,
  onConsumedInitialJob,
  onNavigate,
  onLookupsChanged,
}: RecruitingModuleProps) {
  const canPost = user.permissions.includes('recruiting:post') || user.permissions.includes('admin:config');
  const canReview = user.permissions.includes('recruiting:review') || user.permissions.includes('admin:config');
  const canApply = user.permissions.includes('recruiting:apply') || user.permissions.includes('recruiting:read');

  const [subTab, setSubTab] = useState<'board' | 'my_apps' | 'profile' | 'manage'>(
    initialApplyJobId ? 'board' : canPost || canReview ? 'manage' : 'board',
  );
  const [jobs, setJobs] = useState<JobPostingRecord[]>([]);
  const [myApps, setMyApps] = useState<JobApplicationRecord[]>([]);
  const [applicantProfile, setApplicantProfile] = useState<ApplicantProfileRecord | null>(null);
  const [profileFirst, setProfileFirst] = useState('');
  const [profileLast, setProfileLast] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [profileAddress, setProfileAddress] = useState('');
  const [profileCity, setProfileCity] = useState('');
  const [profileState, setProfileState] = useState('');
  const [profilePostal, setProfilePostal] = useState('');
  const [profileHeadline, setProfileHeadline] = useState('');
  const [profileLinkedin, setProfileLinkedin] = useState('');
  const [profilePortfolio, setProfilePortfolio] = useState('');
  const [profileWorkAuth, setProfileWorkAuth] = useState(true);
  const [profileSummary, setProfileSummary] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmNewPwd, setConfirmNewPwd] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);

  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [selectedJob, setSelectedJob] = useState<JobPostingRecord | null>(null);
  const [pipelineJobId, setPipelineJobId] = useState<string>('');
  const [pipelineApps, setPipelineApps] = useState<JobApplicationRecord[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMessage(null);
    setError(null);
  }, [subTab]);

  // Apply modal state
  const [applyJob, setApplyJob] = useState<JobPostingRecord | null>(null);
  const [appFirst, setAppFirst] = useState('');
  const [appLast, setAppLast] = useState('');
  const [appEmail, setAppEmail] = useState('');
  const [appPhone, setAppPhone] = useState('');
  const [appCover, setAppCover] = useState('');
  const [appAnswers, setAppAnswers] = useState<Record<string, unknown>>({});
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [appSig, setAppSig] = useState<SignaturePayload>({
    signature_mode: 'draw',
    signed_name: user.display_name,
    signature_data_url: '',
    consent_accepted: false,
  });
  const [applying, setApplying] = useState(false);

  // Create/Edit job modal
  const [showJobModal, setShowJobModal] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobTitleInput, setJobTitleInput] = useState('');
  const [jobTitleId, setJobTitleId] = useState('');
  const [pdId, setPdId] = useState('');
  const [deptId, setDeptId] = useState('');
  const [ccId, setCcId] = useState('');
  const [clsId, setClsId] = useState('');
  const [pgId, setPgId] = useState('');
  const [location, setLocation] = useState('Portland, OR / Hybrid');
  const [empType, setEmpType] = useState('Full-Time');
  const [visibility, setVisibility] = useState<'both' | 'external' | 'internal'>('both');
  const [jobStatus, setJobStatus] = useState<'draft' | 'pending_approval' | 'published' | 'closed'>('published');
  const [compDisplay, setCompDisplay] = useState('');
  const [summary, setSummary] = useState('');
  const [responsibilities, setResponsibilities] = useState('');
  const [qualifications, setQualifications] = useState('');
  const [appFormId, setAppFormId] = useState('frm_job_app_standard');
  const [onboardTplId, setOnboardTplId] = useState('wft_onboarding_default');
  const [offerTplId, setOfferTplId] = useState('lt_offer');
  const [approvalTplId, setApprovalTplId] = useState('wft_job_req_default');
  const [hiringManagerId, setHiringManagerId] = useState('');
  const [closesAt, setClosesAt] = useState('');
  const [requireEsign, setRequireEsign] = useState(true);
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(null);

  // Pipeline review & convert modal
  const [inspectApp, setInspectApp] = useState<JobApplicationRecord | null>(null);
  const [convertApp, setConvertApp] = useState<JobApplicationRecord | null>(null);
  const [convertStartDate, setConvertStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [convertSendOffer, setConvertSendOffer] = useState(true);
  const [confirmWithdrawId, setConfirmWithdrawId] = useState<string | null>(null);

  useEscapeKey(() => setApplyJob(null), Boolean(applyJob));
  useEscapeKey(() => setShowJobModal(false), showJobModal);
  useEscapeKey(() => setInspectApp(null), Boolean(inspectApp));
  useEscapeKey(() => setConvertApp(null), Boolean(convertApp));

  const loadJobsAndApps = useCallback(async () => {
    setLoading(true);
    try {
      const [jobList, myAppList] = await Promise.all([
        apiFetch<JobPostingRecord[]>('/api/recruiting/jobs'),
        apiFetch<JobApplicationRecord[]>('/api/recruiting/my-applications'),
      ]);
      setJobs(jobList);
      setMyApps(myAppList);
      if (jobList.length > 0 && !selectedJob) {
        setSelectedJob(jobList[0]);
      }
      if (jobList.length > 0 && !pipelineJobId) {
        setPipelineJobId(jobList[0].id);
      }
      if (user.permissions.includes('directory:read')) {
        const emps = await apiFetch<EmployeeRecord[]>('/api/employees');
        setEmployees(emps);
      }
      if (canApply || user.role_id === 'external_applicant') {
        try {
          const prof = await apiFetch<ApplicantProfileRecord>('/api/recruiting/profile');
          setApplicantProfile(prof);
          setProfileFirst(prof.first_name || '');
          setProfileLast(prof.last_name || '');
          setProfilePhone(prof.phone || '');
          setProfileAddress(prof.address_line1 || '');
          setProfileCity(prof.city || '');
          setProfileState(prof.state || '');
          setProfilePostal(prof.postal_code || '');
          setProfileHeadline(prof.headline || '');
          setProfileLinkedin(prof.linkedin_url || '');
          setProfilePortfolio(prof.portfolio_url || '');
          setProfileWorkAuth(Boolean(prof.work_authorized));
          setProfileSummary(prof.summary || '');
        } catch {
          // ignore if profile endpoint not applicable
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load recruiting data');
    } finally {
      setLoading(false);
    }
  }, [canApply, pipelineJobId, selectedJob, user.permissions, user.role_id]);

  const loadPipeline = useCallback(async (jobId: string) => {
    if (!canReview || !jobId) return;
    try {
      const apps = await apiFetch<JobApplicationRecord[]>(
        `/api/recruiting/jobs/${encodeURIComponent(jobId)}/applications`,
      );
      setPipelineApps(apps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load applications');
    }
  }, [canReview]);

  useEffect(() => {
    loadJobsAndApps();
  }, [loadJobsAndApps]);

  useEffect(() => {
    if (subTab === 'manage' && pipelineJobId && canReview) {
      loadPipeline(pipelineJobId);
    }
  }, [subTab, pipelineJobId, canReview, loadPipeline]);

  const openApplyModal = (job: JobPostingRecord) => {
    const nameParts = user.display_name.trim().split(/\s+/);
    setAppFirst(applicantProfile?.first_name || nameParts[0] || '');
    setAppLast(applicantProfile?.last_name || nameParts.slice(1).join(' ') || '');
    setAppEmail(applicantProfile?.email || user.email);
    setAppPhone(applicantProfile?.phone || '');
    setAppCover(applicantProfile?.summary || '');
    setAppAnswers({});
    setResumeFile(null);
    setAppSig({
      signature_mode: 'draw',
      signed_name:
        applicantProfile && (applicantProfile.first_name || applicantProfile.last_name)
          ? `${applicantProfile.first_name} ${applicantProfile.last_name}`.trim()
          : user.display_name,
      signature_data_url: '',
      consent_accepted: false,
    });
    setApplyJob(job);
    setError(null);
  };

  useEffect(() => {
    if (!initialApplyJobId || loading || jobs.length === 0) return;
    const match = jobs.find((j) => j.id === initialApplyJobId && j.status === 'published');
    if (match) {
      setSubTab('board');
      setSelectedJob(match);
      const alreadyApplied = myApps.some((a) => a.job_id === match.id && a.stage !== 'withdrawn');
      if (!alreadyApplied) {
        const nameParts = user.display_name.trim().split(/\s+/);
        setAppFirst(applicantProfile?.first_name || nameParts[0] || '');
        setAppLast(applicantProfile?.last_name || nameParts.slice(1).join(' ') || '');
        setAppEmail(applicantProfile?.email || user.email);
        setAppPhone(applicantProfile?.phone || '');
        setAppCover(applicantProfile?.summary || '');
        setAppAnswers({});
        setResumeFile(null);
        setAppSig({
          signature_mode: 'draw',
          signed_name:
            applicantProfile && (applicantProfile.first_name || applicantProfile.last_name)
              ? `${applicantProfile.first_name} ${applicantProfile.last_name}`.trim()
              : user.display_name,
          signature_data_url: '',
          consent_accepted: false,
        });
        setApplyJob(match);
      }
    }
    onConsumedInitialJob?.();
  }, [initialApplyJobId, loading, jobs, myApps, applicantProfile, user.display_name, user.email, onConsumedInitialJob]);

  const handleSaveApplicantProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSavingProfile(true);
    try {
      await apiFetch('/api/recruiting/profile', {
        method: 'PUT',
        body: JSON.stringify({
          first_name: profileFirst,
          last_name: profileLast,
          phone: profilePhone,
          address_line1: profileAddress,
          city: profileCity,
          state: profileState,
          postal_code: profilePostal,
          headline: profileHeadline,
          linkedin_url: profileLinkedin,
          portfolio_url: profilePortfolio,
          work_authorized: profileWorkAuth,
          summary: profileSummary,
        }),
      });
      setMessage('Applicant profile saved.');
      await loadJobsAndApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (newPwd.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    if (newPwd !== confirmNewPwd) {
      setError('New passwords do not match.');
      return;
    }
    setSavingPwd(true);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currPwd, newPassword: newPwd }),
      });
      setCurrPwd('');
      setNewPwd('');
      setConfirmNewPwd('');
      setMessage('Account password updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setSavingPwd(false);
    }
  };

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyJob) return;
    setError(null);
    setMessage(null);

    const needsSign = Boolean(applyJob.require_esign_on_apply) || Boolean(applyJob.application_form?.requires_signature);
    if (needsSign && (!appSig.signed_name.trim() || !appSig.signature_data_url || !appSig.consent_accepted)) {
      setError('Please complete your electronic signature and attestation consent before submitting.');
      return;
    }

    setApplying(true);
    try {
      let resumePayload: { resume_filename?: string; resume_mime_type?: string; resume_base64?: string } = {};
      if (resumeFile) {
        resumePayload = {
          resume_filename: resumeFile.name,
          resume_mime_type: resumeFile.type || 'application/octet-stream',
          resume_base64: await fileToBase64(resumeFile),
        };
      }
      const res = await apiFetch<{ application_number: string }>(
        `/api/recruiting/jobs/${encodeURIComponent(applyJob.id)}/apply`,
        {
          method: 'POST',
          body: JSON.stringify({
            first_name: appFirst,
            last_name: appLast,
            email: appEmail,
            phone: appPhone,
            cover_note: appCover,
            answers: appAnswers,
            ...resumePayload,
            ...(needsSign ? appSig : {}),
          }),
        },
      );
      setApplyJob(null);
      setMessage(`Application ${res.application_number} submitted with electronic attestation.`);
      setSubTab('my_apps');
      await loadJobsAndApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit application');
    } finally {
      setApplying(false);
    }
  };

  const openNewJobModal = () => {
    setEditingJobId(null);
    setJobTitleInput('');
    setJobTitleId('');
    setPdId('');
    setDeptId('');
    setCcId('');
    setClsId('');
    setPgId('');
    setLocation('Oregon / Hybrid');
    setEmpType('Full-Time');
    setVisibility('both');
    setJobStatus('published');
    setCompDisplay('');
    setSummary('');
    setResponsibilities('');
    setQualifications('');
    setAppFormId(lookups?.customForms.find((f) => f.form_type === 'job_application')?.id || 'frm_job_app_standard');
    setOnboardTplId(lookups?.workflowTemplates.find((w) => w.workflow_type === 'onboarding')?.id || 'wft_onboarding_default');
    setOfferTplId(lookups?.letterTemplates[0]?.id || 'lt_offer');
    setApprovalTplId(lookups?.workflowTemplates.find((w) => w.workflow_type === 'job_requisition')?.id || 'wft_job_req_default');
    setHiringManagerId('');
    setClosesAt('');
    setRequireEsign(true);
    setShowJobModal(true);
  };

  const openEditJobModal = (job: JobPostingRecord) => {
    setEditingJobId(job.id);
    setJobTitleInput(job.title);
    setJobTitleId(job.job_title_id || '');
    setPdId(job.position_description_id || '');
    setDeptId(job.department_id || '');
    setCcId(job.cost_center_id || '');
    setClsId(job.classification_id || '');
    setPgId(job.pay_grade_id || '');
    setLocation(job.location);
    setEmpType(job.employment_type);
    setVisibility(job.visibility);
    setJobStatus(job.status);
    setCompDisplay(job.compensation_display);
    setSummary(job.summary);
    setResponsibilities(job.responsibilities);
    setQualifications(job.qualifications);
    setAppFormId(job.application_form_id || '');
    setOnboardTplId(job.onboarding_template_id || '');
    setOfferTplId(job.offer_letter_template_id || '');
    setHiringManagerId(job.hiring_manager_id || '');
    setClosesAt(job.closes_at || '');
    setRequireEsign(Boolean(job.require_esign_on_apply));
    setShowJobModal(true);
  };

  const handleSaveJob = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const payload = {
      title: jobTitleInput,
      job_title_id: jobTitleId || null,
      position_description_id: pdId || null,
      department_id: deptId || null,
      cost_center_id: ccId || null,
      classification_id: clsId || null,
      pay_grade_id: pgId || null,
      location,
      employment_type: empType,
      visibility,
      status: jobStatus,
      compensation_display: compDisplay,
      summary,
      responsibilities,
      qualifications,
      application_form_id: appFormId || null,
      onboarding_template_id: onboardTplId || null,
      offer_letter_template_id: offerTplId || null,
      approval_template_id: approvalTplId || undefined,
      hiring_manager_id: hiringManagerId || null,
      closes_at: closesAt || null,
      require_esign_on_apply: requireEsign,
    };
    try {
      if (editingJobId) {
        await apiFetch(`/api/recruiting/jobs/${encodeURIComponent(editingJobId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Job posting updated.');
      } else {
        const created = await apiFetch<{ req_number: string; approval_workflow_id: string | null }>(
          '/api/recruiting/jobs',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
        );
        setMessage(
          created.approval_workflow_id
            ? `Requisition ${created.req_number} created and routed to Workflow Approvals before publishing.`
            : `Job posting ${created.req_number} created.`,
        );
      }
      setShowJobModal(false);
      await loadJobsAndApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save job posting');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    setError(null);
    try {
      await apiFetch(`/api/recruiting/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      setConfirmDeleteJobId(null);
      setMessage('Job posting deleted.');
      await loadJobsAndApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete job posting');
    }
  };

  const handleStageUpdate = async (appId: string, stage: string, reviewerNotes: string) => {
    setError(null);
    try {
      await apiFetch(`/api/recruiting/applications/${encodeURIComponent(appId)}/stage`, {
        method: 'PATCH',
        body: JSON.stringify({ stage, reviewer_notes: reviewerNotes }),
      });
      await loadPipeline(pipelineJobId);
      setMessage('Applicant stage updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update stage');
    }
  };

  const handleConvertApplicant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertApp) return;
    setError(null);
    try {
      const res = await apiFetch<{ wfId: string; offerEsignId: string | null }>(
        `/api/recruiting/applications/${encodeURIComponent(convertApp.id)}/convert-onboarding`,
        {
          method: 'POST',
          body: JSON.stringify({
            start_date: convertStartDate,
            send_offer_esign: convertSendOffer,
          }),
        },
      );
      setConvertApp(null);
      setMessage(
        res.offerEsignId
          ? 'Applicant converted to Onboarding Workflow and Offer Letter dispatched for electronic signature.'
          : 'Applicant converted to Onboarding Workflow.',
      );
      await loadPipeline(pipelineJobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to convert applicant');
    }
  };

  const handleWithdraw = async (appId: string) => {
    try {
      await apiFetch(`/api/recruiting/applications/${encodeURIComponent(appId)}/withdraw`, { method: 'POST' });
      setConfirmWithdrawId(null);
      await loadJobsAndApps();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to withdraw application');
    }
  };

  const publishedVisibleJobs = jobs.filter((j) => {
    if (j.status !== 'published') return false;
    if (user.role_id === 'external_applicant' && j.visibility === 'internal') return false;
    if (user.role_id !== 'external_applicant' && !canPost && !canReview && j.visibility === 'external') return false;
    if (!searchTerm.trim()) return true;
    const q = searchTerm.trim().toLowerCase();
    return (
      j.title.toLowerCase().includes(q) ||
      j.req_number.toLowerCase().includes(q) ||
      (j.department_name || '').toLowerCase().includes(q) ||
      j.location.toLowerCase().includes(q)
    );
  });

  const activeBoardSelection =
    selectedJob && publishedVisibleJobs.some((j) => j.id === selectedJob.id)
      ? selectedJob
      : publishedVisibleJobs[0] || null;

  return (
    <div className="space-y-4 text-xs">
      {/* Sub-navigation bar */}
      <div className="bg-white border border-[#CBD5E1] px-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex overflow-x-auto">
          {canApply && (
            <button
              type="button"
              onClick={() => setSubTab('board')}
              className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === 'board' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
              }`}
            >
              Open Positions
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubTab('my_apps')}
            className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
              subTab === 'my_apps' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
            }`}
          >
            My Applications ({myApps.length})
          </button>
          {(canApply || user.role_id === 'external_applicant') && (
            <button
              type="button"
              onClick={() => setSubTab('profile')}
              className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === 'profile' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
              }`}
            >
              My Profile
            </button>
          )}
          {(canPost || canReview) && (
            <button
              type="button"
              onClick={() => setSubTab('manage')}
              className={`px-4 py-2.5 font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === 'manage' ? 'border-[#1D4E89] text-[#1D4E89]' : 'border-transparent text-[#4B5563]'
              }`}
            >
              Requisitions &amp; Applicant Pipeline
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {(canPost || canReview) && (
            <button
              type="button"
              onClick={() => {
                const url = `${window.location.origin}/jobs`;
                void navigator.clipboard?.writeText(url);
                setMessage(`Copied public job board URL: ${url}`);
              }}
              className="h-7 px-2.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-[#111827] font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Copy className="w-3 h-3" />
              <span>Copy /jobs Link</span>
            </button>
          )}
          {canPost && (
            <button
              type="button"
              onClick={openNewJobModal}
              className="h-7 px-3 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Post Position</span>
            </button>
          )}
        </div>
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

      {/* Open Positions Board */}
      {subTab === 'board' && (
        <div className="space-y-3">
          <div className="bg-white border border-[#CBD5E1] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#4B5563] absolute left-2.5 top-2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search title, requisition ID, department, location..."
                className="h-8 pl-8 pr-3 border border-[#CBD5E1] w-72 focus:outline-none focus:border-[#1D4E89]"
              />
            </div>
            <div className="text-[#4B5563] font-mono tabular-nums">
              {publishedVisibleJobs.length} published opening{publishedVisibleJobs.length === 1 ? '' : 's'} ·{' '}
              {user.role_id === 'external_applicant' ? 'External Portal' : 'Internal Employee Portal'}
            </div>
          </div>

          {loading ? (
            <div className="bg-white border border-[#CBD5E1] p-6 text-[#4B5563]">Loading open positions...</div>
          ) : publishedVisibleJobs.length === 0 ? (
            <div className="bg-white border border-[#CBD5E1] p-6 flex items-center justify-between text-[#4B5563]">
              <span>No published job postings are currently open for your account scope.</span>
              {canPost && (
                <button
                  type="button"
                  onClick={openNewJobModal}
                  className="px-3 py-1.5 bg-[#1D4E89] text-white font-semibold"
                >
                  Create First Job Posting
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-5 bg-white border border-[#CBD5E1] divide-y divide-[#E2E8F0]">
                {publishedVisibleJobs.map((job) => {
                  const isSel = activeBoardSelection?.id === job.id;
                  const alreadyApplied = myApps.some((a) => a.job_id === job.id && a.stage !== 'withdrawn');
                  return (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => setSelectedJob(job)}
                      className={`w-full text-left p-3.5 transition-colors ${
                        isSel ? 'bg-[#EDF1F5]' : 'hover:bg-[#F6F8FA]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-[#1D4E89] font-semibold">{job.req_number}</span>
                        <span className="font-mono text-[11px] text-[#4B5563]">
                          {job.visibility === 'internal'
                            ? 'Internal Only'
                            : job.visibility === 'external'
                              ? 'External'
                              : 'Internal & External'}
                        </span>
                      </div>
                      <div className="font-semibold text-sm text-[#111827] mt-0.5">{job.title}</div>
                      <div className="text-[11px] text-[#4B5563] mt-1">
                        {job.department_name || 'General'} · {job.location} · {job.employment_type}
                      </div>
                      {alreadyApplied && (
                        <div className="text-[11px] font-mono text-[#15803D] mt-1">Application Submitted</div>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
                {activeBoardSelection ? (
                  <div>
                    <div className="px-5 py-3.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-mono text-[11px] text-[#1D4E89] font-semibold">
                          {activeBoardSelection.req_number} · {activeBoardSelection.employment_type}
                        </div>
                        <h3 className="text-base font-semibold text-[#111827]">{activeBoardSelection.title}</h3>
                        <div className="text-[#4B5563] mt-0.5">
                          {activeBoardSelection.department_name || 'General'} · {activeBoardSelection.location}
                          {activeBoardSelection.compensation_display
                            ? ` · ${activeBoardSelection.compensation_display}`
                            : ''}
                        </div>
                      </div>
                      {(() => {
                        const already = myApps.some(
                          (a) => a.job_id === activeBoardSelection.id && a.stage !== 'withdrawn',
                        );
                        const wrongScope =
                          (user.role_id === 'external_applicant' && activeBoardSelection.visibility === 'internal') ||
                          (user.role_id !== 'external_applicant' && activeBoardSelection.visibility === 'external');
                        if (already) {
                          return (
                            <span className="px-3 py-1.5 bg-emerald-50 border border-emerald-300 text-emerald-900 font-semibold">
                              Applied
                            </span>
                          );
                        }
                        if (wrongScope) {
                          return (
                            <span className="px-3 py-1.5 bg-[#F6F8FA] border border-[#CBD5E1] text-[#4B5563]">
                              {activeBoardSelection.visibility === 'external'
                                ? 'External Candidates Only'
                                : 'Internal Employees Only'}
                            </span>
                          );
                        }
                        return (
                          <button
                            type="button"
                            onClick={() => openApplyModal(activeBoardSelection)}
                            className="px-4 h-9 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold flex items-center gap-1.5"
                          >
                            <Briefcase className="w-3.5 h-3.5" />
                            <span>Apply Now</span>
                          </button>
                        );
                      })()}
                    </div>

                    <div className="p-5 space-y-4 leading-relaxed">
                      {activeBoardSelection.summary && (
                        <div>
                          <h4 className="font-semibold text-[#111827] mb-1">Position Overview</h4>
                          <p className="whitespace-pre-wrap text-[#374151]">{activeBoardSelection.summary}</p>
                        </div>
                      )}
                      {activeBoardSelection.responsibilities && (
                        <div>
                          <h4 className="font-semibold text-[#111827] mb-1">Key Responsibilities</h4>
                          <p className="whitespace-pre-wrap text-[#374151]">{activeBoardSelection.responsibilities}</p>
                        </div>
                      )}
                      {activeBoardSelection.qualifications && (
                        <div>
                          <h4 className="font-semibold text-[#111827] mb-1">Minimum Qualifications</h4>
                          <p className="whitespace-pre-wrap text-[#374151]">{activeBoardSelection.qualifications}</p>
                        </div>
                      )}
                      <div className="pt-3 border-t border-[#E2E8F0] font-mono text-[11px] text-[#4B5563] flex flex-wrap gap-4">
                        <span>
                          Application Form: {activeBoardSelection.application_form?.name || 'Standard Application'}
                        </span>
                        {activeBoardSelection.closes_at && <span>Closes: {activeBoardSelection.closes_at}</span>}
                        {Boolean(activeBoardSelection.require_esign_on_apply) && (
                          <span>Electronic Signature Required on Submission</span>
                        )}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      )}

      {/* My Applications Tracker */}
      {subTab === 'my_apps' && (
        <div className="bg-white border border-[#CBD5E1]">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
            My Submitted Job Applications
          </div>
          {myApps.length === 0 ? (
            <div className="p-6 text-[#4B5563] flex items-center justify-between">
              <span>You have not submitted any job applications yet.</span>
              {canApply && (
                <button
                  type="button"
                  onClick={() => setSubTab('board')}
                  className="px-3 py-1.5 bg-[#1D4E89] text-white font-semibold"
                >
                  Browse Open Positions
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3">Application #</th>
                    <th className="py-2 px-3">Position</th>
                    <th className="py-2 px-3">Department</th>
                    <th className="py-2 px-3">Submitted</th>
                    <th className="py-2 px-3">E-Signature</th>
                    <th className="py-2 px-3">Stage</th>
                    <th className="py-2 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {myApps.map((app) => (
                    <tr key={app.id} className="hover:bg-[#F6F8FA]">
                      <td className="py-2 px-3 font-mono font-semibold text-[#1D4E89]">{app.application_number}</td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-[#111827]">{app.job_title}</div>
                        <div className="font-mono text-[11px] text-[#4B5563]">
                          {app.req_number} · {app.location}
                        </div>
                      </td>
                      <td className="py-2 px-3">{app.department_name || '—'}</td>
                      <td className="py-2 px-3 font-mono tabular-nums">{app.created_at.slice(0, 10)}</td>
                      <td className="py-2 px-3 font-mono">
                        {app.esign_request_id ? `Signed (${app.esign_status || 'signed'})` : 'Not required'}
                      </td>
                      <td className="py-2 px-3 font-mono uppercase font-semibold">{app.stage}</td>
                      <td className="py-2 px-3 text-right">
                        {app.stage !== 'withdrawn' && app.stage !== 'hired' && (
                          confirmWithdrawId === app.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleWithdraw(app.id)}
                                className="px-2 py-0.5 bg-red-700 text-white font-semibold"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmWithdrawId(null)}
                                className="px-2 py-0.5 border border-[#CBD5E1]"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmWithdrawId(app.id)}
                              className="px-2.5 py-1 border border-[#CBD5E1] hover:bg-red-50 hover:text-red-800"
                            >
                              Withdraw
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Applicant Profile & Account Security */}
      {subTab === 'profile' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <form onSubmit={handleSaveApplicantProfile} className="lg:col-span-8 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-[#1D4E89]" />
                <span>Candidate Profile</span>
              </span>
              <button
                type="submit"
                disabled={savingProfile}
                className="px-3 h-7 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
              >
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-[#4B5563]">
                Keep your contact details and background current. Saved information automatically pre-fills new job
                applications.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium mb-1">First Name *</label>
                  <input
                    type="text"
                    required
                    value={profileFirst}
                    onChange={(e) => setProfileFirst(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Last Name *</label>
                  <input
                    type="text"
                    required
                    value={profileLast}
                    onChange={(e) => setProfileLast(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Phone</label>
                  <input
                    type="tel"
                    value={profilePhone}
                    onChange={(e) => setProfilePhone(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Account Email</label>
                  <input
                    type="email"
                    disabled
                    value={applicantProfile?.email || user.email}
                    className="w-full h-8 px-2.5 border border-[#E2E8F0] bg-[#F6F8FA] text-[#4B5563]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Professional Headline</label>
                  <input
                    type="text"
                    placeholder="e.g. Senior Operations Analyst"
                    value={profileHeadline}
                    onChange={(e) => setProfileHeadline(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-medium mb-1">Street Address</label>
                  <input
                    type="text"
                    value={profileAddress}
                    onChange={(e) => setProfileAddress(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">City</label>
                  <input
                    type="text"
                    value={profileCity}
                    onChange={(e) => setProfileCity(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium mb-1">State</label>
                    <input
                      type="text"
                      maxLength={2}
                      value={profileState}
                      onChange={(e) => setProfileState(e.target.value.toUpperCase())}
                      placeholder="OR"
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">ZIP</label>
                    <input
                      type="text"
                      value={profilePostal}
                      onChange={(e) => setProfilePostal(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">LinkedIn URL</label>
                  <input
                    type="url"
                    placeholder="https://linkedin.com/in/..."
                    value={profileLinkedin}
                    onChange={(e) => setProfileLinkedin(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Portfolio / Website URL</label>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={profilePortfolio}
                    onChange={(e) => setProfilePortfolio(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium mb-1">Default Cover Note / Summary</label>
                <textarea
                  rows={3}
                  value={profileSummary}
                  onChange={(e) => setProfileSummary(e.target.value)}
                  className="w-full p-2.5 border border-[#CBD5E1]"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={profileWorkAuth}
                  onChange={(e) => setProfileWorkAuth(e.target.checked)}
                />
                <span>I am authorized to work in the United States without employer sponsorship.</span>
              </label>
            </div>
          </form>

          <form onSubmit={handleUpdatePassword} className="lg:col-span-4 bg-white border border-[#CBD5E1] self-start">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827] flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-[#1D4E89]" />
              <span>Change Password</span>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block font-medium mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={currPwd}
                  onChange={(e) => setCurrPwd(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                />
              </div>
              <div>
                <label className="block font-medium mb-1">New Password (min 10 chars)</label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                />
              </div>
              <div>
                <label className="block font-medium mb-1">Confirm New Password</label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={confirmNewPwd}
                  onChange={(e) => setConfirmNewPwd(e.target.value)}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                />
              </div>
              <button
                type="submit"
                disabled={savingPwd}
                className="w-full h-8 bg-[#162B49] hover:bg-[#1E3A61] text-white font-semibold disabled:opacity-50"
              >
                {savingPwd ? 'Updating...' : 'Update Password'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manage Requisitions & Pipeline */}
      {subTab === 'manage' && (canPost || canReview) && (
        <div className="space-y-4">
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">Job Requisitions &amp; Postings</span>
              <span className="font-mono text-[11px] text-[#4B5563]">{jobs.length} total</span>
            </div>
            {jobs.length === 0 ? (
              <div className="p-6 text-[#4B5563]">
                No job requisitions or postings created yet. Click <strong>Post Position</strong> above to create one.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Req #</th>
                      <th className="py-2 px-3">Title &amp; Department</th>
                      <th className="py-2 px-3">Visibility</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3 text-right">Applicants</th>
                      <th className="py-2 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {jobs.map((job) => (
                      <tr
                        key={job.id}
                        className={pipelineJobId === job.id ? 'bg-[#EDF1F5]' : 'hover:bg-[#F6F8FA]'}
                      >
                        <td className="py-2 px-3 font-mono font-semibold text-[#1D4E89]">{job.req_number}</td>
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">{job.title}</div>
                          <div className="text-[11px] text-[#4B5563]">
                            {job.department_name || 'Unassigned'} · {job.location}
                          </div>
                        </td>
                        <td className="py-2 px-3 font-mono">{job.visibility}</td>
                        <td className="py-2 px-3 font-mono uppercase">
                          {job.status}
                          {job.status === 'pending_approval' && onNavigate && (
                            <button
                              type="button"
                              onClick={() => onNavigate('workflows')}
                              className="ml-2 text-[#1D4E89] underline lowercase font-sans"
                            >
                              view approval
                            </button>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                          {job.application_count ?? 0}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canReview && (
                              <button
                                type="button"
                                onClick={() => setPipelineJobId(job.id)}
                                className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]"
                              >
                                View Applicants
                              </button>
                            )}
                            {canPost && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditJobModal(job)}
                                  className="px-2 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]"
                                >
                                  Edit
                                </button>
                                {confirmDeleteJobId === job.id ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteJob(job.id)}
                                      className="px-2 py-1 bg-red-700 text-white font-semibold"
                                    >
                                      Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteJobId(null)}
                                      className="px-2 py-1 border border-[#CBD5E1] bg-white"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteJobId(job.id)}
                                    className="p-1 text-[#4B5563] hover:text-red-700"
                                    title="Delete posting"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Applicant Pipeline for selected requisition */}
          {canReview && pipelineJobId && (
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#111827]">
                  Applicant Pipeline:{' '}
                  <span className="font-mono text-[#1D4E89]">
                    {jobs.find((j) => j.id === pipelineJobId)?.req_number || pipelineJobId}
                  </span>{' '}
                  — {jobs.find((j) => j.id === pipelineJobId)?.title}
                </div>
                <span className="font-mono text-[11px] text-[#4B5563]">
                  {pipelineApps.length} application{pipelineApps.length === 1 ? '' : 's'}
                </span>
              </div>

              {pipelineApps.length === 0 ? (
                <div className="p-6 text-[#4B5563]">No applicants have applied to this requisition yet.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                        <th className="py-2 px-3">App #</th>
                        <th className="py-2 px-3">Applicant</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Resume &amp; E-Sign</th>
                        <th className="py-2 px-3">Stage</th>
                        <th className="py-2 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      {pipelineApps.map((app) => (
                        <tr key={app.id} className="hover:bg-[#F6F8FA]">
                          <td className="py-2 px-3 font-mono font-semibold text-[#1D4E89]">
                            {app.application_number}
                          </td>
                          <td className="py-2 px-3">
                            <div className="font-semibold text-[#111827]">
                              {app.first_name} {app.last_name}
                            </div>
                            <div className="font-mono text-[11px] text-[#4B5563]">
                              {app.email}
                              {app.employee_number ? ` · ${app.employee_number}` : ''}
                            </div>
                          </td>
                          <td className="py-2 px-3 font-mono uppercase">{app.applicant_type}</td>
                          <td className="py-2 px-3 space-y-1">
                            {app.resume_filename ? (
                              <button
                                type="button"
                                onClick={() => downloadApplicantResume(app.id, app.resume_filename || 'resume.pdf')}
                                className="text-[#1D4E89] hover:underline flex items-center gap-1"
                              >
                                <Download className="w-3 h-3" />
                                <span>{app.resume_filename}</span>
                              </button>
                            ) : (
                              <span className="text-[#4B5563]">No resume</span>
                            )}
                            <div className="font-mono text-[11px] text-[#4B5563]">
                              {app.esign_request_id ? 'E-Signed Attestation' : 'Unsigned'}
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <select
                              value={app.stage}
                              onChange={(e) => handleStageUpdate(app.id, e.target.value, app.reviewer_notes)}
                              className="h-7 px-2 border border-[#CBD5E1] bg-white font-mono"
                            >
                              <option value="submitted">submitted</option>
                              <option value="screening">screening</option>
                              <option value="interview">interview</option>
                              <option value="offer">offer</option>
                              <option value="hired">hired</option>
                              <option value="rejected">rejected</option>
                              <option value="withdrawn">withdrawn</option>
                            </select>
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                            <button
                              type="button"
                              onClick={() => setInspectApp(app)}
                              className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA]"
                            >
                              Details
                            </button>
                            {app.workflow_id ? (
                              <span className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-50 border border-emerald-200 text-emerald-900 font-mono">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>Converted</span>
                              </span>
                            ) : (
                              app.stage !== 'rejected' &&
                              app.stage !== 'withdrawn' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConvertApp(app);
                                    setConvertStartDate(new Date().toISOString().slice(0, 10));
                                    setConvertSendOffer(true);
                                  }}
                                  className="px-2.5 py-1 bg-[#162B49] hover:bg-[#1E3A61] text-white font-semibold inline-flex items-center gap-1"
                                >
                                  <UserCheck className="w-3 h-3" />
                                  <span>{app.applicant_type === 'internal' ? 'Start Transfer' : 'Hire & Onboard'}</span>
                                </button>
                              )
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Submit Application Modal */}
      {applyJob && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
              <span className="font-semibold">
                Apply: {applyJob.title} ({applyJob.req_number})
              </span>
              <button type="button" onClick={() => setApplyJob(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitApplication} className="p-4 overflow-y-auto space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">First Name *</label>
                  <input
                    type="text"
                    required
                    value={appFirst}
                    onChange={(e) => setAppFirst(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Last Name *</label>
                  <input
                    type="text"
                    required
                    value={appLast}
                    onChange={(e) => setAppLast(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Email *</label>
                  <input
                    type="email"
                    required
                    value={appEmail}
                    onChange={(e) => setAppEmail(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Phone</label>
                  <input
                    type="tel"
                    value={appPhone}
                    onChange={(e) => setAppPhone(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium mb-1">Resume / CV (PDF, Word, or text, max 10 MB)</label>
                <input
                  type="file"
                  accept=".pdf,.doc,.docx,.txt"
                  onChange={(e) => setResumeFile(e.target.files?.[0] || null)}
                  className="w-full text-[11px] file:mr-2 file:py-1 file:px-2 file:border file:border-[#CBD5E1] file:bg-[#F6F8FA]"
                />
              </div>

              <div>
                <label className="block font-medium mb-1">Cover Note / Summary</label>
                <textarea
                  rows={2}
                  value={appCover}
                  onChange={(e) => setAppCover(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
              </div>

              {applyJob.application_form && applyJob.application_form.fields.length > 0 && (
                <div className="border-t border-[#E2E8F0] pt-3">
                  <div className="font-semibold text-[#162B49] mb-2">{applyJob.application_form.name}</div>
                  <CustomFormRenderer
                    fields={applyJob.application_form.fields}
                    answers={appAnswers}
                    onAnswersChange={setAppAnswers}
                  />
                </div>
              )}

              {(Boolean(applyJob.require_esign_on_apply) || Boolean(applyJob.application_form?.requires_signature)) && (
                <SignatureCapture
                  defaultName={`${appFirst} ${appLast}`.trim() || user.display_name}
                  statement={
                    applyJob.application_form?.signature_statement ||
                    'I certify that all statements made in this application are true and complete.'
                  }
                  onChange={setAppSig}
                />
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setApplyJob(null)}
                  className="px-4 h-8 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={applying}
                  className="px-4 h-8 bg-[#1D4E89] text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <FileSignature className="w-3.5 h-3.5" />
                  <span>{applying ? 'Submitting...' : 'Submit Signed Application'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit Job Posting Modal */}
      {showJobModal && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl bg-white border border-[#CBD5E1] flex flex-col max-h-[92vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between shrink-0">
              <span className="font-semibold">
                {editingJobId ? 'Edit Job Posting' : 'Create Job Posting / Requisition'}
              </span>
              <button type="button" onClick={() => setShowJobModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveJob} className="p-4 overflow-y-auto space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="md:col-span-2">
                  <label className="block font-medium mb-1">Posting Title *</label>
                  <input
                    type="text"
                    required
                    value={jobTitleInput}
                    onChange={(e) => setJobTitleInput(e.target.value)}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Standardized Job Title</label>
                  <JobTitleSelect
                    mode="id"
                    value={jobTitleId}
                    lookups={lookups}
                    user={user}
                    placeholder="Select or add job title..."
                    defaultDepartmentId={deptId}
                    onLookupsChanged={onLookupsChanged}
                    onChange={(val, jt) => {
                      setJobTitleId(val);
                      if (jt) {
                        if (!jobTitleInput) setJobTitleInput(jt.title);
                        if (jt.department_id) setDeptId(jt.department_id);
                        if (jt.pay_grade_id) setPgId(jt.pay_grade_id);
                      }
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <div>
                  <label className="block font-medium mb-1">Position Description</label>
                  <select
                    value={pdId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPdId(val);
                      const pd = lookups?.positionDescriptions.find((p) => p.id === val);
                      if (pd) {
                        if (!jobTitleInput) setJobTitleInput(pd.title);
                        if (pd.summary) setSummary(pd.summary);
                        if (pd.responsibilities) setResponsibilities(pd.responsibilities);
                        if (pd.qualifications) setQualifications(pd.qualifications);
                      }
                    }}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">None</option>
                    {lookups?.positionDescriptions.map((pd) => (
                      <option key={pd.id} value={pd.id}>
                        {pd.code} — {pd.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Department</label>
                  <select
                    value={deptId}
                    onChange={(e) => setDeptId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {lookups?.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Classification</label>
                  <select
                    value={clsId}
                    onChange={(e) => setClsId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Any</option>
                    {lookups?.classifications.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.pay_basis})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Pay Grade</label>
                  <select
                    value={pgId}
                    onChange={(e) => setPgId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unspecified</option>
                    {lookups?.payGrades.map((pg) => (
                      <option key={pg.id} value={pg.id}>
                        {pg.code} — {pg.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <div>
                  <label className="block font-medium mb-1">Visibility</label>
                  <select
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value as 'both' | 'external' | 'internal')}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="both">Internal &amp; External</option>
                    <option value="external">External Only</option>
                    <option value="internal">Internal Only</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Status</label>
                  <select
                    value={jobStatus}
                    onChange={(e) =>
                      setJobStatus(e.target.value as 'draft' | 'pending_approval' | 'published' | 'closed')
                    }
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="draft">Draft</option>
                    <option value="pending_approval">Submit for Approval</option>
                    <option value="published">Published (Live)</option>
                    <option value="closed">Closed</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Location</label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Employment Type</label>
                  <input
                    type="text"
                    value={empType}
                    onChange={(e) => setEmpType(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium mb-1">Compensation Display</label>
                  <input
                    type="text"
                    placeholder="e.g. $68,000 - $82,000 / yr"
                    value={compDisplay}
                    onChange={(e) => setCompDisplay(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Hiring Manager</label>
                  <select
                    value={hiringManagerId}
                    onChange={(e) => setHiringManagerId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Unassigned</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.first_name} {e.last_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Closing Date</label>
                  <input
                    type="date"
                    value={closesAt}
                    onChange={(e) => setClosesAt(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium mb-1">Application Form</label>
                  <select
                    value={appFormId}
                    onChange={(e) => setAppFormId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Basic Contact Only</option>
                    {lookups?.customForms.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.code} — {f.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Onboarding Workflow</label>
                  <select
                    value={onboardTplId}
                    onChange={(e) => setOnboardTplId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    {lookups?.workflowTemplates
                      .filter((w) => w.workflow_type === 'onboarding')
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium mb-1">Offer Letter Template</label>
                  <select
                    value={offerTplId}
                    onChange={(e) => setOfferTplId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">None</option>
                    {lookups?.letterTemplates.map((lt) => (
                      <option key={lt.id} value={lt.id}>
                        {lt.code} — {lt.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!editingJobId && jobStatus === 'pending_approval' && (
                <div>
                  <label className="block font-medium mb-1">Requisition Approval Workflow Template</label>
                  <select
                    value={approvalTplId}
                    onChange={(e) => setApprovalTplId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    {lookups?.workflowTemplates
                      .filter((w) => w.workflow_type === 'job_requisition' || w.workflow_type === 'custom_approval')
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.steps.length} steps)
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-medium mb-1">Summary</label>
                <textarea
                  rows={2}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Responsibilities</label>
                  <textarea
                    rows={3}
                    value={responsibilities}
                    onChange={(e) => setResponsibilities(e.target.value)}
                    className="w-full p-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Qualifications</label>
                  <textarea
                    rows={3}
                    value={qualifications}
                    onChange={(e) => setQualifications(e.target.value)}
                    className="w-full p-2 border border-[#CBD5E1]"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={requireEsign}
                  onChange={(e) => setRequireEsign(e.target.checked)}
                />
                <span>Require applicant electronic signature attestation upon submission</span>
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setShowJobModal(false)}
                  className="px-4 h-8 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  {editingJobId ? 'Update Job Posting' : 'Save Job Posting'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inspect Application Details Modal */}
      {inspectApp && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white border border-[#CBD5E1] flex flex-col max-h-[90vh]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <span className="font-semibold">
                {inspectApp.application_number} — {inspectApp.first_name} {inspectApp.last_name}
              </span>
              <button type="button" onClick={() => setInspectApp(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto space-y-3">
              <div className="p-3 bg-[#F6F8FA] border border-[#E2E8F0] grid grid-cols-2 gap-2 font-mono text-[11px]">
                <div>Email: {inspectApp.email}</div>
                <div>Phone: {inspectApp.phone || '—'}</div>
                <div>Applicant Type: {inspectApp.applicant_type}</div>
                <div>Stage: {inspectApp.stage}</div>
              </div>

              {inspectApp.cover_note && (
                <div>
                  <div className="font-semibold text-[#111827] mb-1">Cover Note</div>
                  <div className="p-3 border border-[#E2E8F0] whitespace-pre-wrap">{inspectApp.cover_note}</div>
                </div>
              )}

              <div>
                <div className="font-semibold text-[#111827] mb-1">Submitted Application Form Responses</div>
                <div className="border border-[#E2E8F0] divide-y divide-[#E2E8F0]">
                  {Object.entries(inspectApp.answers || {}).length === 0 ? (
                    <div className="p-3 text-[#4B5563]">No custom form fields answered.</div>
                  ) : (
                    Object.entries(inspectApp.answers).map(([k, v]) => (
                      <div key={k} className="px-3 py-2 flex justify-between gap-4">
                        <span className="font-mono text-[#4B5563]">{k}</span>
                        <span className="font-medium text-[#111827] text-right">
                          {Array.isArray(v) ? v.join(', ') : String(v)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div>
                <label className="block font-medium mb-1">Reviewer Notes</label>
                <textarea
                  rows={2}
                  value={inspectApp.reviewer_notes}
                  onChange={(e) => setInspectApp({ ...inspectApp, reviewer_notes: e.target.value })}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button type="button" onClick={() => setInspectApp(null)} className="px-4 h-8 border border-[#CBD5E1]">
                  Close
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await handleStageUpdate(inspectApp.id, inspectApp.stage, inspectApp.reviewer_notes);
                    setInspectApp(null);
                  }}
                  className="px-4 h-8 bg-[#1D4E89] text-white font-semibold"
                >
                  Save Reviewer Notes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Convert Applicant to Onboarding / Transfer Modal */}
      {convertApp && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <span className="font-semibold">
                {convertApp.applicant_type === 'internal' ? 'Start Internal Transfer' : 'Hire & Start Onboarding'}
              </span>
              <button type="button" onClick={() => setConvertApp(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConvertApplicant} className="p-4 space-y-3">
              <p className="text-[#374151]">
                Convert <strong>{convertApp.first_name} {convertApp.last_name}</strong> ({convertApp.application_number}) into an active{' '}
                {convertApp.applicant_type === 'internal' ? 'Position Change' : 'Onboarding'} workflow
                {convertApp.applicant_type === 'external'
                  ? ' and create their onboarding employee record'
                  : ''}
                .
              </p>
              <div>
                <label className="block font-medium mb-1">Effective / Start Date</label>
                <input
                  type="date"
                  required
                  value={convertStartDate}
                  onChange={(e) => setConvertStartDate(e.target.value)}
                  className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                />
              </div>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={convertSendOffer}
                  onChange={(e) => setConvertSendOffer(e.target.checked)}
                  className="mt-0.5"
                />
                <span>Dispatch Offer Letter for electronic signature automatically</span>
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button type="button" onClick={() => setConvertApp(null)} className="px-4 h-8 border border-[#CBD5E1]">
                  Cancel
                </button>
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  Confirm &amp; Launch Workflow
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
