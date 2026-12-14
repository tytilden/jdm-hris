export type Permission =
  | 'directory:read'
  | 'directory:write'
  | 'pii:read'
  | 'pii:write'
  | 'workflows:read'
  | 'workflows:write'
  | 'vault:read'
  | 'vault:write'
  | 'vault:verify'
  | 'payroll:read'
  | 'payroll:run'
  | 'reports:read'
  | 'reports:export'
  | 'recruiting:read'
  | 'recruiting:post'
  | 'recruiting:review'
  | 'recruiting:apply'
  | 'forms:manage'
  | 'esign:manage'
  | 'admin:config'
  | 'integrations:manage'
  | 'audit:read'
  | 'self:read'
  | 'self:write';

export interface RoleRecord {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  is_system: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  role_id: string;
  role_name: string;
  permissions: Permission[];
  employee_id: string | null;
  status: string;
  auth_method: 'local' | 'okta' | 'onboarding' | 'applicant';
  impersonated_by?: {
    id: string;
    email: string;
    display_name: string;
  } | null;
}

export interface EmployeeIdConfig {
  prefix: string;
  includeYear: boolean;
  separator: string;
  padding: number;
  nextSeq: number;
}

export interface CompanyProfileConfig {
  name: string;
  legalName: string;
  state: string;
  feinLast4: string;
  oregonBin: string;
}

export interface OktaConfigStored {
  issuer: string;
  clientId: string;
  clientSecretEnc: string;
  enabled: boolean;
  autoProvision: boolean;
  defaultRoleId: string;
}

export interface SmtpConfigStored {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  passwordEnc: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  enabled: boolean;
}

export interface ApplicantPortalConfig {
  requireEmailVerification: boolean;
}

export interface ScimAttributeMapping {
  scimPath: string;
  hrisField: string;
  direction: 'inbound' | 'outbound' | 'bidirectional';
  required: boolean;
}

export type WorkflowAssigneeRole =
  | 'employee'
  | 'candidate'
  | 'applicant'
  | 'hr'
  | 'manager'
  | 'it'
  | 'payroll'
  | 'specific_role'
  | 'specific_user';

export type WorkflowStepType = 'task' | 'approval' | 'form' | 'esign' | 'document';

export interface WorkflowStep {
  id: string;
  title: string;
  stepType?: WorkflowStepType;
  assigneeRole: WorkflowAssigneeRole;
  assigneeRoleId?: string;
  assigneeUserId?: string;
  assigneeDisplay?: string;
  completed: boolean;
  completedBy?: string;
  completedAt?: string;
  decision?: 'approved' | 'rejected' | 'changes_requested';
  decisionComment?: string;
  requiredDocCategory?: string;
  requiredFormId?: string;
  letterTemplateId?: string;
  esignRequestId?: string;
  formSubmissionId?: string;
}

export interface WorkflowTemplateStep {
  id: string;
  title: string;
  stepType?: WorkflowStepType;
  assigneeRole: WorkflowAssigneeRole;
  assigneeRoleId?: string;
  assigneeUserId?: string;
  assigneeDisplay?: string;
  requiredDocCategory?: string;
  requiredFormId?: string;
  letterTemplateId?: string;
}

export interface FormFieldDef {
  id: string;
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multiselect' | 'checkbox' | 'radio' | 'section_header';
  required: boolean;
  options?: string[];
  placeholder?: string;
  helpText?: string;
}

export interface BrandingConfig {
  portalName: string;
  primaryColor: string;
  accentColor: string;
  logoDataUrl: string;
  tagline: string;
  emailHeaderText: string;
  emailFooterText: string;
  showLetterhead: boolean;
}

export type LeaveCategory = 'pto' | 'sick' | 'floating' | 'parental' | 'bereavement' | 'unpaid';

export interface LeavePolicyRecord {
  id: string;
  code: string;
  name: string;
  leave_category: LeaveCategory;
  accrual_hours_per_period: number;
  annual_max_hours: number;
  max_carryover_hours: number;
  is_paid: number;
  requires_approval: number;
  active: number;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface LeaveBalanceRecord {
  id: string;
  employee_id: string;
  policy_id: string;
  policy_code?: string;
  policy_name?: string;
  leave_category?: LeaveCategory;
  accrual_hours_per_period?: number;
  annual_max_hours?: number;
  is_paid?: number;
  accrued_hours: number;
  used_hours: number;
  pending_hours: number;
  carryover_hours: number;
  available_hours: number;
  updated_at: string;
}

export interface LeaveLedgerRecord {
  id: string;
  employee_id: string;
  policy_id: string;
  policy_code?: string;
  policy_name?: string;
  entry_type: 'accrual_cycle' | 'manual_adjustment' | 'request_approved' | 'carryover' | 'initial_grant';
  hours_delta: number;
  balance_after: number;
  reason: string;
  actor_email: string | null;
  reference_id: string | null;
  created_at: string;
}

export interface TimeOffRequestRecord {
  id: string;
  employee_id: string;
  employee_number?: string;
  first_name?: string;
  last_name?: string;
  department_name?: string | null;
  manager_id?: string | null;
  policy_id: string;
  policy_code?: string;
  policy_name?: string;
  leave_category?: LeaveCategory;
  start_date: string;
  end_date: string;
  hours: number;
  reason: string;
  status: 'pending' | 'approved' | 'denied' | 'cancelled';
  reviewer_user_id: string | null;
  reviewer_name: string | null;
  reviewer_comment: string;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type BenefitCategory = 'medical' | 'dental' | 'vision' | 'retirement_401k' | 'life_disability' | 'hsa_fsa';
export type BenefitCoverageTier = 'employee' | 'employee_spouse' | 'employee_children' | 'family' | 'waived';

export interface BenefitPlanRecord {
  id: string;
  code: string;
  name: string;
  category: BenefitCategory;
  carrier: string;
  description: string;
  employee_cost_per_period: number;
  employer_cost_per_period: number;
  is_pre_tax: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface BenefitEnrollmentRecord {
  id: string;
  employee_id: string;
  employee_number?: string;
  first_name?: string;
  last_name?: string;
  department_name?: string | null;
  plan_id: string;
  plan_code?: string;
  plan_name?: string;
  category?: BenefitCategory;
  carrier?: string;
  is_pre_tax?: number;
  coverage_tier: BenefitCoverageTier;
  status: 'pending' | 'active' | 'waived' | 'terminated';
  effective_date: string;
  end_date: string | null;
  employee_cost_per_period: number;
  employer_cost_per_period: number;
  notes: string;
  created_at: string;
  updated_at: string;
}

