import ExcelJS from 'exceljs';
import { expectRecorded, XLSX } from '../harness.js';
import type { Client } from '../harness.js';
import type { ScenarioContext } from '../scenarios.js';

type Entry = { id: number; employeeNo: string | null; workDate: string; status: string; timeIn: string | null };

async function workbook(client: Client, url: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await client.request('GET', url)).rawPayload as unknown as ArrayBuffer);
  return wb;
}

const text = (v: ExcelJS.CellValue) => (v === null || v === undefined ? '' : typeof v === 'object' && 'richText' in v ? v.richText.map((t) => t.text).join('') : String(v));

/** The row of a guard on a template sheet, by Employee ID in column B (DTR Summary) or A (Zen Hours). */
function guardRow(ws: ExcelJS.Worksheet, employeeNo: string, col: number) {
  for (let r = 1; r <= ws.actualRowCount; r++) if (text(ws.getRow(r).getCell(col).value) === employeeNo) return ws.getRow(r);
  throw new Error(`${employeeNo} is not on ${ws.name}`);
}

/** DTR Upload (DTR Summary and Zen Hours), DTR Review decisions and edits, recalculation and the own timesheet. */
export async function dtrScenario({ admin, ids, expectGolden, newClient }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `dtr-${name}`, method, url, body);
  const up = (name: string, url: string, data: Buffer, file = 'dtr.xlsx') => admin.upload(url, { name: file, type: XLSX, data }).then((res) => expectRecorded(`dtr-${name}`, res));
  const OCT = ids['2026-10-A']!;
  const D1 = ids.D001!;
  const D3 = ids.D003!;
  const uploadUrl = (periodId: number, detachmentId: number) => `/dtr/imports?periodId=${periodId}&detachmentId=${detachmentId}`;

  // ─── DTR Summary upload ───────────────────────────────────────────────────
  // Day d's RG and OT cells: columns F and G for the 1st, two columns a day after that.
  const wb = await workbook(admin, `/dtr/template?periodId=${OCT}&detachmentId=${D1}`);
  const ws = wb.getWorksheet('DTR')!;
  const fill = (employeeNo: string, day: number, rg: number | string, ot?: number) => {
    const row = guardRow(ws, employeeNo, 2);
    row.getCell(4).value = 'Day';
    row.getCell(6 + 2 * (day - 1)).value = rg;
    if (ot !== undefined) row.getCell(7 + 2 * (day - 1)).value = ot;
  };
  fill('DEMO-001', 4, 8, 2);
  fill('DEMO-001', 11, 8);
  fill('DEMO-002', 4, 8);
  fill('DEMO-002', 11, 'VL');
  fill('DEMO-003', 4, 30);
  const withError = Buffer.from(await wb.xlsx.writeBuffer());

  await up('upload-not-xlsx', uploadUrl(OCT, D1), withError, 'dtr.csv');
  await up('upload-locked-period', uploadUrl(ids['2026-09-B']!, D1), withError);
  await up('upload-missing-detachment', uploadUrl(OCT, 999999), withError);
  await up('upload-not-a-workbook', uploadUrl(OCT, D1), Buffer.from('not a workbook'));
  const bad = (await up('upload-with-error', uploadUrl(OCT, D1), withError)).json().id as number;
  await g('import-with-error', 'GET', `/dtr/imports/${bad}`);
  await g('report-with-error', 'GET', `/dtr/imports/${bad}/report`);
  await g('commit-with-error', 'POST', `/dtr/imports/${bad}/commit`);
  await g('discard-staged', 'POST', `/dtr/imports/${bad}/discard`);
  await g('discard-again', 'POST', `/dtr/imports/${bad}/discard`);
  await g('revalidate-discarded', 'POST', `/dtr/imports/${bad}/revalidate`);

  guardRow(ws, 'DEMO-003', 2).getCell(6 + 2 * 3).value = null;
  const clean = Buffer.from(await wb.xlsx.writeBuffer());
  const imp = (await up('upload', uploadUrl(OCT, D1), clean)).json().id as number;
  await g('import-preview', 'GET', `/dtr/imports/${imp}`);
  await g('revalidate', 'POST', `/dtr/imports/${imp}/revalidate`);
  await g('match-not-zen', 'POST', `/dtr/imports/${imp}/rows/1/match`, { employeeId: ids['DEMO-001'] });
  await g('commit', 'POST', `/dtr/imports/${imp}/commit`);
  await g('commit-again', 'POST', `/dtr/imports/${imp}/commit`);
  await g('import-committed', 'GET', `/dtr/imports/${imp}`);
  await g('report', 'GET', `/dtr/imports/${imp}/report`);
  await g('import-missing', 'GET', '/dtr/imports/999999');
  await g('imports', 'GET', `/dtr/imports?periodId=${OCT}`);

  // ─── Zen Hours upload ─────────────────────────────────────────────────────
  const zen = await workbook(admin, `/dtr/template?periodId=${OCT}&detachmentId=${D3}`);
  const zs = zen.worksheets.find((s) => s.name !== 'Instructions' && s.name !== 'Lists')!;
  let headerRow = 0;
  let rwdCol = 0;
  for (let r = 1; r <= 10 && !rwdCol; r++) {
    zs.getRow(r).eachCell((cell, c) => {
      if (!rwdCol && /\bRWD\b/.test(text(cell.value))) [headerRow, rwdCol] = [r, c];
    });
  }
  if (!rwdCol) throw new Error('No RWD column on the Zen Hours template');
  const guardsAt = [] as number[];
  for (let r = headerRow + 1; r <= zs.actualRowCount; r++) if (text(zs.getRow(r).getCell(1).value)) guardsAt.push(r);
  // The guards listed already have cut-off totals; a guard the client lists under its own name and ID is matched by hand.
  const stranger = zs.getRow(guardsAt.at(-1)! + 1);
  stranger.getCell(1).value = 'Z-77';
  stranger.getCell(2).value = 'DOE, JOHN';
  stranger.getCell(rwdCol).value = 40;
  const zenFile = Buffer.from(await zen.xlsx.writeBuffer());
  const zi = (await up('zen-upload', uploadUrl(OCT, D3), zenFile)).json().id as number;
  const zenImport = (await g('zen-import', 'GET', `/dtr/imports/${zi}`)).json() as { rows: { id: number; raw: { employeeNo?: string } }[] };
  const strangerRow = zenImport.rows.find((r) => r.raw.employeeNo === 'Z-77');
  if (strangerRow) {
    await g('zen-match-missing-employee', 'POST', `/dtr/imports/${zi}/rows/${strangerRow.id}/match`, { employeeId: 999999 });
    await g('zen-match', 'POST', `/dtr/imports/${zi}/rows/${strangerRow.id}/match`, { employeeId: ids['DEMO-002'] });
  }
  await g('zen-match-missing-row', 'POST', `/dtr/imports/${zi}/rows/999999/match`, { employeeId: ids['DEMO-008'] });
  await g('zen-report', 'GET', `/dtr/imports/${zi}/report`);
  await g('zen-commit', 'POST', `/dtr/imports/${zi}/commit`);
  await g('zen-import-committed', 'GET', `/dtr/imports/${zi}`);

  // ─── DTR Review ───────────────────────────────────────────────────────────
  const listed = (await g('entries', 'GET', `/dtr/entries?periodId=${OCT}&detachmentIds=${D1}`)).json() as { entries: Entry[] };
  const mine = (no: string, date: string) => listed.entries.find((e) => e.employeeNo === no && e.workDate === date)!;
  const own = mine('DEMO-002', '2026-10-04');
  const approve = mine('DEMO-003', '2026-10-14');
  const edit = mine('DEMO-001', '2026-10-11');
  const drop = mine('DEMO-003', '2026-10-15');
  // Nobody decides shifts from their own upload.
  await g('decide-own-upload', 'POST', '/dtr/entries/decide', { ids: [own.id], decision: 'APPROVED' });
  await g('decide', 'POST', '/dtr/entries/decide', { ids: [approve.id], decision: 'APPROVED' });
  await g('decide-reject', 'POST', '/dtr/entries/decide', { ids: [mine('DEMO-004', '2026-10-14').id], decision: 'REJECTED', remarks: 'No OT approval' });
  await g('decide-reopen', 'POST', '/dtr/entries/decide', { ids: [mine('DEMO-004', '2026-10-14').id], decision: 'PENDING' });
  await g('decide-empty', 'POST', '/dtr/entries/decide', { ids: [], decision: 'APPROVED' });
  await g('update-approved', 'PUT', `/dtr/entries/${approve.id}`, { timeIn: '06:00', timeOut: '14:00', isRestDay: false });
  await g('update', 'PUT', `/dtr/entries/${edit.id}`, { timeIn: '07:00', timeOut: '19:00', regularHours: '8', isRestDay: true });
  await g('update-invalid', 'PUT', `/dtr/entries/${edit.id}`, { timeIn: '25:00', timeOut: '19:00', isRestDay: false });
  await g('update-missing', 'PUT', '/dtr/entries/999999', { timeIn: '07:00', timeOut: '15:00', isRestDay: false });
  await g('delete', 'DELETE', `/dtr/entries/${drop.id}`);
  await g('delete-missing', 'DELETE', `/dtr/entries/${drop.id}`);
  await g('discard-committed', 'POST', `/dtr/imports/${imp}/discard`);
  await g('recalculate', 'POST', '/dtr/entries/recalculate', { periodId: OCT });
  await g('recalculate-locked', 'POST', '/dtr/entries/recalculate', { periodId: ids['2026-09-B'] });
  await g('entries-after', 'GET', `/dtr/entries?periodId=${OCT}`);
  await g('summary', 'GET', `/dtr/summary?periodId=${OCT}`);
  await g('leave-filed', 'GET', '/leave?employeeId=' + ids['DEMO-002']);

  // ─── The own timesheet (DTR Entry) ────────────────────────────────────────
  await admin.request('POST', '/users', { username: 'test.guard', fullName: 'Test Guard', role: 'VIEWER', password: 'a-long-test-password-2', employeeId: ids['DEMO-006'] });
  const guard = newClient();
  await guard.login('test.guard', 'a-long-test-password-2');
  const t = (name: string, method: 'GET' | 'PUT', url: string, body?: unknown) => expectGolden(guard, `dtr-timesheet-${name}`, method, url, body);
  const sheet = (await t('get', 'GET', `/dtr/timesheet?periodId=${OCT}`)).json() as { shiftChoices: { key: string }[] };
  const shift = sheet.shiftChoices[0]!.key;
  await t('save', 'PUT', '/dtr/timesheet', { periodId: OCT, shifts: { '2026-10-04': shift }, cells: [{ detachmentId: D1, date: '2026-10-04', hours: '8' }] });
  await t('save-locked', 'PUT', '/dtr/timesheet', { periodId: ids['2026-09-B'], shifts: {}, cells: [] });
  await t('save-invalid', 'PUT', '/dtr/timesheet', { periodId: OCT, shifts: {}, cells: [{ detachmentId: D3, date: '2026-10-04', hours: 'eight' }] });
  await t('after', 'GET', `/dtr/timesheet?periodId=${OCT}`);
}
