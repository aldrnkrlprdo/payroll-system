import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { type DashboardLine, laborCostByDetachment, summarizePayroll } from './reports.cost.js';

const d = (v: number) => new Prisma.Decimal(v);
const north = { name: 'North', client: { code: 'ACME' } };
const south = { name: 'South', client: { code: 'ACME' } };

function line(runId: number, employeeId: number, gross: number, detachment: DashboardLine['detachment'] = north): DashboardLine {
  return {
    runId,
    employeeId,
    detachment,
    grossPay: d(gross),
    totalDeductions: d(100),
    netPay: d(gross - 100),
    sssEe: d(50),
    sssEr: d(80),
    sssEc: d(10),
    philhealthEe: d(20),
    philhealthEr: d(20),
    pagibigEe: d(10),
    pagibigEr: d(10),
    withholdingTax: d(20),
  };
}

describe('summarizePayroll', () => {
  // Two cut-offs computed (runs 1 and 2), the third not yet.
  const periods = [
    { code: '2026-10-A', runId: 1 },
    { code: '2026-10-B', runId: 2 },
    { code: '2026-11-A', runId: null },
  ];
  const lines = [line(1, 7, 1000), line(1, 8, 2000, south), line(2, 7, 1500)];
  const s = summarizePayroll(periods, lines);

  it('totals the range and counts each employee once', () => {
    expect(s.employees).toBe(2);
    expect(s.grossPay).toBe(4500);
    expect(s.netPay).toBe(4200);
    expect(s.deductions).toBe(300);
    // Employer shares per line: SSS 80 + EC 10 + PhilHealth 20 + Pag-IBIG 10 = 120.
    expect(s.employerShares).toBe(360);
    expect(s.laborCost).toBe(4860);
    expect(s.government).toEqual({
      sss: { employee: 150, employer: 270 },
      philhealth: { employee: 60, employer: 60 },
      pagibig: { employee: 30, employer: 30 },
      tax: 60,
    });
  });

  it('gives every cut-off of the range, with zeros where the payroll is not computed', () => {
    expect(s.perPeriod).toEqual([
      { code: '2026-10-A', computed: true, employees: 2, grossPay: 3000, netPay: 2800, employerShares: 240 },
      { code: '2026-10-B', computed: true, employees: 1, grossPay: 1500, netPay: 1400, employerShares: 120 },
      { code: '2026-11-A', computed: false, employees: 0, grossPay: 0, netPay: 0, employerShares: 0 },
    ]);
  });
});

describe('laborCostByDetachment', () => {
  it('counts people, not lines, when a range has several cut-offs', () => {
    const rows = laborCostByDetachment([line(1, 7, 1000), line(2, 7, 1000), line(1, 8, 500, south), line(1, 9, 500, null)]);
    expect(rows.map((r) => [r.client, r.detachment, r.employees, r.laborCost])).toEqual([
      ['', 'No detachment', 1, 620],
      ['ACME', 'North', 1, 2240],
      ['ACME', 'South', 1, 620],
    ]);
  });
});
