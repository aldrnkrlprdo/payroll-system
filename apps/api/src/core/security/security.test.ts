import { describe, expect, it } from 'vitest';
import { isCrossSiteRequest } from './security.js';

const APP = 'https://payroll.example.com';
const req = (method: string, headers: Record<string, string> = {}) => ({ method, headers });

describe('isCrossSiteRequest', () => {
  it('allows reads from anywhere', () => {
    expect(isCrossSiteRequest(req('GET', { origin: 'https://evil.example' }), APP)).toBe(false);
  });

  it('allows changes from the app origin', () => {
    expect(isCrossSiteRequest(req('POST', { origin: APP }), APP)).toBe(false);
  });

  it('refuses changes from another origin', () => {
    expect(isCrossSiteRequest(req('POST', { origin: 'https://evil.example' }), APP)).toBe(true);
    expect(isCrossSiteRequest(req('DELETE', { origin: 'https://payroll.example.com.evil.example' }), APP)).toBe(true);
  });

  it('falls back to Sec-Fetch-Site when there is no Origin', () => {
    expect(isCrossSiteRequest(req('PATCH', { 'sec-fetch-site': 'cross-site' }), APP)).toBe(true);
    expect(isCrossSiteRequest(req('PATCH', { 'sec-fetch-site': 'same-origin' }), APP)).toBe(false);
  });

  it('allows non-browser clients that send neither header', () => {
    expect(isCrossSiteRequest(req('POST'), APP)).toBe(false);
  });
});
