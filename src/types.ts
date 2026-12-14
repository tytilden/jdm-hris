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

export interface AuthStatusResponse {
  needsClaim: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  branding?: BrandingConfig;
  okta: {
    configured: boolean;
    enabled: boolean;
    redirectUri: string;
  };
  applicantPortal?: {
    requireEmailVerification: boolean;
    smtpEnabled: boolean;
  };
}

export interface Department {
  id: string;
  code: string;
  name: string;
  cost_center_id: string | null;
  active: number;
}

export interface CostCenter {
  id: string;
  code: string;
  name: string;
  budget_annual: number;
  active: number;
}

export interface Classification {
  id: string;
  code: string;
  name: string;
  pay_basis: 'salary' | 'hourly' | 'unpaid';
  benefits_eligible: number;
  overtime_eligible: number;
  active: number;
}

export interface PayGradeStep {
  step: number;
  rate: number;
}

export interface PayGrade {
  id: string;
  code: string;
  title: string;
  pay_basis: 'salary' | 'hourly' | 'unpaid';
  min_rate: number;
  mid_rate: number;
  max_rate: number;
  steps: PayGradeStep[];
  active: number;
}

export interface JobTitleRecord {
  id: string;
  code: string;
  title: string;
  department_id: string | null;
  department_name?: string | null;
  pay_grade_id: string | null;
  pay_grade_code?: string | null;
  pay_grade_title?: string | null;
  active: number;
}

export interface PositionDescriptionRecord {
  id: string;
  code: string;
  title: string;
  job_title_id: string | null;
  job_title_name?: string | null;
  job_title_code?: string | null;
  flsa_status: 'exempt' | 'non_exempt' | 'unpaid';
  summary: string;
  responsibilities: string;
  qualifications: string;
  created_at: string;
  updated_at: string;
}

export type WorkflowType =
  | 'onboarding'
  | 'position_change'
  | 'termination'
  | 'leave_of_absence'
  | 'job_requisition'
  | 'custom_approval';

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

export interface WorkflowTemplateRecord {
  id: string;
  workflow_type: WorkflowType;
  name: string;
  description: string;
  steps: WorkflowTemplateStep[];
  is_default: number;
  enforce_sequence?: number;
  created_at: string;
}

export interface LetterTemplateRecord {
  id: string;
  code: string;
  name: string;
  doc_category: string;
  body_template: string;
  created_at: string;
  updated_at: string;
}

export interface FormFieldDef {
  id: string;
  key: string;
  label: string;
  type:
    | 'text'
    | 'textarea'
    | 'number'
    | 'date'
    | 'select'
    | 'multiselect'
    | 'checkbox'
    | 'radio'
    | 'section_header';
  required: boolean;
  options?: string[];
  placeholder?: string;
  helpText?: string;
}

export type CustomFormType =
  | 'job_application'
  | 'onboarding'
  | 'approval_request'
  | 'hr_form'
  | 'acknowledgment';

export interface CustomFormRecord {
  id: string;
  code: string;
  name: string;
  form_type: CustomFormType;
  description: string;
  fields: FormFieldDef[];
  requires_signature: number | boolean;
  signature_statement: string;
  workflow_template_id: string | null;
  active: number;
  created_at?: string;
  updated_at?: string;
}

export interface FormSubmissionRecord {
  id: string;
  form_id: string;
  form_name: string;
  form_code?: string;
  form_type?: CustomFormType;
  submitted_by_user_id: string;
  submitted_by_email: string;
  employee_id: string | null;
  workflow_id: string | null;
  job_application_id: string | null;
  answers: Record<string, unknown>;
  esign_request_id: string | null;
  esign_status?: string | null;
  signed_at?: string | null;
  status: 'submitted' | 'in_review' | 'approved' | 'rejected';
  created_at: string;
}

export interface ApproverUserOption {
  id: string;
  display_name: string;
  email: string;
  role_id: string;
}

export interface CustomFieldDef {
  id: string;
  field_key: string;
  label: string;
  field_type: 'text' | 'number' | 'date' | 'select' | 'boolean';
  options: string[];
  required: number;
  sensitive: number;
}

export interface AssociationType {
  id: string;
  code: string;
  label: string;
  target_kind: string;
  description: string;
}

export interface RoleRecord {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  is_system: number;
}

export interface LookupsData {
  departments: Department[];
  costCenters: CostCenter[];
  classifications: Classification[];
  payGrades: PayGrade[];
  jobTitles: JobTitleRecord[];
  positionDescriptions: PositionDescriptionRecord[];
  workflowTemplates: WorkflowTemplateRecord[];
  letterTemplates: LetterTemplateRecord[];
  customForms: CustomFormRecord[];
  approverUsers: ApproverUserOption[];
  customFields: CustomFieldDef[];
  associationTypes: AssociationType[];
  roles: RoleRecord[];
  companyProfile: {
    name: string;
    legalName: string;
    state: string;
    feinLast4: string;
    oregonBin: string;
  };
  branding?: BrandingConfig;
}

export interface EmployeeRecord {
  id: string;
  employee_number: string;
  first_name: string;
  last_name: string;
  work_email: string;
  personal_email: string | null;
  phone: string | null;
  job_title: string | null;
  department_id: string | null;
  department_name: string | null;
  cost_center_id: string | null;
  cost_center_code: string | null;
  classification_id: string | null;
  classification_name: string | null;
  manager_id: string | null;
  employment_status: string;
  hire_date: string | null;
  termination_date: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  has_ssn: boolean;
  ssn_masked: string | null;
  bank_name: string | null;
  bank_account_type: string | null;
  has_bank_info: boolean;
  bank_account_masked: string | null;
  custom_fields: Record<string, unknown>;
  okta_id: string | null;
  scim_active: boolean;
}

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

export interface WorkflowRecord {
  id: string;
  workflow_type: WorkflowType;
  title: string;
  employee_id: string | null;
  employee_number?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  applicant_name: string | null;
  applicant_email: string | null;
  target_department_id: string | null;
  target_department_name?: string | null;
  target_classification_id: string | null;
  target_job_title: string | null;
  effective_date: string | null;
  status: 'open' | 'in_progress' | 'completed';
  enforce_sequence?: number;
  job_posting_id?: string | null;
  initiated_by?: string | null;
  steps: WorkflowStep[];
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface VaultDocument {
  id: string;
  employee_id: string | null;
  workflow_id: string | null;
  title: string;
  doc_category: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256_checksum: string;
  verification_status: 'pending' | 'verified' | 'rejected';
  uploaded_by: string;
  verified_by: string | null;
  created_at: string;
  employee_number?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}

export interface JobPostingRecord {
  id: string;
  req_number: string;
  title: string;
  job_title_id: string | null;
  department_id: string | null;
  department_name?: string | null;
  cost_center_id: string | null;
  cost_center_code?: string | null;
  classification_id: string | null;
  classification_name?: string | null;
  pay_grade_id: string | null;
  pay_grade_code?: string | null;
  pay_grade_title?: string | null;
  position_description_id: string | null;
  location: string;
  employment_type: string;
  visibility: 'external' | 'internal' | 'both';
  status: 'draft' | 'pending_approval' | 'published' | 'closed';
  compensation_display: string;
  summary: string;
  responsibilities: string;
  qualifications: string;
  application_form_id: string | null;
  onboarding_template_id: string | null;
  offer_letter_template_id: string | null;
  approval_workflow_id: string | null;
  require_esign_on_apply: number;
  hiring_manager_id: string | null;
  created_by: string | null;
  closes_at: string | null;
  created_at: string;
  application_count?: number;
  application_form?: {
    id: string;
    code: string;
    name: string;
    requires_signature: boolean;
    signature_statement: string;
    fields: FormFieldDef[];
  } | null;
}

export interface JobApplicationRecord {
  id: string;
  application_number: string;
  job_id: string;
  applicant_type: 'external' | 'internal';
  applicant_user_id: string;
  employee_id: string | null;
  employee_number?: string | null;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  cover_note: string;
  answers: Record<string, unknown>;
  resume_filename: string | null;
  resume_size_bytes: number | null;
  esign_request_id: string | null;
  esign_status?: string | null;
  esign_signed_at?: string | null;
  seal_hmac?: string | null;
  stage: 'submitted' | 'screening' | 'interview' | 'offer' | 'hired' | 'rejected' | 'withdrawn';
  reviewer_notes: string;
  workflow_id: string | null;
  req_number?: string;
  job_title?: string;
  location?: string;
  employment_type?: string;
  department_name?: string | null;
  created_at: string;
}

export interface EsignRequestRecord {
  id: string;
  title: string;
  doc_category: string;
  document_text: string;
  payload_sha256: string;
  signer_user_id: string | null;
  signer_name: string;
  signer_email: string;
  employee_id: string | null;
  workflow_id: string | null;
  workflow_step_id: string | null;
  form_submission_id: string | null;
  job_application_id: string | null;
  requested_by_email: string | null;
  status: 'pending' | 'signed' | 'declined' | 'voided';
  signature_mode: 'draw' | 'type' | 'upload' | null;
  signed_name: string | null;
  consent_accepted: number;
  signed_at: string | null;
  signer_ip: string | null;
  seal_hmac: string | null;
  decline_reason: string | null;
  vault_document_id: string | null;
  created_at: string;
}

export interface EsignVerificationResult {
  id: string;
  title: string;
  status: string;
  verified: boolean;
  payload_sha256: string;
  seal_hmac: string | null;
  signed_name: string | null;
  signer_email: string;
  signed_at: string | null;
  signer_ip: string | null;
  signature_mode: string | null;
  signature_data_url: string | null;
}

export interface PayrollProfileRow {
  employee_id: string;
  employee_number: string;
  first_name: string;
  last_name: string;
  work_email: string;
  employment_status: string;
  bank_account_last4: string | null;
  department_name: string | null;
  pay_basis: 'salary' | 'hourly' | 'unpaid';
  rate: number;
  pay_frequency: 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';
  filing_status: 'single' | 'married';
  federal_additional_withholding: number;
  oregon_allowances: number;
  pre_tax_deduction_per_period: number;
  post_tax_deduction_per_period: number;
  exempt_federal: number;
  exempt_oregon: number;
}

export interface PayrollItemRow {
  id: string;
  run_id: string;
  employee_id: string;
  employee_number?: string;
  first_name?: string;
  last_name?: string;
  pay_basis?: 'salary' | 'hourly' | 'unpaid';
  run_number?: string;
  period_start?: string;
  period_end?: string;
  pay_date?: string;
  run_status?: string;
  regular_hours: number;
  overtime_hours: number;
  gross_pay: number;
  federal_tax: number;
  social_security_tax: number;
  medicare_tax: number;
  oregon_income_tax: number;
  oregon_transit_tax: number;
  oregon_paid_leave: number;
  oregon_wbf_tax: number;
  pre_tax_deductions: number;
  post_tax_deductions: number;
  net_pay: number;
}

export interface PayrollRunRow {
  id: string;
  run_number: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  pay_frequency: string;
  status: 'draft' | 'approved' | 'paid';
  total_gross: number;
  total_taxes: number;
  total_deductions: number;
  total_net: number;
  created_at: string;
  items: PayrollItemRow[];
}

export interface TaxConfigRow {
  id: string;
  jurisdiction: string;
  rate_key: string;
  label: string;
  config: Record<string, unknown>;
  source_name: string;
  source_url: string;
  last_synced_at: string;
}

export interface TaxSyncSourceResult {
  rate_key: string;
  label: string;
  reachable: boolean;
  status: number;
  source_url: string;
  note: string;
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_role: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  ip_address: string | null;
  details_json: string;
  created_at: string;
}

export interface SmtpConfigSummary {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  passwordConfigured: boolean;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  enabled: boolean;
  fromEnv: boolean;
}

export interface AccountInviteRecord {
  id: string;
  email: string;
  display_name: string;
  role_id: string;
  role_name?: string | null;
  employee_id: string | null;
  workflow_id: string | null;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  invited_by_email: string | null;
  email_status: 'sent' | 'failed' | 'not_sent';
  email_error: string | null;
  created_at: string;
}

export interface ApplicantProfileRecord {
  user_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  headline: string | null;
  linkedin_url: string | null;
  portfolio_url: string | null;
  work_authorized: boolean;
  summary: string;
  updated_at: string | null;
}

export interface EmployeeAssociation {
  id: string;
  employee_id?: string;
  association_type_id: string;
  type_code: string;
  type_label: string;
  target_employee_id: string | null;
  target_label: string | null;
  target_first_name?: string | null;
  target_last_name?: string | null;
  notes: string | null;
  created_at?: string;
}

export interface EmployeeFullProfileResponse {
  employee: EmployeeRecord & {
    cost_center_name?: string | null;
    classification_pay_basis?: string | null;
  };
  manager: {
    id: string;
    employee_number: string;
    first_name: string;
    last_name: string;
    job_title: string | null;
    work_email: string;
  } | null;
  directReports: Array<{
    id: string;
    employee_number: string;
    first_name: string;
    last_name: string;
    job_title: string | null;
    employment_status: string;
  }>;
  linkedUser: {
    id: string;
    email: string;
    display_name: string;
    role_id: string;
    role_name: string;
    status: string;
    email_verified: number;
    okta_sub: string | null;
    last_login_at: string | null;
    created_at: string;
  } | null;
  associations: EmployeeAssociation[];
  workflows: WorkflowRecord[];
  documents: VaultDocument[];
  esignRequests: EsignRequestRecord[];
  formSubmissions: FormSubmissionRecord[];
  payrollProfile: PayrollProfileRow | null;
  recentPaystubs: PayrollItemRow[];
  positionDescription: PositionDescriptionRecord | null;
  leaveBalances?: LeaveBalanceRecord[];
  leaveLedger?: LeaveLedgerRecord[];
  timeOffRequests?: TimeOffRequestRecord[];
  benefitEnrollments?: BenefitEnrollmentRecord[];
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
  max_carryover_hours?: number;
  is_paid?: number;
  requires_approval?: number;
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

