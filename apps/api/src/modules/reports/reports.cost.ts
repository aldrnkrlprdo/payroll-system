import type { Prisma } from '@prisma/client';

// Pure payroll cost math for the reports: no database, so it is unit-tested on its own.

export type CostLine = { grossPay: Prisma.Decimal; sssEr: Prisma.Decimal; sssEc: Prisma.Decimal; philhealthEr: Prisma.Decimal; pagibigEr: Prisma.Decimal };

/** The employer's contributions on a line: SSS (with EC), PhilHealth and Pag-IBIG. */
export const employerShares = (l: CostLine) => Number(l.sssEr) + Number(l.sssEc) + Number(l.philhealthEr) + Number(l.pagibigEr);
/** What a line cost the company: gross pay and the employer's contributions. */
export const laborCost = (l: CostLine) => Number(l.grossPay) + employerShares(l);

/** Labor cost per detachment, by client and detachment. Employees counts each person once. */
export function laborCostByDetachment(
  lines: ReadonlyArray<CostLine & { employeeId: number; detachment: { name: string; client: { code: string } } | null }>,
) {
  const groups = new Map<string, { client: string; detachment: string; people: Set<number>; grossPay: number; employerShares: number; laborCost: number }>();
  for (const l of lines) {
    const client = l.detachment?.client.code ?? '';
    const detachment = l.detachment?.name ?? 'No detachment';
    const key = `${client}|${detachment}`;
    const g = groups.get(key) ?? { client, detachment, people: new Set<number>(), grossPay: 0, employerShares: 0, laborCost: 0 };
    g.people.add(l.employeeId);
    g.grossPay += Number(l.grossPay);
    g.employerShares += employerShares(l);
    g.laborCost += laborCost(l);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(({ people, ...g }) => ({ ...g, employees: people.size }))
    .sort((a, b) => a.client.localeCompare(b.client) || a.detachment.localeCompare(b.detachment));
}

export const round2 = (v: number) => Math.round(v * 100) / 100;

export type DashboardLine = CostLine & {
  runId: number;
  employeeId: number;
  netPay: CostLine['grossPay'];
  totalDeductions: CostLine['grossPay'];
  sssEe: CostLine['grossPay'];
  philhealthEe: CostLine['grossPay'];
  pagibigEe: CostLine['grossPay'];
  withholdingTax: CostLine['grossPay'];
  detachment: { name: string; client: { code: string } } | null;
};

/** Payroll totals, per cut-off trend, government shares and labor cost per detachment. */
export function summarizePayroll(periods: ReadonlyArray<{ code: string; runId: number | null }>, lines: ReadonlyArray<DashboardLine>) {
  const n = (v: { toString(): string }) => Number(v.toString());
  const sum = (pick: (l: DashboardLine) => number, of: ReadonlyArray<DashboardLine> = lines) => round2(of.reduce((t, l) => t + pick(l), 0));
  const byRun = new Map<number, DashboardLine[]>();
  for (const l of lines) byRun.set(l.runId, [...(byRun.get(l.runId) ?? []), l]);
  const gross = sum((l) => n(l.grossPay));
  const shares = sum(employerShares);
  return {
    employees: new Set(lines.map((l) => l.employeeId)).size,
    grossPay: gross,
    deductions: sum((l) => n(l.totalDeductions)),
    netPay: sum((l) => n(l.netPay)),
    employerShares: shares,
    laborCost: round2(gross + shares),
    government: {
      sss: { employee: sum((l) => n(l.sssEe)), employer: sum((l) => n(l.sssEr) + n(l.sssEc)) },
      philhealth: { employee: sum((l) => n(l.philhealthEe)), employer: sum((l) => n(l.philhealthEr)) },
      pagibig: { employee: sum((l) => n(l.pagibigEe)), employer: sum((l) => n(l.pagibigEr)) },
      tax: sum((l) => n(l.withholdingTax)),
    },
    perPeriod: periods.map((p) => {
      const of = p.runId === null ? [] : (byRun.get(p.runId) ?? []);
      return {
        code: p.code,
        computed: p.runId !== null,
        employees: of.length,
        grossPay: sum((l) => n(l.grossPay), of),
        netPay: sum((l) => n(l.netPay), of),
        employerShares: sum(employerShares, of),
      };
    }),
    byDetachment: laborCostByDetachment(lines).map((g) => ({ ...g, grossPay: round2(g.grossPay), employerShares: round2(g.employerShares), laborCost: round2(g.laborCost) })),
  };
}
