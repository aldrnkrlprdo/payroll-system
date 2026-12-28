import { dec, type Dec } from '@payroll/payroll-engine';
import { HOUR_CATEGORY_INFO, workDayCategory, type HourCategory, type StatementAddOn } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { isoDate, toDate } from '../../shared/format.js';
import { getSettings } from '../../shared/settings.js';
import { inForce } from '../gov-tables/gov-tables.repository.js';
import { applyLineAddOns, lineAmounts, pickAddOns, pickRate, statementTotals, type AddOn, type BillingRate } from './billing.calc.js';

const d = (v: Prisma.Decimal | string): Dec => dec(v.toString());
const addDays = (iso: string, n: number) => isoDate(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000))!;

/** A statement's deductions as stored, amounts to the centavo. */
const storedDeductions = (t: ReturnType<typeof statementTotals>) =>
  t.deductions.map((x) => ({ name: x.name, rate: x.rate, base: x.base, amount: x.amount.toFixed(2) })) as Prisma.InputJsonValue;

const stored = (a: AddOn, amount: Dec): StatementAddOn => ({ name: a.name, appliesTo: a.appliesTo, type: a.type, percent: a.percent.toFixed(2), amount: amount.toFixed(2) });
const fromStored = (a: StatementAddOn): AddOn => ({ detachmentId: null, name: a.name, appliesTo: a.appliesTo, type: a.type, percent: d(a.percent) });

/**
 * Creates a draft statement per detachment from the period's approved DTR, replacing earlier
 * drafts. Detachments whose statement is already issued are left alone.
 */
export async function generateStatements(tx: Prisma.TransactionClient, periodId: number) {
  const period = await tx.payrollPeriod.findUniqueOrThrow({ where: { id: periodId } });
  const end = isoDate(period.endDate)!;
  const settings = await getSettings(tx);
  const warnings: string[] = [];

  const entries = await tx.dtrEntry.findMany({
    where: { periodId, status: 'APPROVED' },
    select: {
      employeeId: true,
      detachmentId: true,
      hours: true,
      employee: { select: { positionId: true, position: { select: { name: true } } } },
      detachment: { select: { name: true, client: true } },
    },
  });
  const byDetachment = new Map<number, typeof entries>();
  for (const e of entries) byDetachment.set(e.detachmentId, [...(byDetachment.get(e.detachmentId) ?? []), e]);

  let created = 0;
  for (const [detachmentId, list] of byDetachment) {
    const { name, client } = list[0]!.detachment;
    if (await tx.billingStatement.findFirst({ where: { periodId, detachmentId, status: 'ISSUED' } })) {
      warnings.push(`${name}: already issued, not regenerated. Void it first to bill again.`);
      continue;
    }
    await tx.billingStatement.deleteMany({ where: { periodId, detachmentId, status: 'DRAFT' } });

    const rates: BillingRate[] = (
      await tx.clientBillingRate.findMany({ where: { clientId: client.id, ...inForce(end) } })
    ).map((r) => ({ detachmentId: r.detachmentId, positionId: r.positionId, category: r.category as HourCategory, wageRate: d(r.wageRate), agencyFeeRate: d(r.agencyFeeRate) }));

    // The client's add-on rates in force on the cut-off's last day, e.g. 7% off total confirmed hours.
    const addOns = pickAddOns(
      (await tx.clientAddOnRate.findMany({ where: { clientId: client.id, ...inForce(end) } })).map((r) => ({
        detachmentId: r.detachmentId,
        name: r.name,
        appliesTo: r.appliesTo,
        type: r.type,
        percent: d(r.percent),
        isActive: r.isActive,
      })),
      detachmentId,
    );
    const lineAddOns = addOns.filter((a) => a.appliesTo !== 'AMOUNT');
    const lineEffects = lineAddOns.map(() => dec(0));

    // Rendered hours per employee and category. A guard's rest day is billed as a regular day.
    const hours = new Map<string, { employeeId: number; positionId: number; positionName: string; category: HourCategory; rendered: Dec }>();
    for (const e of list) {
      for (const h of e.hours) {
        const category = workDayCategory(h.category as HourCategory);
        const key = `${e.employeeId}|${category}`;
        const cur = hours.get(key) ?? { employeeId: e.employeeId, positionId: e.employee.positionId, positionName: e.employee.position.name, category, rendered: dec(0) };
        cur.rendered = cur.rendered.plus(d(h.hours));
        hours.set(key, cur);
      }
    }
    const missing = new Set<string>();
    const lines = [...hours.values()].map((h) => {
      const rate = pickRate(rates, detachmentId, h.positionId, h.category);
      if (!rate) missing.add(HOUR_CATEGORY_INFO[h.category].label);
      const base = { rendered: h.rendered, wageRate: rate?.wageRate ?? dec(0), agencyFeeRate: rate?.agencyFeeRate ?? dec(0) };
      // Each add-on's effect in pesos: the line's amount with it, less the amount with the ones before it.
      const amountWith = (n: number) => {
        const x = applyLineAddOns(base, lineAddOns.slice(0, n));
        const a = lineAmounts(x.rendered, x.confirmed, x.wageRate, x.agencyFeeRate);
        return a.wages.plus(a.agencyFee);
      };
      lineAddOns.forEach((_, i) => (lineEffects[i] = lineEffects[i]!.plus(amountWith(i + 1).minus(amountWith(i)))));
      const x = applyLineAddOns(base, lineAddOns);
      return { ...h, rendered: x.rendered, confirmed: x.confirmed, wageRate: x.wageRate, agencyFeeRate: x.agencyFeeRate, ...lineAmounts(x.rendered, x.confirmed, x.wageRate, x.agencyFeeRate) };
    });
    if (missing.size) warnings.push(`${name}: no billing rate for ${[...missing].join(', ')}. Those hours are billed at 0 until rates are added.`);

    const vatRate = client.vatRegistered ? dec(settings.billing.vatRate) : dec(0);
    const t = statementTotals(lines, vatRate, dec(0), settings.billing.deductions, addOns);
    const appliedAddOns = [...lineAddOns.map((a, i) => stored(a, lineEffects[i]!)), ...t.addOns.map((x) => stored(x.addOn, x.amount))];
    await tx.billingStatement.create({
      data: {
        clientId: client.id,
        detachmentId,
        periodId,
        statementDate: toDate(end)!,
        dueDate: toDate(addDays(end, client.paymentTermsDays))!,
        wagesTotal: t.wagesTotal.toFixed(2),
        agencyFeeTotal: t.agencyFeeTotal.toFixed(2),
        vatRate: vatRate.toFixed(4),
        vatAmount: t.vatAmount.toFixed(2),
        adjustments: '0.00',
        deductions: storedDeductions(t),
        deductionsTotal: t.deductionsTotal.toFixed(2),
        addOns: appliedAddOns as unknown as Prisma.InputJsonValue,
        totalAmount: t.totalAmount.toFixed(2),
        lines: {
          create: lines.map((l) => ({
            employeeId: l.employeeId,
            positionName: l.positionName,
            category: l.category,
            renderedHours: l.rendered.toFixed(2),
            confirmedHours: l.confirmed.toFixed(2),
            wageRate: l.wageRate.toFixed(2),
            agencyFeeRate: l.agencyFeeRate.toFixed(2),
            wagesAmount: l.wages.toFixed(2),
            agencyFeeAmount: l.agencyFee.toFixed(2),
          })),
        },
      },
    });
    created++;
  }
  return { created, warnings };
}

/**
 * Recomputes a draft's line amounts and totals from its hours and rates, with the deductions now in
 * Settings. The amount add-ons it was generated with apply again; the others are already in the lines.
 */
export async function recalcStatement(tx: Prisma.TransactionClient, statementId: number) {
  const st = await tx.billingStatement.findUniqueOrThrow({ where: { id: statementId }, include: { lines: true } });
  const settings = await getSettings(tx);
  const amounts = st.lines.map((l) => ({ id: l.id, ...lineAmounts(d(l.renderedHours), d(l.confirmedHours), d(l.wageRate), d(l.agencyFeeRate)) }));
  for (const a of amounts) {
    await tx.billingLine.update({ where: { id: a.id }, data: { wagesAmount: a.wages.toFixed(2), agencyFeeAmount: a.agencyFee.toFixed(2) } });
  }
  const addOns = st.addOns as unknown as StatementAddOn[];
  const t = statementTotals(amounts, d(st.vatRate), d(st.adjustments), settings.billing.deductions, addOns.filter((a) => a.appliesTo === 'AMOUNT').map(fromStored));
  const amountAddOns = t.addOns.map((x) => stored(x.addOn, x.amount));
  await tx.billingStatement.update({
    where: { id: statementId },
    data: {
      addOns: [...addOns.filter((a) => a.appliesTo !== 'AMOUNT'), ...amountAddOns] as unknown as Prisma.InputJsonValue,
      wagesTotal: t.wagesTotal.toFixed(2),
      agencyFeeTotal: t.agencyFeeTotal.toFixed(2),
      vatAmount: t.vatAmount.toFixed(2),
      deductions: storedDeductions(t),
      deductionsTotal: t.deductionsTotal.toFixed(2),
      totalAmount: t.totalAmount.toFixed(2),
    },
  });
}

/** Next statement number for a year, e.g. SOA-2026-0007. Call inside the issuing transaction. */
export async function nextStatementNo(tx: Prisma.TransactionClient, prefix: string, year: number): Promise<string> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('billing_statement_no'))`;
  const stem = `${prefix}-${year}-`;
  const last = await tx.billingStatement.findFirst({ where: { statementNo: { startsWith: stem } }, orderBy: { statementNo: 'desc' } });
  const n = last?.statementNo ? Number(last.statementNo.slice(stem.length)) + 1 : 1;
  return `${stem}${String(n).padStart(4, '0')}`;
}
