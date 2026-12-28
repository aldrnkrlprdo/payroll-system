import type ExcelJS from 'exceljs';
import { isoDate } from '../../shared/format.js';
import type { getSettings } from '../../shared/settings.js';
import type { PayrollService } from '../payroll/payroll.service.js';
import { fullName } from '../employees/employees.domain.js';
import type { LineDetails } from '../payroll/payroll.compute.js';
import { laborCostByDetachment } from './reports.cost.js';

// Worksheet builders the Excel reports share. Pure: they lay out what they are given.

export const MONEY = '#,##0.00';

/** Title lines at the top of a sheet. */
export function heading(ws: ExcelJS.Worksheet, lines: string[]) {
  lines.forEach((text, i) => {
    const r = ws.addRow([text]);
    if (i === 0) r.font = { bold: true, size: 12 };
    if (i === 1) r.font = { bold: true };
  });
  ws.addRow([]);
}

export function moneyColumns(ws: ExcelJS.Worksheet, from: number, to: number) {
  for (let c = from; c <= to; c++) {
    ws.getColumn(c).numFmt = MONEY;
    ws.getColumn(c).width = 13;
  }
}

/** A labor cost sheet: gross pay and employer shares per client and detachment, with totals. */
export function laborCostSheet(wb: ExcelJS.Workbook, title: string[], lines: Parameters<typeof laborCostByDetachment>[0]) {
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

/** One run's payroll register sheet, with totals and the signatories. */
export function registerSheet(wb: ExcelJS.Workbook, name: string, run: Awaited<ReturnType<PayrollService["loadRun"]>>, settings: Awaited<ReturnType<typeof getSettings>>, scope: string | null) {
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
