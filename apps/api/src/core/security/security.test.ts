import { describe, expect, it } from 'vitest';
import { isCrossSiteRequest } from './security.js';

const APP = 'https://payroll.example.com';
const req = (method: string, headers: Record<string, string> = {}) => ({ method, headers });

describe('isCrossSiteRequest', () => {
  it('allows same-origin reads and plain link navigations from other sites', () => {
    expect(isCrossSiteRequest(req('GET', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }), APP)).toBe(false);
    expect(isCrossSiteRequest(req('GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }), APP)).toBe(false);
  });

  it('refuses reads another site triggers with fetch or embeds', () => {
    expect(isCrossSiteRequest(req('GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' }), APP)).toBe(true);
    expect(isCrossSiteRequest(req('GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'embed' }), APP)).toBe(true);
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
