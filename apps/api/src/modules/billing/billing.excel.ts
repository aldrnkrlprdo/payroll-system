import { HOUR_CATEGORY_INFO, HourCategory, workDayCategory, type Signatory, type StatementAddOn } from '@payroll/shared';
import ExcelJS from 'exceljs';

// A billing statement in the layout of the client's "Billing Summary for Security Service
// Providers" template: rendered hours, confirmed hours, then wages, agency fee and total per guard.

export interface StatementExport {
  company: { name: string; typeOfBusiness: string };
  statementNo: string | null;
  status: string;
  chargedTo: string;
  periodLabel: string;
  statementDate: string;
  dueDate: string;
  vatRate: string;
  totals: { wagesTotal: string; agencyFeeTotal: string; vatAmount: string; adjustments: string; totalAmount: string };
  deductions: Array<{ name: string; amount: string }>;
  /** The add-on rates the statement applied. */
  addOns: StatementAddOn[];
  guards: Array<{
    name: string;
    position: string;
    lines: Array<{ category: HourCategory; rendered: string; confirmed: string; wageRate: string; agencyFeeRate: string; wages: string; agencyFee: string }>;
  }>;
  signatories: Signatory[];
}

const MONEY = '#,##0.00';
const BOLD = { bold: true };
const FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6E3DD' } };
// The hourly rate block stands out from the hours and amounts around it.
const RATE_HEAD_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE699' } };
const RATE_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
const n = (v: string) => Number(v);

export async function buildStatementWorkbook(s: StatementExport): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = s.company.name;
  addStatementSheet(wb, s, 'Billing');
  hoursSummarySheet(wb, s);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * A sheet name Excel accepts: at most 31 characters, none of []:*?/\, and not one already in the
 * workbook (names compare without case).
 */
export function uniqueSheetName(wb: ExcelJS.Workbook, wanted: string): string {
  const base = wanted.replace(/[[\]:*?/\\]/g, '-').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet';
  const taken = new Set(wb.worksheets.map((w) => w.name.toLowerCase()));
  let name = base;
  for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${base.slice(0, 31 - ` (${k})`.length)} (${k})`;
  return name;
}

/** The statement's sheet in the SSP layout: every guard of the detachment with their hours and amounts. */
export function addStatementSheet(wb: ExcelJS.Workbook, s: StatementExport, sheetName: string) {
  const ws = wb.addWorksheet(uniqueSheetName(wb, sheetName), { views: [{ state: 'frozen', xSplit: 2, ySplit: 10 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });

  // Only the categories this statement uses, in the template's order.
  const cats = HourCategory.options.filter((c) => s.guards.some((g) => g.lines.some((l) => l.category === c)));
  const label = (c: HourCategory) => HOUR_CATEGORY_INFO[c].label;
  // Name, position | rendered per category + total | confirmed per category + total | wage and fee rate per category | wages, fee, total.
  const renderedCol = 3;
  const confirmedCol = renderedCol + cats.length + 1;
  const rateCol = confirmedCol + cats.length + 1;
  const amountCol = rateCol + cats.length * 2;
  const width = amountCol + 2;

  ws.getCell(1, 1).value = 'Billing Summary for Security Service Providers (SSP)';
  ws.getCell(1, 1).font = { bold: true, size: 13 };
  const info: Array<[string, string, string, string]> = [
    ['Type of Business:', s.company.typeOfBusiness, 'Date Prepared:', s.statementDate],
    ['Name of Company:', s.company.name, 'Billing Invoice Number:', s.statementNo ?? `(${s.status.toLowerCase()})`],
    ['Charged to BU/Branch:', s.chargedTo, 'Billing Period:', s.periodLabel],
    ['', '', 'Due Date:', s.dueDate],
  ];
  info.forEach(([a, b, c, dd], i) => {
    const r = ws.getRow(3 + i);
    r.getCell(1).value = a;
    r.getCell(1).font = BOLD;
    r.getCell(2).value = b;
    r.getCell(width - 2).value = c;
    r.getCell(width - 2).font = BOLD;
    r.getCell(width).value = dd;
  });

  // Header rows 8-10: the group, then the category, then WAGES / AGENCY FEE under each rate.
  const merge = (r1: number, c1: number, r2: number, c2: number, value: string) => {
    if (r1 !== r2 || c1 !== c2) ws.mergeCells(r1, c1, r2, c2);
    ws.getCell(r1, c1).value = value;
  };
  merge(8, 1, 10, 1, 'NAME');
  merge(8, 2, 10, 2, 'POSITION');
  for (const [from, title] of [[renderedCol, 'TOTAL RENDERED HOURS'], [confirmedCol, 'TOTAL CONFIRMED HOURS']] as const) {
    merge(8, from, 8, from + cats.length, title);
    cats.forEach((c, i) => merge(9, from + i, 10, from + i, label(c)));
    merge(9, from + cats.length, 10, from + cats.length, 'TOTAL');
  }
  if (cats.length) merge(8, rateCol, 8, amountCol - 1, 'HOURLY RATE');
  cats.forEach((c, i) => {
    merge(9, rateCol + i * 2, 9, rateCol + i * 2 + 1, label(c));
    ws.getCell(10, rateCol + i * 2).value = 'WAGES';
    ws.getCell(10, rateCol + i * 2 + 1).value = 'AGENCY FEE';
  });
  merge(8, amountCol, 8, amountCol + 2, 'AMOUNT');
  ['WAGES', 'AGENCY FEE', 'TOTAL'].forEach((t, i) => merge(9, amountCol + i, 10, amountCol + i, t));
  for (let r = 8; r <= 10; r++) {
    const row = ws.getRow(r);
    row.font = BOLD;
    row.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    for (let c = 1; c <= width; c++) row.getCell(c).fill = c >= rateCol && c < amountCol ? RATE_HEAD_FILL : FILL;
  }

  // One row per guard: hours, the hourly rates billed for each category the guard worked, then the amounts.
  let rowNo = 11;
  for (const g of s.guards) {
    const r = ws.getRow(rowNo++);
    r.getCell(1).value = g.name;
    r.getCell(2).value = g.position;
    const by = new Map(g.lines.map((l) => [l.category, l]));
    for (const [from, field] of [[renderedCol, 'rendered'], [confirmedCol, 'confirmed']] as const) {
      let total = 0;
      cats.forEach((cat, i) => {
        const v = n(by.get(cat)?.[field] ?? '0');
        total += v;
        r.getCell(from + i).value = v;
      });
      r.getCell(from + cats.length).value = Math.round(total * 100) / 100;
    }
    cats.forEach((cat, i) => {
      const l = by.get(cat);
      for (const [k, v] of [[0, l?.wageRate], [1, l?.agencyFeeRate]] as const) {
        const cell = r.getCell(rateCol + i * 2 + k);
        if (v !== undefined) cell.value = n(v);
        cell.numFmt = MONEY;
        cell.fill = RATE_FILL;
      }
    });
    const wages = g.lines.reduce((x, l) => x + Math.round(n(l.wages) * 100), 0) / 100;
    const fee = g.lines.reduce((x, l) => x + Math.round(n(l.agencyFee) * 100), 0) / 100;
    r.getCell(amountCol).value = wages;
    r.getCell(amountCol + 1).value = fee;
    r.getCell(amountCol + 2).value = Math.round((wages + fee) * 100) / 100;
    for (let k = amountCol; k <= amountCol + 2; k++) r.getCell(k).numFmt = MONEY;
  }

  // Totals.
  const sum = (field: 'rendered' | 'confirmed', cat: HourCategory) =>
    Math.round(s.guards.reduce((x, g) => x + n(g.lines.find((l) => l.category === cat)?.[field] ?? '0') * 100, 0)) / 100;
  const tr = ws.getRow(rowNo++);
  tr.getCell(1).value = 'TOTAL NO. OF HOURS';
  tr.font = BOLD;
  for (const [from, field] of [[renderedCol, 'rendered'], [confirmedCol, 'confirmed']] as const) {
    let total = 0;
    cats.forEach((cat, i) => {
      const v = sum(field, cat);
      total += v;
      tr.getCell(from + i).value = v;
    });
    tr.getCell(from + cats.length).value = Math.round(total * 100) / 100;
  }
  tr.getCell(amountCol).value = n(s.totals.wagesTotal);
  tr.getCell(amountCol + 1).value = n(s.totals.agencyFeeTotal);
  tr.getCell(amountCol + 2).value = Math.round((n(s.totals.wagesTotal) + n(s.totals.agencyFeeTotal)) * 100) / 100;
  for (let k = amountCol; k <= amountCol + 2; k++) tr.getCell(k).numFmt = MONEY;
  for (let c = 1; c <= width; c++) tr.getCell(c).border = { top: { style: 'thin' } };

  const summary: Array<[string, string]> = [];
  const pct = (a: StatementAddOn) => `${Number(a.percent)}%`;
  for (const a of s.addOns.filter((x) => x.appliesTo === 'AMOUNT')) summary.push([`${a.type === 'ADD' ? 'Add' : 'Less'}: ${a.name} (${pct(a)})`, a.amount]);
  if (n(s.totals.adjustments)) summary.push(['Adjustments', s.totals.adjustments]);
  summary.push([`Plus: ${Math.round(n(s.vatRate) * 100)}% VAT on Agency Fee`, s.totals.vatAmount]);
  for (const x of s.deductions) summary.push([`Less: ${x.name}`, `-${x.amount}`]);
  summary.push(['Total Amount Due', s.totals.totalAmount]);
  for (const [text, value] of summary) {
    const r = ws.getRow(rowNo++);
    r.getCell(width - 2).value = text;
    r.getCell(width - 2).font = BOLD;
    r.getCell(width).value = n(value);
    r.getCell(width).numFmt = MONEY;
    r.getCell(width).font = BOLD;
  }

  // Signatures.
  rowNo += 2;
  const sig = ws.getRow(rowNo);
  sig.getCell(1).value = 'PREPARED BY / DATE:';
  sig.getCell(4).value = 'APPROVED BY / DATE:';
  sig.font = BOLD;
  s.signatories.slice(0, 2).forEach((p, i) => {
    ws.getRow(rowNo + 3).getCell(1 + i * 3).value = p.name;
    ws.getRow(rowNo + 4).getCell(1 + i * 3).value = p.position;
  });

  ws.getColumn(1).width = 32;
  ws.getColumn(2).width = 14;
  for (let k = 3; k <= width; k++) ws.getColumn(k).width = 11;
  return ws;
}

/** The hours summary's columns: the 24 hour codes folded into five. */
export const HOURS_GROUPS = ['REGULAR WORK', 'REGULAR OT', 'NS', 'NS-OT', 'HOLIDAYS'] as const;
export type HoursGroup = (typeof HOURS_GROUPS)[number];

/** The summary column an hour category falls in. A rest day counts as a regular day; every holiday hour, day or night, regular or OT, is a holiday hour. */
export function hoursGroup(category: HourCategory): HoursGroup {
  const info = HOUR_CATEGORY_INFO[workDayCategory(category)];
  if (info.dayType !== 'REGULAR') return 'HOLIDAYS';
  if (info.night) return info.overtime ? 'NS-OT' : 'NS';
  return info.overtime ? 'REGULAR OT' : 'REGULAR WORK';
}

/** Rendered hours per guard in the five summary columns, with a total per guard and for the detachment. */
function hoursSummarySheet(wb: ExcelJS.Workbook, s: StatementExport) {
  const ws = wb.addWorksheet('Hours summary', { views: [{ state: 'frozen', xSplit: 2, ySplit: 6 }], pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const width = 2 + HOURS_GROUPS.length + 1;
  const round = (v: number) => Math.round(v * 100) / 100;

  ws.getCell(1, 1).value = 'Rendered Hours Summary';
  ws.getCell(1, 1).font = { bold: true, size: 13 };
  ws.getCell(2, 1).value = 'Detachment / BU:';
  ws.getCell(2, 1).font = BOLD;
  ws.getCell(2, 2).value = s.chargedTo;
  ws.getCell(3, 1).value = 'Billing Period:';
  ws.getCell(3, 1).font = BOLD;
  ws.getCell(3, 2).value = s.periodLabel;
  ws.getCell(4, 1).value = 'Billing Invoice Number:';
  ws.getCell(4, 1).font = BOLD;
  ws.getCell(4, 2).value = s.statementNo ?? `(${s.status.toLowerCase()})`;

  const head = ws.getRow(6);
  head.values = ['NAME', 'POSITION', ...HOURS_GROUPS, 'TOTAL'];
  head.font = BOLD;
  head.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  for (let c = 1; c <= width; c++) head.getCell(c).fill = FILL;

  const totals = HOURS_GROUPS.map(() => 0);
  let rowNo = 7;
  for (const g of s.guards) {
    const hours = HOURS_GROUPS.map(() => 0);
    for (const l of g.lines) hours[HOURS_GROUPS.indexOf(hoursGroup(l.category))]! += n(l.rendered);
    hours.forEach((h, i) => (totals[i]! += h));
    ws.getRow(rowNo++).values = [g.name, g.position, ...hours.map(round), round(hours.reduce((a, b) => a + b, 0))];
  }
  const tr = ws.getRow(rowNo);
  tr.values = ['TOTAL NO. OF HOURS', `${s.guards.length} ${s.guards.length === 1 ? 'guard' : 'guards'}`, ...totals.map(round), round(totals.reduce((a, b) => a + b, 0))];
  tr.font = BOLD;
  for (let c = 1; c <= width; c++) tr.getCell(c).border = { top: { style: 'thin' } };

  ws.getColumn(1).width = 32;
  ws.getColumn(2).width = 14;
  for (let k = 3; k <= width; k++) {
    ws.getColumn(k).width = 13;
    ws.getColumn(k).numFmt = '#,##0.00';
  }
}
