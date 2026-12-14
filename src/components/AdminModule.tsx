import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  KeyRound,
  Mail,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UserCog,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { applyBrandingTheme, DEFAULT_BRANDING_CONFIG, resolveBranding } from '../lib/branding.ts';
import { useEscapeKey } from '../lib/useEscapeKey.ts';
import type {
  AccountInviteRecord,
  AuditLogRow,
  AuthUser,
  BenefitCategory,
  BenefitPlanRecord,
  BrandingConfig,
  CustomFormRecord,
  CustomFormType,
  EmployeeRecord,
  FormFieldDef,
  LeaveCategory,
  LeavePolicyRecord,
  LookupsData,
  Permission,
  SmtpConfigSummary,
  WorkflowAssigneeRole,
  WorkflowStepType,
  WorkflowTemplateStep,
  WorkflowType,
} from '../types.ts';

interface AdminConfigResponse {
  employeeIdConfig: {
    prefix: string;
    includeYear: boolean;
    separator: string;
    padding: number;
    nextSeq: number;
  };
  companyProfile: {
    name: string;
    legalName: string;
    state: string;
    feinLast4: string;
    oregonBin: string;
  };
  okta: {
    issuer: string;
    clientId: string;
    clientSecretConfigured: boolean;
    enabled: boolean;
    autoProvision: boolean;
    defaultRoleId: string;
    fromEnv: boolean;
    redirectUri: string;
  };
  smtp: SmtpConfigSummary;
  applicantPortal?: {
    requireEmailVerification: boolean;
  };
  branding?: BrandingConfig;
  scimMappings: Array<{
    scimPath: string;
    hrisField: string;
    direction: 'inbound' | 'outbound' | 'bidirectional';
    required: boolean;
  }>;
  scimTokens: Array<{
    id: string;
    name: string;
    token_prefix: string;
    last_used_at: string | null;
    revoked_at: string | null;
    created_at: string;
  }>;
  users: Array<{
    id: string;
    email: string;
    display_name: string;
    okta_sub: string | null;
    role_id: string;
    role_name: string;
    employee_id: string | null;
    status: string;
    email_verified?: number;
    last_login_at: string | null;
  }>;
  encryptionKeyConfigured: boolean;
}

const ALL_PERMISSIONS: Permission[] = [
  'directory:read',
  'directory:write',
  'pii:read',
  'pii:write',
  'workflows:read',
  'workflows:write',
  'vault:read',
  'vault:write',
  'vault:verify',
  'payroll:read',
  'payroll:run',
  'reports:read',
  'reports:export',
  'recruiting:read',
  'recruiting:post',
  'recruiting:review',
  'recruiting:apply',
  'forms:manage',
  'esign:manage',
  'admin:config',
  'integrations:manage',
  'audit:read',
  'self:read',
  'self:write',
];

type AdminSubTab =
  | 'org'
  | 'branding'
  | 'leave_benefits'
  | 'positions'
  | 'processes'
  | 'form_builder'
  | 'fields'
  | 'okta'
  | 'rbac'
  | 'audit';

const VALID_ADMIN_SUB_TABS: AdminSubTab[] = [
  'org',
  'branding',
  'leave_benefits',
  'positions',
  'processes',
  'form_builder',
  'fields',
  'okta',
  'rbac',
  'audit',
];

interface AdminModuleProps {
  user: AuthUser;
  lookups: LookupsData | null;
  routeSubTab?: string | null;
  onChangeSubTab?: (sub: string) => void;
  onLookupsChanged: () => void;
  onImpersonateUser?: (userId: string) => Promise<void> | void;
}

export function AdminModule({
  user,
  lookups,
  routeSubTab,
  onChangeSubTab,
  onLookupsChanged,
  onImpersonateUser,
}: AdminModuleProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>(() =>
    routeSubTab && VALID_ADMIN_SUB_TABS.includes(routeSubTab as AdminSubTab)
      ? (routeSubTab as AdminSubTab)
      : 'org',
  );
  const [config, setConfig] = useState<AdminConfigResponse | null>(null);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [audits, setAudits] = useState<AuditLogRow[]>([]);
  const [auditQuery, setAuditQuery] = useState('');

  // Branding & extensibility state
  const [brandingForm, setBrandingForm] = useState<BrandingConfig>(() =>
    resolveBranding(lookups?.branding),
  );
  const [savingBranding, setSavingBranding] = useState(false);

  // Leave policies & benefit plans CRUD state
  const [leavePolicies, setLeavePolicies] = useState<LeavePolicyRecord[]>([]);
  const [editingLpId, setEditingLpId] = useState<string | null>(null);
  const [lpCode, setLpCode] = useState('');
  const [lpName, setLpName] = useState('');
  const [lpCategory, setLpCategory] = useState<LeaveCategory>('pto');
  const [lpAccrualHours, setLpAccrualHours] = useState('4.62');
  const [lpAnnualMax, setLpAnnualMax] = useState('160');
  const [lpMaxCarryover, setLpMaxCarryover] = useState('80');
  const [lpIsPaid, setLpIsPaid] = useState(true);
  const [lpRequiresApproval, setLpRequiresApproval] = useState(true);
  const [lpActive, setLpActive] = useState(true);
  const [lpDesc, setLpDesc] = useState('');

  const [benefitPlans, setBenefitPlans] = useState<BenefitPlanRecord[]>([]);
  const [editingBpId, setEditingBpId] = useState<string | null>(null);
  const [bpCode, setBpCode] = useState('');
  const [bpName, setBpName] = useState('');
  const [bpCategory, setBpCategory] = useState<BenefitCategory>('medical');
  const [bpCarrier, setBpCarrier] = useState('');
  const [bpDesc, setBpDesc] = useState('');
  const [bpEeCost, setBpEeCost] = useState('0');
  const [bpErCost, setBpErCost] = useState('0');
  const [bpIsPreTax, setBpIsPreTax] = useState(true);
  const [bpActive, setBpActive] = useState(true);

  // Form states
  const [empIdForm, setEmpIdForm] = useState({ prefix: 'JDM', includeYear: true, separator: '-', padding: 5, nextSeq: 1 });
  const [companyForm, setCompanyForm] = useState({ name: 'JDM', legalName: 'JDM Enterprise', state: 'OR', feinLast4: '', oregonBin: '' });

  // Quick add / edit entities
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [editingCcId, setEditingCcId] = useState<string | null>(null);
  const [ccCode, setCcCode] = useState('');
  const [ccName, setCcName] = useState('');
  const [ccBudget, setCcBudget] = useState('');
  const [editingClsId, setEditingClsId] = useState<string | null>(null);
  const [clsCode, setClsCode] = useState('');
  const [clsName, setClsName] = useState('');
  const [clsBasis, setClsBasis] = useState<'salary' | 'hourly' | 'unpaid'>('salary');

  // Pay Grades, Job Titles, Position Descriptions
  const [editingPgId, setEditingPgId] = useState<string | null>(null);
  const [pgCode, setPgCode] = useState('');
  const [pgTitle, setPgTitle] = useState('');
  const [pgBasis, setPgBasis] = useState<'salary' | 'hourly' | 'unpaid'>('salary');
  const [pgMin, setPgMin] = useState('');
  const [pgMid, setPgMid] = useState('');
  const [pgMax, setPgMax] = useState('');
  const [pgStepsInput, setPgStepsInput] = useState('');

  const [editingJtId, setEditingJtId] = useState<string | null>(null);
  const [jtCode, setJtCode] = useState('');
  const [jtTitle, setJtTitle] = useState('');
  const [jtDeptId, setJtDeptId] = useState('');
  const [jtGradeId, setJtGradeId] = useState('');
  const [jtSyncEmployees, setJtSyncEmployees] = useState(true);

  const [pdCode, setPdCode] = useState('');
  const [pdTitle, setPdTitle] = useState('');
  const [pdJobTitleId, setPdJobTitleId] = useState('');
  const [pdFlsa, setPdFlsa] = useState<'exempt' | 'non_exempt' | 'unpaid'>('exempt');
  const [pdSummary, setPdSummary] = useState('');
  const [pdResponsibilities, setPdResponsibilities] = useState('');
  const [pdQualifications, setPdQualifications] = useState('');
  const [editingPdId, setEditingPdId] = useState<string | null>(null);

  // Workflow Templates
  const [wftType, setWftType] = useState<WorkflowType>('onboarding');
  const [wftName, setWftName] = useState('');
  const [wftDesc, setWftDesc] = useState('');
  const [wftDefault, setWftDefault] = useState(false);
  const [wftEnforceSeq, setWftEnforceSeq] = useState(false);
  const [wftSteps, setWftSteps] = useState<WorkflowTemplateStep[]>([
    { id: 'st_1', title: 'Complete initial review', stepType: 'task', assigneeRole: 'hr' },
  ]);
  const [editingWftId, setEditingWftId] = useState<string | null>(null);

  // Custom Form Builder
  const [adminForms, setAdminForms] = useState<CustomFormRecord[]>([]);
  const [editingFormId, setEditingFormId] = useState<string | null>(null);
  const [frmCode, setFrmCode] = useState('');
  const [frmName, setFrmName] = useState('');
  const [frmType, setFrmType] = useState<CustomFormType>('hr_form');
  const [frmDesc, setFrmDesc] = useState('');
  const [frmActive, setFrmActive] = useState(true);
  const [frmRequiresSig, setFrmRequiresSig] = useState(false);
  const [frmSigStatement, setFrmSigStatement] = useState(
    'I certify that the information submitted on this form is complete and accurate to the best of my knowledge.',
  );
  const [frmWorkflowTemplateId, setFrmWorkflowTemplateId] = useState('');
  const [frmFields, setFrmFields] = useState<FormFieldDef[]>([
    { id: 'fld_1', key: 'details', label: 'Details', type: 'textarea', required: true },
  ]);

  // Letter Templates
  const [ltCode, setLtCode] = useState('');
  const [ltName, setLtName] = useState('');
  const [ltCategory, setLtCategory] = useState('Offer / Contract');
  const [ltBody, setLtBody] = useState('');
  const [editingLtId, setEditingLtId] = useState<string | null>(null);

  // Custom fields & associations
  const [editingCfId, setEditingCfId] = useState<string | null>(null);
  const [cfKey, setCfKey] = useState('');
  const [cfLabel, setCfLabel] = useState('');
  const [cfType, setCfType] = useState<'text' | 'number' | 'date' | 'select' | 'boolean'>('text');
  const [cfOptions, setCfOptions] = useState('');
  const [editingAtId, setEditingAtId] = useState<string | null>(null);
  const [atCode, setAtCode] = useState('');
  const [atLabel, setAtLabel] = useState('');

  // Okta & SCIM
  const [oktaForm, setOktaForm] = useState({
    issuer: '',
    clientId: '',
    clientSecret: '',
    enabled: false,
    autoProvision: true,
    defaultRoleId: 'employee',
  });
  const [oktaDiscoveryResult, setOktaDiscoveryResult] = useState<string | null>(null);
  const [newScimName, setNewScimName] = useState('');
  const [newlyMintedToken, setNewlyMintedToken] = useState<string | null>(null);

  // SMTP Email Connector
  const [smtpForm, setSmtpForm] = useState({
    host: '',
    port: 587,
    secure: false,
    username: '',
    password: '',
    fromName: 'JDM HRIS',
    fromEmail: '',
    replyTo: '',
    enabled: false,
  });
  const [smtpSummary, setSmtpSummary] = useState<SmtpConfigSummary | null>(null);
  const [smtpTestRecipient, setSmtpTestRecipient] = useState(user.email);
  const [smtpTestResult, setSmtpTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [smtpBusy, setSmtpBusy] = useState(false);

  // Account Setup Invite Links
  const [invites, setInvites] = useState<AccountInviteRecord[]>([]);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('employee');
  const [inviteSendEmail, setInviteSendEmail] = useState(true);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [issuedInvite, setIssuedInvite] = useState<{
    email: string;
    inviteUrl: string;
    emailStatus: string;
    emailError: string | null;
  } | null>(null);

  // Applicant Portal Settings
  const [requireApplicantEmailVerify, setRequireApplicantEmailVerify] = useState(false);
  const [savingApplicantPortal, setSavingApplicantPortal] = useState(false);

  // Create / Edit User & Role
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState('employee');
  const [newUserPass, setNewUserPass] = useState('');
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    display_name: '',
    email: '',
    role_id: 'employee',
    status: 'active',
    employee_id: '',
    new_password: '',
  });
  const [savingUserEdit, setSavingUserEdit] = useState(false);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [impersonatingUserId, setImpersonatingUserId] = useState<string | null>(null);

  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Clear transient banners whenever switching admin tabs
  useEffect(() => {
    setMessage(null);
    setError(null);
    setIssuedInvite(null);
    setNewlyMintedToken(null);
    setOktaDiscoveryResult(null);
    setSmtpTestResult(null);
  }, [subTab]);

  useEscapeKey(() => setEditingUserId(null), Boolean(editingUserId));

  const canConfig = user.permissions.includes('admin:config');
  const canManageForms = canConfig || user.permissions.includes('forms:manage');
  const canIntegrations = user.permissions.includes('integrations:manage');
  const canInvites = canConfig || user.permissions.includes('directory:write');
  const canAudit = user.permissions.includes('audit:read');

  const loadConfig = useCallback(async () => {
    if (canConfig) {
      try {
        const [cfg, emps] = await Promise.all([
          apiFetch<AdminConfigResponse>('/api/admin/config'),
          apiFetch<EmployeeRecord[]>('/api/employees').catch(() => [] as EmployeeRecord[]),
        ]);
        setConfig(cfg);
        setEmployees(emps);
        setEmpIdForm(cfg.employeeIdConfig);
        setCompanyForm(cfg.companyProfile);
        setOktaForm({
          issuer: cfg.okta.issuer,
          clientId: cfg.okta.clientId,
          clientSecret: '',
          enabled: cfg.okta.enabled,
          autoProvision: cfg.okta.autoProvision,
          defaultRoleId: cfg.okta.defaultRoleId,
        });
        if (cfg.smtp) {
          setSmtpSummary(cfg.smtp);
          setSmtpForm({
            host: cfg.smtp.host,
            port: cfg.smtp.port || 587,
            secure: cfg.smtp.secure,
            username: cfg.smtp.username,
            password: '',
            fromName: cfg.smtp.fromName || 'JDM HRIS',
            fromEmail: cfg.smtp.fromEmail,
            replyTo: cfg.smtp.replyTo,
            enabled: cfg.smtp.enabled,
          });
        }
        if (cfg.applicantPortal) {
          setRequireApplicantEmailVerify(Boolean(cfg.applicantPortal.requireEmailVerification));
        }
        if (cfg.branding) {
          setBrandingForm(resolveBranding(cfg.branding));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load admin configuration');
      }
    } else if (canIntegrations) {
      try {
        const smtp = await apiFetch<SmtpConfigSummary>('/api/admin/smtp');
        setSmtpSummary(smtp);
        setSmtpForm({
          host: smtp.host,
          port: smtp.port || 587,
          secure: smtp.secure,
          username: smtp.username,
          password: '',
          fromName: smtp.fromName || 'JDM HRIS',
          fromEmail: smtp.fromEmail,
          replyTo: smtp.replyTo,
          enabled: smtp.enabled,
        });
      } catch {
        // ignore
      }
    }
  }, [canConfig, canIntegrations]);

  const loadInvites = useCallback(async () => {
    if (!canInvites) return;
    try {
      const rows = await apiFetch<AccountInviteRecord[]>('/api/admin/invites');
      setInvites(rows);
    } catch {
      // ignore
    }
  }, [canInvites]);

  const loadAdminForms = useCallback(async () => {
    if (!canManageForms) return;
    try {
      const rows = await apiFetch<CustomFormRecord[]>('/api/forms');
      setAdminForms(rows);
    } catch {
      // ignore
    }
  }, [canManageForms]);

  const loadAudits = useCallback(async () => {
    if (!canAudit) return;
    try {
      const rows = await apiFetch<AuditLogRow[]>(`/api/admin/audit-logs?q=${encodeURIComponent(auditQuery)}`);
      setAudits(rows);
    } catch {
      // ignore
    }
  }, [canAudit, auditQuery]);

  const loadLeaveAndBenefitsAdmin = useCallback(async () => {
    if (!canConfig) return;
    try {
      const [policies, plans] = await Promise.all([
        apiFetch<LeavePolicyRecord[]>('/api/leave/policies?all=1'),
        apiFetch<BenefitPlanRecord[]>('/api/benefits/plans?all=1'),
      ]);
      setLeavePolicies(policies);
      setBenefitPlans(plans);
    } catch {
      // ignore
    }
  }, [canConfig]);

  const switchSubTab = useCallback(
    (next: AdminSubTab) => {
      setSubTab(next);
      onChangeSubTab?.(next);
    },
    [onChangeSubTab],
  );

  useEffect(() => {
    if (routeSubTab && VALID_ADMIN_SUB_TABS.includes(routeSubTab as AdminSubTab)) {
      setSubTab(routeSubTab as AdminSubTab);
    }
  }, [routeSubTab]);

  useEffect(() => {
    if (!canConfig && !routeSubTab) {
      if (canManageForms) setSubTab('form_builder');
      else if (canIntegrations) setSubTab('okta');
      else if (canAudit) setSubTab('audit');
    }
    loadConfig();
    loadInvites();
    loadAdminForms();
    loadAudits();
    void loadLeaveAndBenefitsAdmin();
  }, [
    canConfig,
    canManageForms,
    canIntegrations,
    canAudit,
    routeSubTab,
    loadConfig,
    loadInvites,
    loadAdminForms,
    loadAudits,
    loadLeaveAndBenefitsAdmin,
  ]);

  const handleLogoFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type)) {
      setError('Logo must be a PNG, JPEG, WEBP, or GIF image (SVG uploads are blocked for security).');
      return;
    }
    if (file.size > 300 * 1024) {
      setError('Logo file must be 300 KB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      setBrandingForm((prev) => ({ ...prev, logoDataUrl: result }));
      setError(null);
    };
    reader.readAsDataURL(file);
  };

  const saveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBranding(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ branding: BrandingConfig }>('/api/admin/branding', {
        method: 'PUT',
        body: JSON.stringify(brandingForm),
      });
      const resolved = resolveBranding(res.branding);
      setBrandingForm(resolved);
      applyBrandingTheme(resolved);
      onLookupsChanged();
      setMessage('Portal, email, and letterhead branding saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save branding configuration');
    } finally {
      setSavingBranding(false);
    }
  };

  const resetLeavePolicyForm = () => {
    setEditingLpId(null);
    setLpCode('');
    setLpName('');
    setLpCategory('pto');
    setLpAccrualHours('4.62');
    setLpAnnualMax('160');
    setLpMaxCarryover('80');
    setLpIsPaid(true);
    setLpRequiresApproval(true);
    setLpActive(true);
    setLpDesc('');
  };

  const startEditLeavePolicy = (lp: LeavePolicyRecord) => {
    setEditingLpId(lp.id);
    setLpCode(lp.code);
    setLpName(lp.name);
    setLpCategory(lp.leave_category);
    setLpAccrualHours(String(lp.accrual_hours_per_period));
    setLpAnnualMax(String(lp.annual_max_hours));
    setLpMaxCarryover(String(lp.max_carryover_hours));
    setLpIsPaid(Boolean(lp.is_paid));
    setLpRequiresApproval(Boolean(lp.requires_approval));
    setLpActive(Boolean(lp.active));
    setLpDesc(lp.description || '');
  };

  const saveLeavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const payload = {
      code: lpCode.trim(),
      name: lpName.trim(),
      leave_category: lpCategory,
      accrual_hours_per_period: Number(lpAccrualHours) || 0,
      annual_max_hours: Number(lpAnnualMax) || 0,
      max_carryover_hours: Number(lpMaxCarryover) || 0,
      is_paid: lpIsPaid,
      requires_approval: lpRequiresApproval,
      active: lpActive,
      description: lpDesc.trim(),
    };
    try {
      if (editingLpId) {
        await apiFetch(`/api/admin/leave-policies/${encodeURIComponent(editingLpId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Leave policy updated.');
      } else {
        await apiFetch('/api/admin/leave-policies', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage('Leave policy created and initialized for active employees.');
      }
      resetLeavePolicyForm();
      await loadLeaveAndBenefitsAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save leave policy');
    }
  };

  const deleteLeavePolicy = async (id: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/admin/leave-policies/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (editingLpId === id) resetLeavePolicyForm();
      setMessage('Leave policy removed or archived.');
      await loadLeaveAndBenefitsAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete leave policy');
    }
  };

  const resetBenefitPlanForm = () => {
    setEditingBpId(null);
    setBpCode('');
    setBpName('');
    setBpCategory('medical');
    setBpCarrier('');
    setBpDesc('');
    setBpEeCost('0');
    setBpErCost('0');
    setBpIsPreTax(true);
    setBpActive(true);
  };

  const startEditBenefitPlan = (bp: BenefitPlanRecord) => {
    setEditingBpId(bp.id);
    setBpCode(bp.code);
    setBpName(bp.name);
    setBpCategory(bp.category);
    setBpCarrier(bp.carrier || '');
    setBpDesc(bp.description || '');
    setBpEeCost(String(bp.employee_cost_per_period));
    setBpErCost(String(bp.employer_cost_per_period));
    setBpIsPreTax(Boolean(bp.is_pre_tax));
    setBpActive(Boolean(bp.active));
  };

  const saveBenefitPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const payload = {
      code: bpCode.trim(),
      name: bpName.trim(),
      category: bpCategory,
      carrier: bpCarrier.trim(),
      description: bpDesc.trim(),
      employee_cost_per_period: Number(bpEeCost) || 0,
      employer_cost_per_period: Number(bpErCost) || 0,
      is_pre_tax: bpIsPreTax,
      active: bpActive,
    };
    try {
      if (editingBpId) {
        await apiFetch(`/api/admin/benefit-plans/${encodeURIComponent(editingBpId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Benefit plan updated.');
      } else {
        await apiFetch('/api/admin/benefit-plans', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage('Benefit plan created.');
      }
      resetBenefitPlanForm();
      await loadLeaveAndBenefitsAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save benefit plan');
    }
  };

  const deleteBenefitPlan = async (id: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/admin/benefit-plans/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (editingBpId === id) resetBenefitPlanForm();
      setMessage('Benefit plan removed or archived.');
      await loadLeaveAndBenefitsAdmin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete benefit plan');
    }
  };

  const previewEmployeeId = `${empIdForm.prefix}${empIdForm.separator}${
    empIdForm.includeYear ? `${new Date().getFullYear()}${empIdForm.separator}` : ''
  }${String(empIdForm.nextSeq).padStart(Math.max(2, empIdForm.padding), '0')}`;

  const saveEmployeeIdConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/admin/employee-id', { method: 'PUT', body: JSON.stringify(empIdForm) });
      setMessage('Employee ID generator configuration saved.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update ID config');
    }
  };

  const saveCompanyProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/admin/company', { method: 'PUT', body: JSON.stringify(companyForm) });
      setMessage('Organization profile saved.');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update company profile');
    }
  };

  const saveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      if (editingDeptId) {
        await apiFetch(`/api/admin/departments/${encodeURIComponent(editingDeptId)}`, {
          method: 'PUT',
          body: JSON.stringify({ code: deptCode, name: deptName }),
        });
        setMessage('Department updated.');
      } else {
        await apiFetch('/api/admin/departments', { method: 'POST', body: JSON.stringify({ code: deptCode, name: deptName }) });
        setMessage('Department added.');
      }
      setEditingDeptId(null);
      setDeptCode('');
      setDeptName('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save department');
    }
  };

  const saveCostCenter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const payload = { code: ccCode, name: ccName, budget_annual: Number(ccBudget) || 0 };
      if (editingCcId) {
        await apiFetch(`/api/admin/cost-centers/${encodeURIComponent(editingCcId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Cost center updated.');
      } else {
        await apiFetch('/api/admin/cost-centers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage('Cost center added.');
      }
      setEditingCcId(null);
      setCcCode('');
      setCcName('');
      setCcBudget('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save cost center');
    }
  };

  const saveClassification = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const payload = { code: clsCode, name: clsName, pay_basis: clsBasis };
      if (editingClsId) {
        await apiFetch(`/api/admin/classifications/${encodeURIComponent(editingClsId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Employee classification updated.');
      } else {
        await apiFetch('/api/admin/classifications', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage('Employee classification added.');
      }
      setEditingClsId(null);
      setClsCode('');
      setClsName('');
      setClsBasis('salary');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save classification');
    }
  };

  const saveCustomField = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const parsedOptions = cfType === 'select' ? cfOptions.split(',').map((s) => s.trim()).filter(Boolean) : [];
    try {
      if (editingCfId) {
        await apiFetch(`/api/admin/custom-fields/${encodeURIComponent(editingCfId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            label: cfLabel,
            field_type: cfType,
            options: parsedOptions,
          }),
        });
        setMessage('Custom field updated.');
      } else {
        await apiFetch('/api/admin/custom-fields', {
          method: 'POST',
          body: JSON.stringify({
            field_key: cfKey,
            label: cfLabel,
            field_type: cfType,
            options: parsedOptions,
          }),
        });
        setMessage('Custom field added.');
      }
      setEditingCfId(null);
      setCfKey('');
      setCfLabel('');
      setCfType('text');
      setCfOptions('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save custom field');
    }
  };

  const saveAssociationType = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      if (editingAtId) {
        await apiFetch(`/api/admin/association-types/${encodeURIComponent(editingAtId)}`, {
          method: 'PUT',
          body: JSON.stringify({ code: atCode, label: atLabel, target_kind: 'employee' }),
        });
        setMessage('Association type updated.');
      } else {
        await apiFetch('/api/admin/association-types', {
          method: 'POST',
          body: JSON.stringify({ code: atCode, label: atLabel, target_kind: 'employee' }),
        });
        setMessage('Association type added.');
      }
      setEditingAtId(null);
      setAtCode('');
      setAtLabel('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save association type');
    }
  };

  const saveOkta = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/admin/okta', { method: 'PUT', body: JSON.stringify(oktaForm) });
      setOktaForm((p) => ({ ...p, clientSecret: '' }));
      setMessage('Okta OIDC configuration saved.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Okta settings');
    }
  };

  const testOktaDiscovery = async () => {
    setError(null);
    setOktaDiscoveryResult(null);
    try {
      const res = await apiFetch<{ ok: boolean; issuer?: string; authorization_endpoint?: string; token_endpoint?: string }>(
        '/api/admin/okta/test',
        { method: 'POST' },
      );
      setOktaDiscoveryResult(`Discovery OK: ${res.authorization_endpoint}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Okta discovery check failed');
    }
  };

  const testOktaPopup = async () => {
    setError(null);
    try {
      const { url } = await apiFetch<{ url: string }>('/api/auth/okta/url?test=1');
      const popup = window.open(url, 'jdm_okta_test', 'width=600,height=700');
      if (!popup) setError('Popup blocked. Allow popups to test Okta login.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to launch Okta test popup');
    }
  };

  const mintScimToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiFetch<{ token: string }>('/api/admin/scim-tokens', {
        method: 'POST',
        body: JSON.stringify({ name: newScimName }),
      });
      setNewlyMintedToken(res.token);
      setNewScimName('');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate SCIM token');
    }
  };

  const revokeScimToken = async (id: string) => {
    await apiFetch(`/api/admin/scim-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadConfig();
  };

  const saveSmtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSmtpBusy(true);
    try {
      await apiFetch('/api/admin/smtp', {
        method: 'PUT',
        body: JSON.stringify(smtpForm),
      });
      setSmtpForm((p) => ({ ...p, password: '' }));
      setMessage('SMTP email connector settings saved.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save SMTP settings');
    } finally {
      setSmtpBusy(false);
    }
  };

  const testSmtp = async () => {
    setError(null);
    setSmtpTestResult(null);
    setSmtpBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; verified: boolean; sentTestEmail: boolean; messageId?: string }>(
        '/api/admin/smtp/test',
        {
          method: 'POST',
          body: JSON.stringify({ testRecipient: smtpTestRecipient.trim() || undefined }),
        },
      );
      setSmtpTestResult({
        ok: true,
        text: res.sentTestEmail
          ? `Connection verified and test email sent to ${smtpTestRecipient.trim()}.`
          : 'SMTP server connection verified.',
      });
    } catch (err) {
      setSmtpTestResult({
        ok: false,
        text: err instanceof Error ? err.message : 'SMTP verification failed',
      });
    } finally {
      setSmtpBusy(false);
    }
  };

  const savePayGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const parsedSteps = pgStepsInput
      .split(',')
      .map((s, idx) => {
        const cleaned = s.trim();
        if (!cleaned) return null;
        if (cleaned.includes(':')) {
          const [st, rt] = cleaned.split(':');
          return { step: Number(st) || idx + 1, rate: Number(rt) || 0 };
        }
        return { step: idx + 1, rate: Number(cleaned) || 0 };
      })
      .filter((x): x is { step: number; rate: number } => x !== null);
    const payload = {
      code: pgCode,
      title: pgTitle,
      pay_basis: pgBasis,
      min_rate: pgBasis === 'unpaid' ? 0 : Number(pgMin) || 0,
      mid_rate: pgBasis === 'unpaid' ? 0 : Number(pgMid) || 0,
      max_rate: pgBasis === 'unpaid' ? 0 : Number(pgMax) || 0,
      steps: parsedSteps,
    };
    try {
      if (editingPgId) {
        await apiFetch(`/api/admin/pay-grades/${encodeURIComponent(editingPgId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Pay grade updated.');
      } else {
        await apiFetch('/api/admin/pay-grades', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage('Pay grade saved.');
      }
      setEditingPgId(null);
      setPgCode('');
      setPgTitle('');
      setPgBasis('salary');
      setPgMin('');
      setPgMid('');
      setPgMax('');
      setPgStepsInput('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save pay grade');
    }
  };

  const saveJobTitle = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      if (editingJtId) {
        await apiFetch(`/api/admin/job-titles/${encodeURIComponent(editingJtId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            code: jtCode,
            title: jtTitle,
            department_id: jtDeptId || null,
            pay_grade_id: jtGradeId || null,
            sync_employees: jtSyncEmployees,
          }),
        });
        setMessage('Job title updated.');
      } else {
        await apiFetch('/api/admin/job-titles', {
          method: 'POST',
          body: JSON.stringify({
            code: jtCode,
            title: jtTitle,
            department_id: jtDeptId || null,
            pay_grade_id: jtGradeId || null,
          }),
        });
        setMessage('Job title added.');
      }
      setEditingJtId(null);
      setJtCode('');
      setJtTitle('');
      setJtDeptId('');
      setJtGradeId('');
      setJtSyncEmployees(true);
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save job title');
    }
  };

  const savePositionDescription = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingPdId) {
        await apiFetch(`/api/admin/position-descriptions/${encodeURIComponent(editingPdId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: pdTitle,
            job_title_id: pdJobTitleId || null,
            flsa_status: pdFlsa,
            summary: pdSummary,
            responsibilities: pdResponsibilities,
            qualifications: pdQualifications,
          }),
        });
        setMessage('Position description updated.');
      } else {
        await apiFetch('/api/admin/position-descriptions', {
          method: 'POST',
          body: JSON.stringify({
            code: pdCode,
            title: pdTitle,
            job_title_id: pdJobTitleId || null,
            flsa_status: pdFlsa,
            summary: pdSummary,
            responsibilities: pdResponsibilities,
            qualifications: pdQualifications,
          }),
        });
        setMessage('Position description created.');
      }
      setEditingPdId(null);
      setPdCode('');
      setPdTitle('');
      setPdJobTitleId('');
      setPdSummary('');
      setPdResponsibilities('');
      setPdQualifications('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save position description');
    }
  };

  const saveWorkflowTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const normalizedSteps = wftSteps.map((st) => {
        const copy: WorkflowTemplateStep = { ...st };
        if (copy.assigneeRole === 'specific_role' && copy.assigneeRoleId) {
          const r = lookups?.roles.find((role) => role.id === copy.assigneeRoleId);
          copy.assigneeDisplay = r ? r.name : copy.assigneeRoleId;
        } else if (copy.assigneeRole === 'specific_user' && copy.assigneeUserId) {
          const u = lookups?.approverUsers.find((usr) => usr.id === copy.assigneeUserId);
          copy.assigneeDisplay = u ? `${u.display_name} (${u.email})` : copy.assigneeUserId;
        } else {
          copy.assigneeRoleId = undefined;
          copy.assigneeUserId = undefined;
          copy.assigneeDisplay = undefined;
        }
        return copy;
      });
      if (editingWftId) {
        await apiFetch(`/api/admin/workflow-templates/${encodeURIComponent(editingWftId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: wftName,
            description: wftDesc,
            steps: normalizedSteps,
            is_default: wftDefault,
            enforce_sequence: wftEnforceSeq,
          }),
        });
        setMessage('Workflow template updated.');
      } else {
        await apiFetch('/api/admin/workflow-templates', {
          method: 'POST',
          body: JSON.stringify({
            workflow_type: wftType,
            name: wftName,
            description: wftDesc,
            steps: normalizedSteps,
            is_default: wftDefault,
            enforce_sequence: wftEnforceSeq,
          }),
        });
        setMessage('Workflow template created.');
      }
      setEditingWftId(null);
      setWftName('');
      setWftDesc('');
      setWftDefault(false);
      setWftEnforceSeq(false);
      setWftSteps([{ id: 'st_1', title: 'Complete initial review', stepType: 'task', assigneeRole: 'hr' }]);
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save workflow template');
    }
  };

  const resetCustomFormEditor = () => {
    setEditingFormId(null);
    setFrmCode('');
    setFrmName('');
    setFrmType('hr_form');
    setFrmDesc('');
    setFrmActive(true);
    setFrmRequiresSig(false);
    setFrmSigStatement(
      'I certify that the information submitted on this form is complete and accurate to the best of my knowledge.',
    );
    setFrmWorkflowTemplateId('');
    setFrmFields([{ id: 'fld_1', key: 'details', label: 'Details', type: 'textarea', required: true }]);
  };

  const saveCustomForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const payload = {
        code: frmCode,
        name: frmName,
        form_type: frmType,
        description: frmDesc,
        fields: frmFields,
        requires_signature: frmRequiresSig,
        signature_statement: frmSigStatement,
        workflow_template_id: frmWorkflowTemplateId || null,
        active: frmActive,
      };
      if (editingFormId) {
        await apiFetch(`/api/forms/${encodeURIComponent(editingFormId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setMessage('Custom form updated.');
      } else {
        await apiFetch('/api/forms', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage('Custom form created.');
      }
      resetCustomFormEditor();
      await loadAdminForms();
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save custom form');
    }
  };

  const deleteCustomForm = async (formId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/forms/${encodeURIComponent(formId)}`, { method: 'DELETE' });
      if (editingFormId === formId) {
        resetCustomFormEditor();
      }
      setMessage('Custom form removed.');
      await loadAdminForms();
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete custom form');
    }
  };

  const saveLetterTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingLtId) {
        await apiFetch(`/api/admin/letter-templates/${encodeURIComponent(editingLtId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: ltName,
            doc_category: ltCategory,
            body_template: ltBody,
          }),
        });
        setMessage('Letter template updated.');
      } else {
        await apiFetch('/api/admin/letter-templates', {
          method: 'POST',
          body: JSON.stringify({
            code: ltCode,
            name: ltName,
            doc_category: ltCategory,
            body_template: ltBody,
          }),
        });
        setMessage('Letter template created.');
      }
      setEditingLtId(null);
      setLtCode('');
      setLtName('');
      setLtBody('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save letter template');
    }
  };

  const saveCustomRole = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      if (editingRoleId) {
        await apiFetch(`/api/admin/roles/${encodeURIComponent(editingRoleId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: newRoleName,
            description: newRoleDesc,
          }),
        });
        setMessage('Custom role updated.');
      } else {
        await apiFetch('/api/admin/roles', {
          method: 'POST',
          body: JSON.stringify({
            name: newRoleName,
            description: newRoleDesc,
            permissions: ['self:read', 'self:write', 'directory:read'],
          }),
        });
        setMessage('Custom role created. Toggle permissions in the matrix below.');
      }
      setEditingRoleId(null);
      setNewRoleName('');
      setNewRoleDesc('');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save role');
    }
  };

  const deleteCustomRole = async (roleId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/admin/roles/${encodeURIComponent(roleId)}`, { method: 'DELETE' });
      if (editingRoleId === roleId) {
        setEditingRoleId(null);
        setNewRoleName('');
        setNewRoleDesc('');
      }
      setMessage('Role deleted.');
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete role');
    }
  };

  const toggleRolePermission = async (roleId: string, currentPerms: Permission[], perm: Permission) => {
    setError(null);
    try {
      const next = currentPerms.includes(perm) ? currentPerms.filter((p) => p !== perm) : [...currentPerms, perm];
      await apiFetch(`/api/admin/roles/${encodeURIComponent(roleId)}`, {
        method: 'PUT',
        body: JSON.stringify({ permissions: next }),
      });
      onLookupsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role permission');
    }
  };

  const createUserAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          email: newUserEmail,
          display_name: newUserName,
          role_id: newUserRole,
          password: newUserPass,
        }),
      });
      setNewUserEmail('');
      setNewUserName('');
      setNewUserPass('');
      setMessage('User account created.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  const updateUserRole = async (userId: string, roleId: string, status: string) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ role_id: roleId, status }),
      });
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
    }
  };

  const startEditUser = (u: AdminConfigResponse['users'][number]) => {
    setEditingUserId(u.id);
    setEditUserForm({
      display_name: u.display_name,
      email: u.email,
      role_id: u.role_id,
      status: u.status,
      employee_id: u.employee_id || '',
      new_password: '',
    });
    setConfirmDeleteUserId(null);
    setError(null);
    setMessage(null);
  };

  const saveEditedUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUserId) return;
    setError(null);
    setMessage(null);
    setSavingUserEdit(true);
    try {
      const payload: Record<string, unknown> = {
        display_name: editUserForm.display_name.trim(),
        email: editUserForm.email.trim(),
        role_id: editUserForm.role_id,
        status: editUserForm.status,
        employee_id: editUserForm.employee_id || null,
      };
      if (editUserForm.new_password.trim()) {
        payload.new_password = editUserForm.new_password.trim();
      }
      await apiFetch(`/api/admin/users/${encodeURIComponent(editingUserId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingUserId(null);
      setMessage('User account updated.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user account');
    } finally {
      setSavingUserEdit(false);
    }
  };

  const deleteUserAccount = async (userId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
      setConfirmDeleteUserId(null);
      setMessage('User account deleted.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user account');
    }
  };

  const triggerImpersonate = async (userId: string) => {
    if (!onImpersonateUser) return;
    setError(null);
    setImpersonatingUserId(userId);
    try {
      await onImpersonateUser(userId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to impersonate user');
    } finally {
      setImpersonatingUserId(null);
    }
  };

  const createAccountInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setInviteBusy(true);
    try {
      const res = await apiFetch<{
        id: string;
        email: string;
        inviteUrl: string;
        email_status: string;
        email_error: string | null;
      }>('/api/admin/invites', {
        method: 'POST',
        body: JSON.stringify({
          display_name: inviteName,
          email: inviteEmail,
          role_id: inviteRole,
          send_email: inviteSendEmail,
        }),
      });
      setIssuedInvite({
        email: res.email,
        inviteUrl: res.inviteUrl,
        emailStatus: res.email_status,
        emailError: res.email_error,
      });
      setInviteName('');
      setInviteEmail('');
      await loadInvites();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue account setup link');
    } finally {
      setInviteBusy(false);
    }
  };

  const resendInvite = async (id: string, targetEmail: string) => {
    setError(null);
    setInviteBusy(true);
    try {
      const res = await apiFetch<{
        inviteUrl: string;
        email_status: string;
        email_error: string | null;
      }>(`/api/admin/invites/${encodeURIComponent(id)}/resend`, { method: 'POST' });
      setIssuedInvite({
        email: targetEmail,
        inviteUrl: res.inviteUrl,
        emailStatus: res.email_status,
        emailError: res.email_error,
      });
      await loadInvites();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate invite link');
    } finally {
      setInviteBusy(false);
    }
  };

  const revokeInvite = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/invites/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadInvites();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invite');
    }
  };

  const toggleApplicantEmailVerification = async (nextVal: boolean) => {
    setError(null);
    setMessage(null);
    setSavingApplicantPortal(true);
    try {
      await apiFetch('/api/admin/applicant-portal', {
        method: 'PUT',
        body: JSON.stringify({ requireEmailVerification: nextVal }),
      });
      setRequireApplicantEmailVerify(nextVal);
      setMessage(
        nextVal
          ? 'Email verification is now required for new public applicant accounts.'
          : 'Email verification is now optional for new public applicant accounts.',
      );
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update applicant portal settings');
    } finally {
      setSavingApplicantPortal(false);
    }
  };

  const verifyUserEmailManually = async (userId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/verify-email`, { method: 'POST' });
      setMessage('User email marked as verified.');
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify user email');
    }
  };

  const resendUserVerification = async (userId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/resend-verification`, { method: 'POST' });
      setMessage('Verification email sent to applicant.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send verification email');
    }
  };

  const publicCareersUrl = `${window.location.origin}/jobs`;

  const scimEndpointBase = `${window.location.origin}/scim/v2`;
  const oktaRedirectUri = `${window.location.origin}/auth/callback`;

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#CBD5E1] px-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex overflow-x-auto">
          {canConfig && (
            <>
              <button
                type="button"
                onClick={() => switchSubTab('org')}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'org' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Org &amp; ID Rules
              </button>
              <button
                type="button"
                onClick={() => switchSubTab('branding')}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'branding' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Branding &amp; Emails
              </button>
              <button
                type="button"
                onClick={() => {
                  switchSubTab('leave_benefits');
                  void loadLeaveAndBenefitsAdmin();
                }}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'leave_benefits' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Leave &amp; Benefits Plans
              </button>
              <button
                type="button"
                onClick={() => switchSubTab('positions')}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'positions' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Titles &amp; Pay Tables
              </button>
              <button
                type="button"
                onClick={() => switchSubTab('processes')}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'processes' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Process &amp; Letters
              </button>
              <button
                type="button"
                onClick={() => {
                  switchSubTab('form_builder');
                  loadAdminForms();
                }}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'form_builder' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Form Builder
              </button>
              <button
                type="button"
                onClick={() => switchSubTab('fields')}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'fields' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Custom Fields
              </button>
              {canIntegrations && (
                <button
                  type="button"
                  onClick={() => switchSubTab('okta')}
                  className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                    subTab === 'okta' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                  }`}
                >
                  SSO, SCIM &amp; SMTP
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  switchSubTab('rbac');
                  void loadInvites();
                }}
                className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                  subTab === 'rbac' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                Users, Invites &amp; RBAC
              </button>
            </>
          )}
          {!canConfig && canManageForms && (
            <button
              type="button"
              onClick={() => {
                switchSubTab('form_builder');
                loadAdminForms();
              }}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === 'form_builder' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563]'
              }`}
            >
              Form Builder
            </button>
          )}
          {!canConfig && canIntegrations && (
            <button
              type="button"
              onClick={() => switchSubTab('okta')}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === 'okta' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563]'
              }`}
            >
              SSO, SCIM &amp; SMTP
            </button>
          )}
          {canAudit && (
            <button
              type="button"
              onClick={() => {
                switchSubTab('audit');
                loadAudits();
              }}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap shrink-0 ${
                subTab === 'audit' ? 'border-accent text-accent' : 'border-transparent text-[#4B5563] hover:text-[#111827]'
              }`}
            >
              Audit Logs
            </button>
          )}
        </div>
      </div>

      {message && (
        <div className="bg-emerald-50 border border-emerald-300 px-4 py-2 text-xs text-emerald-900 flex items-center justify-between gap-2">
          <span>{message}</span>
          <button
            type="button"
            onClick={() => setMessage(null)}
            className="text-emerald-700 hover:text-emerald-900"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-300 px-4 py-2 text-xs text-red-900 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-700 hover:text-red-900"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {subTab === 'org' && canConfig && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Employee ID Format */}
            <form onSubmit={saveEmployeeIdConfig} className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <h3 className="font-semibold text-[#111827]">Employee ID Generator</h3>
                <span className="font-mono text-[#1D4E89]">Next: {previewEmployeeId}</span>
              </div>
              <div className="p-4 grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Prefix</label>
                  <input
                    type="text"
                    value={empIdForm.prefix}
                    onChange={(e) => setEmpIdForm({ ...empIdForm, prefix: e.target.value.toUpperCase() })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Separator</label>
                  <input
                    type="text"
                    maxLength={2}
                    value={empIdForm.separator}
                    onChange={(e) => setEmpIdForm({ ...empIdForm, separator: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Zero Padding</label>
                  <input
                    type="number"
                    min={2}
                    max={8}
                    value={empIdForm.padding}
                    onChange={(e) => setEmpIdForm({ ...empIdForm, padding: Number(e.target.value) })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Next Sequence</label>
                  <input
                    type="number"
                    min={1}
                    value={empIdForm.nextSeq}
                    onChange={(e) => setEmpIdForm({ ...empIdForm, nextSeq: Number(e.target.value) })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <label className="col-span-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={empIdForm.includeYear}
                    onChange={(e) => setEmpIdForm({ ...empIdForm, includeYear: e.target.checked })}
                  />
                  <span>Include 4-digit hire year segment</span>
                </label>
                <div className="col-span-2 flex justify-end">
                  <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                    Save ID Format
                  </button>
                </div>
              </div>
            </form>

            {/* Company Profile */}
            <form onSubmit={saveCompanyProfile} className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                Organization &amp; Oregon Employer Identifiers
              </div>
              <div className="p-4 grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Display Name</label>
                  <input
                    type="text"
                    value={companyForm.name}
                    onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Legal Entity Name</label>
                  <input
                    type="text"
                    value={companyForm.legalName}
                    onChange={(e) => setCompanyForm({ ...companyForm, legalName: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Primary Tax State</label>
                  <input
                    type="text"
                    maxLength={2}
                    value={companyForm.state}
                    onChange={(e) => setCompanyForm({ ...companyForm, state: e.target.value.toUpperCase() })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Oregon BIN</label>
                  <input
                    type="text"
                    value={companyForm.oregonBin}
                    onChange={(e) => setCompanyForm({ ...companyForm, oregonBin: e.target.value })}
                    placeholder="e.g. 0123456-7"
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                </div>
                <div className="col-span-2 flex justify-end pt-2">
                  <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                    Save Organization Profile
                  </button>
                </div>
              </div>
            </form>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Departments */}
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <span className="font-semibold">Departments</span>
                {editingDeptId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingDeptId(null);
                      setDeptCode('');
                      setDeptName('');
                    }}
                    className="text-[11px] text-[#1D4E89] hover:underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <form onSubmit={saveDepartment} className="p-3 border-b border-[#E2E8F0] flex gap-2">
                <input
                  type="text"
                  required
                  placeholder="Code"
                  value={deptCode}
                  onChange={(e) => setDeptCode(e.target.value)}
                  className="w-20 h-8 px-2 border border-[#CBD5E1] font-mono"
                />
                <input
                  type="text"
                  required
                  placeholder="Department name"
                  value={deptName}
                  onChange={(e) => setDeptName(e.target.value)}
                  className="flex-1 h-8 px-2 border border-[#CBD5E1]"
                />
                <button type="submit" className="px-2.5 h-8 bg-[#1D4E89] text-white font-semibold shrink-0">
                  {editingDeptId ? 'Save' : <Plus className="w-3.5 h-3.5" />}
                </button>
              </form>
              <div className="divide-y divide-[#E2E8F0] max-h-60 overflow-y-auto">
                {lookups?.departments.length === 0 && <div className="p-3 text-[#4B5563]">No departments configured.</div>}
                {lookups?.departments.map((d) => (
                  <div
                    key={d.id}
                    className={`px-3 py-2 flex items-center justify-between gap-2 ${editingDeptId === d.id ? 'bg-[#EDF4FB]' : ''}`}
                  >
                    <span>
                      <strong className="font-mono">{d.code}</strong> · {d.name}
                    </span>
                    <div className="inline-flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDeptId(d.id);
                          setDeptCode(d.code);
                          setDeptName(d.name);
                        }}
                        className="text-[#4B5563] hover:text-[#1D4E89]"
                        title="Edit department"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          await apiFetch(`/api/admin/departments/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
                          if (editingDeptId === d.id) {
                            setEditingDeptId(null);
                            setDeptCode('');
                            setDeptName('');
                          }
                          setMessage('Department deleted.');
                          onLookupsChanged();
                        }}
                        className="text-[#4B5563] hover:text-red-700"
                        title="Delete department"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Cost Centers */}
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <span className="font-semibold">Cost Centers</span>
                {editingCcId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCcId(null);
                      setCcCode('');
                      setCcName('');
                      setCcBudget('');
                    }}
                    className="text-[11px] text-[#1D4E89] hover:underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <form onSubmit={saveCostCenter} className="p-3 border-b border-[#E2E8F0] flex gap-2">
                <input
                  type="text"
                  required
                  placeholder="Code"
                  value={ccCode}
                  onChange={(e) => setCcCode(e.target.value)}
                  className="w-20 h-8 px-2 border border-[#CBD5E1] font-mono"
                />
                <input
                  type="text"
                  required
                  placeholder="Name"
                  value={ccName}
                  onChange={(e) => setCcName(e.target.value)}
                  className="flex-1 h-8 px-2 border border-[#CBD5E1]"
                />
                <input
                  type="number"
                  placeholder="Budget"
                  value={ccBudget}
                  onChange={(e) => setCcBudget(e.target.value)}
                  className="w-20 h-8 px-2 border border-[#CBD5E1] font-mono"
                />
                <button type="submit" className="px-2.5 h-8 bg-[#1D4E89] text-white font-semibold shrink-0">
                  {editingCcId ? 'Save' : <Plus className="w-3.5 h-3.5" />}
                </button>
              </form>
              <div className="divide-y divide-[#E2E8F0] max-h-60 overflow-y-auto">
                {lookups?.costCenters.length === 0 && <div className="p-3 text-[#4B5563]">No cost centers configured.</div>}
                {lookups?.costCenters.map((c) => (
                  <div
                    key={c.id}
                    className={`px-3 py-2 flex items-center justify-between gap-2 ${editingCcId === c.id ? 'bg-[#EDF4FB]' : ''}`}
                  >
                    <span>
                      <strong className="font-mono">{c.code}</strong> · {c.name} (${c.budget_annual.toLocaleString()})
                    </span>
                    <div className="inline-flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCcId(c.id);
                          setCcCode(c.code);
                          setCcName(c.name);
                          setCcBudget(String(c.budget_annual || 0));
                        }}
                        className="text-[#4B5563] hover:text-[#1D4E89]"
                        title="Edit cost center"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          await apiFetch(`/api/admin/cost-centers/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
                          if (editingCcId === c.id) {
                            setEditingCcId(null);
                            setCcCode('');
                            setCcName('');
                            setCcBudget('');
                          }
                          setMessage('Cost center deleted.');
                          onLookupsChanged();
                        }}
                        className="text-[#4B5563] hover:text-red-700"
                        title="Delete cost center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Classifications */}
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <span className="font-semibold">Employee Classifications</span>
                {editingClsId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingClsId(null);
                      setClsCode('');
                      setClsName('');
                      setClsBasis('salary');
                    }}
                    className="text-[11px] text-[#1D4E89] hover:underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <form onSubmit={saveClassification} className="p-3 border-b border-[#E2E8F0] flex gap-2">
                <input
                  type="text"
                  required
                  placeholder="Code"
                  value={clsCode}
                  onChange={(e) => setClsCode(e.target.value)}
                  className="w-16 h-8 px-2 border border-[#CBD5E1] font-mono"
                />
                <input
                  type="text"
                  required
                  placeholder="Name (e.g. Full-Time Exempt)"
                  value={clsName}
                  onChange={(e) => setClsName(e.target.value)}
                  className="flex-1 h-8 px-2 border border-[#CBD5E1]"
                />
                <select
                  value={clsBasis}
                  onChange={(e) => setClsBasis(e.target.value as 'salary' | 'hourly' | 'unpaid')}
                  className="h-8 px-1.5 border border-[#CBD5E1] bg-white"
                >
                  <option value="salary">Salary</option>
                  <option value="hourly">Hourly</option>
                  <option value="unpaid">Unpaid / Volunteer</option>
                </select>
                <button type="submit" className="px-2.5 h-8 bg-[#1D4E89] text-white font-semibold shrink-0">
                  {editingClsId ? 'Save' : <Plus className="w-3.5 h-3.5" />}
                </button>
              </form>
              <div className="divide-y divide-[#E2E8F0] max-h-60 overflow-y-auto">
                {lookups?.classifications.length === 0 && (
                  <div className="p-3 text-[#4B5563]">No classifications configured.</div>
                )}
                {lookups?.classifications.map((cl) => (
                  <div
                    key={cl.id}
                    className={`px-3 py-2 flex items-center justify-between gap-2 ${editingClsId === cl.id ? 'bg-[#EDF4FB]' : ''}`}
                  >
                    <span>
                      <strong className="font-mono">{cl.code}</strong> · {cl.name} ({cl.pay_basis})
                    </span>
                    <div className="inline-flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingClsId(cl.id);
                          setClsCode(cl.code);
                          setClsName(cl.name);
                          setClsBasis(cl.pay_basis);
                        }}
                        className="text-[#4B5563] hover:text-[#1D4E89]"
                        title="Edit classification"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          await apiFetch(`/api/admin/classifications/${encodeURIComponent(cl.id)}`, { method: 'DELETE' });
                          if (editingClsId === cl.id) {
                            setEditingClsId(null);
                            setClsCode('');
                            setClsName('');
                            setClsBasis('salary');
                          }
                          setMessage('Classification deleted.');
                          onLookupsChanged();
                        }}
                        className="text-[#4B5563] hover:text-red-700"
                        title="Delete classification"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'positions' && canConfig && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Pay / Salary Tables */}
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <span className="font-semibold text-[#111827]">Pay &amp; Salary Tables (Grades)</span>
                {editingPgId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPgId(null);
                      setPgCode('');
                      setPgTitle('');
                      setPgBasis('salary');
                      setPgMin('');
                      setPgMid('');
                      setPgMax('');
                      setPgStepsInput('');
                    }}
                    className="text-[11px] text-[#1D4E89] hover:underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <form onSubmit={savePayGrade} className="p-3 border-b border-[#E2E8F0] space-y-2">
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    required
                    placeholder="Grade Code (e.g. G-05)"
                    value={pgCode}
                    onChange={(e) => setPgCode(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Title (e.g. Analyst II)"
                    value={pgTitle}
                    onChange={(e) => setPgTitle(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1]"
                  />
                  <select
                    value={pgBasis}
                    onChange={(e) => setPgBasis(e.target.value as 'salary' | 'hourly' | 'unpaid')}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="salary">Salary (Annual)</option>
                    <option value="hourly">Hourly</option>
                    <option value="unpaid">Unpaid / Volunteer</option>
                  </select>
                </div>
                {pgBasis !== 'unpaid' && (
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="number"
                      step="0.01"
                      placeholder="Min Rate"
                      value={pgMin}
                      onChange={(e) => setPgMin(e.target.value)}
                      className="h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      placeholder="Mid Rate"
                      value={pgMid}
                      onChange={(e) => setPgMid(e.target.value)}
                      className="h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      placeholder="Max Rate"
                      value={pgMax}
                      onChange={(e) => setPgMax(e.target.value)}
                      className="h-8 px-2 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                )}
                {pgBasis !== 'unpaid' && (
                  <input
                    type="text"
                    placeholder="Optional step rates (e.g. 52000, 54500, 57000)"
                    value={pgStepsInput}
                    onChange={(e) => setPgStepsInput(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                )}
                <button type="submit" className="px-3 h-8 bg-[#1D4E89] text-white font-semibold">
                  {editingPgId ? 'Save Pay Grade' : 'Add Pay Grade'}
                </button>
              </form>
              <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto">
                {lookups?.payGrades.length === 0 && <div className="p-3 text-[#4B5563]">No pay grades configured yet.</div>}
                {lookups?.payGrades.map((pg) => (
                  <div
                    key={pg.id}
                    className={`px-3 py-2 flex items-center justify-between gap-2 ${editingPgId === pg.id ? 'bg-[#EDF4FB]' : ''}`}
                  >
                    <div>
                      <div>
                        <strong className="font-mono">{pg.code}</strong> · {pg.title}{' '}
                        <span className="font-mono text-[#4B5563]">({pg.pay_basis})</span>
                      </div>
                      <div className="font-mono text-[11px] text-[#4B5563]">
                        {pg.pay_basis === 'unpaid'
                          ? 'Unpaid / Volunteer ($0.00)'
                          : `Min $${pg.min_rate.toLocaleString()} · Mid $${pg.mid_rate.toLocaleString()} · Max $${pg.max_rate.toLocaleString()}`}
                        {pg.steps.length > 0 ? ` · ${pg.steps.length} steps` : ''}
                      </div>
                    </div>
                    <div className="inline-flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPgId(pg.id);
                          setPgCode(pg.code);
                          setPgTitle(pg.title);
                          setPgBasis(pg.pay_basis);
                          setPgMin(pg.pay_basis === 'unpaid' ? '' : String(pg.min_rate));
                          setPgMid(pg.pay_basis === 'unpaid' ? '' : String(pg.mid_rate));
                          setPgMax(pg.pay_basis === 'unpaid' ? '' : String(pg.max_rate));
                          setPgStepsInput(pg.steps.map((s) => String(s.rate)).join(', '));
                        }}
                        className="text-[#4B5563] hover:text-[#1D4E89]"
                        title="Edit pay grade"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          await apiFetch(`/api/admin/pay-grades/${encodeURIComponent(pg.id)}`, { method: 'DELETE' });
                          if (editingPgId === pg.id) setEditingPgId(null);
                          setMessage('Pay grade deleted.');
                          onLookupsChanged();
                        }}
                        className="text-[#4B5563] hover:text-red-700"
                        title="Delete pay grade"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Job Titles */}
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <span className="font-semibold text-[#111827]">Standardized Job Titles</span>
                {editingJtId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingJtId(null);
                      setJtCode('');
                      setJtTitle('');
                      setJtDeptId('');
                      setJtGradeId('');
                      setJtSyncEmployees(true);
                    }}
                    className="text-[11px] text-[#1D4E89] hover:underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <form onSubmit={saveJobTitle} className="p-3 border-b border-[#E2E8F0] space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    placeholder="Code (e.g. OPS-SPEC)"
                    value={jtCode}
                    onChange={(e) => setJtCode(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] font-mono"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Job Title Name"
                    value={jtTitle}
                    onChange={(e) => setJtTitle(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={jtDeptId}
                    onChange={(e) => setJtDeptId(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Any Department</option>
                    {lookups?.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={jtGradeId}
                    onChange={(e) => setJtGradeId(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">No Linked Pay Grade</option>
                    {lookups?.payGrades.map((pg) => (
                      <option key={pg.id} value={pg.id}>
                        {pg.code} — {pg.title}
                      </option>
                    ))}
                  </select>
                </div>
                {editingJtId && (
                  <label className="flex items-center gap-2 text-[11px] text-[#374151] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={jtSyncEmployees}
                      onChange={(e) => setJtSyncEmployees(e.target.checked)}
                    />
                    <span>Also update employees currently assigned the previous title</span>
                  </label>
                )}
                <button type="submit" className="px-3 h-8 bg-[#1D4E89] text-white font-semibold">
                  {editingJtId ? 'Save Job Title' : 'Add Job Title'}
                </button>
              </form>
              <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto">
                {lookups?.jobTitles.length === 0 && <div className="p-3 text-[#4B5563]">No job titles configured yet.</div>}
                {lookups?.jobTitles.map((jt) => (
                  <div
                    key={jt.id}
                    className={`px-3 py-2 flex items-center justify-between gap-2 ${editingJtId === jt.id ? 'bg-[#EDF4FB]' : ''}`}
                  >
                    <div>
                      <strong className="font-mono">{jt.code}</strong> · {jt.title}
                      <div className="text-[11px] text-[#4B5563]">
                        {jt.department_name || 'All Departments'}
                        {jt.pay_grade_code ? ` · Grade ${jt.pay_grade_code}` : ''}
                      </div>
                    </div>
                    <div className="inline-flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingJtId(jt.id);
                          setJtCode(jt.code);
                          setJtTitle(jt.title);
                          setJtDeptId(jt.department_id || '');
                          setJtGradeId(jt.pay_grade_id || '');
                          setJtSyncEmployees(true);
                        }}
                        className="text-[#4B5563] hover:text-[#1D4E89]"
                        title="Edit job title"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          await apiFetch(`/api/admin/job-titles/${encodeURIComponent(jt.id)}`, { method: 'DELETE' });
                          if (editingJtId === jt.id) setEditingJtId(null);
                          setMessage('Job title deleted.');
                          onLookupsChanged();
                        }}
                        className="text-[#4B5563] hover:text-red-700"
                        title="Delete job title"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Position Descriptions */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">Position Descriptions</span>
              {editingPdId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingPdId(null);
                    setPdCode('');
                    setPdTitle('');
                    setPdJobTitleId('');
                    setPdSummary('');
                    setPdResponsibilities('');
                    setPdQualifications('');
                  }}
                  className="text-[#1D4E89] hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-12">
              <form onSubmit={savePositionDescription} className="lg:col-span-6 p-4 border-b lg:border-b-0 lg:border-r border-[#E2E8F0] space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingPdId)}
                    placeholder="Code (e.g. PD-101)"
                    value={pdCode}
                    onChange={(e) => setPdCode(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] font-mono disabled:bg-[#F6F8FA]"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Position Title"
                    value={pdTitle}
                    onChange={(e) => setPdTitle(e.target.value)}
                    className="col-span-2 h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={pdJobTitleId}
                    onChange={(e) => setPdJobTitleId(e.target.value)}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">Link Job Title (optional)</option>
                    {lookups?.jobTitles.map((jt) => (
                      <option key={jt.id} value={jt.id}>
                        {jt.code} — {jt.title}
                      </option>
                    ))}
                  </select>
                  <select
                    value={pdFlsa}
                    onChange={(e) => setPdFlsa(e.target.value as 'exempt' | 'non_exempt' | 'unpaid')}
                    className="h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="exempt">FLSA Exempt</option>
                    <option value="non_exempt">FLSA Non-Exempt</option>
                    <option value="unpaid">Unpaid / Volunteer</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  placeholder="Role Summary"
                  value={pdSummary}
                  onChange={(e) => setPdSummary(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
                <textarea
                  rows={2}
                  placeholder="Core Responsibilities"
                  value={pdResponsibilities}
                  onChange={(e) => setPdResponsibilities(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
                <textarea
                  rows={2}
                  placeholder="Minimum Qualifications"
                  value={pdQualifications}
                  onChange={(e) => setPdQualifications(e.target.value)}
                  className="w-full p-2 border border-[#CBD5E1]"
                />
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  {editingPdId ? 'Update Position Description' : 'Save Position Description'}
                </button>
              </form>

              <div className="lg:col-span-6 divide-y divide-[#E2E8F0] max-h-80 overflow-y-auto">
                {lookups?.positionDescriptions.length === 0 && (
                  <div className="p-4 text-[#4B5563]">No position descriptions created yet.</div>
                )}
                {lookups?.positionDescriptions.map((pd) => (
                  <div key={pd.id} className="p-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#111827]">
                        <span className="font-mono text-[#1D4E89]">{pd.code}</span> · {pd.title} ({pd.flsa_status})
                      </div>
                      {pd.summary && <div className="text-[#4B5563] mt-0.5 line-clamp-2">{pd.summary}</div>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPdId(pd.id);
                          setPdCode(pd.code);
                          setPdTitle(pd.title);
                          setPdJobTitleId(pd.job_title_id || '');
                          setPdFlsa(pd.flsa_status);
                          setPdSummary(pd.summary);
                          setPdResponsibilities(pd.responsibilities);
                          setPdQualifications(pd.qualifications);
                        }}
                        className="px-2 py-1 border border-[#CBD5E1] hover:bg-[#F6F8FA]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/admin/position-descriptions/${encodeURIComponent(pd.id)}`, { method: 'DELETE' });
                          onLookupsChanged();
                        }}
                        className="text-[#4B5563] hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'processes' && canConfig && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs items-start">
          {/* Workflow Templates */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">Process / Workflow Configurations</span>
              {editingWftId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingWftId(null);
                    setWftName('');
                    setWftDesc('');
                    setWftDefault(false);
                    setWftEnforceSeq(false);
                    setWftSteps([{ id: 'st_1', title: 'Complete initial review', stepType: 'task', assigneeRole: 'hr' }]);
                  }}
                  className="text-[#1D4E89] hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <form onSubmit={saveWorkflowTemplate} className="p-3 border-b border-[#E2E8F0] space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <select
                  disabled={Boolean(editingWftId)}
                  value={wftType}
                  onChange={(e) => setWftType(e.target.value as WorkflowType)}
                  className="h-8 px-2 border border-[#CBD5E1] bg-white disabled:bg-[#F6F8FA]"
                >
                  <option value="onboarding">Onboarding</option>
                  <option value="position_change">Position Change / Transfer</option>
                  <option value="termination">Termination / Offboarding</option>
                  <option value="leave_of_absence">Leave of Absence</option>
                  <option value="job_requisition">Job Requisition Approval</option>
                  <option value="custom_approval">Custom Approval Process</option>
                </select>
                <input
                  type="text"
                  required
                  placeholder="Template Name (e.g. Executive Requisition)"
                  value={wftName}
                  onChange={(e) => setWftName(e.target.value)}
                  className="h-8 px-2 border border-[#CBD5E1]"
                />
              </div>
              <input
                type="text"
                placeholder="Short description"
                value={wftDesc}
                onChange={(e) => setWftDesc(e.target.value)}
                className="w-full h-8 px-2 border border-[#CBD5E1]"
              />
              <div className="space-y-2">
                <div className="flex items-center justify-between font-medium text-[#374151]">
                  <span>Workflow Steps &amp; Approval Routing</span>
                  <button
                    type="button"
                    onClick={() =>
                      setWftSteps([
                        ...wftSteps,
                        { id: `st_${wftSteps.length + 1}`, title: '', stepType: 'task', assigneeRole: 'hr' },
                      ])
                    }
                    className="px-2 py-0.5 border border-[#CBD5E1] bg-[#F6F8FA]"
                  >
                    + Add Step
                  </button>
                </div>
                {wftSteps.map((st, idx) => (
                  <div key={idx} className="p-2 border border-[#E2E8F0] bg-[#F6F8FA] space-y-1.5">
                    <div className="flex flex-wrap gap-1.5 items-center">
                      <span className="font-mono text-[11px] text-[#4B5563] w-5">#{idx + 1}</span>
                      <input
                        type="text"
                        required
                        placeholder={`Step ${idx + 1} title`}
                        value={st.title}
                        onChange={(e) => {
                          const copy = [...wftSteps];
                          copy[idx] = { ...st, title: e.target.value };
                          setWftSteps(copy);
                        }}
                        className="flex-1 min-w-[160px] h-7 px-2 border border-[#CBD5E1] bg-white"
                      />
                      <select
                        value={st.stepType || 'task'}
                        onChange={(e) => {
                          const copy = [...wftSteps];
                          copy[idx] = { ...st, stepType: e.target.value as WorkflowStepType };
                          setWftSteps(copy);
                        }}
                        className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                      >
                        <option value="task">Task</option>
                        <option value="approval">Approval Gate</option>
                        <option value="form">Custom Form</option>
                        <option value="esign">E-Signature</option>
                        <option value="document">Vault Document</option>
                      </select>
                      <select
                        value={st.assigneeRole}
                        onChange={(e) => {
                          const copy = [...wftSteps];
                          copy[idx] = {
                            ...st,
                            assigneeRole: e.target.value as WorkflowAssigneeRole,
                            assigneeRoleId: undefined,
                            assigneeUserId: undefined,
                          };
                          setWftSteps(copy);
                        }}
                        className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                      >
                        <option value="candidate">Candidate</option>
                        <option value="applicant">Applicant</option>
                        <option value="employee">Employee</option>
                        <option value="hr">HR</option>
                        <option value="manager">Manager</option>
                        <option value="it">IT</option>
                        <option value="payroll">Payroll</option>
                        <option value="specific_role">Specific RBAC Role</option>
                        <option value="specific_user">Specific User</option>
                      </select>
                      {wftSteps.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setWftSteps(wftSteps.filter((_, i) => i !== idx))}
                          className="px-1.5 h-7 border border-[#CBD5E1] bg-white text-[#4B5563] hover:text-red-700"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {(st.assigneeRole === 'specific_role' ||
                      st.assigneeRole === 'specific_user' ||
                      st.stepType === 'form' ||
                      st.stepType === 'esign') && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 pl-6">
                        {st.assigneeRole === 'specific_role' && (
                          <select
                            required
                            value={st.assigneeRoleId || ''}
                            onChange={(e) => {
                              const copy = [...wftSteps];
                              copy[idx] = { ...st, assigneeRoleId: e.target.value };
                              setWftSteps(copy);
                            }}
                            className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                          >
                            <option value="">Select RBAC Role...</option>
                            {lookups?.roles.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                        )}
                        {st.assigneeRole === 'specific_user' && (
                          <select
                            required
                            value={st.assigneeUserId || ''}
                            onChange={(e) => {
                              const copy = [...wftSteps];
                              copy[idx] = { ...st, assigneeUserId: e.target.value };
                              setWftSteps(copy);
                            }}
                            className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                          >
                            <option value="">Select Approver / User...</option>
                            {lookups?.approverUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.display_name} ({u.email})
                              </option>
                            ))}
                          </select>
                        )}
                        {st.stepType === 'form' && (
                          <select
                            value={st.requiredFormId || ''}
                            onChange={(e) => {
                              const copy = [...wftSteps];
                              copy[idx] = { ...st, requiredFormId: e.target.value || undefined };
                              setWftSteps(copy);
                            }}
                            className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                          >
                            <option value="">Optional: Link Custom Form...</option>
                            {lookups?.customForms.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.code} · {f.name}
                              </option>
                            ))}
                          </select>
                        )}
                        {st.stepType === 'esign' && (
                          <select
                            value={st.letterTemplateId || ''}
                            onChange={(e) => {
                              const copy = [...wftSteps];
                              copy[idx] = { ...st, letterTemplateId: e.target.value || undefined };
                              setWftSteps(copy);
                            }}
                            className="h-7 px-1.5 border border-[#CBD5E1] bg-white"
                          >
                            <option value="">Optional: Letter Template for E-Sign...</option>
                            {lookups?.letterTemplates.map((lt) => (
                              <option key={lt.id} value={lt.id}>
                                {lt.code} · {lt.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={wftDefault}
                      onChange={(e) => setWftDefault(e.target.checked)}
                    />
                    <span>Default for type</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={wftEnforceSeq}
                      onChange={(e) => setWftEnforceSeq(e.target.checked)}
                    />
                    <span>Enforce sequential step order</span>
                  </label>
                </div>
                <button type="submit" className="px-3 h-8 bg-[#1D4E89] text-white font-semibold">
                  {editingWftId ? 'Update Template' : 'Save Template'}
                </button>
              </div>
            </form>

            <div className="divide-y divide-[#E2E8F0] max-h-72 overflow-y-auto">
              {lookups?.workflowTemplates.map((tpl) => (
                <div key={tpl.id} className="px-3 py-2.5 flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#111827]">
                      {tpl.name} {tpl.is_default ? <span className="font-mono text-[#1D4E89]">[Default]</span> : null}{' '}
                      {tpl.enforce_sequence ? <span className="font-mono text-[#4B5563]">[Sequential]</span> : null}
                    </div>
                    <div className="font-mono text-[11px] text-[#4B5563]">
                      {tpl.workflow_type} · {tpl.steps.length} steps
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingWftId(tpl.id);
                        setWftType(tpl.workflow_type);
                        setWftName(tpl.name);
                        setWftDesc(tpl.description);
                        setWftDefault(Boolean(tpl.is_default));
                        setWftEnforceSeq(Boolean(tpl.enforce_sequence));
                        setWftSteps(tpl.steps);
                      }}
                      className="px-2 py-0.5 border border-[#CBD5E1] hover:bg-[#F6F8FA]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/admin/workflow-templates/${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
                        onLookupsChanged();
                      }}
                      className="text-[#4B5563] hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Letter & Form Templates */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">Employee Letter &amp; Form Templates</span>
              {editingLtId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingLtId(null);
                    setLtCode('');
                    setLtName('');
                    setLtBody('');
                  }}
                  className="text-[#1D4E89] hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <form onSubmit={saveLetterTemplate} className="p-3 border-b border-[#E2E8F0] space-y-2.5">
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  required
                  disabled={Boolean(editingLtId)}
                  placeholder="Code (e.g. NDA-01)"
                  value={ltCode}
                  onChange={(e) => setLtCode(e.target.value)}
                  className="h-8 px-2 border border-[#CBD5E1] font-mono disabled:bg-[#F6F8FA]"
                />
                <input
                  type="text"
                  required
                  placeholder="Template Name"
                  value={ltName}
                  onChange={(e) => setLtName(e.target.value)}
                  className="col-span-2 h-8 px-2 border border-[#CBD5E1]"
                />
              </div>
              <select
                value={ltCategory}
                onChange={(e) => setLtCategory(e.target.value)}
                className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
              >
                <option value="Offer / Contract">Offer / Contract</option>
                <option value="Policy Acknowledgment">Policy Acknowledgment</option>
                <option value="Termination Notice">Termination Notice</option>
                <option value="Tax / W-4">Tax / W-4</option>
                <option value="I-9 Verification">I-9 Verification</option>
              </select>
              <div className="text-[11px] font-mono text-[#4B5563]">
                Merge tags: {'{{full_name}} {{employee_number}} {{job_title}} {{department}} {{pay_rate}} {{hire_date}} {{today_date}} {{company_name}}'}
              </div>
              <textarea
                rows={6}
                required
                placeholder="Enter letter or form body text using merge tags..."
                value={ltBody}
                onChange={(e) => setLtBody(e.target.value)}
                className="w-full p-2 border border-[#CBD5E1] font-mono text-[11px]"
              />
              <button type="submit" className="px-3 h-8 bg-[#1D4E89] text-white font-semibold">
                {editingLtId ? 'Update Letter Template' : 'Save Letter Template'}
              </button>
            </form>

            <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto">
              {lookups?.letterTemplates.map((lt) => (
                <div key={lt.id} className="px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#111827]">
                      <span className="font-mono text-[#1D4E89]">{lt.code}</span> · {lt.name}
                    </div>
                    <div className="text-[11px] text-[#4B5563]">{lt.doc_category}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingLtId(lt.id);
                        setLtCode(lt.code);
                        setLtName(lt.name);
                        setLtCategory(lt.doc_category);
                        setLtBody(lt.body_template);
                      }}
                      className="px-2 py-0.5 border border-[#CBD5E1] hover:bg-[#F6F8FA]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/admin/letter-templates/${encodeURIComponent(lt.id)}`, { method: 'DELETE' });
                        onLookupsChanged();
                      }}
                      className="text-[#4B5563] hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'form_builder' && canManageForms && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs items-start">
          {/* Custom Form Editor */}
          <form onSubmit={saveCustomForm} className="lg:col-span-7 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">
                {editingFormId ? `Edit Form: ${frmCode}` : 'Create Custom Form'}
              </span>
              {editingFormId && (
                <button type="button" onClick={resetCustomFormEditor} className="text-[#1D4E89] hover:underline">
                  New Form
                </button>
              )}
            </div>

            <div className="p-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium mb-1">Form Code</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingFormId)}
                    placeholder="e.g. JOB-TECH-01"
                    value={frmCode}
                    onChange={(e) => setFrmCode(e.target.value.toUpperCase())}
                    className="w-full h-8 px-2 border border-[#CBD5E1] font-mono disabled:bg-[#F6F8FA]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Form Name</label>
                  <input
                    type="text"
                    required
                    placeholder="Form Display Name"
                    value={frmName}
                    onChange={(e) => setFrmName(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Form Category</label>
                  <select
                    value={frmType}
                    onChange={(e) => setFrmType(e.target.value as CustomFormType)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="job_application">Job Application</option>
                    <option value="onboarding">Onboarding Intake</option>
                    <option value="approval_request">Approval Request</option>
                    <option value="hr_form">General HR Form</option>
                    <option value="acknowledgment">Policy Acknowledgment</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium mb-1">Description</label>
                  <input
                    type="text"
                    placeholder="Instructions displayed above the form"
                    value={frmDesc}
                    onChange={(e) => setFrmDesc(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Auto-Launch Approval Workflow (optional)</label>
                  <select
                    value={frmWorkflowTemplateId}
                    onChange={(e) => setFrmWorkflowTemplateId(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    <option value="">None (Record submission only)</option>
                    {lookups?.workflowTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} ({tpl.workflow_type})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="p-2.5 bg-[#F6F8FA] border border-[#E2E8F0] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 font-medium text-[#111827]">
                    <input
                      type="checkbox"
                      checked={frmRequiresSig}
                      onChange={(e) => setFrmRequiresSig(e.target.checked)}
                    />
                    <span>Require electronic signature upon submission</span>
                  </label>
                  {editingFormId && (
                    <label className="flex items-center gap-2 font-medium text-[#111827]">
                      <input
                        type="checkbox"
                        checked={frmActive}
                        onChange={(e) => setFrmActive(e.target.checked)}
                      />
                      <span>Form Active</span>
                    </label>
                  )}
                </div>
                {frmRequiresSig && (
                  <input
                    type="text"
                    placeholder="Legal attestation statement shown above signature pad"
                    value={frmSigStatement}
                    onChange={(e) => setFrmSigStatement(e.target.value)}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  />
                )}
              </div>

              {/* Field Builder */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#111827]">Form Fields ({frmFields.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      setFrmFields([
                        ...frmFields,
                        {
                          id: `fld_${Date.now()}_${frmFields.length + 1}`,
                          key: `field_${frmFields.length + 1}`,
                          label: `Field ${frmFields.length + 1}`,
                          type: 'text',
                          required: false,
                        },
                      ])
                    }
                    className="px-2.5 py-1 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] font-medium flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Field</span>
                  </button>
                </div>

                <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                  {frmFields.map((fld, idx) => (
                    <div key={fld.id} className="p-2.5 border border-[#CBD5E1] bg-[#F6F8FA] space-y-2">
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-1.5 items-center">
                        <input
                          type="text"
                          required
                          placeholder="Field Label"
                          value={fld.label}
                          onChange={(e) => {
                            const copy = [...frmFields];
                            const label = e.target.value;
                            const autoKey =
                              !editingFormId && fld.key.startsWith('field_')
                                ? label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || fld.key
                                : fld.key;
                            copy[idx] = { ...fld, label, key: autoKey };
                            setFrmFields(copy);
                          }}
                          className="md:col-span-4 h-7 px-2 border border-[#CBD5E1] bg-white"
                        />
                        <input
                          type="text"
                          required
                          placeholder="field_key"
                          value={fld.key}
                          onChange={(e) => {
                            const copy = [...frmFields];
                            copy[idx] = { ...fld, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') };
                            setFrmFields(copy);
                          }}
                          className="md:col-span-3 h-7 px-2 border border-[#CBD5E1] bg-white font-mono"
                        />
                        <select
                          value={fld.type}
                          onChange={(e) => {
                            const copy = [...frmFields];
                            copy[idx] = { ...fld, type: e.target.value as FormFieldDef['type'] };
                            setFrmFields(copy);
                          }}
                          className="md:col-span-3 h-7 px-1.5 border border-[#CBD5E1] bg-white"
                        >
                          <option value="text">Text</option>
                          <option value="textarea">Multi-line Text</option>
                          <option value="number">Number</option>
                          <option value="date">Date</option>
                          <option value="select">Dropdown Select</option>
                          <option value="multiselect">Multi-Select</option>
                          <option value="radio">Radio Choice</option>
                          <option value="checkbox">Checkbox</option>
                          <option value="section_header">Section Header</option>
                        </select>
                        <div className="md:col-span-2 flex items-center justify-end gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => {
                              const copy = [...frmFields];
                              [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                              setFrmFields(copy);
                            }}
                            className="p-1 border border-[#CBD5E1] bg-white disabled:opacity-40"
                            title="Move Up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === frmFields.length - 1}
                            onClick={() => {
                              const copy = [...frmFields];
                              [copy[idx + 1], copy[idx]] = [copy[idx], copy[idx + 1]];
                              setFrmFields(copy);
                            }}
                            className="p-1 border border-[#CBD5E1] bg-white disabled:opacity-40"
                            title="Move Down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          {frmFields.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setFrmFields(frmFields.filter((_, i) => i !== idx))}
                              className="p-1 border border-[#CBD5E1] bg-white text-[#4B5563] hover:text-red-700"
                              title="Remove Field"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-12 gap-1.5 items-center">
                        {(fld.type === 'select' || fld.type === 'multiselect' || fld.type === 'radio') && (
                          <input
                            type="text"
                            placeholder="Options (comma-separated, e.g. Yes, No, N/A)"
                            value={(fld.options || []).join(', ')}
                            onChange={(e) => {
                              const copy = [...frmFields];
                              copy[idx] = {
                                ...fld,
                                options: e.target.value
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              };
                              setFrmFields(copy);
                            }}
                            className="md:col-span-5 h-7 px-2 border border-[#CBD5E1] bg-white"
                          />
                        )}
                        {fld.type !== 'section_header' && fld.type !== 'checkbox' && (
                          <input
                            type="text"
                            placeholder="Placeholder (optional)"
                            value={fld.placeholder || ''}
                            onChange={(e) => {
                              const copy = [...frmFields];
                              copy[idx] = { ...fld, placeholder: e.target.value };
                              setFrmFields(copy);
                            }}
                            className="md:col-span-3 h-7 px-2 border border-[#CBD5E1] bg-white"
                          />
                        )}
                        <input
                          type="text"
                          placeholder="Help text (optional)"
                          value={fld.helpText || ''}
                          onChange={(e) => {
                            const copy = [...frmFields];
                            copy[idx] = { ...fld, helpText: e.target.value };
                            setFrmFields(copy);
                          }}
                          className="md:col-span-3 h-7 px-2 border border-[#CBD5E1] bg-white"
                        />
                        {fld.type !== 'section_header' && (
                          <label className="md:col-span-2 flex items-center gap-1.5 text-[11px] justify-end">
                            <input
                              type="checkbox"
                              checked={fld.required}
                              onChange={(e) => {
                                const copy = [...frmFields];
                                copy[idx] = { ...fld, required: e.target.checked };
                                setFrmFields(copy);
                              }}
                            />
                            <span>Required</span>
                          </label>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-[#E2E8F0] flex justify-end">
                <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                  {editingFormId ? 'Update Custom Form' : 'Create Custom Form'}
                </button>
              </div>
            </div>
          </form>

          {/* Existing Forms List */}
          <div className="lg:col-span-5 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">Configured Forms ({adminForms.length})</span>
              <button type="button" onClick={loadAdminForms} className="text-[#1D4E89] hover:underline">
                Refresh
              </button>
            </div>
            <div className="divide-y divide-[#E2E8F0] max-h-[640px] overflow-y-auto">
              {adminForms.length === 0 && (
                <div className="p-4 text-[#4B5563]">No custom forms defined yet.</div>
              )}
              {adminForms.map((f) => (
                <div key={f.id} className="px-3.5 py-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-[#111827] truncate">
                      <span className="font-mono text-[#1D4E89]">{f.code}</span> · {f.name}
                    </div>
                    <div className="font-mono text-[11px] text-[#4B5563]">
                      {f.form_type} · {f.fields.length} fields
                      {f.requires_signature ? ' · e-sign' : ''}
                      {f.active === 0 ? ' · INACTIVE' : ''}
                    </div>
                    {f.description && <div className="text-[11px] text-[#4B5563] mt-0.5 truncate">{f.description}</div>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFormId(f.id);
                        setFrmCode(f.code);
                        setFrmName(f.name);
                        setFrmType(f.form_type);
                        setFrmDesc(f.description || '');
                        setFrmActive(f.active !== 0);
                        setFrmRequiresSig(Boolean(f.requires_signature));
                        setFrmSigStatement(
                          f.signature_statement ||
                            'I certify that the information submitted on this form is complete and accurate to the best of my knowledge.',
                        );
                        setFrmWorkflowTemplateId(f.workflow_template_id || '');
                        setFrmFields(
                          f.fields.length > 0
                            ? f.fields
                            : [{ id: 'fld_1', key: 'details', label: 'Details', type: 'text', required: false }],
                        );
                      }}
                      className="px-2 py-0.5 border border-[#CBD5E1] hover:bg-[#F6F8FA]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteCustomForm(f.id)}
                      className="text-[#4B5563] hover:text-red-700"
                      title="Delete form"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'fields' && canConfig && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          {/* Custom Fields */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold">Configurable Directory Custom Fields</span>
              {editingCfId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingCfId(null);
                    setCfKey('');
                    setCfLabel('');
                    setCfType('text');
                    setCfOptions('');
                  }}
                  className="text-[11px] text-[#1D4E89] hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <form onSubmit={saveCustomField} className="p-3 border-b border-[#E2E8F0] space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  required
                  disabled={Boolean(editingCfId)}
                  placeholder="key (e.g. badge_id)"
                  value={cfKey}
                  onChange={(e) => setCfKey(e.target.value)}
                  className="h-8 px-2 border border-[#CBD5E1] font-mono disabled:bg-[#F6F8FA] disabled:text-[#6B7280]"
                />
                <input
                  type="text"
                  required
                  placeholder="Display Label"
                  value={cfLabel}
                  onChange={(e) => setCfLabel(e.target.value)}
                  className="h-8 px-2 border border-[#CBD5E1]"
                />
                <select
                  value={cfType}
                  onChange={(e) => setCfType(e.target.value as typeof cfType)}
                  className="h-8 px-2 border border-[#CBD5E1] bg-white"
                >
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="select">Select Dropdown</option>
                </select>
              </div>
              {cfType === 'select' && (
                <input
                  type="text"
                  placeholder="Comma-separated options (e.g. Remote, Hybrid, Portland HQ)"
                  value={cfOptions}
                  onChange={(e) => setCfOptions(e.target.value)}
                  className="w-full h-8 px-2 border border-[#CBD5E1]"
                />
              )}
              <button type="submit" className="px-3 h-8 bg-[#1D4E89] text-white font-semibold">
                {editingCfId ? 'Save Custom Field' : 'Add Custom Field'}
              </button>
            </form>
            <div className="divide-y divide-[#E2E8F0]">
              {lookups?.customFields.length === 0 && <div className="p-3 text-[#4B5563]">No custom fields defined yet.</div>}
              {lookups?.customFields.map((cf) => (
                <div
                  key={cf.id}
                  className={`px-4 py-2.5 flex items-center justify-between gap-2 ${editingCfId === cf.id ? 'bg-[#EDF4FB]' : ''}`}
                >
                  <div>
                    <span className="font-semibold text-[#111827]">{cf.label}</span>
                    <span className="ml-2 font-mono text-[#4B5563]">
                      {cf.field_key} · {cf.field_type}
                    </span>
                  </div>
                  <div className="inline-flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCfId(cf.id);
                        setCfKey(cf.field_key);
                        setCfLabel(cf.label);
                        setCfType(cf.field_type);
                        setCfOptions((cf.options || []).join(', '));
                      }}
                      className="text-[#4B5563] hover:text-[#1D4E89]"
                      title="Edit custom field"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setError(null);
                        await apiFetch(`/api/admin/custom-fields/${encodeURIComponent(cf.id)}`, { method: 'DELETE' });
                        if (editingCfId === cf.id) {
                          setEditingCfId(null);
                          setCfKey('');
                          setCfLabel('');
                          setCfOptions('');
                        }
                        setMessage('Custom field deleted.');
                        onLookupsChanged();
                      }}
                      className="text-[#4B5563] hover:text-red-700"
                      title="Delete custom field"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Record Association Types */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold">Record Association Types</span>
              {editingAtId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingAtId(null);
                    setAtCode('');
                    setAtLabel('');
                  }}
                  className="text-[11px] text-[#1D4E89] hover:underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>
            <form onSubmit={saveAssociationType} className="p-3 border-b border-[#E2E8F0] flex gap-2">
              <input
                type="text"
                required
                placeholder="Code (e.g. MENTOR)"
                value={atCode}
                onChange={(e) => setAtCode(e.target.value)}
                className="w-32 h-8 px-2 border border-[#CBD5E1] font-mono"
              />
              <input
                type="text"
                required
                placeholder="Label (e.g. Assigned Mentor / Equipment)"
                value={atLabel}
                onChange={(e) => setAtLabel(e.target.value)}
                className="flex-1 h-8 px-2 border border-[#CBD5E1]"
              />
              <button type="submit" className="px-3 h-8 bg-[#1D4E89] text-white font-semibold shrink-0">
                {editingAtId ? 'Save Type' : 'Add Type'}
              </button>
            </form>
            <div className="divide-y divide-[#E2E8F0]">
              {lookups?.associationTypes.length === 0 && (
                <div className="p-3 text-[#4B5563]">No association types configured yet.</div>
              )}
              {lookups?.associationTypes.map((at) => (
                <div
                  key={at.id}
                  className={`px-4 py-2.5 flex items-center justify-between gap-2 ${editingAtId === at.id ? 'bg-[#EDF4FB]' : ''}`}
                >
                  <span>
                    <strong className="font-mono">{at.code}</strong> · {at.label}
                  </span>
                  <div className="inline-flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAtId(at.id);
                        setAtCode(at.code);
                        setAtLabel(at.label);
                      }}
                      className="text-[#4B5563] hover:text-[#1D4E89]"
                      title="Edit association type"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setError(null);
                        await apiFetch(`/api/admin/association-types/${encodeURIComponent(at.id)}`, { method: 'DELETE' });
                        if (editingAtId === at.id) {
                          setEditingAtId(null);
                          setAtCode('');
                          setAtLabel('');
                        }
                        setMessage('Association type deleted.');
                        onLookupsChanged();
                      }}
                      className="text-[#4B5563] hover:text-red-700"
                      title="Delete association type"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {subTab === 'okta' && canIntegrations && (
        <div className="space-y-4 text-xs">
          {config && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Okta OIDC Config */}
              <form onSubmit={saveOkta} className="lg:col-span-6 bg-white border border-[#CBD5E1]">
                <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                  <span className="font-semibold text-[#111827]">Okta OIDC Single Sign-On</span>
                  <span className="font-mono text-[#4B5563]">
                    {config.okta.enabled ? 'SSO Enabled' : 'Local Fallback Active'}
                  </span>
                </div>
                <div className="p-4 space-y-3">
                  <div className="p-2.5 bg-[#F6F8FA] border border-[#E2E8F0]">
                    <div className="font-medium text-[#374151] mb-1">Okta Sign-In Redirect URI</div>
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[#1D4E89]">
                      <span className="truncate">{oktaRedirectUri}</span>
                      <button
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(oktaRedirectUri)}
                        className="px-2 py-0.5 border border-[#CBD5E1] bg-white text-[#111827] flex items-center gap-1 shrink-0"
                      >
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium mb-1">
                      Okta Issuer URL (e.g. https://company.okta.com/oauth2/default)
                    </label>
                    <input
                      type="url"
                      value={oktaForm.issuer}
                      onChange={(e) => setOktaForm({ ...oktaForm, issuer: e.target.value })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium mb-1">Client ID</label>
                      <input
                        type="text"
                        value={oktaForm.clientId}
                        onChange={(e) => setOktaForm({ ...oktaForm, clientId: e.target.value })}
                        className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium mb-1">
                        Client Secret {config.okta.clientSecretConfigured ? '(stored encrypted)' : ''}
                      </label>
                      <input
                        type="password"
                        value={oktaForm.clientSecret}
                        onChange={(e) => setOktaForm({ ...oktaForm, clientSecret: e.target.value })}
                        placeholder={
                          config.okta.clientSecretConfigured ? 'Leave blank to keep existing' : 'Optional for PKCE'
                        }
                        className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-4 pt-1">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={oktaForm.enabled}
                        onChange={(e) => setOktaForm({ ...oktaForm, enabled: e.target.checked })}
                      />
                      <span>Enable Company SSO button on Login screen</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={oktaForm.autoProvision}
                        onChange={(e) => setOktaForm({ ...oktaForm, autoProvision: e.target.checked })}
                      />
                      <span>Auto-provision new Okta users</span>
                    </label>
                  </div>

                  {oktaDiscoveryResult && (
                    <div className="p-2 bg-emerald-50 border border-emerald-200 text-emerald-900 font-mono text-[11px] flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{oktaDiscoveryResult}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-[#E2E8F0]">
                    <button type="submit" className="px-4 h-8 bg-[#1D4E89] text-white font-semibold">
                      Save Okta Settings
                    </button>
                    <button
                      type="button"
                      onClick={testOktaDiscovery}
                      className="px-3 h-8 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] font-medium"
                    >
                      Test OIDC Discovery
                    </button>
                    <button
                      type="button"
                      onClick={testOktaPopup}
                      className="px-3 h-8 border border-[#CBD5E1] bg-[#F6F8FA] hover:bg-[#EDF1F5] font-medium flex items-center gap-1"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>Test Okta Popup</span>
                    </button>
                  </div>
                </div>
              </form>

              {/* SCIM 2.0 Directory API */}
              <div className="lg:col-span-6 space-y-4">
                <div className="bg-white border border-[#CBD5E1]">
                  <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                    SCIM 2.0 Enterprise Directory Source &amp; Provisioning API
                  </div>
                  <div className="p-4 space-y-3">
                    <div className="p-2.5 bg-[#F6F8FA] border border-[#E2E8F0] font-mono text-[11px]">
                      SCIM 2.0 Base URL: <strong className="text-[#1D4E89]">{scimEndpointBase}</strong>
                      <div className="text-[#4B5563] mt-0.5">
                        Endpoints: /Users · /Groups · /ServiceProviderConfig · /Schemas
                      </div>
                    </div>

                    <form onSubmit={mintScimToken} className="flex gap-2">
                      <input
                        type="text"
                        required
                        placeholder="Token label (e.g. Okta Prod SCIM)"
                        value={newScimName}
                        onChange={(e) => setNewScimName(e.target.value)}
                        className="flex-1 h-8 px-2.5 border border-[#CBD5E1]"
                      />
                      <button type="submit" className="px-3 h-8 bg-[#162B49] text-white font-semibold shrink-0">
                        Generate SCIM Token
                      </button>
                    </form>

                    {newlyMintedToken && (
                      <div className="p-2.5 bg-amber-50 border border-amber-300 font-mono text-[11px] space-y-1">
                        <div className="font-semibold text-amber-900">
                          Copy this SCIM Bearer token now (shown once):
                        </div>
                        <div className="break-all select-all text-[#111827]">{newlyMintedToken}</div>
                      </div>
                    )}

                    <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0]">
                      {config.scimTokens.length === 0 && (
                        <div className="p-2.5 text-[#4B5563]">No SCIM tokens generated.</div>
                      )}
                      {config.scimTokens.map((t) => (
                        <div key={t.id} className="px-3 py-2 flex items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-[#111827]">{t.name}</div>
                            <div className="font-mono text-[11px] text-[#4B5563]">
                              {t.token_prefix}… ·{' '}
                              {t.revoked_at
                                ? 'REVOKED'
                                : t.last_used_at
                                  ? `Last used ${t.last_used_at.slice(0, 10)}`
                                  : 'Unused'}
                            </div>
                          </div>
                          {!t.revoked_at && (
                            <button
                              type="button"
                              onClick={() => revokeScimToken(t.id)}
                              className="px-2 py-1 border border-red-300 text-red-700 hover:bg-red-50"
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="bg-white border border-[#CBD5E1]">
                  <div className="px-4 py-2 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold">
                    SCIM 2.0 Attribute Mappings
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                          <th className="py-1.5 px-3">SCIM Schema Path</th>
                          <th className="py-1.5 px-3">HRIS Column</th>
                          <th className="py-1.5 px-3">Direction</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] font-mono">
                        {config.scimMappings.map((m) => (
                          <tr key={m.scimPath}>
                            <td className="py-1.5 px-3 truncate max-w-[220px]" title={m.scimPath}>
                              {m.scimPath}
                            </td>
                            <td className="py-1.5 px-3 text-[#1D4E89]">{m.hrisField}</td>
                            <td className="py-1.5 px-3">{m.direction}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Outbound SMTP Email Connector */}
          <form onSubmit={saveSmtp} className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-[#111827] flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-[#1D4E89]" />
                <span>SMTP Outbound Email Connector</span>
              </div>
              <span className="font-mono text-[11px] text-[#4B5563]">
                {smtpSummary?.enabled ? 'Active' : 'Disabled'}
                {smtpSummary?.fromEnv ? ' · Overridden by Environment Variables' : ''}
              </span>
            </div>
            <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-3">
                <p className="text-[#4B5563]">
                  Configure an SMTP relay to automatically email account activation links and electronic signature
                  notifications. Password credentials are encrypted at rest.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block font-medium mb-1">SMTP Host</label>
                    <input
                      type="text"
                      placeholder="smtp.office365.com"
                      value={smtpForm.host}
                      onChange={(e) => setSmtpForm({ ...smtpForm, host: e.target.value })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Port</label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={smtpForm.port}
                      onChange={(e) => setSmtpForm({ ...smtpForm, port: Number(e.target.value) || 587 })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                  <div className="flex items-end pb-1.5">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={smtpForm.secure}
                        onChange={(e) => setSmtpForm({ ...smtpForm, secure: e.target.checked })}
                      />
                      <span>Direct TLS (465)</span>
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium mb-1">SMTP Username</label>
                    <input
                      type="text"
                      value={smtpForm.username}
                      onChange={(e) => setSmtpForm({ ...smtpForm, username: e.target.value })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">
                      SMTP Password {smtpSummary?.passwordConfigured ? '(stored encrypted)' : ''}
                    </label>
                    <input
                      type="password"
                      value={smtpForm.password}
                      onChange={(e) => setSmtpForm({ ...smtpForm, password: e.target.value })}
                      placeholder={smtpSummary?.passwordConfigured ? 'Leave blank to keep existing' : 'App password / secret'}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-medium mb-1">From Name</label>
                    <input
                      type="text"
                      value={smtpForm.fromName}
                      onChange={(e) => setSmtpForm({ ...smtpForm, fromName: e.target.value })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">From Email</label>
                    <input
                      type="email"
                      placeholder="hr-portal@company.org"
                      value={smtpForm.fromEmail}
                      onChange={(e) => setSmtpForm({ ...smtpForm, fromEmail: e.target.value })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Reply-To (optional)</label>
                    <input
                      type="email"
                      placeholder="people-ops@company.org"
                      value={smtpForm.replyTo}
                      onChange={(e) => setSmtpForm({ ...smtpForm, replyTo: e.target.value })}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E8F0]">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpForm.enabled}
                      onChange={(e) => setSmtpForm({ ...smtpForm, enabled: e.target.checked })}
                    />
                    <span className="font-medium text-[#111827]">Enable outbound SMTP email delivery</span>
                  </label>
                  <button
                    type="submit"
                    disabled={smtpBusy}
                    className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
                  >
                    {smtpBusy ? 'Saving...' : 'Save SMTP Settings'}
                  </button>
                </div>
              </div>

              {/* SMTP Connection Verification & Test Send */}
              <div className="lg:col-span-5 bg-[#F6F8FA] border border-[#E2E8F0] p-4 space-y-3 self-start">
                <div className="font-semibold text-[#111827]">Test SMTP Connection &amp; Delivery</div>
                <p className="text-[#4B5563]">
                  Save your settings first, then verify server handshake and optionally send a test email.
                </p>
                <div>
                  <label className="block font-medium mb-1">Test Recipient Email (optional)</label>
                  <input
                    type="email"
                    value={smtpTestRecipient}
                    onChange={(e) => setSmtpTestRecipient(e.target.value)}
                    placeholder="you@company.org"
                    className="w-full h-8 px-2.5 border border-[#CBD5E1] bg-white font-mono"
                  />
                </div>
                <button
                  type="button"
                  disabled={smtpBusy}
                  onClick={testSmtp}
                  className="w-full h-8 bg-[#162B49] hover:bg-[#1E3A61] text-white font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{smtpBusy ? 'Testing...' : 'Verify SMTP & Send Test Message'}</span>
                </button>
                {smtpTestResult && (
                  <div
                    className={`p-2.5 border text-[11px] ${
                      smtpTestResult.ok
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : 'bg-red-50 border-red-300 text-red-900'
                    }`}
                  >
                    {smtpTestResult.text}
                  </div>
                )}
              </div>
            </div>
          </form>
        </div>
      )}

      {subTab === 'rbac' && config && canConfig && (
        <div className="space-y-4 text-xs">
          {/* Public Careers Portal & Applicant Email Verification */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#111827]">
                Public Careers Page &amp; Applicant Account Verification
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-[#4B5563]">{publicCareersUrl}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(publicCareersUrl);
                    setMessage('Public careers URL (/jobs) copied to clipboard.');
                  }}
                  className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-[11px] font-medium flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy /jobs URL</span>
                </button>
              </div>
            </div>
            <div className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <label className="flex items-center gap-2.5 cursor-pointer font-medium text-[#111827]">
                  <input
                    type="checkbox"
                    disabled={savingApplicantPortal}
                    checked={requireApplicantEmailVerify}
                    onChange={(e) => toggleApplicantEmailVerification(e.target.checked)}
                  />
                  <span>Require email verification for new public applicant accounts</span>
                </label>
                <p className="text-[#4B5563] pl-5">
                  When enabled, applicants registering via <code className="font-mono">/jobs</code> or the Careers portal
                  must click an emailed verification link before signing in.
                </p>
                {requireApplicantEmailVerify && !smtpSummary?.enabled && (
                  <div className="ml-5 mt-1 p-2 bg-amber-50 border border-amber-300 text-amber-900">
                    Outbound SMTP is currently disabled. Configure and enable SMTP under SSO, SCIM &amp; SMTP so
                    verification links can be emailed automatically.
                  </div>
                )}
              </div>
              <div className="text-right font-mono text-[11px] shrink-0">
                <div className={smtpSummary?.enabled ? 'text-[#15803D]' : 'text-[#B45309]'}>
                  {smtpSummary?.enabled ? 'SMTP Delivery Active' : 'SMTP Not Configured'}
                </div>
                <div className="text-[#4B5563]">
                  Mode: {requireApplicantEmailVerify ? 'Verification Required' : 'Instant Access'}
                </div>
              </div>
            </div>
          </div>

          {/* Account Setup & Onboarding Invitation Links */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#111827]">
                Account Setup &amp; Onboarding Invitation Links
              </span>
              <span className="font-mono text-[11px] text-[#4B5563]">
                {smtpSummary?.enabled ? 'SMTP Auto-Email Enabled' : 'SMTP Off (Copy Link Manually)'}
              </span>
            </div>
            <form
              onSubmit={createAccountInvite}
              className="p-3 border-b border-[#E2E8F0] grid grid-cols-1 md:grid-cols-12 gap-2 items-center"
            >
              <input
                type="text"
                required
                placeholder="Full Name"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                className="md:col-span-3 h-8 px-2 border border-[#CBD5E1]"
              />
              <input
                type="email"
                required
                placeholder="Work or Personal Email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="md:col-span-3 h-8 px-2 border border-[#CBD5E1]"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value)}
                className="md:col-span-2 h-8 px-2 border border-[#CBD5E1] bg-white"
              >
                {lookups?.roles
                  .filter((r) => r.id !== 'external_applicant')
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
              <label className="md:col-span-2 flex items-center gap-1.5 text-[11px] cursor-pointer px-1">
                <input
                  type="checkbox"
                  checked={inviteSendEmail}
                  onChange={(e) => setInviteSendEmail(e.target.checked)}
                />
                <span>Email via SMTP</span>
              </label>
              <button
                type="submit"
                disabled={inviteBusy}
                className="md:col-span-2 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
              >
                {inviteBusy ? 'Issuing...' : 'Issue Invite Link'}
              </button>
            </form>

            {issuedInvite && (
              <div className="p-3 bg-emerald-50 border-b border-emerald-200 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-950">
                    One-time setup link generated for {issuedInvite.email} (
                    {issuedInvite.emailStatus === 'sent'
                      ? 'emailed via SMTP'
                      : issuedInvite.emailStatus === 'failed'
                        ? `SMTP failed: ${issuedInvite.emailError || 'error'}`
                        : 'copy and send manually'}
                    ):
                  </span>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard?.writeText(issuedInvite.inviteUrl)}
                    className="px-2.5 py-1 bg-white border border-emerald-400 text-emerald-950 font-semibold flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy Link</span>
                  </button>
                </div>
                <div className="font-mono text-[11px] break-all select-all text-[#111827]">
                  {issuedInvite.inviteUrl}
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3">Recipient</th>
                    <th className="py-2 px-3">Assigned Role</th>
                    <th className="py-2 px-3">Email Delivery</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Expires</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {invites.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-3 px-3 text-[#4B5563]">
                        No invitation links issued yet.
                      </td>
                    </tr>
                  )}
                  {invites.map((inv) => {
                    const isUsed = Boolean(inv.used_at);
                    const isRevoked = Boolean(inv.revoked_at);
                    const isExpired = !isUsed && !isRevoked && inv.expires_at <= new Date().toISOString();
                    const stateLabel = isUsed
                      ? 'Used'
                      : isRevoked
                        ? 'Revoked'
                        : isExpired
                          ? 'Expired'
                          : 'Pending';
                    const isPending = !isUsed && !isRevoked;
                    return (
                      <tr key={inv.id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">{inv.display_name}</div>
                          <div className="font-mono text-[11px] text-[#4B5563]">{inv.email}</div>
                        </td>
                        <td className="py-2 px-3">{inv.role_name || inv.role_id}</td>
                        <td className="py-2 px-3 font-mono text-[11px]">
                          {inv.email_status}
                          {inv.email_error ? ` (${inv.email_error})` : ''}
                        </td>
                        <td className="py-2 px-3 font-mono font-semibold">{stateLabel}</td>
                        <td className="py-2 px-3 font-mono tabular-nums text-[#4B5563]">
                          {inv.expires_at.slice(0, 10)}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                          {isPending && (
                            <>
                              <button
                                type="button"
                                onClick={() => resendInvite(inv.id, inv.email)}
                                className="px-2 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] inline-flex items-center gap-1"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Regenerate / Resend</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => revokeInvite(inv.id)}
                                className="px-2 py-1 border border-red-300 text-red-700 hover:bg-red-50"
                              >
                                Revoke
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* User Accounts */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
              System Users &amp; Role Assignments
            </div>
            <form onSubmit={createUserAccount} className="p-3 border-b border-[#E2E8F0] grid grid-cols-1 md:grid-cols-5 gap-2">
              <input
                type="text"
                required
                placeholder="Full Name"
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                className="h-8 px-2 border border-[#CBD5E1]"
              />
              <input
                type="email"
                required
                placeholder="Email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                className="h-8 px-2 border border-[#CBD5E1]"
              />
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value)}
                className="h-8 px-2 border border-[#CBD5E1] bg-white"
              >
                {lookups?.roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              <input
                type="password"
                required
                minLength={10}
                placeholder="Password (min 10 chars)"
                value={newUserPass}
                onChange={(e) => setNewUserPass(e.target.value)}
                className="h-8 px-2 border border-[#CBD5E1]"
              />
              <button type="submit" className="h-8 bg-[#1D4E89] text-white font-semibold">
                Create User
              </button>
            </form>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3">User</th>
                    <th className="py-2 px-3">Role</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Email Verification</th>
                    <th className="py-2 px-3">Okta Linked</th>
                    <th className="py-2 px-3">Last Login</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {config.users.map((u) => {
                    const canImpersonateThisUser =
                      Boolean(onImpersonateUser) &&
                      !user.impersonated_by &&
                      u.status === 'active' &&
                      u.id !== user.id &&
                      (u.role_id !== 'super_admin' || user.role_id === 'super_admin');
                    return (
                      <tr key={u.id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">
                            {u.display_name}
                            {u.id === user.id && (
                              <span className="ml-1.5 font-mono text-[10px] text-[#1D4E89]">(You)</span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-[#4B5563]">{u.email}</div>
                        </td>
                        <td className="py-2 px-3">
                          <select
                            value={u.role_id}
                            onChange={(e) => updateUserRole(u.id, e.target.value, u.status)}
                            className="h-7 px-2 border border-[#CBD5E1] bg-white"
                          >
                            {lookups?.roles.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 px-3">
                          <select
                            value={u.status}
                            onChange={(e) => updateUserRole(u.id, u.role_id, e.target.value)}
                            className="h-7 px-2 border border-[#CBD5E1] bg-white font-mono"
                          >
                            <option value="active">active</option>
                            <option value="inactive">inactive</option>
                          </select>
                        </td>
                        <td className="py-2 px-3">
                          {u.email_verified === 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[#B45309]">Unverified</span>
                              <button
                                type="button"
                                onClick={() => verifyUserEmailManually(u.id)}
                                className="px-2 py-0.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-[11px]"
                              >
                                Verify
                              </button>
                              <button
                                type="button"
                                onClick={() => resendUserVerification(u.id)}
                                className="px-2 py-0.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-[11px]"
                              >
                                Resend
                              </button>
                            </div>
                          ) : (
                            <span className="font-mono text-[#15803D]">Verified</span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono">{u.okta_sub ? 'Yes' : 'Local'}</td>
                        <td className="py-2 px-3 font-mono text-[#4B5563]">
                          {u.last_login_at ? u.last_login_at.slice(0, 16) : 'Never'}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canImpersonateThisUser && (
                              <button
                                type="button"
                                disabled={impersonatingUserId === u.id}
                                onClick={() => triggerImpersonate(u.id)}
                                className="px-2 py-1 border border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-950 font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                                title="Sign in temporarily as this user (audit-logged)"
                              >
                                <UserCog className="w-3 h-3" />
                                <span>{impersonatingUserId === u.id ? '...' : 'Impersonate'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => startEditUser(u)}
                              className="px-2 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] inline-flex items-center gap-1"
                              title="Edit user account"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                            {u.id !== user.id &&
                              (confirmDeleteUserId === u.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => deleteUserAccount(u.id)}
                                    className="px-2 py-1 bg-red-700 text-white font-semibold"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteUserId(null)}
                                    className="px-1.5 py-1 border border-[#CBD5E1] bg-white"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteUserId(u.id)}
                                  className="p-1 border border-[#CBD5E1] bg-white text-[#4B5563] hover:text-red-700"
                                  title="Delete user account"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* RBAC Role Creation & Permission Matrix */}
          <div className="bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
              <span className="font-semibold text-[#111827]">RBAC Roles &amp; Permission Matrix</span>
              {editingRoleId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingRoleId(null);
                    setNewRoleName('');
                    setNewRoleDesc('');
                  }}
                  className="text-[11px] text-[#1D4E89] hover:underline"
                >
                  Cancel Role Edit
                </button>
              )}
            </div>
            <form onSubmit={saveCustomRole} className="p-3 border-b border-[#E2E8F0] grid grid-cols-1 md:grid-cols-4 gap-2">
              <input
                type="text"
                required
                placeholder="New Role Name (e.g. Volunteer Coordinator)"
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                className="h-8 px-2 border border-[#CBD5E1]"
              />
              <input
                type="text"
                placeholder="Role description"
                value={newRoleDesc}
                onChange={(e) => setNewRoleDesc(e.target.value)}
                className="md:col-span-2 h-8 px-2 border border-[#CBD5E1]"
              />
              <button type="submit" className="h-8 bg-[#162B49] text-white font-semibold">
                {editingRoleId ? 'Save Role Details' : 'Create Custom Role'}
              </button>
            </form>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3 font-mono">Permission Scope</th>
                    {lookups?.roles.map((r) => (
                      <th key={r.id} className="py-2 px-2 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <span>{r.name}</span>
                          {!r.is_system && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRoleId(r.id);
                                  setNewRoleName(r.name);
                                  setNewRoleDesc(r.description || '');
                                }}
                                className="text-[#4B5563] hover:text-[#1D4E89]"
                                title="Edit custom role name & description"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteCustomRole(r.id)}
                                className="text-[#4B5563] hover:text-red-700"
                                title="Delete custom role"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </>
                          )}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {ALL_PERMISSIONS.map((perm) => (
                    <tr key={perm} className="hover:bg-[#F6F8FA]">
                      <td className="py-1.5 px-3 font-mono text-[#111827]">{perm}</td>
                      {lookups?.roles.map((r) => (
                        <td key={r.id} className="py-1.5 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={r.permissions.includes(perm)}
                            disabled={r.id === 'super_admin' && perm === 'admin:config'}
                            onChange={() => toggleRolePermission(r.id, r.permissions, perm)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'audit' && canAudit && (
        <div className="bg-white border border-[#CBD5E1] text-xs">
          <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[#111827]">Immutable Security &amp; Access Audit Trail</span>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#4B5563] absolute left-2 top-2" />
                <input
                  type="text"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder="Filter actor, action, resource..."
                  className="h-7 pl-7 pr-2.5 border border-[#CBD5E1] bg-white w-60"
                />
              </div>
              <button
                type="button"
                onClick={loadAudits}
                className="h-7 px-3 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5]"
              >
                Refresh
              </button>
            </div>
          </div>

          {audits.length === 0 ? (
            <div className="p-6 text-[#4B5563]">No audit events match your filter.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                    <th className="py-2 px-3">Timestamp</th>
                    <th className="py-2 px-3">Actor</th>
                    <th className="py-2 px-3">Action</th>
                    <th className="py-2 px-3">Resource</th>
                    <th className="py-2 px-3">IP</th>
                    <th className="py-2 px-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] font-mono text-[11px]">
                  {audits.map((a) => (
                    <tr key={a.id} className="hover:bg-[#F6F8FA]">
                      <td className="py-2 px-3 tabular-nums whitespace-nowrap text-[#4B5563]">
                        {a.created_at.replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="py-2 px-3 font-sans">
                        <div>{a.actor_email || 'system'}</div>
                        <div className="text-[10px] text-[#4B5563]">{a.actor_role || ''}</div>
                      </td>
                      <td className="py-2 px-3 text-[#1D4E89] font-semibold">{a.action}</td>
                      <td className="py-2 px-3">
                        {a.resource_type}
                        {a.resource_id ? `:${a.resource_id}` : ''}
                      </td>
                      <td className="py-2 px-3 text-[#4B5563]">{a.ip_address || '—'}</td>
                      <td className="py-2 px-3 max-w-[260px] truncate text-[#4B5563]" title={a.details_json}>
                        {a.details_json}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'branding' && canConfig && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
          <form onSubmit={saveBranding} className="lg:col-span-7 bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[#111827]">
                <Palette className="w-4 h-4 text-accent" />
                <span>Portal, Email &amp; Letterhead Branding</span>
              </div>
              <button
                type="button"
                onClick={() => setBrandingForm({ ...DEFAULT_BRANDING_CONFIG })}
                className="px-2.5 py-1 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] text-[11px] font-medium"
              >
                Reset to Defaults
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Portal Name *</label>
                  <input
                    type="text"
                    required
                    value={brandingForm.portalName}
                    onChange={(e) => setBrandingForm({ ...brandingForm, portalName: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    placeholder="JDM HRIS"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Organization Tagline</label>
                  <input
                    type="text"
                    value={brandingForm.tagline}
                    onChange={(e) => setBrandingForm({ ...brandingForm, tagline: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    placeholder="Workforce & Payroll Administration"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium mb-1">Top Chrome Header Color</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={brandingForm.primaryColor}
                      onChange={(e) => setBrandingForm({ ...brandingForm, primaryColor: e.target.value })}
                      className="h-8 w-10 border border-[#CBD5E1] bg-white p-0.5 cursor-pointer"
                    />
                    <input
                      type="text"
                      value={brandingForm.primaryColor}
                      onChange={(e) => setBrandingForm({ ...brandingForm, primaryColor: e.target.value })}
                      className="flex-1 h-8 px-2.5 border border-[#CBD5E1] font-mono"
                      placeholder="#162B49"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Interactive Accent Color</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={brandingForm.accentColor}
                      onChange={(e) => setBrandingForm({ ...brandingForm, accentColor: e.target.value })}
                      className="h-8 w-10 border border-[#CBD5E1] bg-white p-0.5 cursor-pointer"
                    />
                    <input
                      type="text"
                      value={brandingForm.accentColor}
                      onChange={(e) => setBrandingForm({ ...brandingForm, accentColor: e.target.value })}
                      className="flex-1 h-8 px-2.5 border border-[#CBD5E1] font-mono"
                      placeholder="#1D4E89"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2 pt-1 border-t border-[#E2E8F0]">
                <label className="block font-medium">Organization Logo (PNG, JPEG, WEBP, GIF up to 300 KB or HTTPS URL)</label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={handleLogoFileUpload}
                    className="text-[11px]"
                  />
                  {brandingForm.logoDataUrl && (
                    <button
                      type="button"
                      onClick={() => setBrandingForm({ ...brandingForm, logoDataUrl: '' })}
                      className="px-2 py-1 border border-[#CBD5E1] bg-white hover:bg-[#F6F8FA] text-[11px]"
                    >
                      Clear Logo
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={brandingForm.logoDataUrl}
                  onChange={(e) => setBrandingForm({ ...brandingForm, logoDataUrl: e.target.value })}
                  placeholder="https://example.org/logo.png or uploaded raster image"
                  className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono text-[11px]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 pt-1 border-t border-[#E2E8F0]">
                <div>
                  <label className="block font-medium mb-1">Email Banner Subtitle</label>
                  <input
                    type="text"
                    value={brandingForm.emailHeaderText}
                    onChange={(e) => setBrandingForm({ ...brandingForm, emailHeaderText: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    placeholder="Official Workforce & HR Notification"
                  />
                </div>
                <div>
                  <label className="block font-medium mb-1">Email &amp; Letter Footer Disclaimer</label>
                  <textarea
                    rows={2}
                    value={brandingForm.emailFooterText}
                    onChange={(e) => setBrandingForm({ ...brandingForm, emailFooterText: e.target.value })}
                    className="w-full p-2 border border-[#CBD5E1]"
                    placeholder="Confidential HR communication..."
                  />
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={brandingForm.showLetterhead}
                    onChange={(e) => setBrandingForm({ ...brandingForm, showLetterhead: e.target.checked })}
                  />
                  <span>Include branded organization letterhead at the top of generated letters and printed forms</span>
                </label>
              </div>

              <div className="pt-2 border-t border-[#E2E8F0] flex justify-end">
                <button
                  type="submit"
                  disabled={savingBranding}
                  className="h-8 px-4 bg-accent hover:bg-accent-hover text-white font-semibold disabled:opacity-50"
                >
                  {savingBranding ? 'Saving Branding...' : 'Save Branding Settings'}
                </button>
              </div>
            </div>
          </form>

          {/* Live Portal, Email & Letterhead Preview */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] font-semibold text-[#111827]">
                Live Portal Chrome &amp; Email Banner Preview
              </div>
              <div className="p-4 space-y-4">
                <div>
                  <div className="text-[11px] font-medium text-[#4B5563] mb-1.5">Application Header Bar</div>
                  <div
                    className="h-12 px-4 flex items-center justify-between text-white border border-[#CBD5E1]"
                    style={{ backgroundColor: brandingForm.primaryColor || '#162B49' }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {brandingForm.logoDataUrl && (
                        <img
                          src={brandingForm.logoDataUrl}
                          alt="Logo preview"
                          className="h-6 max-w-[96px] object-contain bg-white/95 px-1 py-0.5"
                        />
                      )}
                      <span className="font-semibold text-sm truncate">
                        {brandingForm.portalName || 'JDM HRIS'}
                      </span>
                    </div>
                    <span
                      className="px-2.5 py-1 text-[11px] font-semibold text-white shrink-0"
                      style={{ backgroundColor: brandingForm.accentColor || '#1D4E89' }}
                    >
                      Action
                    </span>
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-medium text-[#4B5563] mb-1.5">Transactional Email Preview</div>
                  <div className="border border-[#CBD5E1] bg-white">
                    <div
                      className="px-4 py-3 text-white flex items-center gap-2.5"
                      style={{ backgroundColor: brandingForm.primaryColor || '#162B49' }}
                    >
                      {brandingForm.logoDataUrl && (
                        <img
                          src={brandingForm.logoDataUrl}
                          alt="Email logo"
                          className="h-6 max-w-[96px] object-contain bg-white px-1 py-0.5"
                        />
                      )}
                      <div>
                        <div className="font-semibold text-xs">{brandingForm.portalName || 'JDM HRIS'}</div>
                        <div className="text-[10px] text-white/80">
                          {brandingForm.emailHeaderText || 'Official Workforce Notification'}
                        </div>
                      </div>
                    </div>
                    <div className="p-3 text-[11px] text-[#374151] space-y-2">
                      <p>Hello Employee,</p>
                      <p>Your account or time-off request notification appears cleanly inside this branded wrapper.</p>
                      <div
                        className="inline-block px-3 py-1 text-white font-semibold text-[11px]"
                        style={{ backgroundColor: brandingForm.accentColor || '#1D4E89' }}
                      >
                        Open Portal
                      </div>
                    </div>
                    <div className="px-3 py-2 bg-[#F6F8FA] border-t border-[#E2E8F0] text-[10px] text-[#4B5563]">
                      {brandingForm.emailFooterText || 'Sent automatically.'}
                    </div>
                  </div>
                </div>

                <div className="p-3 bg-[#F6F8FA] border border-[#E2E8F0] text-[11px] text-[#4B5563]">
                  <div className="font-semibold text-[#111827] mb-1">Available Letter Merge Tokens</div>
                  <div className="font-mono space-y-0.5">
                    <div>{'{{portal_name}}'} — Portal / organization display name</div>
                    <div>{'{{company_tagline}}'} — Organization tagline</div>
                    <div>{'{{brand_footer}}'} — Letter / email footer text</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'leave_benefits' && canConfig && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Leave Policies CRUD */}
            <form onSubmit={saveLeavePolicy} className="lg:col-span-5 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <h3 className="font-semibold text-[#111827]">
                  {editingLpId ? 'Edit Leave Policy' : 'Add Leave / PTO Accrual Policy'}
                </h3>
                {editingLpId && (
                  <button type="button" onClick={resetLeavePolicyForm} className="text-accent hover:underline">
                    Cancel Edit
                  </button>
                )}
              </div>
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium mb-1">Policy Code *</label>
                    <input
                      type="text"
                      required
                      value={lpCode}
                      onChange={(e) => setLpCode(e.target.value.toUpperCase())}
                      placeholder="PTO"
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Leave Category</label>
                    <select
                      value={lpCategory}
                      onChange={(e) => setLpCategory(e.target.value as LeaveCategory)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="pto">PTO / Vacation</option>
                      <option value="sick">Sick / Safe Leave</option>
                      <option value="floating">Floating Holiday</option>
                      <option value="parental">Parental Leave</option>
                      <option value="bereavement">Bereavement</option>
                      <option value="unpaid">Unpaid Leave</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Policy Name *</label>
                  <input
                    type="text"
                    required
                    value={lpName}
                    onChange={(e) => setLpName(e.target.value)}
                    placeholder="Paid Time Off (PTO)"
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-medium mb-1">Hrs / Period</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={lpAccrualHours}
                      onChange={(e) => setLpAccrualHours(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Annual Cap (hrs)</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      value={lpAnnualMax}
                      onChange={(e) => setLpAnnualMax(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Carryover Max</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      value={lpMaxCarryover}
                      onChange={(e) => setLpMaxCarryover(e.target.value)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Policy Description</label>
                  <textarea
                    rows={2}
                    value={lpDesc}
                    onChange={(e) => setLpDesc(e.target.value)}
                    className="w-full p-2 border border-[#CBD5E1]"
                    placeholder="Accrual rules, waiting periods, or statutory notes..."
                  />
                </div>
                <div className="flex flex-wrap gap-4">
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={lpIsPaid} onChange={(e) => setLpIsPaid(e.target.checked)} />
                    <span>Paid Leave</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={lpRequiresApproval}
                      onChange={(e) => setLpRequiresApproval(e.target.checked)}
                    />
                    <span>Requires Manager / HR Approval</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={lpActive} onChange={(e) => setLpActive(e.target.checked)} />
                    <span>Active</span>
                  </label>
                </div>
                <button type="submit" className="w-full h-8 bg-accent hover:bg-accent-hover text-white font-semibold">
                  {editingLpId ? 'Save Policy Changes' : 'Create Leave Policy'}
                </button>
              </div>
            </form>

            <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <h3 className="font-semibold text-[#111827]">Configured Leave Policies ({leavePolicies.length})</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Code / Name</th>
                      <th className="py-2 px-3 text-right">Accrual/Pd</th>
                      <th className="py-2 px-3 text-right">Annual Cap</th>
                      <th className="py-2 px-3">Paid / Status</th>
                      <th className="py-2 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {leavePolicies.map((lp) => (
                      <tr key={lp.id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">
                            <span className="font-mono text-accent">{lp.code}</span> — {lp.name}
                          </div>
                          <div className="text-[11px] text-[#4B5563]">
                            {lp.leave_category.toUpperCase()} {lp.description ? `· ${lp.description}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {lp.accrual_hours_per_period.toFixed(2)}h
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {lp.annual_max_hours}h
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px]">
                          {lp.is_paid ? 'PAID' : 'UNPAID'} · {lp.active ? 'ACTIVE' : 'ARCHIVED'}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => startEditLeavePolicy(lp)}
                              className="text-accent hover:underline font-medium"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteLeavePolicy(lp.id)}
                              className="text-[#4B5563] hover:text-red-700"
                              title="Delete or Archive Policy"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {leavePolicies.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-6 px-3 text-[#4B5563]">
                          No leave policies configured yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Benefit Plans CRUD */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <form onSubmit={saveBenefitPlan} className="lg:col-span-5 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <h3 className="font-semibold text-[#111827]">
                  {editingBpId ? 'Edit Benefit Plan' : 'Add Benefit Plan'}
                </h3>
                {editingBpId && (
                  <button type="button" onClick={resetBenefitPlanForm} className="text-accent hover:underline">
                    Cancel Edit
                  </button>
                )}
              </div>
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium mb-1">Plan Code *</label>
                    <input
                      type="text"
                      required
                      value={bpCode}
                      onChange={(e) => setBpCode(e.target.value.toUpperCase())}
                      placeholder="MED-PPO"
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Category</label>
                    <select
                      value={bpCategory}
                      onChange={(e) => setBpCategory(e.target.value as BenefitCategory)}
                      className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                    >
                      <option value="medical">Medical</option>
                      <option value="dental">Dental</option>
                      <option value="vision">Vision</option>
                      <option value="retirement_401k">401(k) / Retirement</option>
                      <option value="life_disability">Life &amp; Disability</option>
                      <option value="hsa_fsa">HSA / FSA</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium mb-1">Plan Name *</label>
                    <input
                      type="text"
                      required
                      value={bpName}
                      onChange={(e) => setBpName(e.target.value)}
                      placeholder="PPO Medical Select"
                      className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Carrier</label>
                    <input
                      type="text"
                      value={bpCarrier}
                      onChange={(e) => setBpCarrier(e.target.value)}
                      placeholder="Regence / Delta"
                      className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium mb-1">Employee Cost / Period ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={bpEeCost}
                      onChange={(e) => setBpEeCost(e.target.value)}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium mb-1">Employer Cost / Period ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={bpErCost}
                      onChange={(e) => setBpErCost(e.target.value)}
                      className="w-full h-8 px-2.5 border border-[#CBD5E1] font-mono tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium mb-1">Plan Description</label>
                  <textarea
                    rows={2}
                    value={bpDesc}
                    onChange={(e) => setBpDesc(e.target.value)}
                    className="w-full p-2 border border-[#CBD5E1]"
                    placeholder="Summary of deductibles, coverage tiers, and payroll tax treatment..."
                  />
                </div>
                <div className="flex flex-wrap gap-4">
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={bpIsPreTax} onChange={(e) => setBpIsPreTax(e.target.checked)} />
                    <span>Section 125 Pre-Tax Payroll Sync</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={bpActive} onChange={(e) => setBpActive(e.target.checked)} />
                    <span>Active</span>
                  </label>
                </div>
                <button type="submit" className="w-full h-8 bg-accent hover:bg-accent-hover text-white font-semibold">
                  {editingBpId ? 'Save Plan Changes' : 'Create Benefit Plan'}
                </button>
              </div>
            </form>

            <div className="lg:col-span-7 bg-white border border-[#CBD5E1]">
              <div className="px-4 py-2.5 bg-[#F6F8FA] border-b border-[#CBD5E1] flex items-center justify-between">
                <h3 className="font-semibold text-[#111827]">Configured Benefit Plans ({benefitPlans.length})</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#CBD5E1] bg-[#F6F8FA] text-[#4B5563]">
                      <th className="py-2 px-3">Plan</th>
                      <th className="py-2 px-3">Category / Carrier</th>
                      <th className="py-2 px-3 text-right">EE / Pd</th>
                      <th className="py-2 px-3 text-right">ER / Pd</th>
                      <th className="py-2 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {benefitPlans.map((bp) => (
                      <tr key={bp.id} className="hover:bg-[#F6F8FA]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#111827]">
                            <span className="font-mono text-accent">{bp.code}</span> — {bp.name}
                          </div>
                          <div className="text-[11px] text-[#4B5563]">
                            {bp.is_pre_tax ? 'Pre-Tax' : 'Post-Tax'} · {bp.active ? 'Active' : 'Archived'}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-[#374151]">
                          <div className="font-mono text-[11px] uppercase">{bp.category.replace('_', ' ')}</div>
                          <div className="text-[11px] text-[#4B5563]">{bp.carrier || '—'}</div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          ${bp.employee_cost_per_period.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          ${bp.employer_cost_per_period.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => startEditBenefitPlan(bp)}
                              className="text-accent hover:underline font-medium"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteBenefitPlan(bp.id)}
                              className="text-[#4B5563] hover:text-red-700"
                              title="Delete or Archive Plan"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {benefitPlans.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-6 px-3 text-[#4B5563]">
                          No benefit plans configured yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editingUserId && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-[#CBD5E1]">
            <div className="px-4 py-2.5 bg-[#162B49] text-white flex items-center justify-between">
              <span className="text-xs font-semibold">Edit User Account</span>
              <button type="button" onClick={() => setEditingUserId(null)} aria-label="Close modal">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={saveEditedUser} className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Display Name *</label>
                  <input
                    type="text"
                    required
                    value={editUserForm.display_name}
                    onChange={(e) => setEditUserForm({ ...editUserForm, display_name: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Email *</label>
                  <input
                    type="email"
                    required
                    value={editUserForm.email}
                    onChange={(e) => setEditUserForm({ ...editUserForm, email: e.target.value })}
                    className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Role</label>
                  <select
                    value={editUserForm.role_id}
                    onChange={(e) => setEditUserForm({ ...editUserForm, role_id: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                  >
                    {lookups?.roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-[#374151] mb-1">Account Status</label>
                  <select
                    value={editUserForm.status}
                    onChange={(e) => setEditUserForm({ ...editUserForm, status: e.target.value })}
                    className="w-full h-8 px-2 border border-[#CBD5E1] bg-white font-mono"
                  >
                    <option value="active">active</option>
                    <option value="inactive">inactive</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-[#374151] mb-1">Linked Employee Record</label>
                <select
                  value={editUserForm.employee_id}
                  onChange={(e) => setEditUserForm({ ...editUserForm, employee_id: e.target.value })}
                  className="w-full h-8 px-2 border border-[#CBD5E1] bg-white"
                >
                  <option value="">Unlinked (Portal User Only)</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.first_name} {emp.last_name} ({emp.employee_number}) — {emp.work_email}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#374151] mb-1">
                  Reset Password <span className="font-normal text-[#6B7280]">(optional, min 10 chars)</span>
                </label>
                <input
                  type="password"
                  minLength={10}
                  placeholder="Leave blank to keep existing password"
                  value={editUserForm.new_password}
                  onChange={(e) => setEditUserForm({ ...editUserForm, new_password: e.target.value })}
                  className="w-full h-8 px-2.5 border border-[#CBD5E1]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setEditingUserId(null)}
                  className="px-3 h-8 border border-[#CBD5E1] bg-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUserEdit}
                  className="px-4 h-8 bg-[#1D4E89] hover:bg-[#163E6E] text-white font-semibold disabled:opacity-50"
                >
                  {savingUserEdit ? 'Saving...' : 'Save Account Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
