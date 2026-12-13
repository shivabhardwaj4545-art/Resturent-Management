import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function getEncryptionKey(): Buffer {
  const raw = process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.JWT_ACCESS_SECRET || '';
  if (!raw || raw.length < 16) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY (or fallback secret) must be configured with at least 16 characters');
  }
  // If 64 hex chars (32 bytes), decode hex; otherwise derive 32-byte key via SHA-256
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(ciphertext: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted secret format');
  }
  const [ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function generateWebhookToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function timingSafeTokenMatch(incomingToken: string | undefined, expectedToken: string): boolean {
  if (!incomingToken) return false;
  const a = Buffer.from(incomingToken.trim(), 'utf8');
  const b = Buffer.from(expectedToken.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 6) return '***';
  return `${value.slice(0, 3)}***${value.slice(-3)}`;
}

const SENSITIVE_KEYS = new Set([
  'authorization',
  'apikey',
  'api_key',
  'apiKey',
  'x_api_token',
  'x-api-token',
  'webhookToken',
  'password',
  'secret',
  'phone',
  'customerPhone',
  'contact_phone',
  'email',
  'address',
  'rider_phone',
  'rider_phone_number',
]);

export function redactLogPayload(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object') {
    return {};
  }
  const sanitize = (val: unknown): unknown => {
    if (Array.isArray(val)) {
      return val.slice(0, 20).map(sanitize);
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (SENSITIVE_KEYS.has(k)) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = sanitize(v);
        }
      }
      return out;
    }
    return val;
  };
  return sanitize(input) as Record<string, unknown>;
}
