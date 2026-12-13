import nodemailer from 'nodemailer';
import { decryptField } from './crypto.ts';
import { getSetting } from './db.ts';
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
      const info = await transporter.sendMail({
        from: cfg.fromName ? `"${cfg.fromName.replace(/["\r\n]/g, '')}" <${cfg.fromEmail}>` : cfg.fromEmail,
        to: cleanRecipient,
        replyTo: cfg.replyTo || undefined,
        subject: `${company.legalName || company.name} — SMTP Connector Verification`,
        text: `This is a verification message confirming outbound SMTP delivery from ${company.legalName || company.name} (${cfg.host}:${cfg.port}).`,
        html: `<p>This is a verification message confirming outbound SMTP delivery from <strong>${escapeHtml(company.legalName || company.name)}</strong> (${escapeHtml(cfg.host)}:${cfg.port}).</p>`,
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
  const orgName = company.legalName || company.name || 'JDM Enterprise';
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

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; max-width: 560px; line-height: 1.5;">
      <h2 style="color: #162B49; margin-bottom: 12px;">${escapeHtml(orgName)} — Account Setup</h2>
      <p>Hello ${escapeHtml(params.displayName)},</p>
      <p>An account (<strong>${escapeHtml(params.roleName)}</strong>) has been prepared for you in the ${escapeHtml(orgName)} portal. Click the link below to set your password and activate your access:</p>
      <p style="margin: 20px 0;">
        <a href="${escapeHtml(params.inviteUrl)}" style="display: inline-block; background: #1D4E89; color: #ffffff; text-decoration: none; padding: 10px 18px; font-weight: 600;">
          Activate Account &amp; Set Password
        </a>
      </p>
      <p style="font-size: 12px; color: #4B5563;">If the button does not open, copy this link into your browser:<br />${escapeHtml(params.inviteUrl)}</p>
      <p style="font-size: 12px; color: #4B5563;">This one-time link expires on ${escapeHtml(expiryDate)}.</p>
    </div>
  `;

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
  const orgName = company.legalName || company.name || 'JDM Enterprise';

  const subject = `${orgName} — Document Ready for Electronic Signature: ${params.title}`;
  const text = [
    `Hello ${params.signerName},`,
    '',
    `A document has been sent to you for review and electronic signature: "${params.title}".`,
    `Sign in to your portal to review and sign: ${params.portalUrl}`,
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; max-width: 560px; line-height: 1.5;">
      <h2 style="color: #162B49; margin-bottom: 12px;">${escapeHtml(orgName)} — Signature Requested</h2>
      <p>Hello ${escapeHtml(params.signerName)},</p>
      <p>The following document is awaiting your electronic signature: <strong>${escapeHtml(params.title)}</strong>.</p>
      <p style="margin: 20px 0;">
        <a href="${escapeHtml(params.portalUrl)}" style="display: inline-block; background: #1D4E89; color: #ffffff; text-decoration: none; padding: 10px 18px; font-weight: 600;">
          Open Portal to Sign
        </a>
      </p>
    </div>
  `;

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
  const orgName = company.legalName || company.name || 'JDM Enterprise';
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

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; max-width: 560px; line-height: 1.5;">
      <h2 style="color: #162B49; margin-bottom: 12px;">${escapeHtml(orgName)} — Verify Your Email</h2>
      <p>Hello ${escapeHtml(params.displayName)},</p>
      <p>Thank you for creating an applicant account with ${escapeHtml(orgName)}. Please confirm your email address to activate your applicant profile and continue your application:</p>
      <p style="margin: 20px 0;">
        <a href="${escapeHtml(params.verifyUrl)}" style="display: inline-block; background: #1D4E89; color: #ffffff; text-decoration: none; padding: 10px 18px; font-weight: 600;">
          Verify Email Address
        </a>
      </p>
      <p style="font-size: 12px; color: #4B5563;">If the button does not open, copy this link into your browser:<br />${escapeHtml(params.verifyUrl)}</p>
      <p style="font-size: 12px; color: #4B5563;">This verification link expires on ${escapeHtml(expiryDate)}.</p>
    </div>
  `;

  return sendConfiguredEmail({ to: params.to, subject, text, html });
}

