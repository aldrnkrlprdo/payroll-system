import { HolidayInput, MinimumWageInput, MinimumWageUpdateInput, PagibigRateInput, PhilhealthRateInput, SettingsInput } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requireAuth, requirePermission } from '../../core/auth/index.js';
import { deleteFromChain, editInChain, withinDates } from '../../shared/effective-dating.js';
import { dayBefore, isoDate, money, toDate } from '../../shared/format.js';
import { badRequest, conflict, idParam, notFound } from '../../core/http/index.js';
import { getSettings, saveSettings } from '../../shared/settings.js';
import { recalculateEntries } from '../dtr/dtr.recalculate.js';

/**
 * Rechecks the shifts of open periods on holiday dates (and the night before, as a night shift can
 * run into one) after the calendar changed. Locked periods are rechecked when they are locked again.
 */
function recheckHolidayDates(tx: Prisma.TransactionClient, dates: readonly Date[]) {
  const days = dates.flatMap((d) => [d, new Date(d.getTime() - 86_400_000)]);
  return recalculateEntries(tx, { workDate: { in: days }, period: { status: 'OPEN' } });
}

// Government tables (effective-dated: a change is a new row that ends the previous one),
// the holiday calendar, and system settings.

const rate = (v: { toFixed(n: number): string }) => v.toFixed(4);

/**
 * Checks that a new effective-dated row starts after the current one, and ends the current one
 * the day before.
 */
async function supersede(
  label: string,
  current: { id: number; effectiveFrom: Date } | null,
  effectiveFrom: string,
  end: (id: number, effectiveTo: Date) => Promise<unknown>,
) {
  if (current && isoDate(current.effectiveFrom)! >= effectiveFrom) {
    throw badRequest(`The new ${label} must start after the current one (${isoDate(current.effectiveFrom)})`);
  }
  if (current) await end(current.id, toDate(dayBefore(effectiveFrom))!);
}

/**
 * Refuses a correction of a rate that a finalized payroll was computed with. PhilHealth and
 * Pag-IBIG are taken on the pay date, minimum wages on the cut-off's last day.
 */
async function assertNotFinalized(tx: Prisma.TransactionClient, label: string, when: Prisma.PayrollPeriodWhereInput) {
  const used = await tx.payrollPeriod.findFirst({ where: { status: 'FINALIZED', ...when }, orderBy: { startDate: 'desc' }, select: { code: true } });
  if (used) throw conflict(`The finalized payroll of ${used.code} used this ${label}, so it can't change. Add a new rate instead.`);
}

export const govTableRoutes: FastifyPluginAsync = async (app) => {
  const canManage = requirePermission('govTables.manage');

  /** The latest schedules and the rate history. SSS, tax and pay-rule schedules change through the seed. */
  app.get('/rates', { preHandler: requireAuth }, async () => {
    const latest = async (find: () => Promise<{ effectiveFrom: Date } | null>) => (await find())?.effectiveFrom ?? null;
    const [sssFrom, taxFrom, rulesFrom] = await Promise.all([
      latest(() => prisma.sssBracket.findFirst({ orderBy: { effectiveFrom: 'desc' } })),
      latest(() => prisma.taxBracket.findFirst({ orderBy: { effectiveFrom: 'desc' } })),
      latest(() => prisma.payRule.findFirst({ orderBy: { effectiveFrom: 'desc' } })),
    ]);
    const [sss, tax, rules, philhealth, pagibig, wages] = await Promise.all([
      sssFrom ? prisma.sssBracket.findMany({ where: { effectiveFrom: sssFrom }, orderBy: { rangeFrom: 'asc' } }) : [],
      taxFrom ? prisma.taxBracket.findMany({ where: { effectiveFrom: taxFrom }, orderBy: [{ frequency: 'asc' }, { rangeFrom: 'asc' }] }) : [],
      rulesFrom ? prisma.payRule.findMany({ where: { effectiveFrom: rulesFrom } }) : [],
      prisma.philhealthRate.findMany({ orderBy: { effectiveFrom: 'desc' } }),
      prisma.pagibigRate.findMany({ orderBy: { effectiveFrom: 'desc' } }),
      prisma.minimumWage.findMany({
        orderBy: [{ detachment: { client: { name: 'asc' } } }, { detachment: { name: 'asc' } }, { effectiveFrom: 'desc' }],
        include: { detachment: { select: { name: true, client: { select: { code: true } } } } },
      }),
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
  });

  app.post('/rates/philhealth', { preHandler: canManage }, async (req, reply) => {
    const input = PhilhealthRateInput.parse(req.body);
    const created = await prisma.$transaction(async (tx) => {
      const current = await tx.philhealthRate.findFirst({ where: { effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
      await supersede('PhilHealth rate', current, input.effectiveFrom, (id, effectiveTo) =>
        tx.philhealthRate.update({ where: { id }, data: { effectiveTo } }),
      );
      const row = await tx.philhealthRate.create({ data: { ...input, effectiveFrom: toDate(input.effectiveFrom)! } });
      await audit(tx, req, { action: 'philhealthRate.create', entity: 'philhealth_rate', entityId: row.id, before: current, after: row });
      return row;
    });
    return reply.status(201).send({ id: created.id });
  });

  app.post('/rates/pagibig', { preHandler: canManage }, async (req, reply) => {
    const input = PagibigRateInput.parse(req.body);
    const created = await prisma.$transaction(async (tx) => {
      const current = await tx.pagibigRate.findFirst({ where: { effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
      await supersede('Pag-IBIG rate', current, input.effectiveFrom, (id, effectiveTo) =>
        tx.pagibigRate.update({ where: { id }, data: { effectiveTo } }),
      );
      const row = await tx.pagibigRate.create({ data: { ...input, effectiveFrom: toDate(input.effectiveFrom)! } });
      await audit(tx, req, { action: 'pagibigRate.create', entity: 'pagibig_rate', entityId: row.id, before: current, after: row });
      return row;
    });
    return reply.status(201).send({ id: created.id });
  });

  /** Adds the wage to each detachment picked, ending each one's current wage the day before. */
  app.post('/rates/minimum-wages', { preHandler: canManage }, async (req, reply) => {
    const input = MinimumWageInput.parse(req.body);
    const ids = [...new Set(input.detachmentIds)];
    const created = await prisma.$transaction(async (tx) => {
      const detachments = await tx.detachment.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
      if (detachments.length !== ids.length) throw notFound('Detachment');
      const rows = [];
      for (const det of detachments) {
        const current = await tx.minimumWage.findFirst({ where: { detachmentId: det.id, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
        await supersede(`${det.name} minimum wage`, current, input.effectiveFrom, (id, effectiveTo) => tx.minimumWage.update({ where: { id }, data: { effectiveTo } }));
        const row = await tx.minimumWage.create({
          data: { detachmentId: det.id, dailyRate: input.dailyRate, wageOrder: input.wageOrder || null, effectiveFrom: toDate(input.effectiveFrom)! },
        });
        await audit(tx, req, { action: 'minimumWage.create', entity: 'minimum_wage', entityId: row.id, before: current, after: row });
        rows.push(row);
      }
      return rows;
    });
    return reply.status(201).send({ ids: created.map((r) => r.id) });
  });

  // Corrections. A rate that a finalized payroll used stays as it is; a change to it is a new rate.

  app.put('/rates/philhealth/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const input = PhilhealthRateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await editInChain(
        {
          label: 'PhilHealth rate',
          chain: await tx.philhealthRate.findMany(),
          id,
          guard: (dates) => assertNotFinalized(tx, 'PhilHealth rate', { payDate: withinDates(dates) }),
          setEnd: (prevId, effectiveTo) => tx.philhealthRate.update({ where: { id: prevId }, data: { effectiveTo } }),
        },
        input.effectiveFrom,
      );
      const row = await tx.philhealthRate.update({ where: { id }, data: { ...input, effectiveFrom: toDate(input.effectiveFrom)! } });
      await audit(tx, req, { action: 'philhealthRate.update', entity: 'philhealth_rate', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/rates/philhealth/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await deleteFromChain({
        label: 'PhilHealth rate',
        chain: await tx.philhealthRate.findMany(),
        id,
        guard: (dates) => assertNotFinalized(tx, 'PhilHealth rate', { payDate: withinDates(dates) }),
        setEnd: (prevId, effectiveTo) => tx.philhealthRate.update({ where: { id: prevId }, data: { effectiveTo } }),
      });
      await tx.philhealthRate.delete({ where: { id } });
      await audit(tx, req, { action: 'philhealthRate.delete', entity: 'philhealth_rate', entityId: id, before });
      return { id };
    });
  });

  app.put('/rates/pagibig/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const input = PagibigRateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await editInChain(
        {
          label: 'Pag-IBIG rate',
          chain: await tx.pagibigRate.findMany(),
          id,
          guard: (dates) => assertNotFinalized(tx, 'Pag-IBIG rate', { payDate: withinDates(dates) }),
          setEnd: (prevId, effectiveTo) => tx.pagibigRate.update({ where: { id: prevId }, data: { effectiveTo } }),
        },
        input.effectiveFrom,
      );
      const row = await tx.pagibigRate.update({ where: { id }, data: { ...input, effectiveFrom: toDate(input.effectiveFrom)! } });
      await audit(tx, req, { action: 'pagibigRate.update', entity: 'pagibig_rate', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/rates/pagibig/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await deleteFromChain({
        label: 'Pag-IBIG rate',
        chain: await tx.pagibigRate.findMany(),
        id,
        guard: (dates) => assertNotFinalized(tx, 'Pag-IBIG rate', { payDate: withinDates(dates) }),
        setEnd: (prevId, effectiveTo) => tx.pagibigRate.update({ where: { id: prevId }, data: { effectiveTo } }),
      });
      await tx.pagibigRate.delete({ where: { id } });
      await audit(tx, req, { action: 'pagibigRate.delete', entity: 'pagibig_rate', entityId: id, before });
      return { id };
    });
  });

  /** The detachment of a minimum wage stays: the wage follows the other wages of its detachment. */
  app.put('/rates/minimum-wages/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const input = MinimumWageUpdateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const current = await tx.minimumWage.findUnique({ where: { id } });
      if (!current) throw notFound('Minimum wage');
      const before = await editInChain(
        {
          label: 'minimum wage',
          chain: await tx.minimumWage.findMany({ where: { detachmentId: current.detachmentId } }),
          id,
          guard: (dates) => assertNotFinalized(tx, 'minimum wage', { endDate: withinDates(dates) }),
          setEnd: (prevId, effectiveTo) => tx.minimumWage.update({ where: { id: prevId }, data: { effectiveTo } }),
        },
        input.effectiveFrom,
      );
      const row = await tx.minimumWage.update({
        where: { id },
        data: { dailyRate: input.dailyRate, wageOrder: input.wageOrder || null, effectiveFrom: toDate(input.effectiveFrom)! },
      });
      await audit(tx, req, { action: 'minimumWage.update', entity: 'minimum_wage', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/rates/minimum-wages/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const current = await tx.minimumWage.findUnique({ where: { id } });
      if (!current) throw notFound('Minimum wage');
      const before = await deleteFromChain({
        label: 'minimum wage',
        chain: await tx.minimumWage.findMany({ where: { detachmentId: current.detachmentId } }),
        id,
        guard: (dates) => assertNotFinalized(tx, 'minimum wage', { endDate: withinDates(dates) }),
        setEnd: (prevId, effectiveTo) => tx.minimumWage.update({ where: { id: prevId }, data: { effectiveTo } }),
      });
      await tx.minimumWage.delete({ where: { id } });
      await audit(tx, req, { action: 'minimumWage.delete', entity: 'minimum_wage', entityId: id, before });
      return { id };
    });
  });

  // ─── Holidays ─────────────────────────────────────────────────────────────

  app.get('/holidays', { preHandler: requireAuth }, async (req) => {
    const { year } = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).parse(req.query);
    const holidays = await prisma.holiday.findMany({
      where: { date: { gte: toDate(`${year}-01-01`)!, lte: toDate(`${year}-12-31`)! } },
      orderBy: { date: 'asc' },
      include: { detachments: { select: { detachment: { select: { id: true, name: true } } }, orderBy: { detachment: { name: 'asc' } } } },
    });
    return holidays.map((h) => ({ id: h.id, date: isoDate(h.date), name: h.name, type: h.type, detachments: h.detachments.map((x) => x.detachment) }));
  });

  app.post('/holidays', { preHandler: canManage }, async (req, reply) => {
    const input = HolidayInput.parse(req.body);
    const created = await prisma.$transaction(async (tx) => {
      const { detachmentIds, ...fields } = input;
      const row = await tx.holiday.create({
        data: { ...fields, date: toDate(input.date)!, detachments: { create: [...new Set(detachmentIds)].map((detachmentId) => ({ detachmentId })) } },
        include: { detachments: true },
      });
      const { changed } = await recheckHolidayDates(tx, [row.date]);
      await audit(tx, req, { action: 'holiday.create', entity: 'holiday', entityId: row.id, after: { ...row, recalculated: changed } });
      return { ...row, recalculated: changed };
    });
    return reply.status(201).send({ id: created.id, recalculated: created.recalculated });
  });

  app.put('/holidays/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const input = HolidayInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.holiday.findUnique({ where: { id }, include: { detachments: true } });
      if (!before) throw notFound('Holiday');
      const { detachmentIds, ...fields } = input;
      const row = await tx.holiday.update({
        where: { id },
        data: { ...fields, date: toDate(input.date)!, detachments: { deleteMany: {}, create: [...new Set(detachmentIds)].map((detachmentId) => ({ detachmentId })) } },
        include: { detachments: true },
      });
      const { changed } = await recheckHolidayDates(tx, [before.date, row.date]);
      await audit(tx, req, { action: 'holiday.update', entity: 'holiday', entityId: id, before, after: { ...row, recalculated: changed } });
      return { id, recalculated: changed };
    });
  });

  app.delete('/holidays/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.holiday.findUnique({ where: { id } });
      if (!before) throw notFound('Holiday');
      await tx.holiday.delete({ where: { id } });
      const { changed } = await recheckHolidayDates(tx, [before.date]);
      await audit(tx, req, { action: 'holiday.delete', entity: 'holiday', entityId: id, before, after: { recalculated: changed } });
      return { id, recalculated: changed };
    });
  });

  // ─── Settings ─────────────────────────────────────────────────────────────

  app.get('/settings', { preHandler: requireAuth }, async () => getSettings(prisma));

  app.put('/settings', { preHandler: requirePermission('settings.manage') }, async (req) => {
    const input = SettingsInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await getSettings(tx);
      await saveSettings(tx, input);
      await audit(tx, req, { action: 'settings.update', entity: 'system_setting', before, after: input });
      return getSettings(tx);
    });
  });
};
