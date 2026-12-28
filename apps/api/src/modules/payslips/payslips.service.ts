import { lineAllowances } from '@payroll/shared';
import { Prisma } from '@prisma/client';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { conflict, notFound } from '../../core/http/index.js';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { FileStorage } from '../../infrastructure/storage/storage.js';
import { isoDate, money } from '../../shared/format.js';
import type { getSettings } from '../../shared/settings.js';
import { fullName } from '../employees/employees.service.js';
import type { LineDetails } from '../payroll/payroll.compute.js';
import type { sssPartsOf } from '../payroll/payroll.sss.js';
import { payslipDocument, renderPdf, type PayslipData } from './payslips.pdf.js';
import type { LineWhere, PayslipsRepository } from './payslips.repository.js';

interface Deps {
  db: Db;
  repo: PayslipsRepository;
  storage: FileStorage;
  getSettings: typeof getSettings;
  sssPartsOf: typeof sssPartsOf;
  /** Queues storing a final run's payslips; returns the job id. */
  queueStore: (runId: number) => Promise<string | null>;
}

type YtdLine = Prisma.PayrollLineGetPayload<{ include: { run: { include: { period: true } } } }>;
export type Payslip = PayslipData & { lineId: number; periodCode: string };
export interface PdfFile {
  filename: string;
  data: Buffer;
}

export function createPayslipsService({ db, repo, storage, getSettings, sssPartsOf, queueStore }: Deps) {
  /**
   * The loans deducted on each payroll line, by line id, with the balance left after the deduction:
   * the total loan amount less this deduction and those of finalized payrolls of earlier cut-offs.
   * No balance when the loan has no total loan amount on record.
   */
  async function loanDeductionsByLine(where: LineWhere): Promise<Map<number, PayslipData['loans']>> {
    const rows = await repo.loanDeductions(db, where);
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

  /**
   * Year to date for each line: the line itself plus the employee's lines in finalized payrolls of
   * earlier cut-offs paid in the same year as this one (by pay date, as for the BIR).
   */
  async function yearToDate(lines: readonly YtdLine[]): Promise<Map<number, PayslipData['ytd']>> {
    const out = new Map<number, PayslipData['ytd']>();
    if (!lines.length) return out;
    const years = lines.map((l) => l.run.period.payDate.getUTCFullYear());
    const earlier = await repo.finalLinesPaid(
      db,
      [...new Set(lines.map((l) => l.employeeId))],
      new Date(Date.UTC(Math.min(...years), 0, 1)),
      new Date(Date.UTC(Math.max(...years) + 1, 0, 1)),
    );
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

  /** Payslip data for payroll lines, in name order. Lines with nothing paid (employer shares only) get none. */
  async function load(where: LineWhere): Promise<Payslip[]> {
    const [lines, settings, loans] = await Promise.all([repo.lines(db, where), getSettings(db), loanDeductionsByLine(where)]);
    const sss = await sssPartsOf(lines);
    const ytd = await yearToDate(lines);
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

  return {
    loanDeductionsByLine,
    yearToDate,
    load,

    /** One payslip: the stored PDF of a final run, otherwise rendered now (marked draft). */
    async linePdf(lineId: number): Promise<PdfFile> {
      const stored = await repo.stored(db, lineId);
      if (stored) {
        const data = await storage.get(stored.fileKey).catch(() => null);
        if (data) return { filename: `payslip-${lineId}.pdf`, data };
      }
      const slips = await load({ id: lineId });
      if (!slips.length) throw notFound('Payroll line');
      return { filename: `Payslip ${slips[0]!.employee.name} ${slips[0]!.period.code}.pdf`, data: await renderPdf(payslipDocument(slips)) };
    },

    /** All payslips of a run in one PDF, for printing. */
    async runPdf(runId: number): Promise<PdfFile> {
      const slips = await load({ runId });
      if (!slips.length) throw notFound('Payroll run');
      return { filename: `Payslips ${slips[0]!.period.code}.pdf`, data: await renderPdf(payslipDocument(slips)) };
    },

    /** Queues storing every payslip PDF of a final run (also done when the period is finalized). */
    async queueRun(actor: AuditActor, runId: number) {
      const run = await repo.run(db, runId);
      if (!run) throw notFound('Payroll run');
      if (run.status !== 'FINAL') throw conflict('Payslips are stored once the period is finalized. Draft payslips can be printed any time.');
      const jobId = await queueStore(runId);
      await audit(db, actor, { action: 'payslips.queue', entity: 'payroll_run', entityId: runId, after: { jobId } });
      return { queued: true };
    },

    /** Worker job: renders and stores every payslip of a final run. Safe to run again. Returns how many it stored. */
    async generateRun(runId: number): Promise<number> {
      const slips = (await load({ runId })).filter((slip) => !slip.draft);
      for (const slip of slips) {
        const data = await renderPdf(payslipDocument([slip]));
        const fileKey = `payslips/${slip.periodCode}/${slip.lineId}.pdf`;
        await storage.put(fileKey, data);
        await repo.saveStored(db, slip.lineId, fileKey);
      }
      return slips.length;
    },
  };
}

export type PayslipsService = ReturnType<typeof createPayslipsService>;
