import { ClientInput, DetachmentInput, shiftChoice, shiftLabel } from '@payroll/shared';
import ExcelJS from 'exceljs';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requirePermission } from '../../core/auth/index.js';
import {
  addDropdowns,
  type BulkRow,
  bulkResult,
  instructionsSheet,
  norm,
  readRows,
  type SheetColumn,
  type SheetRow,
  sendWorkbook,
  templateSheet,
  uploadedWorkbook,
  YES_NO,
  yesNo,
} from '../../shared/bulk-import.js';
import { todayManila } from '../../shared/format.js';
import { badRequest } from '../../core/http/index.js';
import { getSettings } from '../../shared/settings.js';
import { readTime } from '../dtr/dtr.sheet.js';
import { APPROVER_ROLES, createDetachment, updateDetachment } from './clients.routes.js';

// Bulk upload of clients and their detachments: a workbook with a Clients and a Detachments sheet,
// each row adding a new record or updating one on file. Blank cells keep what is on file.

const MAX_ROWS = 3000;

type ClientField = 'id' | 'code' | 'name' | 'address' | 'tin' | 'vatRegistered' | 'paymentTermsDays' | 'isActive';
const CLIENT_COLUMNS: SheetColumn<ClientField>[] = [
  { field: 'id', header: 'Record No.', width: 11 },
  { field: 'code', header: 'Code', width: 12 },
  { field: 'name', header: 'Name', width: 36 },
  { field: 'address', header: 'Address', width: 40 },
  { field: 'tin', header: 'TIN', width: 18, text: true },
  { field: 'vatRegistered', header: 'VAT registered', width: 14 },
  { field: 'paymentTermsDays', header: 'Payment terms (days)', width: 20 },
  { field: 'isActive', header: 'Active', width: 9 },
];

type DetachmentField =
  | 'id'
  | 'client'
  | 'name'
  | 'buCode'
  | 'dayShiftStart'
  | 'zenHours'
  | 'isActive'
  | 'primaryApprover'
  | 'secondaryApprover1'
  | 'secondaryApprover2'
  | 'secondaryApprover3';
/** Secondary approvers get a column each; the last one also takes several, separated by commas. */
const SECONDARY: readonly DetachmentField[] = ['secondaryApprover1', 'secondaryApprover2', 'secondaryApprover3'];
const NONE = 'None';
const DETACHMENT_COLUMNS: SheetColumn<DetachmentField>[] = [
  { field: 'id', header: 'Record No.', width: 11 },
  { field: 'client', header: 'Client code', width: 12 },
  { field: 'name', header: 'Name', width: 34 },
  { field: 'buCode', header: 'BU code', width: 11, text: true },
  { field: 'dayShiftStart', header: 'Shift code', width: 28 },
  { field: 'zenHours', header: 'Zen Hours DTR', width: 14 },
  { field: 'isActive', header: 'Active', width: 9 },
  { field: 'primaryApprover', header: 'Primary approver', width: 24 },
  { field: 'secondaryApprover1', header: 'Secondary approver 1', width: 24 },
  { field: 'secondaryApprover2', header: 'Secondary approver 2', width: 24 },
  { field: 'secondaryApprover3', header: 'Secondary approver 3', width: 24 },
];

type ClientData = z.output<typeof ClientInput>;
type DetachmentData = z.output<typeof DetachmentInput>;
type ClientRow = BulkRow & { id?: number; input?: ClientData };
type DetachmentRow = BulkRow & { id?: number; clientCode?: string; input?: DetachmentData };

const header = <F extends string>(columns: readonly SheetColumn<F>[], field: F) => columns.find((c) => c.field === field)!.header;
const same = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b) ? [...a].sort().join() === [...b].sort().join() : (a ?? null) === (b ?? null) || String(a ?? '').toUpperCase() === String(b ?? '').toUpperCase();
/** The columns whose values differ between what is on file and the row. */
const changedColumns = <F extends string>(columns: readonly SheetColumn<F>[], before: Record<string, unknown>, after: Record<string, unknown>) =>
  columns.filter((c) => c.field !== 'id' && !same(before[c.field], after[c.field])).map((c) => c.header);
const issues = <F extends string>(columns: readonly SheetColumn<F>[], error: z.ZodError, alias: Record<string, F> = {}) =>
  error.issues.map((i) => {
    const path = String(i.path[0]);
    return `${columns.find((c) => c.field === (alias[path] ?? path))?.header ?? path}: ${i.message}`;
  });

async function lookups() {
  const [settings, users] = await Promise.all([getSettings(prisma), prisma.user.findMany({ select: { id: true, fullName: true, username: true, role: true, isActive: true }, orderBy: { fullName: 'asc' } })]);
  // A Settings shift by its code, its label or its listed choice; the start time is what a detachment keeps.
  const shifts = settings.shifts.filter((s, i, all) => all.findIndex((x) => x.start === s.start) === i);
  const shiftBy = new Map<string, string>();
  for (const s of shifts) {
    shiftBy.set(norm(shiftChoice(s)), s.start);
    shiftBy.set(norm(shiftLabel(s)), s.start);
    if (s.code) shiftBy.set(norm(s.code), s.start);
  }
  const shiftName = (start: string) => {
    const s = shifts.find((x) => x.start === start);
    return s ? shiftChoice(s) : start;
  };
  const approvers = users.filter((u) => u.isActive && APPROVER_ROLES.includes(u.role));
  const userBy = new Map<string, number | 'ambiguous'>();
  for (const u of users) {
    const key = norm(u.fullName);
    userBy.set(key, userBy.has(key) && userBy.get(key) !== u.id ? 'ambiguous' : u.id);
  }
  for (const u of users) userBy.set(norm(u.username), u.id);
  const userName = new Map(users.map((u) => [u.id, u.fullName]));
  return { shifts, shiftBy, shiftName, approvers, userBy, userName };
}
type Lookups = Awaited<ReturnType<typeof lookups>>;

/** Secondary approvers' names across their columns, the ones past the last column in it. */
function secondaryCells(names: string[]) {
  return { secondaryApprover1: names[0] ?? null, secondaryApprover2: names[1] ?? null, secondaryApprover3: names.slice(2).join(', ') || null };
}

/** Checks the Clients sheet against the clients on file. */
async function checkClients(rows: SheetRow<ClientField>[]) {
  const onFile = await prisma.client.findMany();
  const byId = new Map(onFile.map((c) => [c.id, c]));
  const byCode = new Map(onFile.map((c) => [c.code.toUpperCase(), c]));
  const seenIds = new Map<number, number>();
  const seenCodes = new Map<string, number>();
  const result: ClientRow[] = [];
  for (const { row, cells } of rows) {
    const errors: string[] = [];
    const idText = cells.get('id');
    let before = idText ? (/^\d+$/.test(idText) ? byId.get(Number(idText)) : undefined) : cells.get('code') ? byCode.get(cells.get('code')!.toUpperCase()) : undefined;
    if (idText && !before) errors.push(`Record No. ${idText} is not on file. Leave it blank for a new client.`);
    if (before) {
      if (seenIds.has(before.id)) errors.push(`Same client as row ${seenIds.get(before.id)}`);
      seenIds.set(before.id, row);
    }
    const code = cells.get('code')?.toUpperCase();
    if (code) {
      const other = byCode.get(code);
      if (other && before && other.id !== before.id) errors.push(`Code ${code} belongs to ${other.name}`);
      if (seenCodes.has(code)) errors.push(`Code ${code} is also on row ${seenCodes.get(code)}`);
      seenCodes.set(code, row);
    }
    const current: Record<string, unknown> = before
      ? { code: before.code, name: before.name, address: before.address, tin: before.tin, vatRegistered: before.vatRegistered, paymentTermsDays: before.paymentTermsDays, isActive: before.isActive }
      : {};
    const draft: Record<string, unknown> = { ...current };
    for (const col of CLIENT_COLUMNS) {
      const text = cells.get(col.field);
      if (text === undefined || col.field === 'id') continue;
      if (col.field === 'vatRegistered' || col.field === 'isActive') {
        const v = YES_NO.read(text);
        if (v) draft[col.field] = v === 'YES';
        else errors.push(`${col.header}: "${text}" is not Yes or No`);
      } else if (col.field === 'paymentTermsDays') {
        if (/^\d+$/.test(text)) draft.paymentTermsDays = Number(text);
        else errors.push(`${col.header}: "${text}" is not a number of days`);
      } else draft[col.field] = text;
    }
    let input: ClientData | undefined;
    if (!errors.length) {
      const parsed = ClientInput.safeParse(draft);
      if (parsed.success) input = parsed.data;
      else errors.push(...issues(CLIENT_COLUMNS, parsed.error));
    }
    const changes = before && input ? changedColumns(CLIENT_COLUMNS, current, input) : [];
    result.push({
      sheet: 'Clients',
      row,
      action: before ? (changes.length ? 'update' : 'unchanged') : 'create',
      name: input?.name ?? cells.get('name') ?? '',
      key: input?.code ?? code ?? null,
      changes,
      errors,
      warnings: [],
      id: before?.id,
      input,
    });
  }
  return result;
}

/** Checks the Detachments sheet against the detachments on file and the clients on file or on the Clients sheet. */
async function checkDetachments(rows: SheetRow<DetachmentField>[], clientRows: ClientRow[], look: Lookups) {
  const onFile = await prisma.detachment.findMany({ include: { client: { select: { code: true } }, secondaryApprovers: true } });
  const clients = await prisma.client.findMany({ select: { id: true, code: true } });
  // Client codes after this upload: those on file, renamed or added on the Clients sheet.
  const codeOf = new Map(clients.map((c) => [c.id, c.code]));
  for (const c of clientRows) if (c.id && c.input) codeOf.set(c.id, c.input.code);
  const codes = new Set([...codeOf.values(), ...clientRows.filter((c) => !c.id && c.input).map((c) => c.input!.code)]);
  const byId = new Map(onFile.map((d) => [d.id, d]));
  const byKey = new Map(onFile.map((d) => [`${codeOf.get(d.clientId)}|${d.name.toUpperCase()}`, d]));
  const seen = new Map<string, number>();
  const result: DetachmentRow[] = [];
  const userId = (text: string, column: string, errors: string[]) => {
    const id = look.userBy.get(norm(text));
    if (typeof id === 'number') return id;
    errors.push(`${column}: ${id === 'ambiguous' ? `more than one user is named "${text}"; use the username` : `"${text}" is not a user`}`);
    return undefined;
  };
  for (const { row, cells, raw } of rows) {
    const errors: string[] = [];
    const warnings: string[] = [];
    const idText = cells.get('id');
    const clientCode = cells.get('client')?.toUpperCase();
    const name = cells.get('name')?.toUpperCase();
    let before = idText ? (/^\d+$/.test(idText) ? byId.get(Number(idText)) : undefined) : clientCode && name ? byKey.get(`${clientCode}|${name}`) : undefined;
    if (idText && !before) errors.push(`Record No. ${idText} is not on file. Leave it blank for a new detachment.`);
    const code = clientCode ?? (before ? codeOf.get(before.clientId) : undefined);
    if (!code) errors.push('Client code: required for a new detachment');
    else if (!codes.has(code)) errors.push(`Client code: "${code}" is not a client on file or on the Clients sheet`);
    else if (before && codeOf.get(before.clientId) !== code) errors.push(`Client code: a detachment can't move to another client (it is under ${codeOf.get(before.clientId)})`);
    const finalName = name ?? before?.name;
    if (code && finalName) {
      const key = `${code}|${finalName}`;
      if (seen.has(key)) errors.push(`${finalName} under ${code} is also on row ${seen.get(key)}`);
      seen.set(key, row);
      const other = byKey.get(key);
      if (other && before && other.id !== before.id) errors.push(`${code} already has a detachment named ${finalName}`);
    }

    const current: Record<string, unknown> = before
      ? {
          name: before.name,
          buCode: before.buCode,
          dayShiftStart: before.dayShiftStart,
          zenHours: before.zenHours,
          isActive: before.isActive,
          primaryApproverId: before.primaryApproverId,
          secondaryApproverIds: before.secondaryApprovers.map((a) => a.userId),
        }
      : { dayShiftStart: look.shifts[0]?.start ?? '06:00' };
    const draft: Record<string, unknown> = { ...current };
    for (const col of DETACHMENT_COLUMNS) {
      const text = cells.get(col.field);
      if (text === undefined || col.field === 'id' || col.field === 'client' || SECONDARY.includes(col.field)) continue;
      if (col.field === 'zenHours' || col.field === 'isActive') {
        const v = YES_NO.read(text);
        if (v) draft[col.field] = v === 'YES';
        else errors.push(`${col.header}: "${text}" is not Yes or No`);
      } else if (col.field === 'dayShiftStart') {
        const start = look.shiftBy.get(norm(text)) ?? readTime(raw.get(col.field) ?? null);
        if (start) {
          draft[col.field] = start;
          if (!look.shifts.some((s) => s.start === start)) warnings.push(`${col.header}: ${start} is not a shift in Settings`);
        } else errors.push(`${col.header}: "${text}" is not a shift in Settings or a time`);
      } else if (col.field === 'primaryApprover') {
        const id = userId(text, col.header, errors);
        if (id) draft.primaryApproverId = id;
      } else draft[col.field] = text;
    }
    // Secondary approvers: any filled in replace those on file; "None" removes them all; all blank keeps them.
    const secondary = SECONDARY.flatMap((f) =>
      (cells.get(f) ?? '')
        .split(/[,;\n]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => [header(DETACHMENT_COLUMNS, f), t] as const),
    );
    if (secondary.length) {
      const named = secondary.filter(([, t]) => norm(t) !== norm(NONE));
      draft.secondaryApproverIds = named.map(([column, t]) => userId(t, column, errors)).filter((id) => id !== undefined);
    }
    // Approvers already set stay valid; new ones must be active users who can approve DTR.
    const approverIds = [draft.primaryApproverId, ...((draft.secondaryApproverIds as number[] | undefined) ?? [])].filter((id): id is number => typeof id === 'number');
    for (const id of approverIds) {
      const kept = id === current.primaryApproverId || (current.secondaryApproverIds as number[] | undefined)?.includes(id);
      if (!kept && !look.approvers.some((u) => u.id === id)) errors.push(`${look.userName.get(id)} is not an active user who can approve DTR`);
    }

    // Compared as columns; the secondary approvers as one set under the first column.
    const asRow = (d: Record<string, unknown>) => ({ ...d, primaryApprover: d.primaryApproverId, secondaryApprover1: d.secondaryApproverIds, secondaryApprover2: null, secondaryApprover3: null });
    const changed = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      changedColumns(DETACHMENT_COLUMNS, asRow(a), asRow(b)).map((h) => (h === header(DETACHMENT_COLUMNS, 'secondaryApprover1') ? 'Secondary approvers' : h));
    // A detachment left as it is passes as is, even one still without a primary approver.
    const untouched = before && !errors.length && !changed(current, draft).length;
    let input: DetachmentData | undefined;
    if (!errors.length && !untouched) {
      const parsed = DetachmentInput.safeParse(draft);
      if (parsed.success) input = parsed.data;
      else errors.push(...issues(DETACHMENT_COLUMNS, parsed.error, { primaryApproverId: 'primaryApprover', secondaryApproverIds: 'secondaryApprover1' }));
    }
    const changes = before && input ? changed(current, input) : [];
    result.push({
      sheet: 'Detachments',
      row,
      action: before ? (changes.length ? 'update' : 'unchanged') : 'create',
      name: finalName ?? '',
      key: code ?? null,
      changes,
      errors,
      warnings,
      id: before?.id,
      clientCode: code,
      input,
    });
  }
  return result;
}

export const clientBulkRoutes: FastifyPluginAsync = async (app) => {
  const canWrite = requirePermission('clients.write');

  /** The upload template, with the clients and detachments on file when `current` is set. */
  app.get('/clients/bulk/template.xlsx', { preHandler: canWrite }, async (req, reply) => {
    const q = z.object({ current: z.enum(['0', '1']).default('0') }).parse(req.query);
    const look = await lookups();
    const wb = new ExcelJS.Workbook();
    const cs = templateSheet(wb, 'Clients', CLIENT_COLUMNS, 3);
    const ds = templateSheet(wb, 'Detachments', DETACHMENT_COLUMNS, 3);
    if (q.current === '1') {
      const clients = await prisma.client.findMany({
        orderBy: { code: 'asc' },
        include: { detachments: { orderBy: { name: 'asc' }, include: { secondaryApprovers: { select: { userId: true } } } } },
      });
      for (const c of clients) {
        cs.addRow({ id: c.id, code: c.code, name: c.name, address: c.address, tin: c.tin, vatRegistered: yesNo(c.vatRegistered), paymentTermsDays: c.paymentTermsDays, isActive: yesNo(c.isActive) });
        for (const d of c.detachments) {
          ds.addRow({
            id: d.id,
            client: c.code,
            name: d.name,
            buCode: d.buCode,
            dayShiftStart: look.shiftName(d.dayShiftStart),
            zenHours: yesNo(d.zenHours),
            isActive: yesNo(d.isActive),
            primaryApprover: d.primaryApproverId ? look.userName.get(d.primaryApproverId) : null,
            ...secondaryCells(d.secondaryApprovers.map((a) => look.userName.get(a.userId) ?? '')),
          });
        }
      }
    }
    const yes = YES_NO.labels;
    addDropdowns(
      wb,
      [
        ['VAT registered', yes],
        ['Active', yes],
        ['Zen Hours DTR', yes],
        ['Shift code', look.shifts.map(shiftChoice)],
        ['Approver', look.approvers.map((u) => u.fullName), ['Primary approver', ...SECONDARY.map((f) => header(DETACHMENT_COLUMNS, f))]],
      ],
      [
        [cs, CLIENT_COLUMNS],
        [ds, DETACHMENT_COLUMNS],
      ],
    );
    instructionsSheet(wb, [
      'CLIENT AND DETACHMENT BULK UPLOAD',
      '',
      'Clients sheet: one row per client. Detachments sheet: one row per detachment, under its client by Client code. Upload it on Clients > Bulk upload: the file is checked first, and nothing is saved until you confirm.',
      'New record: leave Record No. blank. A new client needs Code and Name; VAT registered and Active default to Yes, Payment terms to 30 days.',
      'A new detachment needs Client code, Name and Primary approver; its client can be on file or new on the Clients sheet. Shift code defaults to the first shift in Settings.',
      'Update a record: keep its Record No. (or, without it, the client Code, or the detachment Client code and Name). Only the cells you fill in are changed: a blank cell keeps what is on file.',
      "Shift code: pick a shift from Settings, or type its code or start time. A DTR's Night shift starts 12 hours after it.",
      'Approvers: a user who can approve DTR, picked from the list or typed by full name or username. Secondary approver 1 to 3 hold one each; for more, list them in Secondary approver 3 separated by commas.',
      `Secondary approvers filled in replace those on file; all three blank keeps them; "${NONE}" in Secondary approver 1 removes them all.`,
      'A detachment cannot move to another client here.',
    ]);
    return sendWorkbook(reply, wb, q.current === '1' ? `Clients ${todayManila()}.xlsx` : 'Client upload template.xlsx');
  });

  /** Checks an uploaded workbook (`commit=0`), or saves it (`commit=1`) when no row has an error. All rows are saved together or none. */
  app.post('/clients/bulk', { preHandler: canWrite }, async (req) => {
    const q = z.object({ commit: z.enum(['0', '1']).default('0') }).parse(req.query);
    const wb = await uploadedWorkbook(req);
    const cs = wb.getWorksheet('Clients');
    const ds = wb.getWorksheet('Detachments');
    if (!cs && !ds) throw badRequest('The workbook needs a Clients or a Detachments sheet. Use the file from Download template.');
    const clientRows = cs ? await checkClients(readRows(cs, CLIENT_COLUMNS, ['code', 'name'], MAX_ROWS)) : [];
    const detachmentRows = ds ? await checkDetachments(readRows(ds, DETACHMENT_COLUMNS, ['client', 'name'], MAX_ROWS), clientRows, await lookups()) : [];
    const rows: Array<ClientRow | DetachmentRow> = [...clientRows, ...detachmentRows];
    return bulkResult(rows, q.commit === '1', async (toSave) => {
      await prisma.$transaction(
        async (tx) => {
          // Clients first, so new detachments can go under clients added here.
          for (const r of toSave.filter((r): r is ClientRow => r.sheet === 'Clients')) {
            if (r.id) {
              const before = await tx.client.findUniqueOrThrow({ where: { id: r.id } });
              const updated = await tx.client.update({ where: { id: r.id }, data: r.input! });
              await audit(tx, req, { action: 'client.update', entity: 'client', entityId: r.id, before, after: updated });
            } else {
              const created = await tx.client.create({ data: r.input! });
              await audit(tx, req, { action: 'client.create', entity: 'client', entityId: created.id, after: created });
            }
          }
          const clientIds = new Map((await tx.client.findMany({ select: { id: true, code: true } })).map((c) => [c.code, c.id]));
          for (const r of toSave.filter((r): r is DetachmentRow => r.sheet === 'Detachments')) {
            if (r.id) await updateDetachment(tx, req, r.id, r.input!);
            else await createDetachment(tx, req, clientIds.get(r.clientCode!)!, r.input!);
          }
        },
        { timeout: 120_000, maxWait: 10_000 },
      );
    });
  });
};
