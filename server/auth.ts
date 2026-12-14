import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { decryptField, hashPassword, sha256Hex, verifyPassword } from './crypto.ts';
import { db, generateNextEmployeeNumber, getEffectiveBrandingConfig, getSetting, writeAuditLog } from './db.ts';
import { getEffectiveSmtpConfig, sendApplicantVerificationEmail } from './mailer.ts';
import type { ApplicantPortalConfig, AuthUser, OktaConfigStored, Permission, WorkflowStep } from './types.ts';

export const SESSION_COOKIE_NAME = 'jdm_hris_session';
export const STATE_COOKIE_NAME = 'oauth_state_nonce';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

interface PendingOAuthState {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

const globalOAuthStore = globalThis as typeof globalThis & {
  __jdmHrisPendingStates?: Map<string, PendingOAuthState>;
};

const pendingStates = (globalOAuthStore.__jdmHrisPendingStates ??= new Map());

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isAllowedRequestOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser / same-origin fetch without Origin
  try {
    const expected = new URL(getAppUrl()).origin;
    if (origin === expected) return true;
  } catch {
    // ignore malformed APP_URL and fall back to host header matching
  }
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHosts = [
    ...(typeof forwardedHost === 'string' ? forwardedHost.split(',').map((h) => h.trim()) : []),
    ...(typeof req.headers.host === 'string' ? [req.headers.host.trim()] : []),
  ].filter(Boolean);

  try {
    const originHost = new URL(origin).host;
    if (rawHosts.includes(originHost)) return true;
  } catch {
    return false;
  }
  return false;
}

export function validateExternalHttpsUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error('URL must use https://');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '169.254.169.254' ||
    hostname.startsWith('10.') ||
    hostname.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Private or loopback addresses are not permitted');
  }
  return parsed;
}

export function getApplicantPortalConfig(): ApplicantPortalConfig {
  const stored = getSetting<ApplicantPortalConfig>('applicant_portal_config', {
    requireEmailVerification: false,
  });
  return {
    requireEmailVerification: Boolean(stored.requireEmailVerification),
  };
}

export function getEffectiveOktaConfig(): {
  issuer: string;
  clientId: string;
  clientSecret: string;
  enabled: boolean;
  autoProvision: boolean;
  defaultRoleId: string;
  fromEnv: boolean;
} {
  const stored = getSetting<OktaConfigStored>('okta_config', {
    issuer: '',
    clientId: '',
    clientSecretEnc: '',
    enabled: false,
    autoProvision: true,
    defaultRoleId: 'employee',
  });
  const envIssuer = process.env['OKTA_ISSUER']?.trim() || '';
  const envClientId = process.env['OKTA_CLIENT_ID']?.trim() || '';
  const envClientSecret = process.env['OKTA_CLIENT_SECRET']?.trim() || '';

  const issuer = (envIssuer || stored.issuer || '').replace(/\/+$/, '');
  const clientId = envClientId || stored.clientId || '';
  const clientSecret = envClientSecret || decryptField(stored.clientSecretEnc) || '';

  return {
    issuer,
    clientId,
    clientSecret,
    enabled: Boolean((envIssuer && envClientId) || stored.enabled),
    autoProvision: stored.autoProvision,
    defaultRoleId: stored.defaultRoleId || 'employee',
    fromEnv: Boolean(envIssuer || envClientId || envClientSecret),
  };
}

function getOktaEndpoints(issuer: string): {
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  discoveryUrl: string;
} {
  const clean = issuer.replace(/\/+$/, '');
  const hasOAuthPath = /\/oauth2(\/[^/]+)?$/.test(clean);
  const base = hasOAuthPath ? clean : `${clean}/oauth2`;
  return {
    authorizeUrl: `${base}/v1/authorize`,
    tokenUrl: `${base}/v1/token`,
    userinfoUrl: `${base}/v1/userinfo`,
    discoveryUrl: `${clean}/.well-known/openid-configuration`,
  };
}

export function createOAuthState(): { state: string; nonce: string; codeChallenge: string } {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce, codeChallenge };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; codeVerifier?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { valid: false };
  }
  return { valid: true, codeVerifier: entry.codeVerifier };
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Okta authentication successful. This window will close automatically.'
    : 'Authentication failed. You can close this window and try again.';

  const brand = getEffectiveBrandingConfig();
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>${brand.portalName.replace(/[<>&"]/g, '')} — Okta SSO</title></head>
  <body style="font-family: sans-serif; padding: 24px; color: #111827;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

export function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const xfProto = req.headers['x-forwarded-proto'];
  if (typeof xfProto === 'string' && xfProto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.startsWith('https://')) {
    return true;
  }
  return false;
}

export function getSessionCookieOptions(req: Request) {
  const secure = isSecureRequest(req);
  return {
    httpOnly: true,
    secure,
    sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
  };
}

export function getStateCookieOptions(req: Request) {
  const secure = isSecureRequest(req);
  return {
    httpOnly: true,
    secure,
    sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
    path: '/auth/callback',
  };
}

export function createSessionForUser(
  userId: string,
  authMethod: 'local' | 'okta' | 'onboarding' | 'applicant',
  impersonatedByUserId: string | null = null,
): string {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare(
    'INSERT INTO sessions (id, user_id, auth_method, expires_at, created_at, impersonated_by_user_id) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(sessionId, userId, authMethod, now + SESSION_TTL_MS, new Date().toISOString(), impersonatedByUserId);
  if (!impersonatedByUserId) {
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(new Date().toISOString(), userId);
  }
  return sessionId;
}

export function resolveSessionUser(req: Request): AuthUser | null {
  let token: string | undefined;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (req.cookies && typeof req.cookies[SESSION_COOKIE_NAME] === 'string') {
    token = req.cookies[SESSION_COOKIE_NAME];
  }
  if (!token) return null;

  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.auth_method, s.expires_at, s.impersonated_by_user_id,
              u.id, u.email, u.display_name, u.role_id, u.employee_id, u.status,
              r.name AS role_name, r.permissions_json,
              imp.id AS imp_id, imp.email AS imp_email, imp.display_name AS imp_display_name, imp.status AS imp_status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN users imp ON imp.id = s.impersonated_by_user_id
       WHERE s.id = ?`,
    )
    .get(token) as
    | {
        session_id: string;
        auth_method: 'local' | 'okta' | 'onboarding' | 'applicant';
        expires_at: number;
        impersonated_by_user_id: string | null;
        id: string;
        email: string;
        display_name: string;
        role_id: string;
        employee_id: string | null;
        status: string;
        role_name: string;
        permissions_json: string;
        imp_id: string | null;
        imp_email: string | null;
        imp_display_name: string | null;
        imp_status: string | null;
      }
    | undefined;

  if (!row) return null;
  if (row.expires_at <= Date.now() || row.status !== 'active') {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(token);
    return null;
  }
  if (row.impersonated_by_user_id && (!row.imp_id || row.imp_status !== 'active')) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(token);
    return null;
  }

  let permissions: Permission[] = [];
  try {
    permissions = JSON.parse(row.permissions_json) as Permission[];
  } catch {
    permissions = [];
  }

  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    role_id: row.role_id,
    role_name: row.role_name,
    permissions,
    employee_id: row.employee_id,
    status: row.status,
    auth_method: row.auth_method,
    impersonated_by: row.imp_id
      ? {
          id: row.imp_id,
          email: row.imp_email || '',
          display_name: row.imp_display_name || '',
        }
      : null,
  };
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const user = resolveSessionUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.headers.authorization) {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Origin mismatch' });
      return;
    }
  }
  req.authUser = user;
  next();
}

export function requirePermission(permission: Permission) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!req.authUser.permissions.includes(permission)) {
      res.status(403).json({ error: `Insufficient permissions (${permission})` });
      return;
    }
    next();
  };
}

export function registerAuthRoutes(app: import('express').Express): void {
  app.get('/api/auth/status', (req, res) => {
    const userCount = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
    const okta = getEffectiveOktaConfig();
    const smtp = getEffectiveSmtpConfig();
    const applicantPortal = getApplicantPortalConfig();
    const branding = getEffectiveBrandingConfig();
    const user = resolveSessionUser(req);
    res.json({
      needsClaim: userCount === 0,
      authenticated: Boolean(user),
      user,
      branding,
      okta: {
        configured: Boolean(okta.issuer && okta.clientId),
        enabled: okta.enabled && Boolean(okta.issuer && okta.clientId),
        redirectUri: getRedirectUri('/auth/callback'),
      },
      applicantPortal: {
        requireEmailVerification: applicantPortal.requireEmailVerification,
        smtpEnabled: smtp.enabled,
      },
    });
  });

  app.post('/api/auth/claim-admin', (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const { email, displayName, password } = req.body as {
      email?: string;
      displayName?: string;
      password?: string;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanName = (displayName || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@') || !cleanName || !password || password.length < 10) {
      res.status(400).json({ error: 'Valid email, full name, and password (min 10 chars) are required' });
      return;
    }

    const tx = db.transaction(() => {
      const existingCount = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
      if (existingCount > 0) {
        return { conflict: true as const };
      }

      const now = new Date().toISOString();
      const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
      const empId = `emp_${crypto.randomBytes(8).toString('hex')}`;
      const empNumber = generateNextEmployeeNumber();
      const nameParts = cleanName.split(/\s+/);
      const firstName = nameParts[0] || cleanName;
      const lastName = nameParts.slice(1).join(' ') || 'Admin';

      db.prepare(
        `INSERT INTO employees (id, employee_number, first_name, last_name, work_email, job_title, employment_status, hire_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      ).run(empId, empNumber, firstName, lastName, cleanEmail, 'System Administrator', now.slice(0, 10), now, now);

      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, role_id, employee_id, status, created_at)
         VALUES (?, ?, ?, ?, 'super_admin', ?, 'active', ?)`,
      ).run(userId, cleanEmail, cleanName, hashPassword(password), empId, now);

      writeAuditLog({
        actorUserId: userId,
        actorEmail: cleanEmail,
        actorRole: 'Super Admin',
        action: 'ADMIN_ACCOUNT_CLAIMED',
        resourceType: 'user',
        resourceId: userId,
        ipAddress: req.ip,
        details: { employee_number: empNumber },
      });

      return { conflict: false as const, userId };
    });

    const result = tx();
    if (result.conflict) {
      res.status(409).json({ error: 'Initial administrator account has already been claimed' });
      return;
    }

    const sessionId = createSessionForUser(result.userId, 'local');
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });
    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.status(201).json({ token: sessionId, user });
  });

  app.post('/api/auth/login', (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const { email, password } = req.body as { email?: string; password?: string };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const row = db
      .prepare('SELECT id, email, password_hash, role_id, status, email_verified FROM users WHERE LOWER(email) = ?')
      .get(cleanEmail) as
      | { id: string; email: string; password_hash: string | null; role_id: string; status: string; email_verified: number }
      | undefined;

    if (!row || row.status !== 'active' || !verifyPassword(password, row.password_hash)) {
      writeAuditLog({
        actorEmail: cleanEmail,
        action: 'LOGIN_FAILED',
        resourceType: 'session',
        ipAddress: req.ip,
      });
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    if (row.role_id === 'external_applicant' && row.email_verified === 0 && getApplicantPortalConfig().requireEmailVerification) {
      res.status(403).json({
        error: 'Please verify your email address before signing in. Check your inbox for the verification link or request a new email.',
        code: 'EMAIL_NOT_VERIFIED',
        email: row.email,
      });
      return;
    }

    const authMethod =
      row.role_id === 'candidate' ? 'onboarding' : row.role_id === 'external_applicant' ? 'applicant' : 'local';
    const sessionId = createSessionForUser(row.id, authMethod);
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });

    const roleRow = db.prepare('SELECT name FROM roles WHERE id = ?').get(row.role_id) as { name: string } | undefined;
    writeAuditLog({
      actorUserId: row.id,
      actorEmail: row.email,
      actorRole: roleRow?.name || row.role_id,
      action: 'LOGIN_SUCCESS',
      resourceType: 'session',
      ipAddress: req.ip,
      details: { method: authMethod },
    });

    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.json({ token: sessionId, user });
  });

  // External job applicant account registration
  app.post('/api/auth/applicant-register', async (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const adminCount = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
    if (adminCount === 0) {
      res.status(400).json({ error: 'Initial administrator must be claimed before accepting job applications' });
      return;
    }

    const { firstName, lastName, email, password } = req.body as {
      firstName?: string;
      lastName?: string;
      email?: string;
      password?: string;
    };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!firstName?.trim() || !lastName?.trim() || !cleanEmail.includes('@') || !password || password.length < 10) {
      res.status(400).json({ error: 'First name, last name, valid email, and password (min 10 chars) are required' });
      return;
    }

    const exists = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(cleanEmail);
    if (exists) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in instead.' });
      return;
    }

    const requireVerification = getApplicantPortalConfig().requireEmailVerification;
    const now = new Date().toISOString();
    const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
    const fullName = `${firstName.trim()} ${lastName.trim()}`;
    const rawVerifyToken = requireVerification ? crypto.randomBytes(32).toString('hex') : null;
    const verifyTokenHash = rawVerifyToken ? sha256Hex(rawVerifyToken) : null;
    const verifyExpiresAt = requireVerification ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null;

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, role_id, employee_id, status, email_verified, verification_token_hash, verification_expires_at, verification_sent_at, created_at)
         VALUES (?, ?, ?, ?, 'external_applicant', NULL, 'active', ?, ?, ?, ?, ?)`,
      ).run(
        userId,
        cleanEmail,
        fullName,
        hashPassword(password),
        requireVerification ? 0 : 1,
        verifyTokenHash,
        verifyExpiresAt,
        requireVerification ? now : null,
        now,
      );

      db.prepare(
        `INSERT INTO applicant_profiles (user_id, first_name, last_name, email, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(userId, firstName.trim(), lastName.trim(), cleanEmail, now);

      writeAuditLog({
        actorUserId: userId,
        actorEmail: cleanEmail,
        actorRole: 'External Applicant',
        action: 'EXTERNAL_APPLICANT_REGISTERED',
        resourceType: 'user',
        resourceId: userId,
        ipAddress: req.ip,
        details: { verification_required: requireVerification },
      });
    });
    tx();

    if (requireVerification && rawVerifyToken && verifyExpiresAt) {
      const verifyUrl = `${getAppUrl()}/jobs?verify=${encodeURIComponent(rawVerifyToken)}`;
      const emailRes = await sendApplicantVerificationEmail({
        to: cleanEmail,
        displayName: fullName,
        verifyUrl,
        expiresAt: verifyExpiresAt,
      });
      res.status(201).json({
        verificationRequired: true,
        email: cleanEmail,
        emailSent: emailRes.sent,
        emailError: emailRes.sent ? null : emailRes.error || 'Email delivery unavailable',
      });
      return;
    }

    const sessionId = createSessionForUser(userId, 'applicant');
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });
    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.status(201).json({ verificationRequired: false, token: sessionId, user });
  });

  // Verify external applicant email address from verification link
  app.post('/api/auth/verify-email', (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const { token } = (req.body || {}) as { token?: string };
    const rawToken = (token || '').trim();
    if (!rawToken || rawToken.length < 16) {
      res.status(400).json({ error: 'Invalid or missing email verification token' });
      return;
    }
    const tokenHash = sha256Hex(rawToken);
    const now = new Date().toISOString();
    const row = db
      .prepare(
        `SELECT id, email, role_id, status, verification_expires_at
         FROM users
         WHERE verification_token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          email: string;
          role_id: string;
          status: string;
          verification_expires_at: string | null;
        }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Verification link is invalid or has already been used.' });
      return;
    }
    if (row.status !== 'active') {
      res.status(403).json({ error: 'Account is inactive.' });
      return;
    }
    if (row.verification_expires_at && row.verification_expires_at <= now) {
      res.status(410).json({ error: 'This verification link has expired. Request a new verification email below.' });
      return;
    }

    db.prepare(
      `UPDATE users
       SET email_verified = 1, verification_token_hash = NULL, verification_expires_at = NULL
       WHERE id = ?`,
    ).run(row.id);

    writeAuditLog({
      actorUserId: row.id,
      actorEmail: row.email,
      actorRole: row.role_id,
      action: 'APPLICANT_EMAIL_VERIFIED',
      resourceType: 'user',
      resourceId: row.id,
      ipAddress: req.ip,
    });

    const sessionId = createSessionForUser(row.id, 'applicant');
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });
    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.json({ ok: true, token: sessionId, user });
  });

  // Resend verification email for unverified applicant accounts
  app.post('/api/auth/resend-verification', async (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const smtp = getEffectiveSmtpConfig();
    if (!smtp.enabled) {
      res.status(400).json({ error: 'Outbound email delivery is not currently configured. Please contact our hiring team.' });
      return;
    }
    const { email } = (req.body || {}) as { email?: string };
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Valid email address is required' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, email, display_name, role_id, status, email_verified, verification_sent_at
         FROM users
         WHERE LOWER(email) = ?`,
      )
      .get(cleanEmail) as
      | {
          id: string;
          email: string;
          display_name: string;
          role_id: string;
          status: string;
          email_verified: number;
          verification_sent_at: string | null;
        }
      | undefined;

    if (row && row.status === 'active' && row.role_id === 'external_applicant' && row.email_verified === 0) {
      const lastSentMs = row.verification_sent_at ? new Date(row.verification_sent_at).getTime() : 0;
      if (lastSentMs && Date.now() - lastSentMs < 60_000) {
        res.status(429).json({ error: 'A verification email was recently sent. Please wait one minute before trying again.' });
        return;
      }
      const rawToken = crypto.randomBytes(32).toString('hex');
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      db.prepare(
        `UPDATE users
         SET verification_token_hash = ?, verification_expires_at = ?, verification_sent_at = ?
         WHERE id = ?`,
      ).run(sha256Hex(rawToken), expiresAt, now, row.id);

      const verifyUrl = `${getAppUrl()}/jobs?verify=${encodeURIComponent(rawToken)}`;
      const emailRes = await sendApplicantVerificationEmail({
        to: row.email,
        displayName: row.display_name,
        verifyUrl,
        expiresAt,
      });

      writeAuditLog({
        actorUserId: row.id,
        actorEmail: row.email,
        actorRole: 'External Applicant',
        action: 'APPLICANT_VERIFICATION_RESENT',
        resourceType: 'user',
        resourceId: row.id,
        ipAddress: req.ip,
        details: { sent: emailRes.sent },
      });

      if (!emailRes.sent) {
        res.status(502).json({ error: emailRes.error || 'Failed to deliver verification email' });
        return;
      }
    }

    res.json({
      ok: true,
      message: 'If an unverified applicant account exists for that email, a fresh verification link has been sent.',
    });
  });

  // Unauthenticated onboarding self-registration is disabled; require an authorized invite token
  app.post('/api/auth/onboarding-apply', (_req, res) => {
    res.status(403).json({
      error: 'Employee and onboarding accounts require an authorized setup link issued by HR or an administrator.',
    });
  });

  // Verify a one-time account setup / onboarding invitation link
  app.get('/api/auth/invite/:token', (req, res) => {
    const rawToken = String(req.params['token'] || '').trim();
    if (!rawToken || rawToken.length < 16) {
      res.status(400).json({ error: 'Invalid invitation link' });
      return;
    }
    const tokenHash = sha256Hex(rawToken);
    const invite = db
      .prepare(
        `SELECT i.id, i.email, i.display_name, i.role_id, i.expires_at, i.used_at, i.revoked_at,
                r.name AS role_name
         FROM account_invites i
         LEFT JOIN roles r ON r.id = i.role_id
         WHERE i.token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          email: string;
          display_name: string;
          role_id: string;
          expires_at: string;
          used_at: string | null;
          revoked_at: string | null;
          role_name: string | null;
        }
      | undefined;

    if (!invite) {
      res.status(404).json({ error: 'Invitation link not found or invalid' });
      return;
    }
    if (invite.revoked_at) {
      res.status(410).json({ error: 'This invitation link has been revoked' });
      return;
    }
    if (invite.used_at) {
      res.status(410).json({ error: 'This invitation link has already been used' });
      return;
    }
    if (invite.expires_at <= new Date().toISOString()) {
      res.status(410).json({ error: 'This invitation link has expired. Ask HR to send a new link.' });
      return;
    }

    res.json({
      valid: true,
      email: invite.email,
      display_name: invite.display_name,
      role_name: invite.role_name || invite.role_id,
      expires_at: invite.expires_at,
    });
  });

  // Redeem a one-time invitation link to set password and sign in
  app.post('/api/auth/accept-invite', (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const { token, password, displayName } = req.body as {
      token?: string;
      password?: string;
      displayName?: string;
    };
    const rawToken = (token || '').trim();
    if (!rawToken || rawToken.length < 16 || !password || password.length < 10) {
      res.status(400).json({ error: 'Valid invitation token and password (minimum 10 characters) are required' });
      return;
    }

    const tokenHash = sha256Hex(rawToken);
    const now = new Date().toISOString();

    type AcceptInviteOutcome =
      | { ok: false; error: string; status: number }
      | { ok: true; userId: string; roleId: string };

    const tx = db.transaction((): AcceptInviteOutcome => {
      const invite = db
        .prepare('SELECT * FROM account_invites WHERE token_hash = ?')
        .get(tokenHash) as
        | {
            id: string;
            email: string;
            display_name: string;
            role_id: string;
            employee_id: string | null;
            workflow_id: string | null;
            expires_at: string;
            used_at: string | null;
            revoked_at: string | null;
          }
        | undefined;

      if (!invite) return { ok: false, error: 'Invitation link not found or invalid', status: 404 };
      if (invite.revoked_at) return { ok: false, error: 'This invitation link has been revoked', status: 410 };
      if (invite.used_at) return { ok: false, error: 'This invitation link has already been used', status: 410 };
      if (invite.expires_at <= now) return { ok: false, error: 'This invitation link has expired', status: 410 };

      const cleanEmail = invite.email.trim().toLowerCase();
      const finalName = displayName?.trim() || invite.display_name;
      const existing = db
        .prepare('SELECT id, role_id, employee_id, password_hash FROM users WHERE LOWER(email) = ?')
        .get(cleanEmail) as
        | { id: string; role_id: string; employee_id: string | null; password_hash: string | null }
        | undefined;

      let userId: string;
      if (existing) {
        if (existing.password_hash && existing.role_id !== 'external_applicant' && existing.role_id !== 'candidate') {
          return { ok: false, error: 'An active account already exists for this email. Please sign in normally.', status: 409 };
        }
        userId = existing.id;
        db.prepare(
          `UPDATE users
           SET display_name = ?, password_hash = ?, role_id = ?, employee_id = COALESCE(?, employee_id), status = 'active'
           WHERE id = ?`,
        ).run(finalName, hashPassword(password), invite.role_id, invite.employee_id, userId);
      } else {
        userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
        db.prepare(
          `INSERT INTO users (id, email, display_name, password_hash, role_id, employee_id, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
        ).run(userId, cleanEmail, finalName, hashPassword(password), invite.role_id, invite.employee_id || null, now);
      }

      db.prepare('UPDATE account_invites SET used_at = ? WHERE id = ?').run(now, invite.id);

      writeAuditLog({
        actorUserId: userId,
        actorEmail: cleanEmail,
        actorRole: invite.role_id,
        action: 'ACCOUNT_INVITE_ACCEPTED',
        resourceType: 'account_invite',
        resourceId: invite.id,
        ipAddress: req.ip,
        details: { role_id: invite.role_id, employee_id: invite.employee_id },
      });

      return { ok: true, userId, roleId: invite.role_id };
    });

    const result = tx();
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const authMethod = result.roleId === 'candidate' ? 'onboarding' : 'local';
    const sessionId = createSessionForUser(result.userId, authMethod);
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });
    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.status(200).json({ token: sessionId, user });
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
    const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };
    if (!newPassword || newPassword.length < 10) {
      res.status(400).json({ error: 'New password must be at least 10 characters' });
      return;
    }
    const row = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(req.authUser!.id) as
      | { id: string; password_hash: string | null }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'User account not found' });
      return;
    }
    if (row.password_hash && !verifyPassword(currentPassword || '', row.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), row.id);
    writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role_name,
      action: 'USER_PASSWORD_UPDATED',
      resourceType: 'user',
      resourceId: row.id,
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  });

  app.post('/api/auth/impersonate', requireAuth, requirePermission('admin:config'), (req: AuthenticatedRequest, res) => {
    const actor = req.authUser!;
    if (actor.impersonated_by) {
      res.status(400).json({ error: 'Return to your administrator session before impersonating another user' });
      return;
    }
    const { userId } = (req.body || {}) as { userId?: string };
    const cleanTargetId = (userId || '').trim();
    if (!cleanTargetId) {
      res.status(400).json({ error: 'Target userId is required' });
      return;
    }
    if (cleanTargetId === actor.id) {
      res.status(400).json({ error: 'You are already signed in as this user' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.email, u.display_name, u.role_id, u.status, r.name AS role_name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(cleanTargetId) as
      | { id: string; email: string; display_name: string; role_id: string; status: string; role_name: string }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Target user account not found' });
      return;
    }
    if (target.status !== 'active') {
      res.status(400).json({ error: 'Cannot impersonate an inactive user account' });
      return;
    }
    if (target.role_id === 'super_admin' && actor.role_id !== 'super_admin') {
      res.status(403).json({ error: 'Only a Super Admin can impersonate another Super Admin' });
      return;
    }

    const authMethod =
      target.role_id === 'candidate' ? 'onboarding' : target.role_id === 'external_applicant' ? 'applicant' : 'local';
    const sessionId = createSessionForUser(target.id, authMethod, actor.id);
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });

    writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role_name,
      action: 'IMPERSONATION_STARTED',
      resourceType: 'user',
      resourceId: target.id,
      ipAddress: req.ip,
      details: {
        target_email: target.email,
        target_display_name: target.display_name,
        target_role: target.role_name,
      },
    });

    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.json({ token: sessionId, user });
  });

  app.post('/api/auth/stop-impersonation', requireAuth, (req: AuthenticatedRequest, res) => {
    const current = req.authUser!;
    if (!current.impersonated_by) {
      res.status(400).json({ error: 'No active impersonation session' });
      return;
    }
    const actor = db
      .prepare(
        `SELECT u.id, u.email, u.display_name, u.role_id, u.status, r.name AS role_name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(current.impersonated_by.id) as
      | { id: string; email: string; display_name: string; role_id: string; status: string; role_name: string }
      | undefined;

    if (!actor || actor.status !== 'active') {
      res.status(403).json({ error: 'Original administrator account is no longer active' });
      return;
    }

    const authHeader = req.headers.authorization;
    const oldToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : (req.cookies?.[SESSION_COOKIE_NAME] as string | undefined);
    if (oldToken) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(oldToken);
    }

    const sessionId = createSessionForUser(actor.id, 'local', null);
    res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });

    writeAuditLog({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role_name,
      action: 'IMPERSONATION_ENDED',
      resourceType: 'user',
      resourceId: current.id,
      ipAddress: req.ip,
      details: {
        impersonated_email: current.email,
        impersonated_role: current.role_name,
      },
    });

    const fakeReq = { ...req, headers: { ...req.headers, authorization: `Bearer ${sessionId}` } } as Request;
    const user = resolveSessionUser(fakeReq);
    res.json({ token: sessionId, user });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const authHeader = req.headers.authorization;
    const token =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : (req.cookies?.[SESSION_COOKIE_NAME] as string | undefined);
    if (token) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(token);
    }
    res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(req));
    res.json({ ok: true });
  });

  // Okta OIDC SSO URL endpoint
  app.get('/api/auth/okta/url', (req, res) => {
    const okta = getEffectiveOktaConfig();
    if (!okta.issuer || !okta.clientId) {
      res.status(400).json({ error: 'Okta OIDC Issuer and Client ID are not configured yet.' });
      return;
    }
    const allowTest = req.query['test'] === '1';
    if (!okta.enabled && !allowTest) {
      res.status(400).json({ error: 'Okta SSO is currently disabled in Admin > Okta & SCIM settings.' });
      return;
    }
    try {
      validateExternalHttpsUrl(okta.issuer);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Okta issuer URL' });
      return;
    }

    const { authorizeUrl } = getOktaEndpoints(okta.issuer);
    const { state, nonce, codeChallenge } = createOAuthState();

    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...getStateCookieOptions(req),
      maxAge: STATE_TTL_MS,
    });

    const params = new URLSearchParams({
      client_id: okta.clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: 'openid profile email',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    res.json({ url: `${authorizeUrl}?${params.toString()}` });
  });

  // Okta OIDC Callback (registered both with and without trailing slash)
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, getStateCookieOptions(req));

    const stateCheck = consumeOAuthState(state, stateNonce);
    if (error || !code || !stateCheck.valid || !stateCheck.codeVerifier) {
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
      return;
    }

    const okta = getEffectiveOktaConfig();
    if (!okta.issuer || !okta.clientId) {
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, 'Okta configuration missing'));
      return;
    }

    try {
      validateExternalHttpsUrl(okta.issuer);
      const { tokenUrl, userinfoUrl } = getOktaEndpoints(okta.issuer);

      const tokenBody = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: okta.clientId,
        code,
        redirect_uri: getRedirectUri('/auth/callback'),
        code_verifier: stateCheck.codeVerifier,
      });
      if (okta.clientSecret) {
        tokenBody.set('client_secret', okta.clientSecret);
      }

      const tokenResp = await fetch(tokenUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: tokenBody,
      });

      const tokenData = (await tokenResp.json()) as { access_token?: string; error_description?: string; error?: string };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const userinfoResp = await fetch(userinfoUrl, {
        headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/json' },
      });
      const profile = (await userinfoResp.json()) as {
        sub?: string;
        email?: string;
        name?: string;
        given_name?: string;
        family_name?: string;
      };
      if (!userinfoResp.ok || !profile.sub || !profile.email) {
        throw new Error('Failed to load Okta user profile');
      }

      const emailLower = profile.email.toLowerCase();
      let userRow = db
        .prepare('SELECT id, role_id, status FROM users WHERE okta_sub = ? OR LOWER(email) = ?')
        .get(profile.sub, emailLower) as { id: string; role_id: string; status: string } | undefined;

      if (!userRow) {
        if (!okta.autoProvision) {
          throw new Error('Okta account is not provisioned in JDM HRIS');
        }
        const now = new Date().toISOString();
        const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
        const empId = `emp_${crypto.randomBytes(8).toString('hex')}`;
        const empNumber = generateNextEmployeeNumber();
        const firstName = profile.given_name || profile.name?.split(' ')[0] || 'Okta';
        const lastName = profile.family_name || profile.name?.split(' ').slice(1).join(' ') || 'User';

        const tx = db.transaction(() => {
          let existingEmp = db
            .prepare('SELECT id FROM employees WHERE LOWER(work_email) = ?')
            .get(emailLower) as { id: string } | undefined;
          let targetEmpId = existingEmp?.id;
          if (!targetEmpId) {
            targetEmpId = empId;
            db.prepare(
              `INSERT INTO employees (id, employee_number, first_name, last_name, work_email, employment_status, hire_date, okta_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
            ).run(targetEmpId, empNumber, firstName, lastName, emailLower, now.slice(0, 10), profile.sub, now, now);
          } else {
            db.prepare('UPDATE employees SET okta_id = ?, updated_at = ? WHERE id = ?').run(profile.sub, now, targetEmpId);
          }

          db.prepare(
            `INSERT INTO users (id, email, display_name, okta_sub, role_id, employee_id, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
          ).run(userId, emailLower, profile.name || `${firstName} ${lastName}`, profile.sub, okta.defaultRoleId, targetEmpId, now);
        });
        tx();
        userRow = { id: userId, role_id: okta.defaultRoleId, status: 'active' };
      } else {
        db.prepare('UPDATE users SET okta_sub = ? WHERE id = ?').run(profile.sub, userRow.id);
      }

      if (userRow.status !== 'active') {
        throw new Error('User account is inactive');
      }

      const sessionId = createSessionForUser(userRow.id, 'okta');
      res.cookie(SESSION_COOKIE_NAME, sessionId, { ...getSessionCookieOptions(req), maxAge: SESSION_TTL_MS });

      writeAuditLog({
        actorUserId: userRow.id,
        actorEmail: emailLower,
        actorRole: userRow.role_id,
        action: 'OKTA_SSO_LOGIN',
        resourceType: 'session',
        ipAddress: req.ip,
        details: { okta_sub: profile.sub },
      });

      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Okta authentication failed';
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
    }
  });
}
