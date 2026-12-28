import { computePayrollLine, daysPayPerCutoff, dec, lessAbsences, roundHours, sumMoney, roundMoney, type Dec, type LoanDeduction, type OtherDeduction, type PayrollLineInput, type PayrollLineResult, type RateTables, type StatutoryRule } from '@payroll/payroll-engine';
import {
  allowanceApplies,
  allowancesFor,
  CREDITED_LEAVE_TYPES,
  creditedLeaveDays,
  daysPerCutoff,
  isOfficer,
  CONTRACTUAL_DEDUCTION_LABELS,
  STATUTORY_DEDUCTION_NAMES,
  statutoryKeyOf,
  type StatutoryKey,
  ContractualDeduction,
  DEDUCTED_LOAN_STATUSES,
  HOUR_CATEGORY_INFO,
  isDeductionLine,
  leaveDaysInRange,
  PAYABLE_STATUSES,
  type AllowanceBasis,
  type AllowanceKind,
  type AllowanceLine,
  type AllowanceSetting,
  type EmployeeAllowanceMode,
  type HourCategory,
  type OwnAllowance,
  type PayFrequency,
  type StatutoryDeduction,
} from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { isoDate } from '../../shared/format.js';
import { getSettings } from '../../shared/settings.js';
import type { SssParts } from './payroll.sss.js';
import { inForce, loadRateTables, minimumWages } from '../gov-tables/gov-tables.repository.js';
import { fullName } from '../employees/employees.service.js';

// Builds a payroll run for a locked period: one line per employee with approved DTR, paid leave,
// approved expenses, or adjustments. Each line keeps a snapshot of the rates it used.

const d = (v: Prisma.Decimal | null | undefined): Dec => dec(v?.toString() ?? '0');
const leaveDates = (l: { startDate: Date; endDate: Date; days: Prisma.Decimal }) => ({ startDate: isoDate(l.startDate)!, endDate: isoDate(l.endDate)!, days: Number(l.days) });
const s = (v: Dec) => v.toFixed(2);


export interface LineDetails {
  rateType: string;
  /** Days paid this cut-off to staff not on timekeeping: head office staff's and officers' days a month. */
  fixedPayDays?: string;
  /** Head office staff paid on days a month (e.g. 26) rather than their DTR: the days a month. */
  daysPerMonth?: number;
  /** One of the officers in Settings → Payroll (e.g. the owners): no DTR, fixed days. */
  officer?: boolean;
  /** Government deductions set on the employee's record, e.g. "SSS 300.00 a cut-off; Pag-IBIG not deducted". */
  overrides?: string;
  /** A contractual employee's deductions taken, e.g. "Contractual: SSS, Pag-IBIG deducted" or "...: no deductions". */
  contractual?: string;
  /** Why some deductions were not taken, e.g. a single parent's PhilHealth share and withholding tax. */
  exempt?: string;
  /** The detachment whose minimum wage was paid, on the minimum wage. */
  wageDetachment: string | null;
  categories: Partial<Record<HourCategory, { hours: string; amount: string; nightDiff: string }>>;
  leaveDays: string;
  /** Sick and vacation leave in the cut-off: paid from head office staff's credits, unpaid beyond them and for guards. */
  sickVacationLeave?: { days: string; paid: string; unpaid: string };
  leavePay: string;
  contributionBase: string;
  taxableIncome: string;
  firstHalf: { basicPay: string; sss: string; philhealth: string; pagibig: string; source: string } | null;
  detachments: Array<{ id: number; name: string; hours: string }>;
  /** The allowances paid and deductions taken, as set in Settings when computed. Missing on payrolls computed before allowances moved to Settings. */
  allowances?: AllowanceLine[];
  /** SSS by part (regular, MPF, EC). Missing on payrolls computed before parts were recorded; null when it could not be split. */
  sss?: SssParts | null;
}

export async function computePayrollRun(tx: Prisma.TransactionClient, periodId: number, userId: number) {
  const period = await tx.payrollPeriod.findUniqueOrThrow({ where: { id: periodId } });
  const from = isoDate(period.startDate)!;
  const to = isoDate(period.endDate)!;
  const payDate = isoDate(period.payDate)!;
  const half = period.half === 'SECOND' ? 'SECOND' : 'FIRST';
  const { payroll: settings, allowances, statutory } = await getSettings(tx);
  const warnings: string[] = [];
  // SSS, PhilHealth and Pag-IBIG as Settings → Deductions sets them; one turned off is not computed.
  const rule = (x: StatutoryDeduction & { ec?: string }): StatutoryRule | null =>
    x.enabled
      ? { method: x.method, percentOf: x.percentOf, employee: dec(x.employee || '0'), employer: dec(x.employer || '0'), ec: dec(x.ec || '0'), beforeTax: x.beforeTax }
      : null;
  const statutoryRules = { sss: rule(statutory.sss), philhealth: rule(statutory.philhealth), pagibig: rule(statutory.pagibig) };
  const off = ([['SSS', statutory.sss], ['PhilHealth', statutory.philhealth], ['Pag-IBIG', statutory.pagibig]] as const).filter(([, x]) => !x.enabled);
  if (off.length) warnings.push(`Turned off in Settings → Deductions, not deducted: ${off.map(([name]) => name).join(', ')}.`);

  const [entries, expenses, adjustments, leave, creditedLeave, awol, loans, wages] = await Promise.all([
    tx.dtrEntry.findMany({
      where: { periodId, status: 'APPROVED' },
      select: { employeeId: true, detachmentId: true, hours: true, detachment: { select: { name: true } } },
    }),
    tx.expense.findMany({ where: { periodId, status: 'APPROVED' }, select: { id: true, employeeId: true, amount: true } }),
    tx.payrollAdjustment.findMany({ where: { periodId }, select: { employeeId: true, amount: true } }),
    // Paid leave other than sick and vacation leave, which goes by the employee's group below.
    tx.leaveRecord.findMany({
      where: { status: 'APPROVED', isPaid: true, type: { notIn: [...CREDITED_LEAVE_TYPES] }, startDate: { lte: period.endDate }, endDate: { gte: period.startDate } },
    }),
    // Approved sick and vacation leave from the start of the year (paid or not): no work, no pay for
    // guards; paid from their yearly credits for head office staff. In the cut-off, they and days
    // flagged AWOL are the days absent an allowance paid per cut-off less absences counts.
    tx.leaveRecord.findMany({
      where: { status: 'APPROVED', type: { in: [...CREDITED_LEAVE_TYPES] }, startDate: { lte: period.endDate }, endDate: { gte: new Date(`${from.slice(0, 4)}-01-01`) } },
      select: { employeeId: true, type: true, startDate: true, endDate: true, days: true, employee: { select: { group: true } } },
    }),
    tx.attendanceFlag.findMany({ where: { periodId, type: 'AWOL' }, select: { employeeId: true, date: true } }),
    tx.employeeLoan.findMany({
      where: {
        status: { in: [...DEDUCTED_LOAN_STATUSES] },
        startDate: { lte: period.endDate },
        OR: [{ endDate: null }, { endDate: { gte: period.startDate } }],
        deductOn: { in: [half, 'BOTH'] },
      },
    }),
    minimumWages(tx, to),
  ]);

  // The officers in Settings (Active) are paid their fixed days every cut-off they are employed in,
  // with or without DTR. Everyone else, head office staff included, is paid by their DTR.
  const fixedPay = await tx.employee.findMany({
    where: {
      employeeNo: { not: null },
      status: 'ACTIVE',
      AND: [{ OR: [{ dateHired: null }, { dateHired: { lte: period.endDate } }] }],
    },
    select: { id: true, employeeNo: true, status: true, group: true },
  }).then((list) => list.filter((e) => isOfficer(e, settings.officerEmployeeNos)));

  // The payroll is the officers and the employees with DTR in the cut-off: approved shifts, or
  // approved paid leave (filed on DTR Entry or DTR Upload). Anyone else is left out, even with an
  // expense or an adjustment; the warnings name them so nothing goes unseen.
  const withDtr = new Set([
    ...entries.map((e) => e.employeeId),
    ...leave.map((l) => l.employeeId),
    ...creditedLeave.filter((l) => l.employee.group === 'HEAD_OFFICE' && leaveDaysInRange(leaveDates(l), from, to) > 0).map((l) => l.employeeId),
  ]);
  const officerIds = new Set(fixedPay.map((e) => e.id));
  const employeeIds = [...new Set([...officerIds, ...withDtr])];
  const included = new Set(employeeIds);
  const leftOut = new Set([...expenses.map((e) => e.employeeId), ...adjustments.map((a) => a.employeeId)].filter((id) => !included.has(id)));
  if (leftOut.size) {
    const names = await tx.employee.findMany({ where: { id: { in: [...leftOut] } }, select: { lastName: true, firstName: true, middleName: true, suffix: true } });
    warnings.push(`Left out, no DTR in this cut-off, with an approved expense or an adjustment that is not paid: ${names.map(fullName).join('; ')}.`);
  }
  const employees = await tx.employee.findMany({
    where: { id: { in: employeeIds } },
    include: {
      rates: { where: inForce(to), orderBy: { effectiveFrom: 'desc' }, take: 1 },
      assignments: {
        where: { startDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }] },
        orderBy: { startDate: 'desc' },
        take: 1,
        include: { detachment: { select: { id: true, name: true } } },
      },
    },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  // Employees' own allowances and overrides of Settings in force in the cut-off, one per name: the
  // latest From Date wins should two overlap.
  const ownAllowances = new Map<number, OwnAllowance[]>();
  for (const a of await tx.employeeAllowance.findMany({
    where: { employeeId: { in: employeeIds }, startDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }] },
    orderBy: { startDate: 'desc' },
  })) {
    const list = ownAllowances.get(a.employeeId) ?? [];
    if (list.some((o) => o.name.toLowerCase() === a.name.toLowerCase())) continue;
    list.push({
      mode: a.mode as EmployeeAllowanceMode,
      name: a.name,
      kind: a.kind as AllowanceKind,
      amount: a.amount ? s(d(a.amount)) : null,
      basis: a.basis as AllowanceBasis | null,
      taxable: a.taxable,
    });
    ownAllowances.set(a.employeeId, list);
  }
  const tablesByFrequency = new Map<PayFrequency, RateTables>();

  const lines: Array<{ employeeId: number; detachmentId: number | null; data: Omit<Prisma.PayrollLineCreateManyInput, 'runId'>; loans: LoanDeduction[]; expenseIds: number[] }> = [];

  for (const emp of employees) {
    const name = fullName(emp);
    // Head office staff are paid by their DTR like guards, with paid VL/SL from their credits and no SIL.
    const headOffice = emp.group === 'HEAD_OFFICE';
    // Officers (Settings → Payroll, e.g. the owners) need no DTR while Active: they are paid the
    // officers' days a month (e.g. 26 → 13 per semi-monthly cut-off), and DTR they have is not paid.
    const officer = isOfficer(emp, settings.officerEmployeeNos);
    const monthBasis = officer ? settings.headOfficeDaysPerMonth : null;
    const fixedDays = monthBasis ? dec(daysPerCutoff(monthBasis, emp.payFrequency)) : null;
    const own = fixedDays ? [] : entries.filter((e) => e.employeeId === emp.id);
    if (fixedDays && entries.some((e) => e.employeeId === emp.id)) {
      warnings.push(`${name}: an executive, so their DTR in this cut-off was not paid; the fixed ${fixedDays.toString()} days were.`);
    }

    // Sick and vacation leave in the cut-off: no work, no pay for guards; paid from the year's credits
    // for head office staff, and unpaid beyond them.
    const ownCredited = creditedLeave.filter((l) => l.employeeId === emp.id);
    const credited = (type: (typeof CREDITED_LEAVE_TYPES)[number], credits: number) =>
      creditedLeaveDays(ownCredited.filter((l) => l.type === type).map(leaveDates), credits, from, to);
    const vlSl = (headOffice
      ? [credited('VACATION', emp.vlCredits ? Number(emp.vlCredits) : settings.vlCreditsPerYear), credited('SICK', emp.slCredits ? Number(emp.slCredits) : settings.slCreditsPerYear)]
      : [credited('VACATION', 0), credited('SICK', 0)]
    ).reduce((n, c) => ({ inPeriod: n.inPeriod + c.inPeriod, paid: n.paid + c.paid, unpaid: n.unpaid + c.unpaid }), { inPeriod: 0, paid: 0, unpaid: 0 });
    if (headOffice && vlSl.unpaid > 0) warnings.push(`${name}: ${vlSl.unpaid} days of sick or vacation leave go beyond their credits for the year, so they were not paid.`);

    // Hours per category, and per detachment to find where the employee mainly worked. Regular
    // (not overtime) hours give the days worked there, for per-day allowances.
    const hours: Partial<Record<HourCategory, Dec>> = {};
    const byDetachment = new Map<number, { name: string; hours: Dec; regular: Dec }>();
    for (const e of own) {
      for (const h of e.hours) {
        const cat = h.category as HourCategory;
        hours[cat] = (hours[cat] ?? dec(0)).plus(d(h.hours));
        const det = byDetachment.get(e.detachmentId) ?? { name: e.detachment.name, hours: dec(0), regular: dec(0) };
        det.hours = det.hours.plus(d(h.hours));
        if (!HOUR_CATEGORY_INFO[cat].overtime) det.regular = det.regular.plus(d(h.hours));
        byDetachment.set(e.detachmentId, det);
      }
    }
    const assignedPost = emp.assignments[0]?.detachment;
    if (fixedDays) {
      // Paid as regular hours at the detachment they are assigned to, so per-day allowances count the days too.
      // Their fixed days already pay sick and vacation leave; leave that isn't paid comes off them.
      // (Officers only: everyone else is paid by DTR.)
      const fixedPaid = fixedDays.minus(vlSl.unpaid);
      const fixedHours = (fixedPaid.gt(0) ? fixedPaid : dec(0)).times(settings.hoursPerDay);
      hours.RWD = fixedHours;
      if (assignedPost) byDetachment.set(assignedPost.id, { name: assignedPost.name, hours: fixedHours, regular: fixedHours });
    }
    const main = [...byDetachment.entries()].sort((a, b) => b[1].hours.comparedTo(a[1].hours))[0];
    const assigned = emp.assignments[0]?.detachment;
    const detachmentId = main?.[0] ?? assigned?.id ?? null;
    const detachmentName = main?.[1].name ?? assigned?.name ?? null;
    const areaMinimum = detachmentId !== null ? wages.get(detachmentId) : undefined;

    // Daily rate: the employee's own (above minimum or fixed), or the minimum wage of the detachment worked at.
    const rate = emp.rates[0];
    const rateType = rate?.rateType ?? 'AREA_MINIMUM';
    let dailyRate: Dec | undefined;
    // A monthly salary is paid per day of DTR at the salary over the days a month (e.g. 26). The rate
    // is kept unrounded so a full cut-off pays exactly half the salary (13 × 20,000 / 26 = 10,000.00,
    // where 13 × 769.23 would give 9,999.99); only the amounts are rounded.
    if (rateType === 'MONTHLY' && rate?.monthlyRate) dailyRate = d(rate.monthlyRate).div(settings.headOfficeDaysPerMonth);
    else if (rateType !== 'AREA_MINIMUM' && rate?.dailyRate) dailyRate = d(rate.dailyRate);
    else dailyRate = areaMinimum;
    if (!dailyRate) {
      warnings.push(`${name}: left out, no daily rate (no rate of their own, and no minimum wage for ${detachmentName ?? 'a detachment'}).`);
      continue;
    }
    if (rateType !== 'AREA_MINIMUM' && areaMinimum && dailyRate.lt(areaMinimum)) {
      warnings.push(`${name}: daily rate ${s(dailyRate)} is below ${detachmentName}'s minimum wage of ${s(areaMinimum)}. Update the employee's rate.`);
    }
    const minimumWageEarner = rateType === 'AREA_MINIMUM' || (areaMinimum !== undefined && dailyRate.lte(areaMinimum));

    let tables = tablesByFrequency.get(emp.payFrequency);
    if (!tables) {
      tables = await loadRateTables(tx, payDate, emp.payFrequency);
      tablesByFrequency.set(emp.payFrequency, tables);
    }

    const leaveDays =
      leave.filter((l) => l.employeeId === emp.id).reduce((n, l) => n + leaveDaysInRange(leaveDates(l), from, to), 0) + (fixedDays ? 0 : vlSl.paid);
    const worked = Object.values(hours).some((h) => h.gt(0));
    const awolDays = new Set(awol.filter((f) => f.employeeId === emp.id).map((f) => isoDate(f.date))).size;
    const absentDays = dec(vlSl.inPeriod + awolDays);
    const ownExpenses = expenses.filter((e) => e.employeeId === emp.id);
    const reimbursements = ownExpenses.reduce((n, e) => n.plus(d(e.amount)), dec(0));
    const adjustment = adjustments.filter((a) => a.employeeId === emp.id).reduce((n, a) => n.plus(d(a.amount)), dec(0));
    const paid = worked || leaveDays > 0;
    // A contractual employee has no deductions taken but those added on their record.
    const contractual = settings.contractualPositionIds.includes(emp.positionId);
    const takes = (x: ContractualDeduction) => !contractual || emp.contractualDeductions.includes(x);
    // The employee's own allowances and deductions, and their SSS, PhilHealth and Pag-IBIG set on
    // the Deductions tab (null: not deducted), when deducted at all. A contractual employee's are only
    // those ticked, so the Deductions tab doesn't apply to them.
    const ownRows = ownAllowances.get(emp.id) ?? [];
    const ownOthers = ownRows.filter((o) => !statutoryKeyOf(o.name));
    const override: NonNullable<PayrollLineInput['override']> = {};
    if (!contractual) {
      for (const o of ownRows) {
        const key = statutoryKeyOf(o.name);
        if (key && statutoryRules[key]) override[key] = o.mode === 'EXCLUDE' || !o.amount ? null : dec(o.amount);
      }
    }
    const ownLoans: LoanDeduction[] = paid
      ? loans.filter((l) => l.employeeId === emp.id).map((l) => ({ loanId: l.id, agency: l.agency, type: l.type, amount: d(l.amortization) }))
      : [];

    // Allowances and deductions from Settings, only in a cut-off with pay; null when one comes to
    // nothing. A detachment allowance counts only the days worked at its detachments. Days' pay a
    // year, like SIL, is paid only in a cut-off worked, not one of leave alone; so is an amount per
    // cut-off less absences, which takes a fifth off for each day absent and is the guards' SIL: head
    // office staff have leave credits instead.
    const allowancePay = (a: AllowanceSetting): { amount: Dec; days: Dec | null; absences?: Dec } | null => {
      if (a.kind === 'DEDUCTION' && a.method === 'PERCENT') return { amount: dec(0), days: null };
      switch (a.basis) {
        case 'PER_CUTOFF':
          return { amount: roundMoney(dec(a.amount)), days: null };
        case 'PER_DAY': {
          const regular = [...byDetachment.entries()]
            .filter(([id]) => a.appliesTo !== 'DETACHMENTS' || a.ids.includes(id))
            .reduce((n, [, v]) => n.plus(v.regular), dec(0));
          const days = roundHours(regular.div(settings.hoursPerDay));
          return days.gt(0) ? { amount: roundMoney(dec(a.amount).times(days)), days } : null;
        }
        case 'DAYS_PER_YEAR':
          return worked ? { amount: daysPayPerCutoff(dailyRate, dec(a.amount), settings.cutoffsPerYear), days: null } : null;
        case 'PER_CUTOFF_LESS_ABSENCES': {
          if (!worked || headOffice) return null;
          const amount = lessAbsences(dec(a.amount), absentDays);
          return amount.gt(0) ? { amount, days: null, absences: absentDays } : null;
        }
      }
    };
    const allowanceLines: AllowanceLine[] = [];
    if (paid) {
      const workedAt = [...byDetachment.keys()];
      const detachmentIds = workedAt.length ? workedAt : assigned ? [assigned.id] : [];
      const applies = (a: AllowanceSetting) => allowanceApplies(a, { id: emp.id, positionId: emp.positionId, detachmentIds });
      for (const a of allowancesFor(allowances, ownOthers, applies)) {
        const pay = allowancePay(a);
        if (!pay) continue;
        const taxable = a.kind === 'EARNING' && a.taxable;
        allowanceLines.push({
          name: a.name,
          kind: a.kind,
          basis: a.basis,
          rate: a.amount,
          days: pay.days ? s(pay.days) : null,
          ...(pay.absences?.gt(0) ? { absences: s(pay.absences) } : {}),
          taxable,
          amount: s(pay.amount),
          ...(a.kind === 'DEDUCTION' && a.method === 'PERCENT' ? { percentOf: a.percentOf } : {}),
          ...(a.kind === 'DEDUCTION' && a.beforeTax ? { beforeTax: true } : {}),
        });
      }
    }
    const total = (list: AllowanceLine[]) => sumMoney(list.map((a) => a.amount));
    const earnings = allowanceLines.filter((a) => !isDeductionLine(a));
    const deductionLines = allowanceLines.filter(isDeductionLine);
    const deductions: OtherDeduction[] = deductionLines.map((a) =>
      a.percentOf
        ? { method: 'PERCENT', percentOf: a.percentOf, value: dec(a.rate), beforeTax: !!a.beforeTax }
        : { method: 'FIXED', percentOf: 'GROSS', value: dec(a.amount), beforeTax: !!a.beforeTax },
    );

    const input: PayrollLineInput = {
      half,
      dailyRate,
      hoursPerDay: settings.hoursPerDay,
      hours,
      paidLeaveDays: dec(leaveDays),
      allowance: total(earnings.filter((a) => a.taxable)),
      nonTaxableAllowance: total(earnings.filter((a) => !a.taxable)),
      reimbursements,
      adjustments: adjustment,
      deductions,
      // Not taken from a contractual employee: neither share is computed, as if turned off.
      statutory: {
        sss: takes('SSS') ? statutoryRules.sss : null,
        philhealth: takes('PHILHEALTH') ? statutoryRules.philhealth : null,
        pagibig: takes('PAGIBIG') ? statutoryRules.pagibig : null,
      },
      loans: ownLoans,
      override,
      minimumWageEarner,
      // A single parent has no PhilHealth employee share and no withholding tax deducted.
      exempt:
        emp.maritalStatus === 'SINGLE_PARENT' || !takes('TAX')
          ? { philhealth: emp.maritalStatus === 'SINGLE_PARENT', withholdingTax: true }
          : undefined,
      tables,
    };
    // With no pay this cut-off there is nothing to deduct the employee's shares from.
    const r: PayrollLineResult = computePayrollLine({ ...input, deductEmployeeShares: paid });
    if (!paid) {
      const c = computePayrollLine(input).contributions;
      const owed = c.sss.ee.plus(c.philhealth.ee).plus(c.pagibig.ee); // an exempt PhilHealth share is already zero
      if (owed.gt(0)) warnings.push(`${name}: no pay this cut-off, so ${s(owed)} of the month's employee contributions was not deducted. Recover it with an adjustment.`);
    }
    // Percentage deductions, now that pay is known; one that came to nothing is left off the payslip.
    deductionLines.forEach((a, i) => (a.amount = s(r.deductions[i] ?? dec(0))));
    const shownLines = allowanceLines.filter((a) => !isDeductionLine(a) || Number(a.amount) > 0);
    if (r.netPay.lt(0)) warnings.push(`${name}: net pay is negative (${s(r.netPay)}). Check the loans and adjustments.`);

    const details: LineDetails = {
      rateType,
      ...(fixedDays ? { fixedPayDays: fixedDays.toString() } : {}),
      ...(monthBasis ? { daysPerMonth: monthBasis } : {}),
      ...(officer ? { officer: true } : {}),
      wageDetachment: rateType === 'AREA_MINIMUM' ? detachmentName : null,
      categories: Object.fromEntries(
        Object.entries(r.categories).map(([cat, c]) => [cat, { hours: s(c.hours), amount: s(c.amount), nightDiff: s(c.nightDiff) }]),
      ),
      leaveDays: leaveDays.toFixed(2),
      ...(vlSl.inPeriod > 0 ? { sickVacationLeave: { days: vlSl.inPeriod.toFixed(2), paid: vlSl.paid.toFixed(2), unpaid: vlSl.unpaid.toFixed(2) } } : {}),
      leavePay: s(r.leavePay),
      contributionBase: s(r.contributionBase),
      taxableIncome: s(r.taxableIncome),
      firstHalf: null,
      detachments: [...byDetachment.entries()].map(([id, v]) => ({ id, name: v.name, hours: s(v.hours) })),
      allowances: shownLines,
      ...(Object.keys(override).length
        ? {
            overrides: (Object.keys(override) as StatutoryKey[])
              .map((k) => `${STATUTORY_DEDUCTION_NAMES[k]} ${override[k] ? `${s(override[k]!)} a cut-off` : 'not deducted'}`)
              .join('; '),
          }
        : {}),
      ...(emp.maritalStatus === 'SINGLE_PARENT' ? { exempt: 'Single parent: no PhilHealth employee share or withholding tax deducted' } : {}),
      ...(contractual
        ? {
            contractual: emp.contractualDeductions.length
              ? `Contractual: only ${ContractualDeduction.options
                  .filter((x) => emp.contractualDeductions.includes(x))
                  .map((x) => CONTRACTUAL_DEDUCTION_LABELS[x])
                  .join(', ')} deducted`
              : 'Contractual: no SSS, PhilHealth, Pag-IBIG or withholding tax',
          }
        : {}),
      // No SSS bracket: SSS is set in Settings → Deductions, so it has no regular and MPF parts.
      sss: null,
    };

    lines.push({
      employeeId: emp.id,
      detachmentId,
      loans: r.loans as LoanDeduction[],
      expenseIds: ownExpenses.map((e) => e.id),
      data: {
        employeeId: emp.id,
        detachmentId,
        dailyRate: s(dailyRate),
        hourlyRate: r.hourlyRate.toFixed(4),
        taxStatus: emp.taxStatus,
        minimumWageEarner,
        sssBracketId: r.sssBracket?.id ?? null,
        sssMsc: r.sssBracket ? s(r.sssBracket.msc) : null,
        taxBracketId: r.taxBracket?.id ?? null,
        details: details as unknown as Prisma.InputJsonValue,
        basicPay: s(r.basicPay),
        silIncentive: '0.00',
        nightDiffPay: s(r.nightDiffPay),
        overtimePay: s(r.overtimePay),
        // A guard's rest day is paid as a regular day; the column keeps earlier payrolls' rest-day pay.
        restDayPay: '0.00',
        holidayPay: s(r.holidayPay),
        // Taxable and non-taxable together; `details.allowances` has each one.
        allowance: s(r.allowance.plus(r.nonTaxableAllowance)),
        grossPay: s(r.grossPay),
        sssEe: s(r.contributions.sss.ee),
        sssEr: s(r.contributions.sss.er),
        sssEc: s(r.contributions.sss.ec),
        philhealthEe: s(r.contributions.philhealth.ee),
        philhealthEr: s(r.contributions.philhealth.er),
        pagibigEe: s(r.contributions.pagibig.ee),
        pagibigEr: s(r.contributions.pagibig.er),
        withholdingTax: s(r.withholdingTax),
        otherDeductions: s(r.otherDeductions),
        loanTotal: s(r.loanTotal),
        totalDeductions: s(r.totalDeductions),
        reimbursements: s(r.reimbursements),
        adjustments: s(r.adjustments),
        netPay: s(roundMoney(r.netPay)),
      },
    });
  }

  const run = await tx.payrollRun.create({
    data: { periodId, computedBy: userId, notes: warnings.length ? warnings.join('\n') : null },
  });
  const created = await tx.payrollLine.createManyAndReturn({
    data: lines.map((l) => ({ ...l.data, runId: run.id })),
    select: { id: true, employeeId: true },
  });
  const lineId = new Map(created.map((c) => [c.employeeId, c.id]));
  await tx.payrollLineDeduction.createMany({
    data: lines.flatMap((l) => l.loans.map((loan) => ({ lineId: lineId.get(l.employeeId)!, loanId: loan.loanId ?? null, agency: loan.agency, type: loan.type, amount: s(loan.amount) }))),
  });
  for (const l of lines) {
    if (l.expenseIds.length) await tx.expense.updateMany({ where: { id: { in: l.expenseIds } }, data: { payrollLineId: lineId.get(l.employeeId)! } });
  }
  return { runId: run.id, lines: lines.length, warnings };
}
