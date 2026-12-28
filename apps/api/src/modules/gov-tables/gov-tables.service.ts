import type {
  HolidayInput,
  MinimumWageInput,
  MinimumWageUpdateInput,
  PagibigRateInput,
  PhilhealthRateInput,
} from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { badRequest, conflict, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { deleteFromChain, editInChain, withinDates, type DatedRow } from '../../shared/effective-dating.js';
import { dayBefore, isoDate, money, toDate } from '../../shared/format.js';
import type { getSettings, saveSettings } from '../../shared/settings.js';
import { minimumWageChain, pagibigChain, philhealthChain, type GovTablesRepository, type RateChain } from './gov-tables.repository.js';

// Government tables (effective-dated: a change is a new row that ends the previous one), the
// holiday calendar, and system settings.

export interface GovTablesServiceDeps {
  db: Db;
  repo: GovTablesRepository;
  transaction: Transaction;
  recalculateEntries: (tx: Prisma.TransactionClient, where: Prisma.DtrEntryWhereInput) => Promise<{ changed: number }>;
  settings: { get: typeof getSettings; save: typeof saveSettings };
}

const rate = (v: { toFixed(n: number): string }) => v.toFixed(4);
const unique = (ids: readonly number[]) => [...new Set(ids)];

export function createGovTablesService({ db, repo, transaction, recalculateEntries, settings }: GovTablesServiceDeps) {
  /**
   * Rechecks the shifts of open periods on holiday dates (and the night before, as a night shift
   * can run into one) after the calendar changed. Locked periods are rechecked when locked again.
   */
  function recheckHolidayDates(tx: Prisma.TransactionClient, dates: readonly Date[]) {
    const days = dates.flatMap((d) => [d, new Date(d.getTime() - 86_400_000)]);
    return recalculateEntries(tx, { workDate: { in: days }, period: { status: 'OPEN' } });
  }

  /** Refuses a correction of a rate that a finalized payroll was computed with. */
  async function assertNotFinalized(tx: Db, chain: RateChain<DatedRow, unknown>, dates: { from: Date; to: Date | null }) {
    const used = await repo.latestFinalizedPeriod(tx, { [chain.usedBy]: withinDates(dates) });
    if (used) throw conflict(`The finalized payroll of ${used.code} used this ${chain.label}, so it can't change. Add a new rate instead.`);
  }

  /** Adds a row that starts after the chain's current one, ending the current one the day before. */
  async function supersede<Row extends DatedRow, Data>(tx: Prisma.TransactionClient, actor: AuditActor, chain: RateChain<Row, Data>, label: string, data: Data, effectiveFrom: string, scope?: number) {
    await repo.lockTable(tx, chain.table);
    const current = await chain.findCurrent(tx, scope);
    if (current && isoDate(current.effectiveFrom)! >= effectiveFrom) {
      throw badRequest(`The new ${label} must start after the current one (${isoDate(current.effectiveFrom)})`);
    }
    if (current) await chain.setEnd(tx, current.id, toDate(dayBefore(effectiveFrom))!);
    const row = await chain.create(tx, data, scope);
    await audit(tx, actor, { action: `${chain.action}.create`, entity: chain.entity, entityId: row.id, before: current, after: row });
    return row;
  }

  /** Corrects a row in place, moving its neighbour's end date when its start moves. */
  async function correct<Row extends DatedRow, Data>(tx: Prisma.TransactionClient, actor: AuditActor, chain: RateChain<Row, Data>, id: number, data: Data, effectiveFrom: string, scope?: number) {
    await repo.lockTable(tx, chain.table);
    const before = await editInChain(
      {
        label: chain.label,
        chain: await chain.findChain(tx, scope),
        id,
        guard: (dates) => assertNotFinalized(tx, chain as RateChain<DatedRow, unknown>, dates),
        setEnd: (prevId, effectiveTo) => chain.setEnd(tx, prevId, effectiveTo),
      },
      effectiveFrom,
    );
    const row = await chain.update(tx, id, data);
    await audit(tx, actor, { action: `${chain.action}.update`, entity: chain.entity, entityId: id, before, after: row });
    return { id };
  }

  /** Removes a row, letting its predecessor run on in its place. */
  async function remove<Row extends DatedRow, Data>(tx: Prisma.TransactionClient, actor: AuditActor, chain: RateChain<Row, Data>, id: number, scope?: number) {
    await repo.lockTable(tx, chain.table);
    const before = await deleteFromChain({
      label: chain.label,
      chain: await chain.findChain(tx, scope),
      id,
      guard: (dates) => assertNotFinalized(tx, chain as RateChain<DatedRow, unknown>, dates),
      setEnd: (prevId, effectiveTo) => chain.setEnd(tx, prevId, effectiveTo),
    });
    await chain.delete(tx, id);
    await audit(tx, actor, { action: `${chain.action}.delete`, entity: chain.entity, entityId: id, before });
    return { id };
  }

  /** A minimum wage's chain is its detachment's wages. */
  async function wageScope(tx: Db, id: number) {
    const current = await repo.findMinimumWage(tx, id);
    if (!current) throw notFound('Minimum wage');
    return current.detachmentId;
  }

  const holidayData = (input: HolidayInput) => {
    const { detachmentIds: _ids, ...fields } = input;
    return { ...fields, date: toDate(input.date)! };
  };

  return {
    /** The latest schedules and the rate history. SSS, tax and pay-rule schedules change through the seed. */
    async overview() {
      const { sssFrom, taxFrom, rulesFrom } = await repo.latestScheduleDates(db);
      const [sss, tax, rules, philhealth, pagibig, wages] = await Promise.all([
        sssFrom ? repo.sssSchedule(db, sssFrom) : [],
        taxFrom ? repo.taxSchedule(db, taxFrom) : [],
        rulesFrom ? repo.payRules(db, rulesFrom) : [],
        repo.philhealthHistory(db),
        repo.pagibigHistory(db),
        repo.minimumWageHistory(db),
      ]);
      return {
        sss: {
          effectiveFrom: isoDate(sssFrom),
          rows: sss.map((b) => ({
            rangeFrom: money(b.rangeFrom),
            rangeTo: money(b.rangeTo),
            msc: money(b.msc),
            ee: b.eeRegular.plus(b.eeMpf).toFixed(2),
            er: b.erRegular.plus(b.erMpf).toFixed(2),
            ec: money(b.ec),
          })),
        },
        tax: {
          effectiveFrom: isoDate(taxFrom),
          rows: tax.map((b) => ({ frequency: b.frequency, rangeFrom: money(b.rangeFrom), baseTax: money(b.baseTax), rate: rate(b.rate) })),
        },
        payRules: {
          effectiveFrom: isoDate(rulesFrom),
          ndRate: rules[0] ? rate(rules[0].ndRate) : null,
          rows: rules.map((r) => ({ dayType: r.dayType, dayMultiplier: rate(r.dayMultiplier), otMultiplier: rate(r.otMultiplier) })),
        },
        philhealth: philhealth.map((r) => ({
          id: r.id,
          effectiveFrom: isoDate(r.effectiveFrom),
          effectiveTo: isoDate(r.effectiveTo),
          premiumRate: rate(r.premiumRate),
          eeShare: rate(r.eeShare),
          floor: money(r.floor),
          ceiling: money(r.ceiling),
        })),
        pagibig: pagibig.map((r) => ({
          id: r.id,
          effectiveFrom: isoDate(r.effectiveFrom),
          effectiveTo: isoDate(r.effectiveTo),
          lowThreshold: money(r.lowThreshold),
          eeRateLow: rate(r.eeRateLow),
          eeRateHigh: rate(r.eeRateHigh),
          erRate: rate(r.erRate),
          maxFundSalary: money(r.maxFundSalary),
        })),
        minimumWages: wages.map((w) => ({
          id: w.id,
          detachmentId: w.detachmentId,
          detachment: w.detachment.name,
          client: w.detachment.client.code,
          dailyRate: money(w.dailyRate),
          wageOrder: w.wageOrder,
          effectiveFrom: isoDate(w.effectiveFrom),
          effectiveTo: isoDate(w.effectiveTo),
        })),
      };
    },

    addPhilhealth: (actor: AuditActor, input: PhilhealthRateInput) =>
      transaction((tx) => supersede(tx, actor, philhealthChain, philhealthChain.label, { ...input, effectiveFrom: toDate(input.effectiveFrom)! }, input.effectiveFrom)),

    addPagibig: (actor: AuditActor, input: PagibigRateInput) =>
      transaction((tx) => supersede(tx, actor, pagibigChain, pagibigChain.label, { ...input, effectiveFrom: toDate(input.effectiveFrom)! }, input.effectiveFrom)),

    /** Adds the wage to each detachment picked, ending each one's current wage the day before. */
    addMinimumWage: (actor: AuditActor, input: MinimumWageInput) =>
      transaction(async (tx) => {
        const ids = unique(input.detachmentIds);
        const detachments = await repo.findDetachments(tx, ids);
        if (detachments.length !== ids.length) throw notFound('Detachment');
        const data = { dailyRate: input.dailyRate, wageOrder: input.wageOrder || null, effectiveFrom: toDate(input.effectiveFrom)! };
        const rows = [];
        for (const det of detachments) rows.push(await supersede(tx, actor, minimumWageChain, `${det.name} minimum wage`, data, input.effectiveFrom, det.id));
        return rows.map((r) => r.id);
      }),

    // Corrections. A rate that a finalized payroll used stays as it is; a change to it is a new rate.

    correctPhilhealth: (actor: AuditActor, id: number, input: PhilhealthRateInput) =>
      transaction((tx) => correct(tx, actor, philhealthChain, id, { ...input, effectiveFrom: toDate(input.effectiveFrom)! }, input.effectiveFrom)),

    deletePhilhealth: (actor: AuditActor, id: number) => transaction((tx) => remove(tx, actor, philhealthChain, id)),

    correctPagibig: (actor: AuditActor, id: number, input: PagibigRateInput) =>
      transaction((tx) => correct(tx, actor, pagibigChain, id, { ...input, effectiveFrom: toDate(input.effectiveFrom)! }, input.effectiveFrom)),

    deletePagibig: (actor: AuditActor, id: number) => transaction((tx) => remove(tx, actor, pagibigChain, id)),

    /** The detachment of a minimum wage stays: the wage follows the other wages of its detachment. */
    correctMinimumWage: (actor: AuditActor, id: number, input: MinimumWageUpdateInput) =>
      transaction(async (tx) => {
        const detachmentId = await wageScope(tx, id);
        const data = { dailyRate: input.dailyRate, wageOrder: input.wageOrder || null, effectiveFrom: toDate(input.effectiveFrom)! };
        return correct(tx, actor, minimumWageChain, id, data, input.effectiveFrom, detachmentId);
      }),

    deleteMinimumWage: (actor: AuditActor, id: number) =>
      transaction(async (tx) => remove(tx, actor, minimumWageChain, id, await wageScope(tx, id))),

    // ─── Holidays ───────────────────────────────────────────────────────────

    async holidays(year: number) {
      const rows = await repo.holidaysBetween(db, toDate(`${year}-01-01`)!, toDate(`${year}-12-31`)!);
      return rows.map((h) => ({ id: h.id, date: isoDate(h.date), name: h.name, type: h.type, detachments: h.detachments.map((x) => x.detachment) }));
    },

    addHoliday: (actor: AuditActor, input: HolidayInput) =>
      transaction(async (tx) => {
        const row = await repo.createHoliday(tx, holidayData(input), unique(input.detachmentIds ?? []));
        const { changed } = await recheckHolidayDates(tx, [row.date]);
        await audit(tx, actor, { action: 'holiday.create', entity: 'holiday', entityId: row.id, after: { ...row, recalculated: changed } });
        return { id: row.id, recalculated: changed };
      }),

    updateHoliday: (actor: AuditActor, id: number, input: HolidayInput) =>
      transaction(async (tx) => {
        const before = await repo.findHolidayWithDetachments(tx, id);
        if (!before) throw notFound('Holiday');
        const row = await repo.updateHoliday(tx, id, holidayData(input), unique(input.detachmentIds ?? []));
        const { changed } = await recheckHolidayDates(tx, [before.date, row.date]);
        await audit(tx, actor, { action: 'holiday.update', entity: 'holiday', entityId: id, before, after: { ...row, recalculated: changed } });
        return { id, recalculated: changed };
      }),

    deleteHoliday: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.findHoliday(tx, id);
        if (!before) throw notFound('Holiday');
        await repo.deleteHoliday(tx, id);
        const { changed } = await recheckHolidayDates(tx, [before.date]);
        await audit(tx, actor, { action: 'holiday.delete', entity: 'holiday', entityId: id, before, after: { recalculated: changed } });
        return { id, recalculated: changed };
      }),

    // ─── Settings ───────────────────────────────────────────────────────────

    settings: () => settings.get(db),

    updateSettings: (actor: AuditActor, input: Parameters<typeof saveSettings>[1]) =>
      transaction(async (tx) => {
        const before = await settings.get(tx);
        await settings.save(tx, input);
        await audit(tx, actor, { action: 'settings.update', entity: 'system_setting', before, after: input });
        return settings.get(tx);
      }),
  };
}

export type GovTablesService = ReturnType<typeof createGovTablesService>;
