import { dec } from '@payroll/payroll-engine';
import { describe, expect, it } from 'vitest';
import { splitSss } from './payroll.sss.js';

// A bracket above the regular ceiling: ₱1,000 regular and ₱250 MPF from the employee, ₱2,000 and ₱500 from the employer.
const bracket = { eeRegular: dec(1000), eeMpf: dec(250), erMpf: dec(500) };

describe('splitSss', () => {
  it('splits a 1st cut-off into regular and MPF', () => {
    expect(splitSss({ sssEe: dec(1250), sssEr: dec(0), sssEc: dec(0) }, bracket, dec(0))).toEqual({
      eeRegular: '1000.00',
      eeMpf: '250.00',
      erRegular: '0.00',
      erMpf: '0.00',
      ec: '0.00',
    });
  });

  it("takes the 1st cut-off's MPF off the 2nd cut-off's, and splits the employer's month", () => {
    // The month's ₱1,250 less ₱900 deducted in the 1st cut-off (₱100 of it MPF).
    expect(splitSss({ sssEe: dec(350), sssEr: dec(2500), sssEc: dec(30) }, bracket, dec(100))).toEqual({
      eeRegular: '200.00',
      eeMpf: '150.00',
      erRegular: '2000.00',
      erMpf: '500.00',
      ec: '30.00',
    });
  });

  it("splits only the employer's share when the 1st cut-off's MPF is not known", () => {
    expect(splitSss({ sssEe: dec(350), sssEr: dec(2500), sssEc: dec(30) }, bracket, null)).toEqual({
      eeRegular: null,
      eeMpf: null,
      erRegular: '2000.00',
      erMpf: '500.00',
      ec: '30.00',
    });
  });
});
