import {
  EMPLOYMENT_STATUS_LABELS,
  EmployeeInput,
  type EmployeeData,
  EmploymentStatus,
  hasPermission,
  MARITAL_STATUS_LABELS,
  MaritalStatus,
  PAY_FREQUENCY_LABELS,
  PayFrequency,
  RATE_TYPE_LABELS,
  RateType,
  TAX_STATUS_CODES,
} from '@payroll/shared';
import ExcelJS from 'exceljs';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { requirePermission } from '../../core/auth/index.js';
import { addDropdowns, type BulkRow, bulkResult, choices, instructionsSheet, norm, readRows, type SheetColumn, sendWorkbook, templateSheet, uploadedWorkbook } from '../../shared/bulk-import.js';
import { todayManila } from '../../shared/format.js';
import { badRequest } from '../../core/http/index.js';
import { readDate } from '../dtr/dtr.sheet.js';
import { createEmployee, employeeInclude, type EmployeeRow, fullName, serializeEmployee, updateEmployee, validateRate } from './employees.service.js';

// Bulk upload of the employee masterfile: a workbook of employees, each row adding a new employee
// or updating one already on file. Blank cells keep what is on file.

const MAX_ROWS = 3000;

type Field = keyof EmployeeData | 'id' | 'position' | 'detachment';

/** The template's columns, in order. Record No. is the system's own number: blank for a new employee. */
const COLUMNS: SheetColumn<Field>[] = [
  { field: 'id', header: 'Record No.', width: 11 },
  { field: 'employeeNo', header: 'Employee ID', width: 13, text: true },
  { field: 'lastName', header: 'Last name', width: 18 },
  { field: 'firstName', header: 'First name', width: 18 },
  { field: 'middleName', header: 'Middle name', width: 16 },
  { field: 'suffix', header: 'Suffix', width: 8 },
  { field: 'position', header: 'Position', width: 20 },
  { field: 'detachment', header: 'Detachment', width: 32 },
  { field: 'status', header: 'Status', width: 13 },
  { field: 'statusEffectiveDate', header: 'Status effective date', width: 14, date: true },
  { field: 'dateHired', header: 'Date hired', width: 12, date: true },
  { field: 'rateType', header: 'Rate type', width: 30 },
  { field: 'dailyRate', header: 'Daily rate', width: 11 },
  { field: 'monthlyRate', header: 'Monthly salary', width: 13 },
  { field: 'payFrequency', header: 'Pay frequency', width: 14 },
  { field: 'maritalStatus', header: 'Marital status', width: 14 },
  { field: 'taxStatus', header: 'Tax status', width: 10 },
  { field: 'dateOfBirth', header: 'Date of birth', width: 12, date: true },
  { field: 'bankAccount', header: 'Bank account', width: 16, text: true },
  { field: 'tin', header: 'TIN', width: 14, text: true },
  { field: 'sssNo', header: 'SSS No.', width: 13, text: true },
  { field: 'philhealthNo', header: 'PhilHealth No.', width: 15, text: true },
  { field: 'pagibigNo', header: 'Pag-IBIG No.', width: 15, text: true },
  { field: 'licenseNo', header: 'License No.', width: 16, text: true },
  { field: 'licenseExpiry', header: 'License expiry', width: 13, date: true },
];
const SENSITIVE: readonly Field[] = ['bankAccount', 'tin', 'sssNo', 'philhealthNo', 'pagibigNo'];
const STATUS = choices(EmploymentStatus.options, (v) => EMPLOYMENT_STATUS_LABELS[v]);
const RATE = choices(RateType.options, (v) => RATE_TYPE_LABELS[v]);
const FREQUENCY = choices(PayFrequency.options, (v) => PAY_FREQUENCY_LABELS[v]);
const MARITAL = choices(MaritalStatus.options, (v) => MARITAL_STATUS_LABELS[v]);
const TAX = choices(TAX_STATUS_CODES, (v) => v);

async function lookups() {
  const [positions, detachments] = await Promise.all([
    prisma.position.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
    prisma.detachment.findMany({ where: { isActive: true }, orderBy: [{ client: { name: 'asc' } }, { name: 'asc' }], include: { client: { select: { code: true } } } }),
  ]);
  const detachmentLabel = (d: { name: string; client: { code: string } }) => `${d.name} (${d.client.code})`;
  const positionBy = new Map<string, number>();
  for (const p of positions) {
    positionBy.set(norm(p.name), p.id);
    positionBy.set(norm(p.code), p.id);
  }
  // "Name (CLIENT)" always; the name alone or the BU code when only one detachment has it.
  const detachmentBy = new Map<string, number | 'ambiguous'>();
  const add = (key: string, id: number) => detachmentBy.set(key, detachmentBy.has(key) && detachmentBy.get(key) !== id ? 'ambiguous' : id);
  for (const d of detachments) add(norm(d.name), d.id);
  for (const d of detachments) if (d.buCode) add(norm(d.buCode), d.id);
  for (const d of detachments) detachmentBy.set(norm(detachmentLabel(d)), d.id);
  return { positions, detachments, detachmentLabel, positionBy, detachmentBy };
}

/** An employee on file as the form's input. */
function inputOf(e: EmployeeRow): EmployeeData {
  const s = serializeEmployee(e, true);
  return {
    employeeNo: s.employeeNo,
    lastName: s.lastName,
    firstName: s.firstName,
    middleName: s.middleName,
    suffix: s.suffix,
    taxStatus: (s.taxStatus as EmployeeData['taxStatus']) ?? null,
    maritalStatus: s.maritalStatus,
    dateOfBirth: s.dateOfBirth,
    bankAccount: s.bankAccount,
    tin: s.tin,
    sssNo: s.sssNo,
    philhealthNo: s.philhealthNo,
    pagibigNo: s.pagibigNo,
    licenseNo: s.licenseNo,
    licenseExpiry: s.licenseExpiry,
    dateHired: s.dateHired,
    positionId: s.position.id,
    detachmentId: s.detachment?.id ?? null,
    status: s.status,
    statusEffectiveDate: s.statusEffectiveDate,
    payFrequency: s.payFrequency,
    rateType: s.rate?.rateType ?? 'AREA_MINIMUM',
    dailyRate: s.rate?.dailyRate ?? null,
    monthlyRate: s.rate?.monthlyRate ?? null,
  };
}

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || (a != null && b != null && String(a).toUpperCase() === String(b).toUpperCase());

/** Checks an uploaded workbook against the employees on file. */
async function check(wb: ExcelJS.Workbook, canSensitive: boolean) {
  const ws = wb.getWorksheet('Employees') ?? wb.worksheets[0];
  if (!ws) throw badRequest('The workbook has no sheets.');
  const sheetRows = readRows(ws, COLUMNS, ['lastName', 'firstName'], MAX_ROWS);
  const look = await lookups();
  const onFile = await prisma.employee.findMany({ include: employeeInclude });
  const byId = new Map(onFile.map((e) => [e.id, e]));
  const byNo = new Map(onFile.filter((e) => e.employeeNo).map((e) => [e.employeeNo!.toUpperCase(), e]));
  const byName = new Map<string, EmployeeRow[]>();
  for (const e of onFile) byName.set(`${e.lastName}|${e.firstName}`, [...(byName.get(`${e.lastName}|${e.firstName}`) ?? []), e]);

  const rows: Array<BulkRow & { input?: EmployeeData; before?: EmployeeRow }> = [];
  const seenIds = new Map<number, number>();
  const seenNos = new Map<string, number>();
  for (const { row: r, cells, raw } of sheetRows) {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Which employee: the Record No., else the Employee ID; neither on file is a new employee.
    let before: EmployeeRow | undefined;
    const idText = cells.get('id');
    if (idText) {
      before = /^\d+$/.test(idText) ? byId.get(Number(idText)) : undefined;
      if (!before) errors.push(`Record No. ${idText} is not on file. Leave it blank for a new employee.`);
    } else if (cells.get('employeeNo')) before = byNo.get(cells.get('employeeNo')!.toUpperCase());
    if (before) {
      const dup = seenIds.get(before.id);
      if (dup) errors.push(`Same employee as row ${dup}`);
      seenIds.set(before.id, r);
    }
    const no = cells.get('employeeNo')?.toUpperCase();
    if (no) {
      const other = byNo.get(no);
      if (other && before && other.id !== before.id) errors.push(`Employee ID ${no} belongs to ${fullName(other)}`);
      if (seenNos.has(no) && seenNos.get(no) !== r) errors.push(`Employee ID ${no} is also on row ${seenNos.get(no)}`);
      seenNos.set(no, r);
    }

    const current = before ? inputOf(before) : undefined;
    const draft: Record<string, unknown> = current
      ? { ...current }
      : { status: 'ACTIVE', payFrequency: 'SEMI_MONTHLY', rateType: 'AREA_MINIMUM' };
    for (const col of COLUMNS) {
      const text = cells.get(col.field);
      if (text === undefined || col.field === 'id') continue;
      if (SENSITIVE.includes(col.field) && !canSensitive) {
        warnings.push(`${col.header} skipped: your role cannot change ID numbers`);
        continue;
      }
      const bad = (what: string) => errors.push(`${col.header}: ${what}`);
      if (col.date) {
        const iso = readDate(raw.get(col.field) ?? null);
        if (iso) draft[col.field] = iso;
        else bad(`"${text}" is not a date`);
      } else if (col.field === 'position') {
        const id = look.positionBy.get(norm(text));
        if (id) draft.positionId = id;
        else bad(`"${text}" is not a position`);
      } else if (col.field === 'detachment') {
        const id = look.detachmentBy.get(norm(text));
        if (typeof id === 'number') draft.detachmentId = id;
        else bad(id === 'ambiguous' ? `"${text}" is in more than one client; pick it from the list` : `"${text}" is not a detachment`);
      } else if (col.field === 'status' || col.field === 'rateType' || col.field === 'payFrequency' || col.field === 'maritalStatus' || col.field === 'taxStatus') {
        const list = { status: STATUS, rateType: RATE, payFrequency: FREQUENCY, maritalStatus: MARITAL, taxStatus: TAX }[col.field];
        const v = list.read(text);
        if (v) draft[col.field] = v;
        else bad(`"${text}" is not one of ${list.labels.join(', ')}`);
      } else if (col.field === 'dailyRate' || col.field === 'monthlyRate') {
        const n = Number(text.replace(/,/g, ''));
        if (Number.isFinite(n) && n > 0) draft[col.field] = n.toFixed(2);
        else bad(`"${text}" is not an amount`);
      } else draft[col.field] = text;
    }
    if (!before && draft.positionId === undefined && !cells.has('position')) errors.push('Position: required for a new employee');

    let input: EmployeeData | undefined;
    if (!errors.length) {
      const parsed = EmployeeInput.safeParse(draft);
      if (parsed.success) {
        input = parsed.data;
        if (input.rateType === 'MONTHLY' && !input.monthlyRate) errors.push('Monthly salary: required for this rate type');
        else if (input.rateType === 'FIXED_DAILY' && !input.dailyRate) errors.push('Daily rate: required for this rate type');
      } else {
        for (const i of parsed.error.issues) errors.push(`${COLUMNS.find((c) => c.field === i.path[0] || (c.field === 'position' && i.path[0] === 'positionId'))?.header ?? String(i.path[0])}: ${i.message}`);
      }
    }
    const name = input ? `${input.lastName}, ${input.firstName}`.toUpperCase() : [cells.get('lastName'), cells.get('firstName')].filter(Boolean).join(', ').toUpperCase();
    if (!before && input) {
      const namesake = byName.get(`${input.lastName.toUpperCase()}|${input.firstName.toUpperCase()}`);
      if (namesake?.length) warnings.push(`An employee with this name is already on file (Record No. ${namesake.map((e) => e.id).join(', ')}). Put the Record No. in the row to update them instead.`);
    }
    const changes =
      before && input && current
        ? COLUMNS.filter((c) => {
            const key = c.field === 'position' ? 'positionId' : c.field === 'detachment' ? 'detachmentId' : c.field;
            if (key === 'id') return false;
            const a = current[key as keyof EmployeeData];
            const b = input[key as keyof EmployeeData];
            return key === 'dailyRate' || key === 'monthlyRate' ? Number(a ?? 0) !== Number(b ?? 0) : !same(a, b);
          }).map((c) => c.header)
        : [];
    rows.push({
      row: r,
      action: before ? (changes.length ? 'update' : 'unchanged') : 'create',
      name,
      key: input?.employeeNo ?? cells.get('employeeNo') ?? null,
      changes,
      errors,
      warnings,
      input,
      before,
    });
  }
  return rows;
}

export const employeeBulkRoutes: FastifyPluginAsync = async (app) => {
  const canWrite = requirePermission('employees.write');

  /** The upload template, with the employees on file when `current` is set (ID numbers only for roles that may see them). */
  app.get('/employees/bulk/template.xlsx', { preHandler: canWrite }, async (req, reply) => {
    const q = z.object({ current: z.enum(['0', '1']).default('0') }).parse(req.query);
    const showIds = hasPermission(req.user!.role, 'employees.readSensitive');
    const look = await lookups();
    const wb = new ExcelJS.Workbook();
    const ws = templateSheet(wb, 'Employees', COLUMNS, 4);
    const lists: Array<[string, string[]]> = [
      ['Position', look.positions.map((p) => p.name)],
      ['Detachment', look.detachments.map(look.detachmentLabel)],
      ['Status', STATUS.labels],
      ['Rate type', RATE.labels],
      ['Pay frequency', FREQUENCY.labels],
      ['Marital status', MARITAL.labels],
      ['Tax status', TAX.labels],
    ];

    if (q.current === '1') {
      const employees = await prisma.employee.findMany({ include: employeeInclude, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }] });
      for (const e of employees) {
        const s = serializeEmployee(e, showIds);
        const date = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`) : null);
        const d = e.assignments[0]?.detachment;
        ws.addRow({
          id: s.id,
          employeeNo: s.employeeNo,
          lastName: s.lastName,
          firstName: s.firstName,
          middleName: s.middleName,
          suffix: s.suffix,
          position: s.position.name,
          detachment: d ? look.detachmentLabel(d) : null,
          status: STATUS.label(s.status),
          statusEffectiveDate: date(s.statusEffectiveDate),
          dateHired: date(s.dateHired),
          rateType: RATE.label(s.rate?.rateType ?? 'AREA_MINIMUM'),
          dailyRate: s.rate?.dailyRate ? Number(s.rate.dailyRate) : null,
          monthlyRate: s.rate?.monthlyRate ? Number(s.rate.monthlyRate) : null,
          payFrequency: FREQUENCY.label(s.payFrequency),
          maritalStatus: s.maritalStatus ? MARITAL.label(s.maritalStatus) : null,
          taxStatus: s.taxStatus,
          dateOfBirth: date(s.dateOfBirth),
          // Masked numbers would not upload; blank keeps what is on file.
          bankAccount: showIds ? s.bankAccount : null,
          tin: showIds ? s.tin : null,
          sssNo: showIds ? s.sssNo : null,
          philhealthNo: showIds ? s.philhealthNo : null,
          pagibigNo: showIds ? s.pagibigNo : null,
          licenseNo: s.licenseNo,
          licenseExpiry: date(s.licenseExpiry),
        });
      }
    }

    addDropdowns(wb, lists, [[ws, COLUMNS]]);
    instructionsSheet(wb, [
      'EMPLOYEE BULK UPLOAD',
      '',
      'One row per employee on the Employees sheet. Upload it on Employees > Bulk upload: the file is checked first, and nothing is saved until you confirm.',
      'New employee: leave Record No. blank. Last name, First name and Position are required; Status defaults to Active, Rate type to Detachment minimum wage, Pay frequency to Semi-monthly.',
      'Update an employee: keep their Record No. (or, without it, their Employee ID). Only the cells you fill in are changed: a blank cell keeps what is on file.',
      'Pick Position, Detachment, Status, Rate type, Pay frequency, Marital status and Tax status from the dropdowns (the Lists sheet).',
      'Dates as YYYY-MM-DD or as Excel dates. A daily rate is required for "Above minimum / fixed daily rate".',
      'A new rate or detachment on an update starts today, keeping the history, as on the employee form.',
      showIds ? 'ID numbers (bank account, TIN, SSS, PhilHealth, Pag-IBIG): type them as text so Excel keeps leading zeros.' : 'ID numbers are left blank because your role cannot see them; blank keeps what is on file.',
    ]);
    return sendWorkbook(reply, wb, q.current === '1' ? `Employees ${todayManila()}.xlsx` : 'Employee upload template.xlsx');
  });

  /** Checks an uploaded workbook (`commit=0`), or saves it (`commit=1`) when no row has an error. All rows are saved together or none. */
  app.post('/employees/bulk', { preHandler: canWrite }, async (req) => {
    const q = z.object({ commit: z.enum(['0', '1']).default('0') }).parse(req.query);
    const rows = await check(await uploadedWorkbook(req), hasPermission(req.user!.role, 'employees.readSensitive'));
    return bulkResult(rows, q.commit === '1', async (toSave) => {
      const rates = await Promise.all(toSave.map((r) => validateRate(prisma, r.input!)));
      await prisma.$transaction(
        async (tx) => {
          for (const [k, r] of toSave.entries()) {
            if (r.before) await updateEmployee(tx, req, r.before, r.input!, rates[k]!);
            else await createEmployee(tx, req, r.input!, rates[k]!);
          }
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
    });
  });
};
