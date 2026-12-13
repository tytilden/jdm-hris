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
