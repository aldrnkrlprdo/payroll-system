import { ContractualDeduction, maskNumber, type EmployeeData } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { config } from '../../config/env.js';
import { audit } from '../../core/audit/audit.js';
import { createFieldCipher, mask } from '../../infrastructure/security/crypto.js';
import { badRequest } from '../../core/http/index.js';
import { dayBefore, isoDate, money, todayManila, toDate } from '../../shared/format.js';

export const cipher = createFieldCipher(config.FIELD_ENCRYPTION_KEY);

/** Encrypted columns and the plain field each one holds. */
export const SENSITIVE_FIELDS = {
  bankAccount: 'bankAccountEnc',
  tin: 'tinEnc',
  sssNo: 'sssNoEnc',
  philhealthNo: 'philhealthNoEnc',
  pagibigNo: 'pagibigNoEnc',
} as const;
type SensitiveField = keyof typeof SENSITIVE_FIELDS;

export const employeeInclude = {
  position: { select: { id: true, code: true, name: true } },
  assignments: {
    where: { endDate: null },
    orderBy: { startDate: 'desc' },
    take: 1,
    include: {
      detachment: {
        select: {
          id: true,
          name: true,
          buCode: true,
          client: { select: { id: true, code: true, name: true } },
        },
      },
    },
  },
  rates: { where: { effectiveTo: null }, orderBy: { effectiveFrom: 'desc' }, take: 1 },
} satisfies Prisma.EmployeeInclude;

export type EmployeeRow = Prisma.EmployeeGetPayload<{ include: typeof employeeInclude }>;

export function fullName(e: { lastName: string; firstName: string; middleName: string | null; suffix: string | null }) {
  const first = [e.firstName, e.suffix].filter(Boolean).join(' ');
  return `${e.lastName}, ${first}${e.middleName ? ` ${e.middleName.charAt(0)}.` : ''}`;
}

/** Shapes an employee for the API. Sensitive fields are decrypted only when allowed, otherwise masked. */
export function serializeEmployee(e: EmployeeRow, showSensitive: boolean) {
  const sensitive = Object.fromEntries(
    (Object.entries(SENSITIVE_FIELDS) as Array<[SensitiveField, (typeof SENSITIVE_FIELDS)[SensitiveField]]>).map(
      ([field, column]) => {
        const plain = cipher.decrypt(e[column]);
        return [field, showSensitive ? plain : mask(plain)];
      },
    ),
  ) as Record<SensitiveField, string | null>;

  const assignment = e.assignments[0];
  const rate = e.rates[0];
  return {
    id: e.id,
    employeeNo: e.employeeNo,
    lastName: e.lastName,
    firstName: e.firstName,
    middleName: e.middleName,
    suffix: e.suffix,
    fullName: fullName(e),
    taxStatus: e.taxStatus,
    maritalStatus: e.maritalStatus,
    dateOfBirth: isoDate(e.dateOfBirth),
    ...sensitive,
    sensitiveMasked: !showSensitive,
    licenseNo: e.licenseNo,
    licenseExpiry: isoDate(e.licenseExpiry),
    dateHired: isoDate(e.dateHired),
    position: e.position,
    status: e.status,
    statusEffectiveDate: isoDate(e.statusEffectiveDate),
    payFrequency: e.payFrequency,
    group: e.group,
    vlCredits: e.vlCredits ? e.vlCredits.toString() : null,
    slCredits: e.slCredits ? e.slCredits.toString() : null,
    // Only the mandatory deductions; a value no longer offered (e.g. an earlier OTHER) is dropped.
    contractualDeductions: e.contractualDeductions.filter((x): x is ContractualDeduction => ContractualDeduction.safeParse(x).success),
    detachment: assignment ? { ...assignment.detachment, since: isoDate(assignment.startDate) } : null,
    rate: rate ? { rateType: rate.rateType, dailyRate: money(rate.dailyRate), monthlyRate: money(rate.monthlyRate), since: isoDate(rate.effectiveFrom) } : null,
    updatedAt: e.updatedAt,
  };
}

/** Columns written from the form, with sensitive values encrypted. */
export function employeeColumns(input: EmployeeData) {
  return {
    employeeNo: input.employeeNo ?? null,
    lastName: input.lastName.toUpperCase(),
    firstName: input.firstName.toUpperCase(),
    middleName: input.middleName?.toUpperCase() ?? null,
    suffix: input.suffix?.toUpperCase() ?? null,
    taxStatus: input.taxStatus ?? null,
    maritalStatus: input.maritalStatus ?? null,
    dateOfBirth: toDate(input.dateOfBirth),
    bankAccountEnc: cipher.encrypt(input.bankAccount),
    tinEnc: cipher.encrypt(input.tin),
    sssNoEnc: cipher.encrypt(input.sssNo),
    philhealthNoEnc: cipher.encrypt(input.philhealthNo),
    pagibigNoEnc: cipher.encrypt(input.pagibigNo),
    licenseNo: input.licenseNo ?? null,
    licenseExpiry: toDate(input.licenseExpiry),
    dateHired: toDate(input.dateHired),
    positionId: input.positionId,
    status: input.status,
    statusEffectiveDate: toDate(input.statusEffectiveDate),
    payFrequency: input.payFrequency,
    ...(input.group !== undefined && { group: input.group }),
    ...(input.vlCredits !== undefined && { vlCredits: input.vlCredits }),
    ...(input.slCredits !== undefined && { slCredits: input.slCredits }),
    ...(input.contractualDeductions !== undefined && { contractualDeductions: [...new Set(input.contractualDeductions)] }),
  };
}

/**
 * The rate to save. A daily rate is required for a fixed daily rate, and the salary for a monthly
 * one; the detachment's minimum wage needs neither. Payroll flags a rate below the minimum.
 */
export async function validateRate(
  db: Prisma.TransactionClient,
  input: EmployeeData,
): Promise<{ rateType: EmployeeData['rateType']; dailyRate: string | null; monthlyRate: string | null }> {
  if (input.rateType === 'AREA_MINIMUM') return { rateType: 'AREA_MINIMUM', dailyRate: null, monthlyRate: null };
  if (input.rateType === 'MONTHLY') {
    if (!input.monthlyRate) throw badRequest('Enter the monthly salary', [{ path: 'monthlyRate', message: 'Required for this rate' }]);
    return { rateType: 'MONTHLY', dailyRate: null, monthlyRate: input.monthlyRate };
  }
  if (!input.dailyRate) throw badRequest('Enter the daily rate', [{ path: 'dailyRate', message: 'Required for this rate' }]);
  return { rateType: input.rateType, dailyRate: input.dailyRate, monthlyRate: null };
}

/**
 * Ends the current effective-dated row and starts a new one today. If the current row
 * also started today, it is replaced in place, so same-day corrections don't pile up rows.
 */
export async function replaceCurrentRate(
  tx: Prisma.TransactionClient,
  employeeId: number,
  rate: { rateType: EmployeeData['rateType']; dailyRate: string | null; monthlyRate: string | null },
) {
  const today = todayManila();
  const current = await tx.employeeRate.findFirst({ where: { employeeId, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
  const same = (a: Prisma.Decimal | null, b: string | null) => money(a) === (b ? Number(b).toFixed(2) : null);
  if (current && current.rateType === rate.rateType && same(current.dailyRate, rate.dailyRate) && same(current.monthlyRate, rate.monthlyRate)) {
    return;
  }
  if (current && isoDate(current.effectiveFrom)! >= today) {
    await tx.employeeRate.update({ where: { id: current.id }, data: rate });
    return;
  }
  if (current) await tx.employeeRate.update({ where: { id: current.id }, data: { effectiveTo: toDate(dayBefore(today)) } });
  await tx.employeeRate.create({ data: { employeeId, ...rate, effectiveFrom: toDate(today)! } });
}

/** Moves the employee to another detachment from today (or clears it), keeping the history. */
export async function replaceCurrentAssignment(tx: Prisma.TransactionClient, employeeId: number, detachmentId: number | null) {
  const today = todayManila();
  const current = await tx.employeeAssignment.findFirst({ where: { employeeId, endDate: null }, orderBy: { startDate: 'desc' } });
  if ((current?.detachmentId ?? null) === detachmentId) return;
  if (current && isoDate(current.startDate)! >= today) {
    if (detachmentId) await tx.employeeAssignment.update({ where: { id: current.id }, data: { detachmentId } });
    else await tx.employeeAssignment.delete({ where: { id: current.id } });
    return;
  }
  if (current) await tx.employeeAssignment.update({ where: { id: current.id }, data: { endDate: toDate(dayBefore(today)) } });
  if (detachmentId) await tx.employeeAssignment.create({ data: { employeeId, detachmentId, startDate: toDate(today)! } });
}

type Rate = Awaited<ReturnType<typeof validateRate>>;

/** Adds an employee with their rate and detachment from the date hired (or today). */
export async function createEmployee(tx: Prisma.TransactionClient, req: FastifyRequest, input: EmployeeData, rate: Rate) {
  const e = await tx.employee.create({ data: employeeColumns(input) });
  const start = toDate(input.dateHired ?? todayManila())!;
  await tx.employeeRate.create({ data: { employeeId: e.id, ...rate, effectiveFrom: start } });
  if (input.detachmentId) {
    await tx.employeeAssignment.create({ data: { employeeId: e.id, detachmentId: input.detachmentId, startDate: start } });
  }
  const full = await tx.employee.findUniqueOrThrow({ where: { id: e.id }, include: employeeInclude });
  await audit(tx, req, { action: 'employee.create', entity: 'employee', entityId: e.id, after: auditSnapshot(full) });
  return full;
}

/** Saves an employee's form; a new rate or detachment starts today, keeping the history. */
export async function updateEmployee(tx: Prisma.TransactionClient, req: FastifyRequest, before: EmployeeRow, input: EmployeeData, rate: Rate) {
  const id = before.id;
  const sensitiveChanged = changedSensitiveFields(before, input);
  await tx.employee.update({ where: { id }, data: employeeColumns(input) });
  await replaceCurrentRate(tx, id, rate);
  await replaceCurrentAssignment(tx, id, input.detachmentId ?? null);
  const after = await tx.employee.findUniqueOrThrow({ where: { id }, include: employeeInclude });
  await audit(tx, req, {
    action: 'employee.update',
    entity: 'employee',
    entityId: id,
    before: auditSnapshot(before),
    after: { ...auditSnapshot(after), sensitiveChanged },
  });
  return after;
}

/** Audit-safe snapshot: sensitive values are replaced by whether they are set. */
export function auditSnapshot(e: EmployeeRow) {
  const s = serializeEmployee(e, true);
  return {
    ...s,
    // Only the last 4 characters of a sensitive number are recorded.
    ...Object.fromEntries(Object.keys(SENSITIVE_FIELDS).map((f) => [f, s[f as SensitiveField] ? maskNumber(s[f as SensitiveField]!) : null])),
    position: s.position.code,
    detachment: s.detachment?.name ?? null,
  };
}

/** Which encrypted fields changed, compared by decrypted value. */
export function changedSensitiveFields(before: EmployeeRow, input: EmployeeData): string[] {
  return (Object.entries(SENSITIVE_FIELDS) as Array<[SensitiveField, (typeof SENSITIVE_FIELDS)[SensitiveField]]>)
    .filter(([field, column]) => (cipher.decrypt(before[column]) ?? null) !== (input[field] ?? null))
    .map(([field]) => field);
}
