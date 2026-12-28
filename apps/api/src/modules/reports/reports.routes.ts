import type { PayrollService } from '../payroll/payroll.service.js';
import { container } from '../../container.js';
import {
  bocAccountDigits,
  bocAccountProblem,
  bocFileName,
  bocPayrollFile,
  EMPLOYMENT_STATUS_LABELS,
  EmploymentStatus,
  isNonTaxableAllowance,
  hasPermission,
  HOUR_CATEGORY_INFO,
  HourCategory,
  LICENSE_WARNING_MONTHS,
  licenseAlert,
  MARITAL_STATUS_LABELS,
} from '@payroll/shared';
import ExcelJS from 'exceljs';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { requirePermission } from '../../core/auth/index.js';
import { mask } from '../../infrastructure/security/crypto.js';
import { audit } from '../../core/audit/audit.js';
import { isoDate, todayManila } from '../../shared/format.js';
import { badRequest, notFound } from '../../core/http/index.js';
import { getSettings } from '../../shared/settings.js';
import { cipher, employeeInclude, fullName } from '../employees/employees.service.js';
import { addStatementSheet } from '../billing/billing.excel.js';
import { statementExport, statementWithLines } from '../billing/billing.serialize.js';
import type { LineDetails } from '../payroll/payroll.compute.js';
import { employerShares, laborCost, laborCostByDetachment, round2 } from './reports.cost.js';
import { employeeScope, lineScope, rangeLabel, ReportFilterQuery, reportRun, resolvePeriods, scopeLabel } from './reports.filters.js';

// Excel reports: payroll register and summary, monthly government remittances, billing summary and
// employee list; and the Bank of Commerce payroll upload file. Most take the dashboard's filters
// (see filters.ts), so a download matches what the dashboard shows.

const MONEY = '#,##0.00';
const Id = z.coerce.number().int().positive();
const RemittanceType = z.enum(['SSS', 'PHILHEALTH', 'PAGIBIG', 'TAX']);

async function send(reply: FastifyReply, wb: ExcelJS.Workbook, filename: string) {
  const data = Buffer.from(await wb.xlsx.writeBuffer());
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="${filename.replace(/[^\w .-]+/g, '_')}"`)
    .send(data);
}

/** Title lines at the top of a sheet. */
function heading(ws: ExcelJS.Worksheet, lines: string[]) {
  lines.forEach((text, i) => {
    const r = ws.addRow([text]);
    if (i === 0) r.font = { bold: true, size: 12 };
    if (i === 1) r.font = { bold: true };
  });
  ws.addRow([]);
}

function moneyColumns(ws: ExcelJS.Worksheet, from: number, to: number) {
  for (let c = from; c <= to; c++) {
    ws.getColumn(c).numFmt = MONEY;
    ws.getColumn(c).width = 13;
  }
}

/** A labor cost sheet: gross pay and employer shares per client and detachment, with totals. */
function laborCostSheet(wb: ExcelJS.Workbook, title: string[], lines: Parameters<typeof laborCostByDetachment>[0]) {
  const cost = wb.addWorksheet('Labor cost', {
    pageSetup: {
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });
  heading(cost, title);
  const costHeader = cost.addRow(['Client', 'Detachment', 'Employees', 'Gross pay', 'Employer shares', 'Labor cost']);
  costHeader.font = { bold: true };
  const firstCost = costHeader.number + 1;
  for (const g of laborCostByDetachment(lines)) cost.addRow([g.client, g.detachment, g.employees, g.grossPay, g.employerShares, g.laborCost]);
  const lastCost = cost.lastRow!.number;
  const costTotals = cost.addRow([
    'TOTAL',
    null,
    ...['C', 'D', 'E', 'F'].map((c) => ({
      formula: `SUM(${c}${firstCost}:${c}${lastCost})`,
    })),
  ]);
  costTotals.font = { bold: true };
  moneyColumns(cost, 4, 6);
  cost.getColumn(1).width = 12;
  cost.getColumn(2).width = 30;
  cost.getColumn(3).width = 11;
}

/** Detachment ids of a client, to filter lines that carry only the detachment. */
async function clientDetachmentIds(clientId: number | undefined) {
  if (!clientId) return null;
  const rows = await prisma.detachment.findMany({
    where: { clientId },
    select: { id: true },
  });
  return new Set(rows.map((d) => d.id));
}

/**
 * The Bank of Commerce credits of a run: each employee with net pay above 0 and a BOC account,
 * and those skipped with the reason. Names are first name, last name and suffix, as the bank has them.
 */
async function bocCredits(runId: number) {
  const lines = await prisma.payrollLine.findMany({
    where: { runId },
    select: {
      netPay: true,
      employee: {
        select: {
          employeeNo: true,
          lastName: true,
          firstName: true,
          middleName: true,
          suffix: true,
          bankAccountEnc: true,
        },
      },
    },
    orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
  });
  const credits: Array<{
    employeeNo: string | null;
    account: string;
    name: string;
    centavos: number;
  }> = [];
  const skipped: Array<{
    employeeNo: string | null;
    name: string;
    netPay: string;
    reason: string;
  }> = [];
  for (const l of lines) {
    const e = l.employee;
    const account = cipher.decrypt(e.bankAccountEnc);
    const centavos = Math.round(Number(l.netPay) * 100);
    const reason = centavos <= 0 ? 'No net pay' : bocAccountProblem(account);
    if (reason)
      skipped.push({
        employeeNo: e.employeeNo,
        name: fullName(e),
        netPay: l.netPay.toFixed(2),
        reason,
      });
    else
      credits.push({
        employeeNo: e.employeeNo,
        account: bocAccountDigits(account!),
        name: [e.firstName, e.lastName, e.suffix].filter(Boolean).join(' '),
        centavos,
      });
  }
  return { credits, skipped };
}

/** What the BOC file needs from Settings that isn't there yet. */
function bocSetupProblems(bank: { bocCompanyCode: string; bocMotherAccount: string }) {
  return [...(bank.bocCompanyCode ? [] : ['the BOC company code']), ...(bank.bocMotherAccount ? [] : ['the BOC mother account'])];
}

/** One run's payroll register sheet, with totals and the signatories. */
function registerSheet(wb: ExcelJS.Workbook, name: string, run: Awaited<ReturnType<PayrollService["loadRun"]>>, settings: Awaited<ReturnType<typeof getSettings>>, scope: string | null) {
  const p = run.period;
  const ws = wb.addWorksheet(name, {
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });
  heading(ws, [
    settings.company.name,
    `PAYROLL REGISTER${run.status === 'DRAFT' ? ' (DRAFT)' : ''}`,
    `Cut-off ${isoDate(p.startDate)} to ${isoDate(p.endDate)} (${p.code}) · Pay date ${isoDate(p.payDate)}`,
    ...(scope ? [scope] : []),
  ]);
  const cols: Array<[string, (l: (typeof run.lines)[number]) => string | number | null]> = [
    ['No.', () => null],
    ['Employee No.', (l) => l.employee.employeeNo],
    ['Name', (l) => fullName(l.employee)],
    ['Detachment', (l) => l.detachment?.name ?? ''],
    ['Daily rate', (l) => Number(l.dailyRate)],
    ['Basic pay', (l) => Number(l.basicPay)],
    ['Leave pay', (l) => Number((l.details as unknown as LineDetails).leavePay ?? 0)],
    ['Night diff.', (l) => Number(l.nightDiffPay)],
    ['Overtime', (l) => Number(l.overtimePay)],
    // Only earlier payrolls have rest-day pay: a guard's rest day is now paid as a regular day.
    ...(run.lines.some((l) => Number(l.restDayPay)) ? [['Rest day', (l: (typeof run.lines)[number]) => Number(l.restDayPay)] as [string, (l: (typeof run.lines)[number]) => number]] : []),
    ['Holiday', (l) => Number(l.holidayPay)],
    ['Allowances', (l) => Number(l.allowance) + Number(l.silIncentive)],
    ['Gross pay', (l) => Number(l.grossPay)],
    ['SSS', (l) => Number(l.sssEe)],
    ['PhilHealth', (l) => Number(l.philhealthEe)],
    ['Pag-IBIG', (l) => Number(l.pagibigEe)],
    ['Tax', (l) => Number(l.withholdingTax)],
    ['Other deductions', (l) => Number(l.otherDeductions)],
    ['Loans', (l) => Number(l.loanTotal)],
    ['Total deductions', (l) => Number(l.totalDeductions)],
    ['Reimbursements', (l) => Number(l.reimbursements)],
    ['Adjustments', (l) => Number(l.adjustments)],
    ['NET PAY', (l) => Number(l.netPay)],
    ['Signature', () => ''],
  ];
  const lastMoney = cols.length - 1; // NET PAY's column number: money runs from Daily rate to it
  const header = ws.addRow(cols.map(([h]) => h));
  header.font = { bold: true };
  header.alignment = {
    wrapText: true,
    vertical: 'middle',
    horizontal: 'center',
  };
  const first = header.number + 1;
  run.lines.forEach((l, i) => {
    const r = ws.addRow(cols.map(([, get], k) => (k === 0 ? i + 1 : get(l))));
    r.height = 22;
  });
  const last = ws.lastRow!.number;
  const totals = ws.addRow(
    cols.map(([h], k) =>
      k === 2
        ? 'TOTAL'
        : k >= 5 && k <= lastMoney - 1
          ? {
              formula: `SUM(${ws.getColumn(k + 1).letter}${first}:${ws.getColumn(k + 1).letter}${last})`,
            }
          : null,
    ),
  );
  totals.font = { bold: true };
  moneyColumns(ws, 5, lastMoney);
  ws.getColumn(3).width = 30;
  ws.getColumn(4).width = 18;
  ws.getColumn(cols.length).width = 18;
  ws.addRow([]);
  ws.addRow([]);
  const names = ws.addRow([]);
  const positions = ws.addRow([]);
  settings.signatories.forEach((s, i) => {
    const col = 3 + i * 8;
    names.getCell(col).value = s.name;
    names.getCell(col).font = { bold: true };
    positions.getCell(col).value = s.position;
  });
}

/** One month's remittance sheet for an agency (or withholding tax); false when the month has no payroll. */
async function remittanceSheet(
  wb: ExcelJS.Workbook,
  sheet: string,
  q: { month: string; type: z.infer<typeof RemittanceType> },
  showIds: boolean,
  settings: Awaited<ReturnType<typeof getSettings>>,
): Promise<boolean> {
  const periods = await prisma.payrollPeriod.findMany({
    where: { code: { in: [`${q.month}-A`, `${q.month}-B`] } },
    orderBy: { startDate: 'asc' },
  });
  const runs = (await Promise.all(periods.map((p) => reportRun(p.id)))).filter((r) => r !== null);
  if (!runs.length) return false;
  const lines = await prisma.payrollLine.findMany({
    where: { runId: { in: runs.map((r) => r.id) } },
    include: {
      employee: {
        select: {
          id: true,
          employeeNo: true,
          lastName: true,
          firstName: true,
          middleName: true,
          suffix: true,
          sssNoEnc: true,
          philhealthNoEnc: true,
          pagibigNoEnc: true,
          tinEnc: true,
        },
      },
    },
  });
  const id = (enc: string | null) => {
    const plain = cipher.decrypt(enc);
    return showIds ? plain : mask(plain);
  };

  // basic: the month's basic pay over both cut-offs, the base the contributions follow.
  type Row = {
    name: string;
    employeeNo: string | null;
    idNo: string | null;
    basic: number;
    a: number;
    b: number;
    c: number;
    d: number;
  };
  const byEmployee = new Map<number, Row>();
  for (const l of lines) {
    const e = l.employee;
    const idNo = q.type === 'SSS' ? id(e.sssNoEnc) : q.type === 'PHILHEALTH' ? id(e.philhealthNoEnc) : q.type === 'PAGIBIG' ? id(e.pagibigNoEnc) : id(e.tinEnc);
    const row = byEmployee.get(e.id) ?? {
      name: fullName(e),
      employeeNo: e.employeeNo,
      idNo,
      basic: 0,
      a: 0,
      b: 0,
      c: 0,
      d: 0,
    };
    row.basic += Number(l.basicPay);
    if (q.type === 'SSS') {
      row.a += Number(l.sssEe);
      row.b += Number(l.sssEr);
      row.c += Number(l.sssEc);
    } else if (q.type === 'PHILHEALTH') {
      row.a += Number(l.philhealthEe);
      row.b += Number(l.philhealthEr);
    } else if (q.type === 'PAGIBIG') {
      row.a += Number(l.pagibigEe);
      row.b += Number(l.pagibigEr);
    } else {
      const details = l.details as unknown as LineDetails;
      row.a += Number(l.grossPay);
      // A minimum wage earner's whole pay is non-taxable; anyone else's non-taxable allowances are.
      row.b += l.minimumWageEarner ? Number(l.grossPay) : (details.allowances ?? []).filter(isNonTaxableAllowance).reduce((n, a) => n + Number(a.amount), 0);
      row.c += l.minimumWageEarner ? 0 : Number(details.taxableIncome ?? 0);
      row.d += Number(l.withholdingTax);
    }
    byEmployee.set(e.id, row);
  }

  const titles = {
    SSS: 'SSS CONTRIBUTIONS',
    PHILHEALTH: 'PHILHEALTH PREMIUMS',
    PAGIBIG: 'PAG-IBIG CONTRIBUTIONS',
    TAX: 'WITHHOLDING TAX ON COMPENSATION',
  };
  const idLabel = {
    SSS: 'SSS No.',
    PHILHEALTH: 'PhilHealth No.',
    PAGIBIG: 'Pag-IBIG MID No.',
    TAX: 'TIN',
  }[q.type];
  const amountHeads =
    q.type === 'SSS'
      ? ['Employee share', 'Employer share', 'EC', 'Total']
      : q.type === 'TAX'
        ? ['Gross compensation', 'Non-taxable (minimum wage, de minimis)', 'Taxable compensation', 'Tax withheld']
        : ['Employee share', 'Employer share', 'Total'];
  const ws = wb.addWorksheet(sheet);
  const draft = runs.some((r) => r.status === 'DRAFT');
  heading(ws, [
    settings.company.name,
    `${titles[q.type]} — ${q.month}${draft ? ' (includes draft payroll)' : ''}`,
    `Cut-offs: ${periods.map((p) => p.code).join(', ')}${showIds ? '' : ' · ID numbers masked'}`,
  ]);
  const head = ws.addRow(['No.', 'Employee No.', 'Name', idLabel, 'Basic pay (month)', ...amountHeads]);
  head.font = { bold: true };
  const rows = [...byEmployee.values()].sort((x, y) => x.name.localeCompare(y.name));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  rows.forEach((r, i) => {
    const amounts = q.type === 'SSS' ? [r.a, r.b, r.c, r.a + r.b + r.c] : q.type === 'TAX' ? [r.a, r.b, r.c, r.d] : [r.a, r.b, r.a + r.b];
    ws.addRow([i + 1, r.employeeNo, r.name, r.idNo, r2(r.basic), ...amounts.map(r2)]);
  });
  const firstData = head.number + 1;
  const lastData = ws.lastRow!.number;
  const sums = ['Basic pay', ...amountHeads];
  const total = ws.addRow([
    '',
    '',
    'TOTAL',
    '',
    ...sums.map((_, k) => ({
      formula: `SUM(${ws.getColumn(5 + k).letter}${firstData}:${ws.getColumn(5 + k).letter}${lastData})`,
    })),
  ]);
  total.font = { bold: true };
  moneyColumns(ws, 5, 4 + sums.length);
  ws.getColumn(3).width = 30;
  ws.getColumn(4).width = 18;
  return true;
}

export const reportRoutes: FastifyPluginAsync = async (app) => {
  const canExport = requirePermission('reports.export');
  // The bank file carries full account numbers.
  const canExportBank = [canExport, requirePermission('employees.readSensitive')];
  const BocQuery = z.object({
    runId: Id,
    batch: z.coerce.number().int().min(1).max(999).default(1),
    uploadDate: z.iso.date().optional(),
  });

  /** What the BOC payroll file of a run would hold: count, total, file name, and who is left out. */
  app.get('/reports/boc-payroll', { preHandler: canExportBank }, async (req) => {
    const q = BocQuery.parse(req.query);
    const run = await prisma.payrollRun.findUnique({
      where: { id: q.runId },
      include: { period: true },
    });
    if (!run) throw notFound('Payroll run');
    const { bank } = await getSettings(prisma);
    const { credits, skipped } = await bocCredits(run.id);
    return {
      runStatus: run.status,
      creditDate: isoDate(run.period.payDate),
      missingSettings: bocSetupProblems(bank),
      fileName: bank.bocCompanyCode
        ? bocFileName({
            uploadDate: q.uploadDate ?? todayManila(),
            companyCode: bank.bocCompanyCode,
            batch: q.batch,
          })
        : null,
      count: credits.length,
      total: (credits.reduce((n, c) => n + c.centavos, 0) / 100).toFixed(2),
      skipped,
    };
  });

  /** A run's BOC file: what it credits and who it leaves out. Refused until Settings has the bank's details. */
  async function bocFile(query: unknown) {
    const q = BocQuery.parse(query);
    const run = await prisma.payrollRun.findUnique({
      where: { id: q.runId },
      include: { period: true },
    });
    if (!run) throw notFound('Payroll run');
    const settings = await getSettings(prisma);
    const { bank } = settings;
    const missing = bocSetupProblems(bank);
    if (missing.length) throw badRequest(`Enter ${missing.join(' and ')} in Settings first`);
    const { credits, skipped } = await bocCredits(run.id);
    if (!credits.length) throw badRequest('No employee in this payroll can be credited to a BOC account');
    const file = {
      batch: q.batch,
      companyCode: bank.bocCompanyCode,
      uploadDate: q.uploadDate ?? todayManila(),
      creditDate: isoDate(run.period.payDate)!,
      motherAccount: bank.bocMotherAccount,
      companyName: settings.company.name,
      credits,
    };
    const total = (credits.reduce((n, c) => n + c.centavos, 0) / 100).toFixed(2);
    return { run, file, fileName: bocFileName(file), total, skipped };
  }

  /** The BOC payroll upload file of a run, crediting net pay on the period's pay date. */
  app.get('/reports/boc-payroll.txt', { preHandler: canExportBank }, async (req, reply) => {
    const { run, file, fileName, total, skipped } = await bocFile(req.query);
    const text = bocPayrollFile(file);
    await audit(prisma, req, {
      action: 'report.bocPayroll',
      entity: 'payrollRun',
      entityId: run.id,
      after: {
        fileName,
        period: run.period.code,
        runStatus: run.status,
        count: file.credits.length,
        total,
        skipped: skipped.length,
      },
    });
    return reply.header('Content-Type', 'text/plain; charset=us-ascii').header('Content-Disposition', `attachment; filename="${fileName}"`).send(text);
  });

  /**
   * Payroll register of a run, with totals and the signatories of the client's template. Give the run,
   * or a period (its final run, else the latest draft). A client or detachment limits it to the lines
   * paid under them.
   */
  app.get('/reports/payroll-register.xlsx', { preHandler: canExport }, async (req, reply) => {
    const q = ReportFilterQuery.partial().extend({ runId: Id.optional(), periodId: Id.optional() }).parse(req.query);
    // One run, one period, or every computed cut-off of a range or year (a sheet each).
    let runIds: number[];
    if (q.runId) runIds = [q.runId];
    else if (q.periodId) {
      const r = await reportRun(q.periodId);
      if (!r) throw notFound('Payroll of this period');
      runIds = [r.id];
    } else if (q.year || (q.fromPeriodId && q.toPeriodId)) {
      const periods = await resolvePeriods(q);
      runIds = (await Promise.all(periods.map((p) => reportRun(p.id)))).filter((r) => r !== null).map((r) => r.id);
      if (!runIds.length) throw notFound(`Payroll in ${rangeLabel(q, periods)}`);
    } else throw badRequest('Choose the payroll');

    const ofClient = await clientDetachmentIds(q.clientId);
    const filtered = Boolean(q.clientId || q.detachmentId);
    const scope = filtered ? await scopeLabel(q) : null;
    const settings = await getSettings(prisma);
    const wb = new ExcelJS.Workbook();
    const runs = [];
    for (const id of runIds) {
      const loaded = await container.payroll.loadRun(id);
      const run = {
        ...loaded,
        lines: loaded.lines.filter((l) => (!q.detachmentId || l.detachmentId === q.detachmentId) && (!ofClient || (l.detachmentId !== null && ofClient.has(l.detachmentId)))),
      };
      runs.push(run);
      registerSheet(wb, runIds.length > 1 ? run.period.code : 'Register', run, settings, scope);
    }

    // What the cut-offs cost per detachment: gross pay and the employer's contributions.
    const first = runs[0]!.period;
    const last = runs.at(-1)!.period;
    const draft = runs.some((r) => r.status === 'DRAFT');
    const codes = first.code === last.code ? first.code : `${first.code} to ${last.code}`;
    laborCostSheet(
      wb,
      [settings.company.name, `LABOR COST PER DETACHMENT${draft ? ' (DRAFT)' : ''}`, `Cut-off ${isoDate(first.startDate)} to ${isoDate(last.endDate)} (${codes})`],
      runs.flatMap((r) => r.lines),
    );
    return send(reply, wb, `Payroll register ${codes}${draft ? ' DRAFT' : ''}.xlsx`);
  });

  /**
   * Payroll summary of a range of cut-offs or a year: each employee's totals over the range, the totals
   * per cut-off, and labor cost per detachment. Each cut-off uses its final run, else its latest draft.
   */
  app.get('/reports/payroll-summary.xlsx', { preHandler: canExport }, async (req, reply) => {
    const f = ReportFilterQuery.parse(req.query);
    const periods = await resolvePeriods(f);
    const runs = (await Promise.all(periods.map((p) => reportRun(p.id)))).filter((r) => r !== null);
    if (!runs.length) throw notFound(`Payroll for ${rangeLabel(f, periods)}`);
    const lines = await prisma.payrollLine.findMany({
      where: { runId: { in: runs.map((r) => r.id) }, ...lineScope(f) },
      include: {
        employee: {
          select: {
            employeeNo: true,
            lastName: true,
            firstName: true,
            middleName: true,
            suffix: true,
          },
        },
        detachment: {
          select: { name: true, client: { select: { code: true } } },
        },
      },
    });
    const settings = await getSettings(prisma);
    const drafts = runs.filter((r) => r.status === 'DRAFT').length;
    const missing = periods.length - runs.length;
    const scope = await scopeLabel(f);
    const title = (name: string) => [
      settings.company.name,
      `${name} — ${rangeLabel(f, periods)}`,
      [scope, `${runs.length} of ${periods.length} cut-offs computed`, ...(drafts ? [`${drafts} still draft`] : []), ...(missing ? [`${missing} not computed`] : [])].join(' · '),
    ];
    const amounts: Array<[string, (l: (typeof lines)[number]) => number]> = [
      ['Basic pay', (l) => Number(l.basicPay)],
      ['Overtime, night diff. and holiday', (l) => Number(l.overtimePay) + Number(l.nightDiffPay) + Number(l.holidayPay) + Number(l.restDayPay)],
      ['Allowances', (l) => Number(l.allowance) + Number(l.silIncentive)],
      ['Gross pay', (l) => Number(l.grossPay)],
      ['SSS', (l) => Number(l.sssEe)],
      ['PhilHealth', (l) => Number(l.philhealthEe)],
      ['Pag-IBIG', (l) => Number(l.pagibigEe)],
      ['Tax', (l) => Number(l.withholdingTax)],
      ['Other deductions and loans', (l) => Number(l.otherDeductions) + Number(l.loanTotal)],
      ['Total deductions', (l) => Number(l.totalDeductions)],
      ['Net pay', (l) => Number(l.netPay)],
      ['Employer shares', employerShares],
      ['Labor cost', laborCost],
    ];
    const wb = new ExcelJS.Workbook();

    // Per employee: one row each, summed over the range.
    const ws = wb.addWorksheet('Per employee', {
      pageSetup: {
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
      },
    });
    heading(ws, title('PAYROLL SUMMARY'));
    const head = ws.addRow(['No.', 'Employee No.', 'Name', 'Cut-offs', ...amounts.map(([h]) => h)]);
    head.font = { bold: true };
    head.alignment = {
      wrapText: true,
      vertical: 'middle',
      horizontal: 'center',
    };
    const byEmployee = new Map<number, { no: string | null; name: string; cutoffs: number; sums: number[] }>();
    for (const l of lines) {
      const e = byEmployee.get(l.employeeId) ?? {
        no: l.employee.employeeNo,
        name: fullName(l.employee),
        cutoffs: 0,
        sums: amounts.map(() => 0),
      };
      e.cutoffs += 1;
      amounts.forEach(([, get], k) => (e.sums[k]! += get(l)));
      byEmployee.set(l.employeeId, e);
    }
    const people = [...byEmployee.values()].sort((a, b) => a.name.localeCompare(b.name));
    people.forEach((e, i) => ws.addRow([i + 1, e.no, e.name, e.cutoffs, ...e.sums.map(round2)]));
    const firstRow = head.number + 1;
    const lastRow = ws.lastRow!.number;
    const sumRow = (sheet: ExcelJS.Worksheet, fromCol: number, count: number, first: number, last: number) =>
      Array.from({ length: count }, (_, k) => ({
        formula: `SUM(${sheet.getColumn(fromCol + k).letter}${first}:${sheet.getColumn(fromCol + k).letter}${last})`,
      }));
    ws.addRow(['', '', 'TOTAL', '', ...sumRow(ws, 5, amounts.length, firstRow, lastRow)]).font = { bold: true };
    moneyColumns(ws, 5, 4 + amounts.length);
    ws.getColumn(3).width = 30;
    ws.getColumn(4).width = 9;

    // Per cut-off: the trend over the range.
    const pc = wb.addWorksheet('Per cut-off');
    heading(pc, title('PAYROLL PER CUT-OFF'));
    const pcHead = pc.addRow(['Cut-off', 'Pay date', 'Payroll', 'Employees', ...amounts.map(([h]) => h)]);
    pcHead.font = { bold: true };
    pcHead.alignment = {
      wrapText: true,
      vertical: 'middle',
      horizontal: 'center',
    };
    for (const p of periods) {
      const run = runs.find((r) => r.periodId === p.id);
      const of = run ? lines.filter((l) => l.runId === run.id) : [];
      pc.addRow([p.code, isoDate(p.payDate), run ? (run.status === 'FINAL' ? 'Final' : 'Draft') : 'Not computed', of.length, ...amounts.map(([, get]) => round2(of.reduce((t, l) => t + get(l), 0)))]);
    }
    pc.addRow(['TOTAL', '', '', '', ...sumRow(pc, 5, amounts.length, pcHead.number + 1, pc.lastRow!.number)]).font = { bold: true };
    moneyColumns(pc, 5, 4 + amounts.length);
    pc.getColumn(1).width = 12;
    pc.getColumn(2).width = 12;
    pc.getColumn(3).width = 13;

    laborCostSheet(wb, title('LABOR COST PER DETACHMENT'), lines);
    return send(reply, wb, `Payroll summary ${rangeLabel(f, periods)}.xlsx`);
  });

  /**
   * Monthly government remittance for SSS, PhilHealth, Pag-IBIG, or withholding tax: employee and
   * employer shares from both cut-offs of the month. ID numbers show in full only to users allowed
   * to see them.
   */
  app.get('/reports/remittance.xlsx', { preHandler: canExport }, async (req, reply) => {
    const q = ReportFilterQuery.partial()
      .extend({
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional(),
        type: RemittanceType,
      })
      .parse(req.query);
    // One month, or every month of a range or year (a sheet each).
    let months: string[];
    if (q.month) months = [q.month];
    else if (q.year || (q.fromPeriodId && q.toPeriodId)) months = [...new Set((await resolvePeriods(q)).map((p) => p.code.slice(0, 7)))].sort();
    else throw badRequest('Choose the month');
    const showIds = hasPermission(req.user!.role, 'employees.readSensitive');
    const settings = await getSettings(prisma);
    const wb = new ExcelJS.Workbook();
    const done: string[] = [];
    for (const month of months) {
      if (await remittanceSheet(wb, months.length > 1 ? month : q.type, { month, type: q.type }, showIds, settings)) done.push(month);
    }
    if (!done.length) throw notFound(`Payroll for ${months.length > 1 ? `${months[0]} to ${months.at(-1)}` : months[0]}`);
    const label = done.length > 1 ? `${done[0]} to ${done.at(-1)}` : done[0];
    return send(reply, wb, `${q.type} ${label}.xlsx`);
  });

  /** The employee list, with the licenses that have expired or expire within 3 months highlighted. */
  app.get('/reports/employees.xlsx', { preHandler: canExport }, async (req, reply) => {
    const q = z
      .object({
        status: EmploymentStatus.optional(),
        clientId: Id.optional(),
        detachmentId: Id.optional(),
      })
      .parse(req.query);
    const employees = await prisma.employee.findMany({
      where: employeeScope(q),
      include: employeeInclude,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const settings = await getSettings(prisma);
    const today = todayManila();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Employees');
    heading(ws, [
      settings.company.name,
      `EMPLOYEE LIST — as of ${today}`,
      [q.status ? EMPLOYMENT_STATUS_LABELS[q.status] : 'All statuses', await scopeLabel(q)].join(' · '),
      `Highlighted: license expired (red) or expiring within ${LICENSE_WARNING_MONTHS} months (yellow)`,
    ]);
    const head = ws.addRow(['No.', 'Employee ID', 'Name', 'Position', 'Client', 'Detachment', 'Date hired', 'Status', 'Marital status', 'License No.', 'License expiry', 'License']);
    head.font = { bold: true };
    // Dates as Excel shows them: the calendar day, not a UTC time.
    const date = (d: Date | null) => (d ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : null);
    const fills = { EXPIRED: 'FFFFC7CE', EXPIRING: 'FFFFEB9C' } as const;
    employees.forEach((e, i) => {
      const a = e.assignments[0];
      const alert = licenseAlert(isoDate(e.licenseExpiry), today);
      const r = ws.addRow([
        i + 1,
        e.employeeNo,
        fullName(e),
        e.position.name,
        a?.detachment.client.code ?? '',
        a?.detachment.name ?? '',
        date(e.dateHired),
        EMPLOYMENT_STATUS_LABELS[e.status],
        e.maritalStatus ? MARITAL_STATUS_LABELS[e.maritalStatus] : '',
        e.licenseNo ?? '',
        date(e.licenseExpiry),
        alert === 'EXPIRED' ? 'Expired' : alert === 'EXPIRING' ? 'Expiring' : '',
      ]);
      if (alert)
        r.eachCell(
          { includeEmpty: true },
          (c) =>
            (c.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: fills[alert] },
            }),
        );
    });
    for (const c of [7, 11]) ws.getColumn(c).numFmt = 'yyyy-mm-dd';
    [5, 14, 32, 22, 10, 26, 12, 12, 14, 16, 13, 10].forEach((w, k) => (ws.getColumn(k + 1).width = w));
    return send(reply, wb, `Employee list ${today}.xlsx`);
  });

  /**
   * Billing summary: every statement with its hours per category and amounts. Give one period, or the
   * dashboard's range or year; a client or detachment limits it to their statements.
   */
  app.get('/reports/billing-summary.xlsx', { preHandler: canExport }, async (req, reply) => {
    const f = ReportFilterQuery.extend({ periodId: Id.optional() }).parse(req.query);
    const periods = f.periodId ? await prisma.payrollPeriod.findMany({ where: { id: f.periodId } }) : await resolvePeriods(f);
    if (f.periodId && !periods.length) throw notFound('Payroll period');
    const statements = await prisma.billingStatement.findMany({
      where: {
        periodId: { in: periods.map((p) => p.id) },
        status: { not: 'VOID' },
        clientId: f.clientId,
        detachmentId: f.detachmentId,
      },
      include: statementWithLines,
      orderBy: [{ period: { startDate: 'asc' } }, { client: { name: 'asc' } }, { detachment: { name: 'asc' } }],
    });
    const settings = await getSettings(prisma);
    const many = periods.length > 1;
    const range = f.periodId ? periods[0]!.code : rangeLabel(f, periods);
    const cats = HourCategory.options.filter((c) => statements.some((s) => s.lines.some((l) => l.category === c)));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Billing summary');
    heading(ws, [
      settings.company.name,
      `BILLING SUMMARY — ${range}`,
      [many ? `${periods.length} cut-offs` : `${isoDate(periods[0]?.startDate ?? null)} to ${isoDate(periods[0]?.endDate ?? null)}`, await scopeLabel(f)].join(' · '),
    ]);
    // A range gets a Cut-off column first; the money columns shift right by it.
    const lead = many ? 1 : 0;
    const head = ws.addRow([
      ...(many ? ['Cut-off'] : []),
      'Client',
      'Detachment',
      'Statement No.',
      'Status',
      ...cats.map((c) => `${HOUR_CATEGORY_INFO[c].label} hrs`),
      'Wages',
      'Agency fee',
      'VAT',
      'Adjustments',
      'Total',
    ]);
    head.font = { bold: true };
    for (const s of statements) {
      ws.addRow([
        ...(many ? [s.period.code] : []),
        `${s.client.code} — ${s.client.name}`,
        s.detachment?.name ?? '',
        s.statementNo ?? '',
        s.status === 'DRAFT' ? 'Draft' : 'Issued',
        ...cats.map((c) => Math.round(s.lines.filter((l) => l.category === c).reduce((n, l) => n + Number(l.confirmedHours), 0) * 100) / 100),
        Number(s.wagesTotal),
        Number(s.agencyFeeTotal),
        Number(s.vatAmount),
        Number(s.adjustments),
        Number(s.totalAmount),
      ]);
    }
    const firstData = head.number + 1;
    const lastData = ws.lastRow!.number;
    const sumCols = cats.length + 5;
    const from = 5 + lead; // first summed column: the first hours column
    const total = ws.addRow([
      'TOTAL',
      ...Array.from({ length: 3 + lead }, () => ''),
      ...Array.from({ length: sumCols }, (_, k) => ({
        formula: `SUM(${ws.getColumn(from + k).letter}${firstData}:${ws.getColumn(from + k).letter}${lastData})`,
      })),
    ]);
    total.font = { bold: true };
    moneyColumns(ws, from + cats.length, from - 1 + sumCols);
    if (many) ws.getColumn(1).width = 12;
    ws.getColumn(1 + lead).width = 32;
    ws.getColumn(2 + lead).width = 22;
    ws.getColumn(3 + lead).width = 16;
    // Then every detachment's guards, one sheet each, in the statement's SSP layout.
    for (const s of statements) {
      addStatementSheet(wb, statementExport(s, settings), [...(many ? [s.period.code] : []), s.detachment?.name ?? s.client.code].join(' '));
    }
    return send(reply, wb, `Billing summary ${range}.xlsx`);
  });
};
