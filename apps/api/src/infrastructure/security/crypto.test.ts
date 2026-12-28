import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFieldCipher, mask } from './crypto.js';

describe('field cipher', () => {
  const cipher = createFieldCipher(randomBytes(32).toString('base64'));

  it('round-trips and never stores the plain text', () => {
    const enc = cipher.encrypt('3430370695')!;
    expect(enc).not.toContain('3430370695');
    expect(cipher.decrypt(enc)).toBe('3430370695');
  });

  it('uses a fresh IV per value', () => {
    expect(cipher.encrypt('123')).not.toBe(cipher.encrypt('123'));
  });

  it('rejects tampered values', () => {
    const enc = cipher.encrypt('121061111636')!;
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => cipher.decrypt(parts.join('.'))).toThrow();
  });

  it('passes empty values through as null', () => {
    expect(cipher.encrypt('')).toBeNull();
    expect(cipher.decrypt(null)).toBeNull();
  });

  it('masks all but the last 4 characters', () => {
    expect(mask('479503415')).toBe('••••3415');
    expect(mask(null)).toBeNull();
  });
});
