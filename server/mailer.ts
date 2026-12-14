import nodemailer from 'nodemailer';
import { decryptField } from './crypto.ts';
import { getEffectiveBrandingConfig, getSetting } from './db.ts';
import type { CompanyProfileConfig, SmtpConfigStored } from './types.ts';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface EffectiveSmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  enabled: boolean;
  fromEnv: boolean;
}

export function getEffectiveSmtpConfig(): EffectiveSmtpConfig {
  const stored = getSetting<SmtpConfigStored>('smtp_config', {
    host: '',
    port: 587,
    secure: false,
    username: '',
    passwordEnc: '',
    fromName: 'JDM HRIS',
    fromEmail: '',
    replyTo: '',
    enabled: false,
  });

  const envHost = process.env['SMTP_HOST']?.trim() || '';
  const envPort = process.env['SMTP_PORT']?.trim() || '';
  const envSecure = process.env['SMTP_SECURE']?.trim() || '';
  const envUser = process.env['SMTP_USER']?.trim() || '';
  const envPass = process.env['SMTP_PASS']?.trim() || '';
  const envFromEmail = process.env['SMTP_FROM_EMAIL']?.trim() || '';
  const envFromName = process.env['SMTP_FROM_NAME']?.trim() || '';

  const host = envHost || stored.host || '';
  const portRaw = envPort ? Number(envPort) : Number(stored.port || 587);
  const port = Number.isFinite(portRaw) && portRaw >= 1 && portRaw <= 65535 ? Math.floor(portRaw) : 587;
  const secure = envSecure ? envSecure.toLowerCase() === 'true' : Boolean(stored.secure);
  const username = envUser || stored.username || '';
  const password = envPass || decryptField(stored.passwordEnc) || '';
  const fromEmail = envFromEmail || stored.fromEmail || username || '';
  const fromName = envFromName || stored.fromName || 'JDM HRIS';
  const replyTo = stored.replyTo || '';
  const fromEnv = Boolean(envHost || envUser || envPass || envFromEmail);

  return {
    host,
    port,
    secure,
    username,
    password,
    fromName,
    fromEmail,
    replyTo,
    enabled: Boolean((envHost && fromEmail) || (stored.enabled && host && fromEmail)),
    fromEnv,
  };
}

function buildTransporter(cfg: EffectiveSmtpConfig) {
  if (!cfg.host || /[\s\r\n]/.test(cfg.host)) {
    throw new Error('Valid SMTP host is required');
  }
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.username
      ? {
          user: cfg.username,
          pass: cfg.password,
        }
      : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  });
}

export async function sendConfiguredEmail(params: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const cfg = getEffectiveSmtpConfig();
  if (!cfg.enabled) {
    return { sent: false, error: 'SMTP email connector is disabled or incomplete' };
  }
  if (!cfg.fromEmail || !cfg.fromEmail.includes('@')) {
    return { sent: false, error: 'Configured SMTP From Email is invalid' };
  }
  const cleanTo = params.to.trim();
  if (!cleanTo || !cleanTo.includes('@')) {
    return { sent: false, error: 'Valid recipient email is required' };
  }

  try {
    const transporter = buildTransporter(cfg);
    const info = await transporter.sendMail({
      from: cfg.fromName ? `"${cfg.fromName.replace(/["\r\n]/g, '')}" <${cfg.fromEmail}>` : cfg.fromEmail,
      to: cleanTo,
      replyTo: cfg.replyTo || undefined,
      subject: params.subject.replace(/[\r\n]+/g, ' ').slice(0, 200),
      text: params.text,
      html: params.html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'SMTP delivery failed',
    };
  }
}

function renderBrandedEmailHtml(params: {
  title: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerExtraHtml?: string;
}): string {
  const brand = getEffectiveBrandingConfig();
  const primary = escapeHtml(brand.primaryColor);
  const accent = escapeHtml(brand.accentColor);
  const portalName = escapeHtml(brand.portalName);
  const headerSub = escapeHtml(brand.emailHeaderText || brand.tagline || 'People & HR Operations');
  const footerText = escapeHtml(brand.emailFooterText);
  const logoHtml =
    brand.logoDataUrl && (brand.logoDataUrl.startsWith('https://') || brand.logoDataUrl.startsWith('data:image/'))
      ? `<img src="${escapeHtml(brand.logoDataUrl)}" alt="${portalName}" style="max-height: 36px; max-width: 140px; display: block; margin-bottom: 8px;" />`
      : '';

  const ctaHtml =
    params.ctaLabel && params.ctaUrl
      ? `<p style="margin: 22px 0;">
          <a href="${escapeHtml(params.ctaUrl)}" style="display: inline-block; background: ${accent}; color: #ffffff; text-decoration: none; padding: 10px 20px; font-weight: 600; font-size: 13px;">
            ${escapeHtml(params.ctaLabel)}
          </a>
        </p>`
      : '';

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #F3F5F8; padding: 24px 12px; color: #111827;">
      <div style="max-width: 580px; margin: 0 auto; background: #ffffff; border: 1px solid #CBD5E1;">
        <div style="background: ${primary}; color: #ffffff; padding: 18px 24px;">
          ${logoHtml}
          <div style="font-size: 16px; font-weight: 700; letter-spacing: 0.2px;">${portalName}</div>
          <div style="font-size: 12px; opacity: 0.85; margin-top: 2px;">${headerSub}</div>
        </div>
        <div style="padding: 24px; line-height: 1.55; font-size: 14px;">
          <h2 style="margin: 0 0 14px 0; font-size: 17px; color: ${primary};">${escapeHtml(params.title)}</h2>
          ${params.bodyHtml}
          ${ctaHtml}
          ${params.footerExtraHtml || ''}
        </div>
        <div style="padding: 14px 24px; background: #F8FAFC; border-top: 1px solid #E2E8F0; font-size: 11px; color: #64748B;">
          ${footerText}
        </div>
      </div>
    </div>
  `;
}

export async function testSmtpConnectionAndSend(testRecipient?: string): Promise<{
  ok: boolean;
  verified: boolean;
  sentTestEmail: boolean;
  messageId?: string;
  error?: string;
}> {
  const cfg = getEffectiveSmtpConfig();
  if (!cfg.host) {
    return { ok: false, verified: false, sentTestEmail: false, error: 'Configure an SMTP host first' };
  }

  try {
    const transporter = buildTransporter(cfg);
    await transporter.verify();

    if (testRecipient && testRecipient.trim()) {
      const cleanRecipient = testRecipient.trim();
      if (!cleanRecipient.includes('@')) {
        return { ok: false, verified: true, sentTestEmail: false, error: 'Invalid test recipient email address' };
      }
      if (!cfg.fromEmail || !cfg.fromEmail.includes('@')) {
        return { ok: false, verified: true, sentTestEmail: false, error: 'From Email address must be configured to send a test message' };
      }
      const company = getSetting<CompanyProfileConfig>('company_profile', {
        name: 'JDM',
        legalName: 'JDM Enterprise',
        state: 'OR',
        feinLast4: '',
        oregonBin: '',
      });
      const brand = getEffectiveBrandingConfig();
      const orgLabel = brand.portalName || company.legalName || company.name;
      const html = renderBrandedEmailHtml({
        title: 'SMTP Outbound Delivery Verification',
        bodyHtml: `<p>This is a verification message confirming outbound SMTP email delivery for <strong>${escapeHtml(orgLabel)}</strong> via <code>${escapeHtml(cfg.host)}:${cfg.port}</code>.</p>`,
      });
      const info = await transporter.sendMail({
        from: cfg.fromName ? `"${cfg.fromName.replace(/["\r\n]/g, '')}" <${cfg.fromEmail}>` : cfg.fromEmail,
        to: cleanRecipient,
        replyTo: cfg.replyTo || undefined,
        subject: `${orgLabel} — SMTP Connector Verification`,
        text: `This is a verification message confirming outbound SMTP delivery from ${orgLabel} (${cfg.host}:${cfg.port}).`,
        html,
      });
      return { ok: true, verified: true, sentTestEmail: true, messageId: info.messageId };
    }

    return { ok: true, verified: true, sentTestEmail: false };
  } catch (err) {
    return {
      ok: false,
      verified: false,
      sentTestEmail: false,
      error: err instanceof Error ? err.message : 'SMTP connection failed',
    };
  }
}

export async function sendAccountInviteEmail(params: {
  to: string;
  displayName: string;
  inviteUrl: string;
  expiresAt: string;
  roleName: string;
  invitedBy?: string | null;
}): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const company = getSetting<CompanyProfileConfig>('company_profile', {
    name: 'JDM',
    legalName: 'JDM Enterprise',
    state: 'OR',
    feinLast4: '',
    oregonBin: '',
  });
  const brand = getEffectiveBrandingConfig();
  const orgName = brand.portalName || company.legalName || company.name || 'JDM Enterprise';
  const expiryDate = params.expiresAt.slice(0, 10);

  const subject = `${orgName} — Complete Your Account Setup`;
  const text = [
    `Hello ${params.displayName},`,
    '',
    `An account (${params.roleName}) has been prepared for you in the ${orgName} personnel portal.`,
    'Use the secure one-time link below to choose your password and activate your access:',
    '',
    params.inviteUrl,
    '',
    `This activation link expires on ${expiryDate} and can only be used once.`,
    params.invitedBy ? `Issued by: ${params.invitedBy}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const html = renderBrandedEmailHtml({
    title: 'Complete Your Account Setup',
    bodyHtml: `
      <p>Hello ${escapeHtml(params.displayName)},</p>
      <p>An account (<strong>${escapeHtml(params.roleName)}</strong>) has been prepared for you in the ${escapeHtml(orgName)} portal. Click the button below to choose your password and activate your access:</p>
    `,
    ctaLabel: 'Activate Account & Set Password',
    ctaUrl: params.inviteUrl,
    footerExtraHtml: `
      <p style="font-size: 12px; color: #4B5563;">If the button does not open, copy this link into your browser:<br />${escapeHtml(params.inviteUrl)}</p>
      <p style="font-size: 12px; color: #4B5563;">This one-time link expires on ${escapeHtml(expiryDate)}.</p>
    `,
  });

  return sendConfiguredEmail({ to: params.to, subject, text, html });
}

export async function sendEsignNotificationEmail(params: {
  to: string;
  signerName: string;
  title: string;
  portalUrl: string;
}): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const company = getSetting<CompanyProfileConfig>('company_profile', {
    name: 'JDM',
    legalName: 'JDM Enterprise',
    state: 'OR',
    feinLast4: '',
    oregonBin: '',
  });
  const brand = getEffectiveBrandingConfig();
  const orgName = brand.portalName || company.legalName || company.name || 'JDM Enterprise';

  const subject = `${orgName} — Document Ready for Electronic Signature: ${params.title}`;
  const text = [
    `Hello ${params.signerName},`,
    '',
    `A document has been sent to you for review and electronic signature: "${params.title}".`,
    `Sign in to your portal to review and sign: ${params.portalUrl}`,
  ].join('\n');

  const html = renderBrandedEmailHtml({
    title: 'Document Ready for Signature',
    bodyHtml: `
      <p>Hello ${escapeHtml(params.signerName)},</p>
      <p>The following document is awaiting your electronic review and signature: <strong>${escapeHtml(params.title)}</strong>.</p>
    `,
    ctaLabel: 'Open Portal to Sign',
    ctaUrl: params.portalUrl,
  });

  return sendConfiguredEmail({ to: params.to, subject, text, html });
}

export async function sendApplicantVerificationEmail(params: {
  to: string;
  displayName: string;
  verifyUrl: string;
  expiresAt: string;
}): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const company = getSetting<CompanyProfileConfig>('company_profile', {
    name: 'JDM',
    legalName: 'JDM Enterprise',
    state: 'OR',
    feinLast4: '',
    oregonBin: '',
  });
  const brand = getEffectiveBrandingConfig();
  const orgName = brand.portalName || company.legalName || company.name || 'JDM Enterprise';
  const expiryDate = params.expiresAt.slice(0, 10);

  const subject = `${orgName} — Verify Your Applicant Account Email`;
  const text = [
    `Hello ${params.displayName},`,
    '',
    `Thank you for creating an applicant account with ${orgName}.`,
    'Please verify your email address using the link below before signing in:',
    '',
    params.verifyUrl,
    '',
    `This verification link expires on ${expiryDate}.`,
  ].join('\n');

  const html = renderBrandedEmailHtml({
    title: 'Verify Your Applicant Email',
    bodyHtml: `
      <p>Hello ${escapeHtml(params.displayName)},</p>
      <p>Thank you for creating an applicant account with ${escapeHtml(orgName)}. Please confirm your email address to activate your applicant profile and continue your application:</p>
    `,
    ctaLabel: 'Verify Email Address',
    ctaUrl: params.verifyUrl,
    footerExtraHtml: `
      <p style="font-size: 12px; color: #4B5563;">If the button does not open, copy this link into your browser:<br />${escapeHtml(params.verifyUrl)}</p>
      <p style="font-size: 12px; color: #4B5563;">This verification link expires on ${escapeHtml(expiryDate)}.</p>
    `,
  });

  return sendConfiguredEmail({ to: params.to, subject, text, html });
}

export async function sendTimeOffDecisionEmail(params: {
  to: string;
  employeeName: string;
  policyName: string;
  startDate: string;
  endDate: string;
  hours: number;
  status: 'approved' | 'denied';
  reviewerName: string;
  comment?: string;
}): Promise<{ sent: boolean; messageId?: string; error?: string }> {
  const cfg = getEffectiveSmtpConfig();
  if (!cfg.enabled) {
    return { sent: false, error: 'SMTP disabled' };
  }
  const brand = getEffectiveBrandingConfig();
  const orgName = brand.portalName || 'JDM HRIS';
  const label = params.status === 'approved' ? 'Approved' : 'Denied';
  const subject = `${orgName} — Time-Off Request ${label} (${params.startDate} to ${params.endDate})`;
  const text = [
    `Hello ${params.employeeName},`,
    '',
    `Your ${params.policyName} request for ${params.hours} hours (${params.startDate} to ${params.endDate}) has been ${label.toLowerCase()} by ${params.reviewerName}.`,
    params.comment ? `Note: ${params.comment}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const html = renderBrandedEmailHtml({
    title: `Time-Off Request ${label}`,
    bodyHtml: `
      <p>Hello ${escapeHtml(params.employeeName)},</p>
      <p>Your <strong>${escapeHtml(params.policyName)}</strong> request for <strong>${params.hours} hours</strong> (${escapeHtml(params.startDate)} through ${escapeHtml(params.endDate)}) has been <strong>${escapeHtml(label)}</strong> by ${escapeHtml(params.reviewerName)}.</p>
      ${params.comment ? `<p style="padding: 10px 12px; background: #F8FAFC; border: 1px solid #E2E8F0;"><strong>Reviewer note:</strong> ${escapeHtml(params.comment)}</p>` : ''}
    `,
  });

  return sendConfiguredEmail({ to: params.to, subject, text, html });
}


