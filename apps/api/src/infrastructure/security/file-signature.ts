// Identifies an uploaded file by its first bytes ("magic numbers") instead of trusting the
// browser's declared MIME type, which any client can set to anything (OWASP File Upload).

export type DetectedType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

const startsWith = (data: Buffer, bytes: number[], offset = 0) => bytes.every((b, i) => data[offset + i] === b);

/** The file's real type, or null when it is none of the accepted formats. */
export function detectFileType(data: Buffer): DetectedType | null {
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // RIFF....WEBP
  if (startsWith(data, [0x52, 0x49, 0x46, 0x46]) && startsWith(data, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith(data, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  return null;
}

/**
 * Checks an upload against the allowed types (MIME type → file extension). Both the declared
 * type and the content must be allowed and must agree. Returns the verified type and extension.
 */
export function verifyUpload(data: Buffer, declared: string, allowed: Record<string, string>): { mimeType: DetectedType; ext: string } | null {
  const detected = detectFileType(data);
  if (!detected || detected !== declared) return null;
  const ext = allowed[detected];
  return ext ? { mimeType: detected, ext } : null;
}

/** A file name safe to store and echo back: no path, no control characters, bounded length. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (cleaned || 'file').slice(0, 200);
}
