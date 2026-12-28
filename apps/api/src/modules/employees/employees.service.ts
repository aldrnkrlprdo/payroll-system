import {
  type AllowanceBasis,
  allowanceInForce,
  type AllowanceKind,
  type ContractualDeduction,
  EmployeeAllowanceInput,
  type EmployeeAllowanceMode,
  type EmployeeData,
  EmployeeListQuery,
  type EmployeeSort,
  GOV_AGENCY_LABELS,
  LoanInput,
  loanName,
  normalizeEmployeeNo,
  STATUTORY_DEDUCTION_NAMES,
  statutoryKeyOf,
} from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { assertUnused, badRequest, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { isoDate, money, toDate } from '../../shared/format.js';
import type { getSettings } from '../../shared/settings.js';
import { auditSnapshot, createEmployee, fullName, serializeEmployee, updateEmployee, validateRate } from './employees.domain.js';
import type { EmployeesRepository } from './employees.repository.js';

interface Deps {
  db: Db;
  repo: EmployeesRepository;
  transaction: Transaction;
  getSettings: typeof getSettings;
}

type ListQuery = ReturnType<typeof EmployeeListQuery.parse>;
type LoanData = ReturnType<typeof LoanInput.parse>;
type AllowanceData = ReturnType<typeof EmployeeAllowanceInput.parse>;

function serializeLoan(l: Prisma.EmployeeLoanGetPayload<object>) {
  return {
    id: l.id,
    employeeId: l.employeeId,
    agency: l.agency,
    type: l.type,
    status: l.status,
    grantedDate: isoDate(l.grantedDate),
    amortization: money(l.amortization),
    deductOn: l.deductOn,
    principal: money(l.principal),
    startDate: isoDate(l.startDate),
    endDate: isoDate(l.endDate),
    notes: l.notes,
  };
}

function loanColumns(input: LoanData) {
  return {
    agency: input.agency,
    type: input.type,
    status: input.status,
    grantedDate: toDate(input.grantedDate),
    amortization: input.amortization,
    deductOn: input.deductOn,
    principal: input.principal ?? null,
    startDate: toDate(input.startDate)!,
    endDate: toDate(input.endDate ?? null),
    notes: input.notes ?? null,
  };
}

function serializeAllowance(a: Prisma.EmployeeAllowanceGetPayload<object>) {
  return {
    id: a.id,
    employeeId: a.employeeId,
    mode: a.mode as EmployeeAllowanceMode,
    name: a.name,
    kind: a.kind as AllowanceKind,
    amount: money(a.amount),
    basis: a.basis as AllowanceBasis | null,
    taxable: a.taxable,
    startDate: isoDate(a.startDate)!,
    endDate: isoDate(a.endDate),
    notes: a.notes,
  };
}

function allowanceColumns(input: AllowanceData) {
  return {
    mode: input.mode,
    name: input.name,
    kind: input.kind,
    amount: input.amount ?? null,
    basis: input.basis ?? null,
    taxable: input.taxable,
    startDate: toDate(input.startDate)!,
    endDate: toDate(input.endDate ?? null),
    notes: input.notes ?? null,
  };
}

export function createEmployeesService({ db, repo, transaction, getSettings }: Deps) {
  /**
   * The loan type must be one of the agency's types in Settings. A loan keeps a type that has since
   * been taken off the list, as long as it isn't changed.
   */
  async function assertLoanType(tx: Db, input: LoanData, before?: { agency: string; type: string }) {
    if (before && before.agency === input.agency && before.type === input.type) return;
    const { loanTypes } = await getSettings(tx);
    if (!loanTypes.some((t) => t.agency === input.agency && t.name === input.type)) {
      const message = `${input.type} is not a ${GOV_AGENCY_LABELS[input.agency]} loan type in Settings`;
      throw badRequest(message, [{ path: 'type', message }]);
    }
  }

  /**
   * An override or exclusion names an allowance in Settings (it keeps one since taken off Settings,
   * as long as the name isn't changed); an employee's own allowance doesn't, or it would be paid
   * twice. One name has one entry at a time.
   */
  async function checkAllowance(tx: Db, employeeId: number, input: AllowanceData, before?: { id: number; name: string }): Promise<AllowanceData> {
    const fail = (path: string, message: string) => badRequest(message, [{ path, message }]);
    const { allowances } = await getSettings(tx);
    const inSettings = allowances.find((a) => a.name.toLowerCase() === input.name.toLowerCase());
    let name = input.name;
    if (input.mode === 'ADD' && inSettings) {
      throw fail('name', `${inSettings.name} is an allowance in Settings: override it or leave it out instead`);
    }
    // SSS, PhilHealth and Pag-IBIG (the Deductions tab) are in Settings → Deductions, by their own names.
    const statutory = statutoryKeyOf(input.name);
    if (statutory) name = STATUTORY_DEDUCTION_NAMES[statutory];
    else if (input.mode !== 'ADD') {
      if (inSettings) name = inSettings.name;
      else if (before?.name !== input.name) throw fail('name', `${input.name} is not an allowance in Settings`);
    }
    const others = await repo.allowancesNamed(tx, employeeId, name, before?.id);
    const clash = others.find((o) => allowanceInForce({ startDate: isoDate(o.startDate)!, endDate: isoDate(o.endDate) }, input.startDate, input.endDate ?? '9999-12-31'));
    if (clash) {
      const until = clash.endDate ? ` to ${isoDate(clash.endDate)}` : ' (ongoing)';
      throw fail('startDate', `Overlaps the ${clash.name} entry from ${isoDate(clash.startDate)}${until}. Set an Until Date on it first.`);
    }
    return { ...input, name };
  }

  return {
    /** A page of the employee list, searched, filtered and sorted. */
    async list(q: ListQuery) {
      const terms = q.search?.split(/[\s,]+/).filter(Boolean) ?? [];
      const where: Prisma.EmployeeWhereInput = {
        id: q.ids ? { in: q.ids } : undefined,
        status: q.status,
        AND: terms.map((t) => ({
          OR: [
            { lastName: { contains: t, mode: 'insensitive' } },
            { firstName: { contains: t, mode: 'insensitive' } },
            { employeeNo: { contains: t, mode: 'insensitive' } },
          ],
        })),
        assignments: q.detachmentId ? { some: { detachmentId: q.detachmentId, endDate: null } } : undefined,
      };
      const skip = (q.page - 1) * q.pageSize;
      const byName: Prisma.EmployeeOrderByWithRelationInput[] = [{ lastName: q.sort === 'name' ? q.dir : 'asc' }, { firstName: q.sort === 'name' ? q.dir : 'asc' }];
      const sortBy: Record<Exclude<EmployeeSort, 'detachment' | 'employeeNo'>, Prisma.EmployeeOrderByWithRelationInput[]> = {
        name: byName,
        position: [{ position: { name: q.dir } }, ...byName],
        dateHired: [{ dateHired: { sort: q.dir, nulls: 'last' } }, ...byName],
        status: [{ status: q.dir }, ...byName],
      };
      // The detachment is the current assignment's, and employee numbers sort as numbers ("1",
      // "00002", "00010"): neither can be ordered by in the query, so the matching IDs are ordered
      // here, then the page is loaded. Without a number or detachment last either way.
      const byNumber = (a: string | null, b: string | null) => {
        if (a === b) return 0;
        if (a === null) return 1;
        if (b === null) return -1;
        return normalizeEmployeeNo(a).localeCompare(normalizeEmployeeNo(b), undefined, { numeric: true }) * (q.dir === 'asc' ? 1 : -1);
      };
      const pageIds =
        q.sort === 'employeeNo'
          ? (await repo.numbers(db, where, byName))
              .map((e, k) => ({ ...e, k }))
              .sort((a, b) => byNumber(a.employeeNo, b.employeeNo) || a.k - b.k)
              .slice(skip, skip + q.pageSize)
              .map((e) => e.id)
          : q.sort === 'detachment'
            ? (await repo.currentPosts(db, where, byName))
                .map((e, k) => ({ id: e.id, k, post: e.assignments[0]?.detachment.name ?? null }))
                // The name order breaks ties.
                .sort((a, b) => (a.post === b.post ? a.k - b.k : a.post === null ? 1 : b.post === null ? -1 : a.post.localeCompare(b.post) * (q.dir === 'asc' ? 1 : -1)))
                .slice(skip, skip + q.pageSize)
                .map((e) => e.id)
            : null;
      const [total, found] = await Promise.all([
        repo.count(db, where),
        pageIds ? repo.byIds(db, pageIds) : repo.page(db, where, sortBy[q.sort as Exclude<EmployeeSort, 'detachment' | 'employeeNo'>], skip, q.pageSize),
      ]);
      const rows = pageIds ? pageIds.map((id) => found.find((e) => e.id === id)!) : found;
      return {
        total,
        page: q.page,
        pageSize: q.pageSize,
        rows: rows.map((e) => {
          const s = serializeEmployee(e, false);
          return {
            id: s.id,
            employeeNo: s.employeeNo,
            fullName: s.fullName,
            position: s.position.name,
            status: s.status,
            detachment: s.detachment ? `${s.detachment.name}` : null,
            client: s.detachment?.client.code ?? null,
            dateHired: s.dateHired,
            licenseExpiry: s.licenseExpiry,
          };
        }),
      };
    },

    /** One employee; ID numbers only for roles that may see them, and that access is logged (RA 10173). */
    async get(actor: AuditActor, id: number, showSensitive: boolean) {
      const e = await repo.find(db, id);
      if (!e) throw notFound('Employee');
      if (showSensitive) await audit(db, actor, { action: 'employee.view', entity: 'employee', entityId: id });
      return serializeEmployee(e, showSensitive);
    },

    async create(actor: AuditActor, input: EmployeeData) {
      const rate = await validateRate(db, input);
      const created = await transaction((tx) => createEmployee(tx, actor, input, rate));
      return serializeEmployee(created, true);
    },

    async update(actor: AuditActor, id: number, input: EmployeeData) {
      const rate = await validateRate(db, input);
      const updated = await transaction(async (tx) => {
        const before = await repo.find(tx, id);
        if (!before) throw notFound('Employee');
        return updateEmployee(tx, actor, before, input, rate);
      });
      return serializeEmployee(updated, true);
    },

    /** A contractual employee's deductions taken, ticked on their Deductions tab. */
    async setContractualDeductions(actor: AuditActor, id: number, deductions: ContractualDeduction[]) {
      const updated = await transaction(async (tx) => {
        const before = await repo.find(tx, id);
        if (!before) throw notFound('Employee');
        const after = await repo.setContractualDeductions(tx, id, [...new Set(deductions)]);
        await audit(tx, actor, { action: 'employee.update', entity: 'employee', entityId: id, before: auditSnapshot(before), after: auditSnapshot(after) });
        return after;
      });
      return serializeEmployee(updated, true);
    },

    /**
     * Removes an employee added by mistake, with their rate, deployment and loan records. One with
     * DTR, pay or other records is given a final status (resigned, terminated) instead.
     */
    remove: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.withUsage(tx, id);
        if (!before) throw notFound('Employee');
        const c = before._count;
        assertUnused(
          fullName(before),
          {
            'DTR entries': c.dtrEntries,
            'leave or attendance records': c.leaveRecords + c.attendance,
            expenses: c.expenses,
            'payroll records': c.payrollLines + c.adjustments,
            'billing records': c.billingLines,
          },
          'Set their status to Resigned or Terminated instead.',
        );
        await repo.delete(tx, id);
        await audit(tx, actor, { action: 'employee.delete', entity: 'employee', entityId: id, before: auditSnapshot(before) });
        return { id };
      }),

    async history(id: number) {
      const [rates, assignments] = await Promise.all([repo.rates(db, id), repo.assignments(db, id)]);
      return {
        rates: rates.map((r) => ({
          rateType: r.rateType,
          dailyRate: money(r.dailyRate),
          monthlyRate: money(r.monthlyRate),
          effectiveFrom: isoDate(r.effectiveFrom),
          effectiveTo: isoDate(r.effectiveTo),
        })),
        assignments: assignments.map((a) => ({ detachment: a.detachment.name, client: a.detachment.client.code, startDate: isoDate(a.startDate), endDate: isoDate(a.endDate) })),
      };
    },

    // ─── Loans ──────────────────────────────────────────────────────────────

    loans: async (employeeId: number) => (await repo.loans(db, employeeId)).map(serializeLoan),

    addLoan: (actor: AuditActor, employeeId: number, input: LoanData) =>
      transaction(async (tx) => {
        const e = await repo.findPlain(tx, employeeId);
        if (!e) throw notFound('Employee');
        await assertLoanType(tx, input);
        const created = await repo.createLoan(tx, { employeeId, ...loanColumns(input) });
        await audit(tx, actor, { action: 'loan.create', entity: 'employee_loan', entityId: created.id, after: { employee: fullName(e), ...serializeLoan(created) } });
        return serializeLoan(created);
      }),

    /** Deactivates a loan: it is no longer deducted, and the date is kept as its Until Date. */
    deactivateLoan: (actor: AuditActor, id: number, endDate: string) =>
      transaction(async (tx) => {
        const before = await repo.loan(tx, id);
        if (!before) throw notFound('Loan');
        if (endDate < isoDate(before.startDate)!) {
          const message = `Before the loan's From Date (${isoDate(before.startDate)})`;
          throw badRequest(message, [{ path: 'endDate', message }]);
        }
        const updated = await repo.updateLoan(tx, id, { status: 'INACTIVE', endDate: toDate(endDate) });
        await audit(tx, actor, { action: 'loan.deactivate', entity: 'employee_loan', entityId: id, before: serializeLoan(before), after: serializeLoan(updated) });
        return serializeLoan(updated);
      }),

    /** Corrects a loan. Deductions already in payroll keep the amounts they were taken at. */
    updateLoan: (actor: AuditActor, id: number, input: LoanData) =>
      transaction(async (tx) => {
        const before = await repo.loan(tx, id);
        if (!before) throw notFound('Loan');
        await assertLoanType(tx, input, before);
        const updated = await repo.updateLoan(tx, id, loanColumns(input));
        await audit(tx, actor, { action: 'loan.update', entity: 'employee_loan', entityId: id, before: serializeLoan(before), after: serializeLoan(updated) });
        return serializeLoan(updated);
      }),

    /** Removes a loan entered by mistake. One already deducted in payroll is deactivated instead. */
    removeLoan: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.loanWithDeductions(tx, id);
        if (!before) throw notFound('Loan');
        // A loan payroll still deducts must be deactivated first. Once inactive or paid it can go:
        // its payroll deductions keep their agency, type and amount, and only lose the link to it.
        if (before.status === 'ACTIVE' || before.status === 'ON_HOLD') {
          assertUnused(`This ${loanName(before.agency, before.type)}`, { 'payroll deductions': before._count.deductions }, 'Deactivate it first.');
        }
        await repo.deleteLoan(tx, id);
        await audit(tx, actor, { action: 'loan.delete', entity: 'employee_loan', entityId: id, before: serializeLoan(before) });
        return { id };
      }),

    // ─── Allowances ─────────────────────────────────────────────────────────

    allowances: async (employeeId: number) => (await repo.allowances(db, employeeId)).map(serializeAllowance),

    addAllowance: (actor: AuditActor, employeeId: number, parsed: AllowanceData) =>
      transaction(async (tx) => {
        const e = await repo.findPlain(tx, employeeId);
        if (!e) throw notFound('Employee');
        const input = await checkAllowance(tx, employeeId, parsed);
        const row = await repo.createAllowance(tx, { employeeId, ...allowanceColumns(input) });
        await audit(tx, actor, { action: 'allowance.create', entity: 'employee_allowance', entityId: row.id, after: { employee: fullName(e), ...serializeAllowance(row) } });
        return serializeAllowance(row);
      }),

    /** Changes an employee's allowance. Payrolls already computed keep what they paid until recomputed. */
    updateAllowance: (actor: AuditActor, id: number, parsed: AllowanceData) =>
      transaction(async (tx) => {
        const before = await repo.allowance(tx, id);
        if (!before) throw notFound('Allowance');
        const input = await checkAllowance(tx, before.employeeId, parsed, before);
        const updated = await repo.updateAllowance(tx, id, allowanceColumns(input));
        await audit(tx, actor, { action: 'allowance.update', entity: 'employee_allowance', entityId: id, before: serializeAllowance(before), after: serializeAllowance(updated) });
        return serializeAllowance(updated);
      }),

    /** Removes an employee's allowance. Payrolls already computed keep what they paid. */
    removeAllowance: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.allowance(tx, id);
        if (!before) throw notFound('Allowance');
        await repo.deleteAllowance(tx, id);
        await audit(tx, actor, { action: 'allowance.delete', entity: 'employee_allowance', entityId: id, before: serializeAllowance(before) });
        return { id };
      }),
  };
}

export type EmployeesService = ReturnType<typeof createEmployeesService>;
