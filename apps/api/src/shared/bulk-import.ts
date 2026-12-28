import ExcelJS from 'exceljs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { plainValue } from '../modules/dtr/dtr.sheet.js';
import { badRequest } from '../core/http/index.js';

// Bulk uploads of masterfile records (employees, clients): a template workbook with dropdowns, and an
// upload that is checked row by row before anything is saved. Blank cells keep what is on file.

export type Plain = ReturnType<typeof plainValue>;

/** Lowercase letters and digits only, for matching headers and choices however they are typed. */
export const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');

export const cellText = (v: Plain) => (v === null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());

/** A choice list: the labels the template shows, and every spelling (value or label) it accepts. */
export function choices<T extends string>(values: readonly T[], label: (v: T) => string) {
  const accepted = new Map<string, T>();
  for (const v of values) {
    accepted.set(norm(v), v);
    accepted.set(norm(label(v)), v);
  }
  return { labels: values.map(label), label, read: (text: string) => accepted.get(norm(text)) };
}

export const YES_NO = choices(['YES', 'NO'] as const, (v) => (v === 'YES' ? 'Yes' : 'No'));
export const yesNo = (b: boolean) => (b ? 'Yes' : 'No');

/** A column of a template sheet. */
export interface SheetColumn<F extends string = string> {
  field: F;
  header: string;
  width: number;
  date?: true;
  /** Typed as text, so Excel keeps leading zeros. */
  text?: true;
}

/** What one uploaded row would do. Any error stops the whole upload from being saved. */
export interface BulkRow {
  sheet?: string;
  row: number;
  action: 'create' | 'update' | 'unchanged';
  name: string;
  key: string | null;
  changes: string[];
  errors: string[];
  warnings: string[];
}

/** The uploaded .xlsx of a multipart request. */
export async function uploadedWorkbook(req: FastifyRequest) {
  const file = await req.file();
  if (!file) throw badRequest('Choose a file to upload');
  if (!/\.xlsx$/i.test(file.filename)) throw badRequest('Upload an Excel workbook (.xlsx).');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load((await file.toBuffer()) as unknown as ArrayBuffer);
  } catch {
    throw badRequest('The file could not be read. Upload the Excel workbook (.xlsx) from Download template.');
  }
  return wb;
}

export interface SheetRow<F extends string> {
  row: number;
  /** Non-blank cells as text. */
  cells: Map<F, string>;
  raw: Map<F, Plain>;
}

/** The filled rows below a sheet's header row, which is found by its `required` headers within the first 10 rows. */
export function readRows<F extends string>(ws: ExcelJS.Worksheet, columns: readonly SheetColumn<F>[], required: readonly F[], maxRows: number): SheetRow<F>[] {
  let headerRow = 0;
  const columnOf = new Map<F, number>();
  for (let r = 1; r <= Math.min(ws.rowCount, 10) && !headerRow; r++) {
    const found = new Map<F, number>();
    ws.getRow(r).eachCell((cell, c) => {
      const col = columns.find((k) => norm(k.header) === norm(cellText(plainValue(cell.value))));
      if (col) found.set(col.field, c);
    });
    if (required.every((f) => found.has(f))) {
      headerRow = r;
      found.forEach((c, f) => columnOf.set(f, c));
    }
  }
  if (!headerRow) {
    const names = required.map((f) => columns.find((c) => c.field === f)!.header).join(', ');
    throw badRequest(`${ws.name}: no header row with ${names} was found. Use the sheet from Download template.`);
  }
  if (ws.rowCount - headerRow > maxRows) throw badRequest(`${ws.name}: upload at most ${maxRows} rows at a time.`);
  const rows: SheetRow<F>[] = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const cells = new Map<F, string>();
    const raw = new Map<F, Plain>();
    for (const [field, c] of columnOf) {
      const v = plainValue(ws.getRow(r).getCell(c).value);
      raw.set(field, v);
      const t = cellText(v);
      if (t) cells.set(field, t);
    }
    if (cells.size) rows.push({ row: r, cells, raw });
  }
  return rows;
}

/** A template sheet with its header row; the first `frozen` columns stay in view. */
export function templateSheet<F extends string>(wb: ExcelJS.Workbook, name: string, columns: readonly SheetColumn<F>[], frozen: number) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: frozen }] });
  ws.columns = columns.map((c) => ({ header: c.header, key: c.field, width: c.width, style: c.text ? { numFmt: '@' } : c.date ? { numFmt: 'yyyy-mm-dd' } : {} }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7EEF7' } };
  return ws;
}

/**
 * Writes the choice lists to a Lists sheet and adds a dropdown to each sheet column with the list's
 * header, or with one of the headers given after its values. Call after the rows are written:
 * setting a dropdown creates the row.
 */
export function addDropdowns(
  wb: ExcelJS.Workbook,
  lists: ReadonlyArray<readonly [string, readonly string[], (readonly string[])?]>,
  sheets: ReadonlyArray<[ExcelJS.Worksheet, readonly SheetColumn[]]>,
) {
  const ls = wb.addWorksheet('Lists');
  lists.forEach(([header, values], k) => {
    ls.getColumn(k + 1).width = Math.min(Math.max(header.length, ...values.map((v) => v.length)) + 2, 48);
    ls.getCell(1, k + 1).value = header;
    ls.getCell(1, k + 1).font = { bold: true };
    values.forEach((v, i) => (ls.getCell(i + 2, k + 1).value = v));
  });
  for (const [ws, columns] of sheets) {
    const last = ws.rowCount + 1000;
    lists.forEach(([header, values, columnHeaders = [header]], k) => {
      const letter = ls.getColumn(k + 1).letter;
      const formula = `Lists!$${letter}$2:$${letter}$${Math.max(values.length + 1, 2)}`;
      for (const columnHeader of columnHeaders) {
        const c = columns.findIndex((col) => col.header === columnHeader) + 1;
        if (!c) continue;
        for (let r = 2; r <= last; r++) {
          ws.getCell(r, c).dataValidation = { type: 'list', allowBlank: true, formulae: [formula], showErrorMessage: true, errorTitle: columnHeader, error: `Pick ${/^[aeiou]/i.test(header) ? 'an' : 'a'} ${header.toLowerCase()} from the list` };
        }
      }
    });
  }
}

export function instructionsSheet(wb: ExcelJS.Workbook, lines: readonly string[]) {
  const ws = wb.addWorksheet('Instructions');
  ws.getColumn(1).width = 110;
  lines.forEach((t, i) => {
    ws.getCell(i + 1, 1).value = t;
    if (i === 0) ws.getCell(i + 1, 1).font = { bold: true, size: 12 };
  });
}

export async function sendWorkbook(reply: FastifyReply, wb: ExcelJS.Workbook, filename: string) {
  const data = Buffer.from(await wb.xlsx.writeBuffer());
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="${filename.replace(/[^\w .-]+/g, '_')}"`)
    .send(data);
}

/**
 * The checked rows, saved by `save` only on commit and only when no row has an error. Rows carry
 * whatever `save` needs besides the BulkRow fields; only those fields are returned.
 */
export async function bulkResult<R extends BulkRow>(rows: R[], commit: boolean, save: (rows: R[]) => Promise<void>) {
  if (!rows.length) throw badRequest('The workbook has no rows below the header row.');
  const summary: BulkRow[] = rows.map((r) => ({ sheet: r.sheet, row: r.row, action: r.action, name: r.name, key: r.key, changes: r.changes, errors: r.errors, warnings: r.warnings }));
  const counts = {
    create: rows.filter((r) => r.action === 'create').length,
    update: rows.filter((r) => r.action === 'update').length,
    unchanged: rows.filter((r) => r.action === 'unchanged').length,
    errors: rows.filter((r) => r.errors.length).length,
  };
  if (!commit) return { committed: false, counts, rows: summary };
  if (counts.errors) throw badRequest(`Fix the ${counts.errors} row(s) with errors first; nothing was saved.`);
  await save(rows.filter((r) => r.action !== 'unchanged'));
  return { committed: true, counts, rows: summary };
}
