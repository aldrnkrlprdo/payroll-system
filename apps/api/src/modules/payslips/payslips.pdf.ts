import { allowanceLabel, HourCategory, hourCategoryName, isDeductionLine, loanName, type AllowanceLine, type GovAgency } from '@payroll/shared';
import PdfPrinter from 'pdfmake';
import type { Content, ContentStack, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces';
import type { SssParts } from '../payroll/payroll.sss.js';
import { LOGO_PNG } from './payslips.logo.js';

// Payslip PDFs, two per A4 page. Built-in Helvetica keeps the server free of font files; it has
// no peso sign, so amounts print as plain numbers.

const printer = new PdfPrinter({
  Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
});

export interface PayslipData {
  company: string;
  companyAddress: string;
  period: { code: string; startDate: string; endDate: string; payDate: string };
  employee: { name: string; employeeNo: string | null; position: string; detachment: string | null };
  dailyRate: string;
  categories: Partial<Record<HourCategory, { hours: string; amount: string; nightDiff: string }>>;
  leaveDays: string;
  /** Each allowance paid and deduction taken (see lineAllowances). */
  allowances: readonly AllowanceLine[];
  amounts: {
    leavePay: string;
    nightDiffPay: string;
    grossPay: string;
    sssEe: string;
    philhealthEe: string;
    pagibigEe: string;
    withholdingTax: string;
    totalDeductions: string;
    reimbursements: string;
    adjustments: string;
    netPay: string;
  };
  /** Loans deducted this cut-off, with the balance left after it when the total loan amount is on record. */
  loans: Array<{ agency: GovAgency; type: string; amount: string; balance: string | null }>;
  /** The employer's contributions this cut-off, paid on top of the employee's pay (SSS includes EC). */
  employerShares: { sss: string; philhealth: string; pagibig: string };
  /** SSS by part (regular, MPF, EC); null when the line could not be split. */
  sss: SssParts | null;
  /**
   * Year to date, this payslip included: the employee's gross pay, contributions and tax, and the
   * employer's contributions (SSS with EC), over the cut-offs paid in the pay date's year.
   */
  ytd: {
    year: string;
    employee: { grossPay: string; sss: string; philhealth: string; pagibig: string; withholdingTax: string };
    employer: { sss: string; philhealth: string; pagibig: string };
  };
  draft: boolean;
}

/** Height of the logo in the payslip header, in points. */
const LOGO_SIZE = 24;

const num = (v: string | number) => Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

const row = (label: string, amount: string): TableCell[] => [{ text: label }, { text: num(amount), alignment: 'right' }];
/** Adds amounts to the centavo. */
const sum = (...values: string[]) => (values.reduce((n, v) => n + Math.round(Number(v) * 100), 0) / 100).toFixed(2);
const totalRow = (label: string, amount: string): TableCell[] => [
  { text: label, bold: true },
  { text: num(amount), alignment: 'right', bold: true },
];

/** Payslip tables: light rules between rows, a shaded header. */
const TABLE_LAYOUT = { hLineWidth: () => 0.5, vLineWidth: () => 0, hLineColor: () => '#cccccc', paddingTop: () => 2, paddingBottom: () => 2 };
const HEADER_FILL = '#eeeeee';

function moneyTable(title: string, rows: TableCell[][]): Content {
  return {
    table: {
      widths: ['*', 58],
      headerRows: 1,
      body: [
        [
          { text: title, bold: true, fillColor: HEADER_FILL },
          { text: 'Amount', bold: true, alignment: 'right', fillColor: HEADER_FILL },
        ],
        ...rows,
      ],
    },
    layout: TABLE_LAYOUT,
  };
}

function payslip(p: PayslipData): ContentStack {
  const a = p.amounts;
  const earnings: TableCell[][] = HourCategory.options
    .filter((cat) => p.categories[cat])
    .map((cat) => [cat, p.categories[cat]!] as const)
    .map(([cat, c]) =>
    // On the payslip, regular-day hours read as basic pay, e.g. "Basic pay, overtime".
    row(hourCategoryName(cat as HourCategory).replace(/^Regular day/, 'Basic pay'), c.amount),
  );
  if (Number(a.leavePay)) earnings.push(row(`Paid leave (${Number(p.leaveDays)} days)`, a.leavePay));
  if (Number(a.nightDiffPay)) earnings.push(row('Night differential', a.nightDiffPay));
  const allowanceRow = (x: AllowanceLine) => row(allowanceLabel(x), x.amount);
  earnings.push(...p.allowances.filter((x) => !isDeductionLine(x)).map(allowanceRow));
  earnings.push(totalRow('Gross pay', a.grossPay));

  // SSS by part when known: the regular contribution and the MPF (WISP) savings.
  const ee = p.sss?.eeRegular != null ? { regular: p.sss.eeRegular, mpf: p.sss.eeMpf ?? '0' } : null;
  const sssRows = ee ? [row('SSS Premium', ee.regular), ...(Number(ee.mpf) ? [row('SSS MPF (WISP)', ee.mpf)] : [])] : [row('SSS', a.sssEe)];
  const deductions: TableCell[][] = [
    ...sssRows,
    row('PhilHealth', a.philhealthEe),
    row('Pag-IBIG', a.pagibigEe),
    ...(Number(a.withholdingTax) ? [row('Withholding tax', a.withholdingTax)] : []),
    ...p.allowances.filter(isDeductionLine).map(allowanceRow),
    ...p.loans.map((l) => row(`${loanName(l.agency, l.type)}${l.balance ? ` (Bal. ${num(l.balance)})` : ''}`, l.amount)),
    totalRow('Total deductions', a.totalDeductions),
  ];
  const er = p.employerShares;
  const employer: TableCell[][] = [
    ...(p.sss
      ? [row('SSS Premium', p.sss.erRegular), ...(Number(p.sss.erMpf) ? [row('SSS MPF (WISP)', p.sss.erMpf)] : []), row('SSS EC', p.sss.ec)]
      : [row('SSS (incl. EC)', er.sss)]),
    row('PhilHealth', er.philhealth),
    row('Pag-IBIG', er.pagibig),
    totalRow('Total employer shares', sum(er.sss, er.philhealth, er.pagibig)),
  ];
  const y = p.ytd;
  const employeeYtd: TableCell[][] = [
    row('Gross pay', y.employee.grossPay),
    row('SSS', y.employee.sss),
    row('PhilHealth', y.employee.philhealth),
    row('Pag-IBIG', y.employee.pagibig),
    row('Withholding tax', y.employee.withholdingTax),
  ];
  const employerYtd: TableCell[][] = [
    row('SSS (incl. EC)', y.employer.sss),
    row('PhilHealth', y.employer.philhealth),
    row('Pag-IBIG', y.employer.pagibig),
    totalRow('Total employer shares', sum(y.employer.sss, y.employer.philhealth, y.employer.pagibig)),
  ];
  const extras: TableCell[][] = [
    ...(Number(a.reimbursements) ? [row('Reimbursements', a.reimbursements)] : []),
    ...(Number(a.adjustments) ? [row('Adjustments', a.adjustments)] : []),
  ];

  return {
    stack: [
      {
        // pdfmake has no vertical alignment in columns: the text's top margin centres it on the
        // logo (an 11pt line is about 13pt high; with the address under it, about 22pt).
        columns: [
          { image: LOGO_PNG, width: LOGO_SIZE, height: LOGO_SIZE },
          {
            width: '*',
            margin: [6, (p.companyAddress ? (LOGO_SIZE - 22) / 2 : (LOGO_SIZE - 13) / 2) + 2, 0, 0],
            stack: [{ text: p.company, bold: true, fontSize: 11 }, ...(p.companyAddress ? [{ text: p.companyAddress, fontSize: 7.5, color: '#555555' }] : [])],
          },
          { width: 'auto', margin: [0, (LOGO_SIZE - 13) / 2 + 2, 0, 0], text: p.draft ? 'PAYSLIP (DRAFT)' : 'PAYSLIP', bold: true, alignment: 'right', fontSize: 11 },
        ],
        columnGap: 0,
      },
      {
        text: `Cut-off ${longDate(p.period.startDate)} to ${longDate(p.period.endDate)} (${p.period.code}) · Pay date ${longDate(p.period.payDate)}`,
        fontSize: 8,
        color: '#555555',
        margin: [0, 4, 0, 6],
      },
      {
        columns: [
          { width: '*', stack: [{ text: p.employee.name, bold: true }, { text: `${p.employee.employeeNo ?? 'No employee no.'} · ${p.employee.position}` }] },
          { width: 'auto', stack: [{ text: p.employee.detachment ?? '', alignment: 'right' }, { text: `Daily rate ${num(p.dailyRate)}`, alignment: 'right' }] },
        ],
        margin: [0, 0, 0, 6],
      },
      {
        columns: [
          { width: '*', stack: [moneyTable('Earnings', earnings)] },
          { width: 12, text: '' },
          { width: '*', stack: [moneyTable('Deductions', deductions), ...(extras.length ? [{ text: ' ', fontSize: 4 }, moneyTable('Added to net pay', extras)] : [])] },
        ],
      },
      {
        columns: [
          { width: '*', stack: [moneyTable('Employer shares', employer)] },
          { width: 12, text: '' },
          { width: '*', stack: [moneyTable(`Employee YTD (${p.ytd.year})`, employeeYtd)] },
          { width: 12, text: '' },
          { width: '*', stack: [moneyTable(`Employer YTD (${p.ytd.year})`, employerYtd)] },
        ],
        margin: [0, 6, 0, 0],
      },
      {
        columns: [
          { text: 'Received by: ______________________________', margin: [0, 14, 0, 0] },
          { text: `NET PAY  ${num(a.netPay)}`, bold: true, fontSize: 12, alignment: 'right', margin: [0, 10, 0, 0] },
        ],
      },
    ],
  };
}

/** Payslips two per page, with a cut line between them. */
export function payslipDocument(slips: readonly PayslipData[]): TDocumentDefinitions {
  const content: Content[] = [];
  slips.forEach((p, i) => {
    if (i % 2 === 1) {
      content.push({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: 535, y2: 0, dash: { length: 4 }, lineWidth: 0.5, lineColor: '#999999' }], margin: [0, 18, 0, 18] });
    }
    content.push({ ...payslip(p), ...(i > 0 && i % 2 === 0 ? { pageBreak: 'before' as const } : {}), unbreakable: true });
  });
  return {
    pageSize: 'A4',
    pageMargins: [30, 30, 30, 30],
    defaultStyle: { font: 'Helvetica', fontSize: 8.5 },
    content: content.length ? content : [{ text: 'No payslips.' }],
    info: { title: slips.length === 1 ? `Payslip ${slips[0]!.employee.name} ${slips[0]!.period.code}` : 'Payslips' },
  };
}

export function renderPdf(doc: TDocumentDefinitions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = printer.createPdfKitDocument(doc);
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.end();
  });
}
