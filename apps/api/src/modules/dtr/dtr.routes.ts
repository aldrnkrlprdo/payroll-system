import { randomUUID } from 'node:crypto';
import { HourCategory, isSummaryRow, isZenHoursRow, periodAcceptsInputs, shiftBreaks, shiftChoice, shiftCodes, type DtrIssue, type DtrRawRow } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { assertDetachments, requireDtr, scopeOf, withinScope } from './dtr.scope.js';
import { isoDate, toDate } from '../../shared/format.js';
import { badRequest, conflict, idParam, notFound } from '../../core/http/index.js';
import { assertPeriodOpen } from '../../shared/period-status.js';
import { getSettings } from '../../shared/settings.js';
import { fileStorage } from '../../infrastructure/storage/storage.js';
import { fullName } from '../employees/employees.service.js';
import {
  entryHours,
  hasErrors,
  loadHolidays,
  shiftFromStaging,
  totalsByDayType,
  validateLeave,
  validateRows,
  validateZenHours,
  type EntryHours,
  type ValidatedLeave,
  type ValidatedRow,
  type ValidationContext,
} from './dtr.service.js';
import { leaveIsPaid } from '../attendance/leave.service.js';
import { idKey, nameKey } from './dtr.names.js';
import { readDtrWorkbook, SheetError, type ParsedSheet, type ReadOptions, type ShiftStarts } from './dtr.sheet.js';
import { buildReport, buildSummaryReport, buildTemplate, buildZenHoursReport, buildZenHoursTemplate } from './dtr.workbooks.js';

// DTR import: upload → stage and validate → commit to dtr_entries (or discard).
// Review and approval of the committed entries is a separate module.

const Id = z.coerce.number().int().positive();
const TemplateQuery = z.object({ periodId: Id.optional(), detachmentId: Id.optional() });
const UploadQuery = z.object({ periodId: Id, detachmentId: Id });
const MatchBody = z.object({ employeeId: z.number().int().positive() });
const ListQuery = z.object({ periodId: Id });

const importInclude = {
  period: true,
  detachment: { include: { client: { select: { code: true, name: true } } } },
} satisfies Prisma.DtrImportInclude;
type ImportWithRefs = Prisma.DtrImportGetPayload<{ include: typeof importInclude }>;

/** An import of a detachment the user uploads DTR for. */
async function loadImport(req: FastifyRequest, id: number) {
  const imp = await prisma.dtrImport.findUnique({ where: { id }, include: importInclude });
  if (!imp || !imp.detachment) throw notFound('DTR import');
  await assertDetachments(req, 'upload', [imp.detachmentId]);
  return imp as ImportWithRefs & { detachment: NonNullable<ImportWithRefs['detachment']> };
}
type LoadedImport = Awaited<ReturnType<typeof loadImport>>;

const contextOf = (imp: LoadedImport) => ({
  period: { startDate: isoDate(imp.period.startDate)!, endDate: isoDate(imp.period.endDate)! },
  detachment: { id: imp.detachment.id, name: imp.detachment.name, clientId: imp.detachment.clientId },
});

const countErrors = (rows: readonly ValidatedRow[], leave: readonly ValidatedLeave[] = []) =>
  rows.filter((r) => hasErrors(r.issues)).length + leave.filter((l) => hasErrors(l.issues)).length;
const leaveJson = (leave: readonly ValidatedLeave[]) => leave as unknown as Prisma.InputJsonValue;
const leaveOf = (imp: { leaveRows: Prisma.JsonValue }) => (imp.leaveRows ?? []) as unknown as ValidatedLeave[];

function stagingData(importId: number, rows: readonly ValidatedRow[]): Prisma.DtrStagingCreateManyInput[] {
  return rows.map((r) => ({
    importId,
    rowNumber: r.rowNumber,
    raw: r.raw,
    employeeNo: r.employeeNo,
    employeeId: r.employeeId,
    workDate: toDate(r.workDate),
    timeIn: r.timeIn,
    timeOut: r.timeOut,
    errors: r.issues as unknown as Prisma.InputJsonValue,
    isValid: !hasErrors(r.issues),
  }));
}

/** When the detachment's Day and Night shifts start: where a DTR Summary's hours are placed. */
const shiftsOf = (d: { dayShiftStart: string; nightShiftStart: string }): ShiftStarts => ({ day: d.dayShiftStart, night: d.nightShiftStart });

/** Unpaid breaks of the shifts in Settings. */
const breaksOf = async (db: Prisma.TransactionClient = prisma) => shiftBreaks((await getSettings(db)).shifts);

/**
 * What an upload needs from Settings: the shifts' breaks, their codes to read a Shift Schedule by,
 * and the leave codes a DTR Summary's day can be marked with.
 */
async function shiftOptionsOf() {
  const { shifts, leaveCodes } = await getSettings(prisma);
  return { breaks: shiftBreaks(shifts), codes: shiftCodes(shifts), leaveCodes: new Set(leaveCodes.map((c) => c.code.toUpperCase())) };
}

async function readSheet(data: Buffer, options: ReadOptions) {
  try {
    return await readDtrWorkbook(data, options);
  } catch (err) {
    if (err instanceof SheetError) throw badRequest(err.message);
    throw err;
  }
}

/** Validates the rows and leave, leaving out those of staff not on timekeeping (head office, officers), who are paid without DTR. */
async function validate(ctx: ValidationContext, sheet: ParsedSheet) {
  const all = await (sheet.layout === 'zenHours' ? validateZenHours(prisma, ctx, sheet.rows) : validateRows(prisma, ctx, sheet.rows));
  const leave = await validateLeave(prisma, ctx, sheet.leave ?? []);
  return {
    rows: all.filter((r) => !r.noDtr),
    leave: leave.leave,
    noDtr: [...new Set([...all.flatMap((r) => (r.noDtr ? [r.noDtr] : [])), ...leave.noDtr])],
  };
}

/** A Zen Hours detachment takes Zen Hours only; the others take hours per day (the DTR Summary or a shift list). */
function assertLayoutFits(sheet: ParsedSheet, detachment: { name: string; zenHours: boolean }) {
  if (detachment.zenHours && sheet.layout !== 'zenHours') {
    throw badRequest(`${detachment.name} uses Zen Hours. Upload its Zen Hours template or the client's billing summary, not a DTR with hours per day.`);
  }
  if (!detachment.zenHours && sheet.layout === 'zenHours') {
    throw badRequest(`${detachment.name} uses the OIC/SIC DTR Summary. Upload its DTR Summary template, or turn on Zen Hours for the detachment on its client's page.`);
  }
}

/** Reads the stored file again and replaces the staged rows: the masterfile or other imports may have changed. */
async function restage(imp: LoadedImport) {
  const ctx = contextOf(imp);
  const sheet = await readSheet(await fileStorage.get(imp.fileKey), { period: ctx.period, shifts: shiftsOf(imp.detachment), ...(await shiftOptionsOf()) });
  assertLayoutFits(sheet, imp.detachment);
  const { rows, leave } = await validate(ctx, sheet);
  const errorCount = countErrors(rows, leave);
  await prisma.$transaction(async (tx) => {
    const updated = await tx.dtrImport.updateMany({
      where: { id: imp.id, status: { in: ['STAGED', 'VALIDATED'] } },
      data: { status: errorCount ? 'STAGED' : 'VALIDATED', rowCount: rows.length, errorCount, leaveRows: leaveJson(leave) },
    });
    if (!updated.count) throw conflict('This import was committed or discarded meanwhile. Reload the page.');
    await tx.dtrStaging.deleteMany({ where: { importId: imp.id } });
    await tx.dtrStaging.createMany({ data: stagingData(imp.id, rows) });
  });
  return { rowCount: rows.length, errorCount };
}

/**
 * Files an import's leave for approval, as pending leave that DTR Review shows. It replaces the
 * employee's leave of the same code and day that isn't approved (pending, rejected or a DTR Entry
 * draft): the upload is its correction. Approved leave is kept, and the upload's left out.
 */
async function fileLeave(tx: Prisma.TransactionClient, importId: number, remarks: string) {
  const imp = await tx.dtrImport.findUniqueOrThrow({ where: { id: importId }, select: { leaveRows: true } });
  const leave = leaveOf(imp).filter((l) => !hasErrors(l.issues) && l.employeeId !== null && l.date);
  const out = { filed: 0, replaced: 0, kept: [] as string[] };
  if (!leave.length) return out;
  const { leaveCodes, payroll } = await getSettings(tx);
  const types = new Map(leaveCodes.map((c) => [c.code.toUpperCase(), c.type]));
  for (const l of leave) {
    const type = types.get(l.code);
    if (!type) continue;
    const day = toDate(l.date)!;
    const same = await tx.leaveRecord.findMany({
      where: { employeeId: l.employeeId!, startDate: day, endDate: day, OR: [{ code: l.code }, { code: null, type }] },
      select: { id: true, status: true, draft: true },
    });
    if (same.some((r) => r.status === 'APPROVED' && !r.draft)) {
      out.kept.push(`${l.employeeName}: ${l.code} on ${l.date} is already approved`);
      continue;
    }
    if (same.length) out.replaced += (await tx.leaveRecord.deleteMany({ where: { id: { in: same.map((r) => r.id) } } })).count;
    const hours = Number(l.hours);
    await tx.leaveRecord.create({
      data: {
        employeeId: l.employeeId!,
        type,
        code: l.code,
        startDate: day,
        endDate: day,
        hours: hours.toFixed(2),
        days: (hours / payroll.hoursPerDay).toFixed(4),
        isPaid: await leaveIsPaid(tx, { employeeId: l.employeeId!, type }),
        status: 'PENDING',
        draft: false,
        remarks,
        importId,
      },
    });
    out.filed++;
  }
  return out;
}

function sendXlsx(reply: FastifyReply, filename: string, data: Buffer) {
  const ascii = filename.replace(/[^\w .-]+/g, '_');
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
    .send(data);
}

const hoursJson = (calc: Pick<EntryHours, 'hours'>) =>
  Object.fromEntries(Object.entries(calc.hours).map(([k, v]) => [k, v.toFixed(2)])) as Partial<Record<HourCategory, string>>;
const entryKey = (employeeId: number, workDate: Date | string, timeIn: string) =>
  `${employeeId}|${typeof workDate === 'string' ? workDate : isoDate(workDate)}|${timeIn}`;
/** A guard's cut-off totals: one staged row, several entries (one per day type). */
const totalsKey = (employeeId: number) => `${employeeId}|totals`;

export const dtrRoutes: FastifyPluginAsync = async (app) => {
  // Time & Expense (and Admin) upload every detachment's DTR; Approver and Billing users only the
  // detachments listing them as DTR uploader. Unassigned detachments are closed in every way.
  const canUpload = requireDtr('upload');

  /**
   * The detachment's DTR template: Zen Hours when the detachment is set to it, else the OIC/SIC DTR
   * Summary. With a period and detachment it is prefilled with the assigned guards (and the DTR
   * Summary with the dates).
   */
  app.get('/dtr/template', { preHandler: canUpload }, async (req, reply) => {
    const q = TemplateQuery.parse(req.query);
    const period = q.periodId ? await prisma.payrollPeriod.findUnique({ where: { id: q.periodId } }) : null;
    if (q.periodId && !period) throw notFound('Payroll period');
    const detachment = q.detachmentId
      ? await prisma.detachment.findUnique({ where: { id: q.detachmentId } })
      : null;
    if (q.detachmentId && !detachment) throw notFound('Detachment');
    if (detachment) await assertDetachments(req, 'upload', [detachment.id]);

    const startDate = period ? isoDate(period.startDate)! : null;
    const endDate = period ? isoDate(period.endDate)! : null;
    const assignments = detachment
      ? await prisma.employeeAssignment.findMany({
          where: {
            detachmentId: detachment.id,
            ...(period
              ? { startDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }] }
              : { endDate: null }),
          },
          include: { employee: { include: { position: { select: { name: true } } } } },
          orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }, { startDate: 'asc' }],
        })
      : [];

    const guards = assignments
      .filter((a) => a.employee.employeeNo)
      .map((a) => ({
        employeeNo: a.employee.employeeNo!,
        name: fullName(a.employee),
        position: a.employee.position.name,
        from: isoDate(a.startDate)!,
        to: isoDate(a.endDate),
      }));
    const cutoff = period && `${period.code} (${startDate} to ${endDate})`;
    if (detachment?.zenHours) {
      const data = await buildZenHoursTemplate({ title: ['ZEN HOURS', detachment?.name, cutoff].filter(Boolean).join(' — '), guards });
      return sendXlsx(reply, ['Zen Hours', detachment?.name, period?.code].filter(Boolean).join(' ') + '.xlsx', data);
    }
    const settings = await getSettings(prisma);
    const data = await buildTemplate({
      title: ['DTR SUMMARY', detachment?.name, cutoff].filter(Boolean).join(' — '),
      period: startDate && endDate ? { startDate, endDate } : undefined,
      shifts: detachment ? shiftsOf(detachment) : undefined,
      shiftLabels: settings.shifts.map(shiftChoice),
      leave: { codes: settings.leaveCodes, hoursPerDay: settings.payroll.hoursPerDay },
      guards,
    });
    return sendXlsx(reply, ['DTR', detachment?.name, period?.code].filter(Boolean).join(' ') + '.xlsx', data);
  });

  app.get('/dtr/imports', { preHandler: canUpload }, async (req) => {
    const q = ListQuery.parse(req.query);
    const detachmentIds = withinScope(await scopeOf(req, 'upload'));
    const imports = await prisma.dtrImport.findMany({
      where: { periodId: q.periodId, ...(detachmentIds ? { detachmentId: { in: detachmentIds } } : {}) },
      orderBy: { createdAt: 'desc' },
      include: { detachment: { select: { id: true, name: true, client: { select: { code: true } } } } },
    });
    const users = await prisma.user.findMany({
      where: { id: { in: [...new Set(imports.map((i) => i.uploadedBy))] } },
      select: { id: true, fullName: true },
    });
    const userName = new Map(users.map((u) => [u.id, u.fullName]));
    return imports.map((i) => ({
      id: i.id,
      originalName: i.originalName,
      detachment: i.detachment && { id: i.detachment.id, name: i.detachment.name, client: i.detachment.client.code },
      status: i.status,
      rowCount: i.rowCount,
      errorCount: i.errorCount,
      uploadedBy: userName.get(i.uploadedBy) ?? null,
      createdAt: i.createdAt,
      committedAt: i.committedAt,
    }));
  });

  /** Uploads a DTR file for one detachment and cut-off. The rows are staged with their problems; nothing is committed yet. */
  app.post('/dtr/imports', { preHandler: canUpload }, async (req, reply) => {
    const q = UploadQuery.parse(req.query);
    const file = await req.file();
    if (!file) throw badRequest('Choose a file to upload');
    if (!/\.xlsx$/i.test(file.filename)) throw badRequest('Upload an Excel workbook (.xlsx). Save .xls or .csv files as .xlsx first.');
    const data = await file.toBuffer();

    const [period, detachment] = await Promise.all([
      prisma.payrollPeriod.findUnique({ where: { id: q.periodId } }),
      prisma.detachment.findUnique({ where: { id: q.detachmentId } }),
    ]);
    if (!period) throw notFound('Payroll period');
    if (!detachment) throw notFound('Detachment');
    await assertDetachments(req, 'upload', [detachment.id]);
    if (!periodAcceptsInputs(period.status)) {
      throw conflict(`Period ${period.code} is ${period.status.toLowerCase()}. Its DTR can only change while it is open.`);
    }

    const cutoff = { startDate: isoDate(period.startDate)!, endDate: isoDate(period.endDate)! };
    const sheet = await readSheet(data, { period: cutoff, shifts: shiftsOf(detachment), ...(await shiftOptionsOf()) });
    assertLayoutFits(sheet, detachment);
    const { rows, leave, noDtr } = await validate({ period: cutoff, detachment }, sheet);
    const errorCount = countErrors(rows, leave);
    const fileKey = `dtr/${period.code}/${randomUUID()}.xlsx`;
    await fileStorage.put(fileKey, data);

    const created = await prisma.$transaction(async (tx) => {
      await assertPeriodOpen(tx, period.id);
      const imp = await tx.dtrImport.create({
        data: {
          periodId: period.id,
          detachmentId: detachment.id,
          fileKey,
          originalName: file.filename.slice(0, 200),
          status: errorCount ? 'STAGED' : 'VALIDATED',
          rowCount: rows.length,
          errorCount,
          leaveRows: leaveJson(leave),
          uploadedBy: req.user!.id,
        },
      });
      await tx.dtrStaging.createMany({ data: stagingData(imp.id, rows) });
      await audit(tx, req, { action: 'dtrImport.upload', entity: 'dtr_import', entityId: imp.id, after: { ...imp, skipped: sheet.skipped, noDtr } });
      return imp;
    });
    return reply.status(201).send({ id: created.id, layout: sheet.layout, rowCount: rows.length, leave: leave.length, errorCount, skipped: sheet.skipped, noDtr });
  });

  /** An import with its rows, their problems, and their hours: as committed, or a preview of what commit would record. */
  app.get('/dtr/imports/:id', { preHandler: canUpload }, async (req) => {
    const imp = await loadImport(req, idParam(req.params));
    const staged = await prisma.dtrStaging.findMany({ where: { importId: imp.id }, orderBy: { rowNumber: 'asc' } });
    const [employees, uploader] = await Promise.all([
      prisma.employee.findMany({
        where: { id: { in: [...new Set(staged.map((s) => s.employeeId).filter((id): id is number => id !== null))] } },
        select: { id: true, employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true },
      }),
      prisma.user.findUnique({ where: { id: imp.uploadedBy }, select: { fullName: true } }),
    ]);
    const employeeById = new Map(employees.map((e) => [e.id, e]));

    // dayType is null for cut-off totals, which span day types.
    type Result = { dayType: string | null; lateMinutes: number; undertimeMinutes: number; hours: Partial<Record<HourCategory, string>> };
    const results = new Map<string, Result>();
    if (imp.status === 'COMMITTED') {
      const entries = await prisma.dtrEntry.findMany({ where: { importId: imp.id }, include: { hours: true } });
      for (const e of entries) {
        const hours = Object.fromEntries(e.hours.map((h) => [h.category, h.hours.toFixed(2)]));
        if (!e.timeIn) {
          const key = totalsKey(e.employeeId);
          const seen = results.get(key);
          results.set(key, { dayType: null, lateMinutes: 0, undertimeMinutes: 0, hours: { ...seen?.hours, ...hours } });
          continue;
        }
        results.set(entryKey(e.employeeId, e.workDate, e.timeIn), { dayType: e.dayType, lateMinutes: e.lateMinutes, undertimeMinutes: e.undertimeMinutes, hours });
      }
    } else if (imp.status !== 'DISCARDED') {
      const { startDate, endDate } = contextOf(imp).period;
      const holidays = await loadHolidays(prisma, imp.detachment.id, startDate, endDate);
      const breaks = await breaksOf();
      for (const s of staged) {
        if (!s.isValid) continue;
        const raw = s.raw as DtrRawRow;
        if (isZenHoursRow(raw)) {
          const hours = Object.fromEntries(HourCategory.options.filter((c) => raw[c]).map((c) => [c, Number(raw[c]).toFixed(2)]));
          results.set(totalsKey(s.employeeId!), { dayType: null, lateMinutes: 0, undertimeMinutes: 0, hours });
          continue;
        }
        const shift = shiftFromStaging(s, breaks);
        const calc = entryHours(shift, holidays);
        results.set(entryKey(s.employeeId!, shift.workDate, shift.timeIn), { ...calc, hours: hoursJson(calc) });
      }
    }
    const resultOf = (s: (typeof staged)[number]) => {
      if (!s.employeeId) return null;
      if (isZenHoursRow(s.raw as DtrRawRow)) return results.get(totalsKey(s.employeeId)) ?? null;
      return s.workDate && s.timeIn ? (results.get(entryKey(s.employeeId, s.workDate, s.timeIn)) ?? null) : null;
    };

    const rows = staged.map((s) => {
      const issues = s.errors as unknown as DtrIssue[];
      const employee = s.employeeId ? employeeById.get(s.employeeId) : undefined;
      return {
        id: s.id,
        rowNumber: s.rowNumber,
        raw: s.raw as DtrRawRow,
        employeeId: s.employeeId,
        employeeName: employee ? fullName(employee) : null,
        employeeNo: employee?.employeeNo ?? null,
        issues,
        isValid: s.isValid,
        result: resultOf(s),
      };
    });
    // The file's leave; once committed, with the status of the leave it filed.
    const leaveKey = (employeeId: number | null, date: string | null, code: string | null) => `${employeeId}|${date}|${code}`;
    const filed =
      imp.status === 'COMMITTED'
        ? new Map(
            (await prisma.leaveRecord.findMany({ where: { importId: imp.id }, select: { employeeId: true, startDate: true, code: true, status: true } })).map((l) => [
              leaveKey(l.employeeId, isoDate(l.startDate), l.code),
              l.status,
            ]),
          )
        : new Map<string, string>();
    const leave = leaveOf(imp).map((l) => ({ ...l, status: filed.get(leaveKey(l.employeeId, l.date, l.code)) ?? null }));
    return {
      id: imp.id,
      originalName: imp.originalName,
      status: imp.status,
      rowCount: imp.rowCount,
      errorCount: imp.errorCount,
      warningCount: rows.filter((r) => r.issues.some((i) => i.severity === 'warning')).length,
      uploadedBy: uploader?.fullName ?? null,
      createdAt: imp.createdAt,
      committedAt: imp.committedAt,
      period: {
        id: imp.period.id,
        code: imp.period.code,
        startDate: isoDate(imp.period.startDate),
        endDate: isoDate(imp.period.endDate),
        status: imp.period.status,
      },
      detachment: { id: imp.detachment.id, name: imp.detachment.name, client: imp.detachment.client.code },
      rows,
      leave,
    };
  });

  /** The rows with their problems, in the layout they were uploaded in, as a workbook that can be corrected and uploaded again. */
  app.get('/dtr/imports/:id/report', { preHandler: canUpload }, async (req, reply) => {
    const imp = await loadImport(req, idParam(req.params));
    const staged = await prisma.dtrStaging.findMany({ where: { importId: imp.id }, orderBy: [{ rowNumber: 'asc' }, { id: 'asc' }] });
    const rows = staged.map((s) => ({ rowNumber: s.rowNumber, raw: s.raw as DtrRawRow, issues: s.errors as unknown as DtrIssue[] }));
    const title = `DTR check — ${imp.detachment.name} — ${imp.period.code}`;
    const data = rows.some((r) => isZenHoursRow(r.raw))
      ? await buildZenHoursReport({ title, rows })
      : rows.some((r) => isSummaryRow(r.raw))
        ? await buildSummaryReport({ title, period: contextOf(imp).period, rows })
        : await buildReport(rows);
    return sendXlsx(reply, `DTR check ${imp.detachment.name} ${imp.period.code}.xlsx`, data);
  });

  /** Checks the rows again, e.g. after adding a missing employee or assignment to the masterfile. */
  app.post('/dtr/imports/:id/revalidate', { preHandler: canUpload }, async (req) => {
    const imp = await loadImport(req, idParam(req.params));
    if (imp.status !== 'STAGED' && imp.status !== 'VALIDATED') throw conflict(`This import is already ${imp.status.toLowerCase()}`);
    return restage(imp);
  });

  /**
   * Matches a Zen Hours row to an employee by hand, then checks the import again. The row's name and
   * ID are remembered for the client, so its later uploads find the employee by them too.
   */
  app.post('/dtr/imports/:id/rows/:rowId/match', { preHandler: canUpload }, async (req) => {
    const imp = await loadImport(req, idParam(req.params));
    const rowId = idParam(req.params, 'rowId');
    const { employeeId } = MatchBody.parse(req.body);
    if (imp.status !== 'STAGED' && imp.status !== 'VALIDATED') throw conflict(`This import is already ${imp.status.toLowerCase()}`);
    const row = await prisma.dtrStaging.findFirst({ where: { id: rowId, importId: imp.id } });
    if (!row) throw notFound('Row');
    const raw = row.raw as DtrRawRow;
    if (!isZenHoursRow(raw)) throw badRequest('Only rows of a Zen Hours upload are matched by hand. Correct the Employee ID in the file.');
    if (!(await prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } }))) throw notFound('Employee');

    const keys = [
      ...(raw.employeeName && nameKey(raw.employeeName) ? [{ kind: 'NAME' as const, alias: nameKey(raw.employeeName) }] : []),
      ...(raw.employeeNo && idKey(raw.employeeNo) ? [{ kind: 'ID' as const, alias: idKey(raw.employeeNo) }] : []),
    ];
    await prisma.$transaction(async (tx) => {
      for (const key of keys) {
        const where = { clientId_kind_alias: { clientId: imp.detachment.clientId, ...key } };
        const before = await tx.employeeAlias.findUnique({ where });
        const saved = await tx.employeeAlias.upsert({
          where,
          create: { clientId: imp.detachment.clientId, ...key, employeeId, matchedBy: req.user!.id },
          update: { employeeId, matchedBy: req.user!.id },
        });
        await audit(tx, req, { action: 'employeeAlias.save', entity: 'employee_alias', entityId: saved.id, before, after: saved });
      }
    });
    return restage(imp);
  });

  /** Creates the DTR entries and their hour breakdown. Only allowed when no row has an error. */
  app.post('/dtr/imports/:id/commit', { preHandler: canUpload }, async (req) => {
    const imp = await loadImport(req, idParam(req.params));
    if (imp.status !== 'STAGED' && imp.status !== 'VALIDATED') throw conflict(`This import is already ${imp.status.toLowerCase()}`);
    const checked = await restage(imp);
    if (checked.errorCount) {
      throw conflict(`${checked.errorCount} row(s) have errors. Correct them in the file and upload it again.`);
    }
    const { startDate, endDate } = contextOf(imp).period;
    let leave = { filed: 0, replaced: 0, kept: [] as string[] };

    const entries = await prisma.$transaction(
      async (tx) => {
        await assertPeriodOpen(tx, imp.periodId);
        const updated = await tx.dtrImport.updateMany({
          where: { id: imp.id, status: 'VALIDATED' },
          data: { status: 'COMMITTED', committedAt: new Date() },
        });
        if (!updated.count) throw conflict('This import changed meanwhile. Reload the page.');
        leave = await fileLeave(tx, imp.id, `Uploaded on DTR Upload (${imp.originalName})`.slice(0, 500));
        if (leave.filed || leave.replaced) await audit(tx, req, { action: 'dtrImport.leave', entity: 'dtr_import', entityId: imp.id, after: leave });

        const staged = await tx.dtrStaging.findMany({ where: { importId: imp.id, isValid: true }, orderBy: { rowNumber: 'asc' } });
        if (staged.some((s) => isZenHoursRow(s.raw as DtrRawRow))) {
          // Cut-off totals: an entry per guard and day type, dated the cut-off's first day, without times.
          const totals = staged.flatMap((s) => totalsByDayType(s.raw as DtrRawRow).map((t) => ({ employeeId: s.employeeId!, ...t })));
          // The guards' rejected cut-off totals at this detachment are replaced by these.
          const replaced = await tx.dtrEntry.deleteMany({
            where: { periodId: imp.periodId, detachmentId: imp.detachment.id, timeIn: null, status: 'REJECTED', employeeId: { in: [...new Set(totals.map((t) => t.employeeId))] } },
          });
          if (replaced.count) await audit(tx, req, { action: 'dtrEntry.replaceRejected', entity: 'dtr_import', entityId: imp.id, after: { removed: replaced.count } });
          const created = await tx.dtrEntry.createManyAndReturn({
            data: totals.map((t) => ({
              periodId: imp.periodId,
              employeeId: t.employeeId,
              detachmentId: imp.detachment.id,
              importId: imp.id,
              workDate: imp.period.startDate,
              dayType: t.dayType,
            })),
            select: { id: true, employeeId: true, dayType: true },
          });
          const idByKey = new Map(created.map((e) => [`${e.employeeId}|${e.dayType}`, e.id]));
          await tx.dtrEntryHours.createMany({
            data: totals.flatMap((t) =>
              Object.entries(t.hours).map(([category, hours]) => ({
                entryId: idByKey.get(`${t.employeeId}|${t.dayType}`)!,
                category: category as HourCategory,
                hours: hours.toFixed(2),
              })),
            ),
          });
          await audit(tx, req, { action: 'dtrImport.commit', entity: 'dtr_import', entityId: imp.id, after: { entries: created.length, cutoffTotals: true } });
          return created.length;
        }

        const holidays = await loadHolidays(tx, imp.detachment.id, startDate, endDate);
        const breaks = await breaksOf(tx);
        const computed = staged.map((s) => {
          const shift = shiftFromStaging(s, breaks);
          return { s, shift, calc: entryHours(shift, holidays) };
        });
        // Rejected shifts on the days uploaded are replaced: the upload is their correction.
        const days = [...new Map(computed.map(({ s }) => [`${s.employeeId}|${isoDate(s.workDate!)}`, { employeeId: s.employeeId!, workDate: s.workDate! }])).values()];
        if (days.length) {
          const replaced = await tx.dtrEntry.deleteMany({ where: { status: 'REJECTED', OR: days } });
          if (replaced.count) await audit(tx, req, { action: 'dtrEntry.replaceRejected', entity: 'dtr_import', entityId: imp.id, after: { removed: replaced.count } });
        }
        const created = await tx.dtrEntry.createManyAndReturn({
          data: computed.map(({ s, shift, calc }) => ({
            periodId: imp.periodId,
            employeeId: s.employeeId!,
            detachmentId: imp.detachment.id,
            importId: imp.id,
            workDate: s.workDate!,
            timeIn: shift.timeIn,
            timeOut: shift.timeOut,
            scheduledIn: shift.scheduledIn,
            scheduledOut: shift.scheduledOut,
            isRestDay: shift.isRestDay,
            regularMinutes: shift.regularMinutes,
            breakMinutes: shift.breakMinutes ?? 0,
            dayType: calc.dayType,
            lateMinutes: calc.lateMinutes,
            undertimeMinutes: calc.undertimeMinutes,
            remarks: (s.raw as DtrRawRow).remarks ?? null,
          })),
          select: { id: true, employeeId: true, workDate: true, timeIn: true },
        });
        // Shifts, so every entry has a time in.
        const idByKey = new Map(created.map((e) => [entryKey(e.employeeId, e.workDate, e.timeIn!), e.id]));
        await tx.dtrEntryHours.createMany({
          data: computed.flatMap(({ s, shift, calc }) =>
            Object.entries(calc.hours).map(([category, hours]) => ({
              entryId: idByKey.get(entryKey(s.employeeId!, shift.workDate, shift.timeIn))!,
              category: category as HourCategory,
              hours: hours.toFixed(2),
            })),
          ),
        });
        await audit(tx, req, { action: 'dtrImport.commit', entity: 'dtr_import', entityId: imp.id, after: { entries: created.length } });
        return created.length;
      },
      { timeout: 60_000 },
    );
    return { entries, leave };
  });

  /** Discards an import. A committed one also removes its DTR entries, as long as none has been approved or rejected. */
  app.post('/dtr/imports/:id/discard', { preHandler: canUpload }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const imp = await tx.dtrImport.findUnique({ where: { id } });
      if (!imp) throw notFound('DTR import');
      await assertDetachments(req, 'upload', [imp.detachmentId]);
      if (imp.status === 'DISCARDED') throw conflict('This import is already discarded');
      let entriesRemoved = 0;
      let leaveRemoved = 0;
      if (imp.status === 'COMMITTED') {
        await assertPeriodOpen(tx, imp.periodId);
        const decided = await tx.dtrEntry.count({ where: { importId: id, status: { not: 'PENDING' } } });
        if (decided) throw conflict(`${decided} of its DTR entries were already approved or rejected, so it can't be discarded`);
        entriesRemoved = (await tx.dtrEntry.deleteMany({ where: { importId: id } })).count;
        const decidedLeave = await tx.leaveRecord.count({ where: { importId: id, status: { not: 'PENDING' } } });
        if (decidedLeave) throw conflict(`${decidedLeave} of its leave was already approved or rejected, so it can't be discarded`);
        leaveRemoved = (await tx.leaveRecord.deleteMany({ where: { importId: id } })).count;
      }
      await tx.dtrImport.update({ where: { id }, data: { status: 'DISCARDED' } });
      await audit(tx, req, {
        action: 'dtrImport.discard',
        entity: 'dtr_import',
        entityId: id,
        before: { status: imp.status },
        after: { status: 'DISCARDED', entriesRemoved, leaveRemoved },
      });
      return { entriesRemoved, leaveRemoved };
    });
  });
};
