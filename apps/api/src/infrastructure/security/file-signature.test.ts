import { describe, expect, it } from 'vitest';
import { detectFileType, safeFileName, verifyUpload } from './file-signature.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const WEBP = Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1');
const PDF = Buffer.from('%PDF-1.7\n');
const HTML = Buffer.from('<html><script>alert(1)</script></html>');

const IMAGES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

describe('detectFileType', () => {
  it('recognises the accepted formats by content', () => {
    expect(detectFileType(PNG)).toBe('image/png');
    expect(detectFileType(JPEG)).toBe('image/jpeg');
    expect(detectFileType(WEBP)).toBe('image/webp');
    expect(detectFileType(PDF)).toBe('application/pdf');
  });

  it('rejects anything else', () => {
    expect(detectFileType(HTML)).toBeNull();
    expect(detectFileType(Buffer.alloc(0))).toBeNull();
  });
});

describe('verifyUpload', () => {
  it('accepts a file whose content matches its declared, allowed type', () => {
    expect(verifyUpload(PNG, 'image/png', IMAGES)).toEqual({ mimeType: 'image/png', ext: '.png' });
  });

  it('refuses HTML disguised as an image', () => {
    expect(verifyUpload(HTML, 'image/png', IMAGES)).toBeNull();
  });

  it('refuses a mismatch between declared type and content', () => {
    expect(verifyUpload(JPEG, 'image/png', IMAGES)).toBeNull();
  });

  it('refuses a real file of a type not allowed here', () => {
    expect(verifyUpload(PDF, 'application/pdf', IMAGES)).toBeNull();
  });
});

describe('safeFileName', () => {
  it('drops paths and control characters', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Users\\x\\receipt.pdf')).toBe('receipt.pdf');
    expect(safeFileName('a\u0000b\r\n.png')).toBe('ab.png');
    expect(safeFileName('')).toBe('file');
  });
});
