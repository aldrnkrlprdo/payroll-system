import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Application-level encryption for government IDs and bank accounts (RA 10173).
// Format: v1.<iv>.<tag>.<ciphertext>, each part base64url. AES-256-GCM.

const VERSION = 'v1';

export function createFieldCipher(keyBase64: string) {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('Field encryption key must be 32 bytes');

  return {
    encrypt(plain: string | null | undefined): string | null {
      if (plain === null || plain === undefined || plain === '') return null;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
    },
    decrypt(value: string | null | undefined): string | null {
      if (!value) return null;
      const [version, iv, tag, data] = value.split('.');
      if (version !== VERSION || !iv || !tag || !data) throw new Error('Unrecognized encrypted value');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}

export type FieldCipher = ReturnType<typeof createFieldCipher>;

/** Shows only the last 4 characters, e.g. "••••5678". */
export function mask(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
