import { lineAllowances } from '@payroll/shared';
import { Prisma } from '@prisma/client';
import { prisma } from '../../infrastructure/database/prisma.js';
import { isoDate, money } from '../../shared/format.js';
import { getSettings } from '../../shared/settings.js';
import { fileStorage } from '../../infrastructure/storage/storage.js';
import { fullName } from '../employees/employees.service.js';
import type { LineDetails } from '../payroll/payroll.compute.js';
import { sssPartsOf } from '../payroll/payroll.sss.js';
import { payslipDocument, renderPdf, type PayslipData } from './payslips.pdf.js';

type LineWhere = { runId: number } | { id: number };

/**
 * The loans deducted on each payroll line, by line id, with the balance left after the deduction:
 * the total loan amount less this deduction and those of finalized payrolls of earlier cut-offs.
 * No balance when the loan has no total loan amount on record.
 */
export async function loanDeductionsByLine(where: LineWhere): Promise<Map<number, PayslipData['loans']>> {
  const period = { select: { run: { select: { period: { select: { endDate: true } } } } } };
  const rows = await prisma.payrollLineDeduction.findMany({
    where: { line: where },
    select: {
      lineId: true,
      agency: true,
      type: true,
      amount: true,
      line: period,
      loan: {
        select: {
          principal: true,
          deductions: { where: { line: { run: { status: 'FINAL' } } }, select: { lineId: true, amount: true, line: period } },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  const byLine = new Map<number, PayslipData['loans']>();
  for (const r of rows) {
    const endDate = r.line.run.period.endDate;
    let balance: string | null = null;
    if (r.loan?.principal) {
      const paid = r.loan.deductions
        .filter((x) => x.lineId !== r.lineId && x.line.run.period.endDate < endDate)
        .reduce((n, x) => n.plus(x.amount), r.amount);
      balance = money(Prisma.Decimal.max(r.loan.principal.minus(paid), 0));
    }
    byLine.set(r.lineId, [...(byLine.get(r.lineId) ?? []), { agency: r.agency, type: r.type, amount: money(r.amount)!, balance }]);
  }
  return byLine;
}

/** Payslip data for payroll lines, in name order. */
export async function loadPayslips(where: LineWhere): Promise<Array<PayslipData & { lineId: number; periodCode: string }>> {
  const [lines, settings, loans] = await Promise.all([
    prisma.payrollLine.findMany({
      where,
      include: {
        employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, position: { select: { name: true } } } },
        detachment: { select: { name: true } },
        run: { include: { period: true } },
      },
      orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
    }),
    getSettings(prisma),
    loanDeductionsByLine(where),
  ]);

  const sss = await sssPartsOf(lines);
  const ytd = await yearToDate(lines);
  // Lines with nothing paid (employer shares only) get no payslip.
  return lines.filter((l) => !(l.grossPay.isZero() && l.netPay.isZero())).map((l) => {
    const details = l.details as unknown as LineDetails;
    const p = l.run.period;
    return {
      lineId: l.id,
      periodCode: p.code,
      company: settings.company.name,
      companyAddress: settings.company.address,
      period: { code: p.code, startDate: isoDate(p.startDate)!, endDate: isoDate(p.endDate)!, payDate: isoDate(p.payDate)! },
      employee: { name: fullName(l.employee), employeeNo: l.employee.employeeNo, position: l.employee.position.name, detachment: l.detachment?.name ?? null },
      dailyRate: money(l.dailyRate)!,
      categories: details.categories,
      leaveDays: details.leaveDays ?? '0',
      allowances: lineAllowances(details.allowances, { silIncentive: money(l.silIncentive)!, allowance: money(l.allowance)!, otherDeductions: money(l.otherDeductions)! }),
      amounts: {
        leavePay: details.leavePay ?? '0.00',
        nightDiffPay: money(l.nightDiffPay)!,
        grossPay: money(l.grossPay)!,
        sssEe: money(l.sssEe)!,
        philhealthEe: money(l.philhealthEe)!,
        pagibigEe: money(l.pagibigEe)!,
        withholdingTax: money(l.withholdingTax)!,
        totalDeductions: money(l.totalDeductions)!,
        reimbursements: money(l.reimbursements)!,
        adjustments: money(l.adjustments)!,
        netPay: money(l.netPay)!,
      },
      loans: loans.get(l.id) ?? [],
      sss: sss.get(l.id) ?? null,
      employerShares: { sss: money(l.sssEr.plus(l.sssEc))!, philhealth: money(l.philhealthEr)!, pagibig: money(l.pagibigEr)! },
      ytd: ytd.get(l.id)!,
      draft: l.run.status !== 'FINAL',
    };
  });
}

type YtdLine = Prisma.PayrollLineGetPayload<{ include: { run: { include: { period: true } } } }>;

/**
 * Year to date for each line: the line itself plus the employee's lines in finalized payrolls of
 * earlier cut-offs paid in the same year as this one (by pay date, as for the BIR).
 */
export async function yearToDate(lines: readonly YtdLine[]): Promise<Map<number, PayslipData['ytd']>> {
  const out = new Map<number, PayslipData['ytd']>();
  if (!lines.length) return out;
  const years = lines.map((l) => l.run.period.payDate.getUTCFullYear());
  const earlier = await prisma.payrollLine.findMany({
    where: {
      employeeId: { in: [...new Set(lines.map((l) => l.employeeId))] },
      run: { status: 'FINAL', period: { payDate: { gte: new Date(Date.UTC(Math.min(...years), 0, 1)), lt: new Date(Date.UTC(Math.max(...years) + 1, 0, 1)) } } },
    },
    select: {
      id: true,
      employeeId: true,
      grossPay: true,
      sssEe: true,
      philhealthEe: true,
      pagibigEe: true,
      withholdingTax: true,
      sssEr: true,
      sssEc: true,
      philhealthEr: true,
      pagibigEr: true,
      run: { select: { period: { select: { endDate: true, payDate: true } } } },
    },
  });
  for (const l of lines) {
    const year = l.run.period.payDate.getUTCFullYear();
    const rows = [
      l,
      ...earlier.filter(
        (e) => e.employeeId === l.employeeId && e.id !== l.id && e.run.period.payDate.getUTCFullYear() === year && e.run.period.endDate < l.run.period.endDate,
      ),
    ];
    const sum = (f: (r: (typeof rows)[number]) => Prisma.Decimal) => money(rows.reduce((n, r) => n.plus(f(r)), new Prisma.Decimal(0)))!;
    out.set(l.id, {
      year: String(year),
      employee: {
        grossPay: sum((r) => r.grossPay),
        sss: sum((r) => r.sssEe),
        philhealth: sum((r) => r.philhealthEe),
        pagibig: sum((r) => r.pagibigEe),
        withholdingTax: sum((r) => r.withholdingTax),
      },
      employer: { sss: sum((r) => r.sssEr.plus(r.sssEc)), philhealth: sum((r) => r.philhealthEr), pagibig: sum((r) => r.pagibigEr) },
    });
  }
  return out;
}

/** Worker job: renders and stores every payslip of a final run. Safe to run again. Returns how many it stored. */
export async function generateRunPayslips(runId: number): Promise<number> {
  const slips = (await loadPayslips({ runId })).filter((slip) => !slip.draft);
  for (const slip of slips) {
    const data = await renderPdf(payslipDocument([slip]));
    const fileKey = `payslips/${slip.periodCode}/${slip.lineId}.pdf`;
    await fileStorage.put(fileKey, data);
    await prisma.payslip.upsert({
      where: { lineId: slip.lineId },
      update: { fileKey, generatedAt: new Date() },
      create: { lineId: slip.lineId, fileKey },
    });
  }
  return slips.length;
}
