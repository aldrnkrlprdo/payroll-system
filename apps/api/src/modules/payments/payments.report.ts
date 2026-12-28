import { AGING_BUCKET_LABELS, AgingBucket, COLLECTION_STATUS_LABELS } from '@payroll/shared';
import ExcelJS from 'exceljs';
import { agingByDetachment, type Receivable } from './payments.aging.js';

/** Collection report: every open statement with its aging, plus a summary per detachment and bucket. */
export async function buildCollectionReport(companyName: string, asOf: string, rows: readonly Receivable[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = companyName;
  const MONEY = '#,##0.00';

  const summary = wb.addWorksheet('Aging summary');
  summary.addRow([companyName]).font = { bold: true, size: 12 };
  summary.addRow([`Collection report as of ${asOf}`]);
  summary.addRow([]);
  const head = summary.addRow(['Client', 'Detachment / store', 'SOA', ...AgingBucket.options.map((b) => AGING_BUCKET_LABELS[b]), 'Total outstanding']);
  head.font = { bold: true };
  const aging = agingByDetachment(rows);
  for (const c of aging) {
    const r = summary.addRow([`${c.code} — ${c.name}`, c.detachment ?? '', '', ...AgingBucket.options.map((b) => Number(c.buckets[b])), Number(c.total)]);
    r.font = { bold: true };
    for (let k = 4; k <= AgingBucket.options.length + 4; k++) r.getCell(k).numFmt = MONEY;
    // Each SOA under its detachment, its balance in its bucket.
    for (const s of c.statements) {
      const sr = summary.addRow(['', '', `${s.statementNo ?? ''} (${s.period})`, ...AgingBucket.options.map((b) => (b === s.bucket ? Number(s.balance) : null)), Number(s.balance)]);
      for (let k = 4; k <= AgingBucket.options.length + 4; k++) sr.getCell(k).numFmt = MONEY;
    }
  }
  const totalRow = summary.addRow([
    'TOTAL',
    '',
    '',
    ...AgingBucket.options.map((b) => aging.reduce((n, c) => n + Number(c.buckets[b]), 0)),
    aging.reduce((n, c) => n + Number(c.total), 0),
  ]);
  totalRow.font = { bold: true };
  for (let k = 4; k <= AgingBucket.options.length + 4; k++) totalRow.getCell(k).numFmt = MONEY;
  summary.getColumn(1).width = 36;
  summary.getColumn(2).width = 28;
  summary.getColumn(3).width = 24;
  for (let k = 4; k <= AgingBucket.options.length + 4; k++) summary.getColumn(k).width = 16;

  const detail = wb.addWorksheet('Statements');
  detail.columns = [
    { header: 'Client', key: 'client', width: 28 },
    { header: 'Statement No.', key: 'no', width: 16 },
    { header: 'Detachment', key: 'det', width: 24 },
    { header: 'Period', key: 'period', width: 11 },
    { header: 'Statement date', key: 'date', width: 14 },
    { header: 'Due date', key: 'due', width: 12 },
    { header: 'Amount', key: 'total', width: 14, style: { numFmt: MONEY } },
    { header: 'Paid', key: 'paid', width: 14, style: { numFmt: MONEY } },
    { header: 'Balance', key: 'balance', width: 14, style: { numFmt: MONEY } },
    { header: 'Days past due', key: 'days', width: 13 },
    { header: 'Aging', key: 'bucket', width: 13 },
    { header: 'Status', key: 'status', width: 12 },
  ];
  detail.getRow(1).font = { bold: true };
  for (const s of rows) {
    detail.addRow({
      client: `${s.client.code} — ${s.client.name}`,
      no: s.statementNo,
      det: s.detachment?.name ?? '',
      period: s.period.code,
      date: s.statementDate,
      due: s.dueDate,
      total: Number(s.totalAmount),
      paid: Number(s.paid),
      balance: Number(s.balance),
      days: s.daysPastDue,
      bucket: s.bucket ? AGING_BUCKET_LABELS[s.bucket] : '',
      status: COLLECTION_STATUS_LABELS[s.collectionStatus],
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
