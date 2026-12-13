import crypto from 'node:crypto';
import path from 'node:path';

const globalKeyStore = globalThis as typeof globalThis & {
  __jdmHrisEphemeralEncKey?: Buffer;
  __jdmHrisEphemeralSessionKey?: string;
};

export function hasConfiguredEncryptionKey(): boolean {
  return Boolean(process.env['HRIS_ENCRYPTION_KEY'] && process.env['HRIS_ENCRYPTION_KEY'].trim().length > 0);
}

function getEncryptionKey(): Buffer {
  const raw = process.env['HRIS_ENCRYPTION_KEY']?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  if (!globalKeyStore.__jdmHrisEphemeralEncKey) {
    globalKeyStore.__jdmHrisEphemeralEncKey = crypto.randomBytes(32);
  }
  return globalKeyStore.__jdmHrisEphemeralEncKey;
}

export function getSessionSecret(): string {
  const raw = process.env['SESSION_SECRET']?.trim();
  if (raw) return raw;
  if (!globalKeyStore.__jdmHrisEphemeralSessionKey) {
    globalKeyStore.__jdmHrisEphemeralSessionKey = crypto.randomBytes(32).toString('hex');
  }
  return globalKeyStore.__jdmHrisEphemeralSessionKey;
}

export function encryptField(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptField(payload: string | null | undefined): string {
  if (!payload) return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  const [ivHex, tagHex, dataHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const encrypted = Buffer.from(dataHex, 'hex');
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function encryptBuffer(data: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]);
}

export function decryptBuffer(payload: Buffer): Buffer {
  if (payload.length < 28) {
    throw new Error('Invalid encrypted payload');
  }
  const iv = payload.subarray(0, 12);
  const authTag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function resolveVaultPath(vaultDir: string, storageKey: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(storageKey)) {
    throw new Error('Invalid vault storage key');
  }
  const baseDir = path.resolve(vaultDir);
  const resolved = path.resolve(baseDir, storageKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}
