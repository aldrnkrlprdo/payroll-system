import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';
import { requireAuth } from '../../core/auth/index.js';
import { isoDate, money, todayManila, toDate } from '../../shared/format.js';

export const referenceRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);

  /** Lookup lists for forms: positions, and detachments with their current minimum wage. */
  app.get('/reference', async () => {
    const today = toDate(todayManila())!;
    const [positions, detachments] = await Promise.all([
      prisma.position.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
      prisma.detachment.findMany({
        where: { isActive: true },
        orderBy: [{ client: { name: 'asc' } }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          buCode: true,
          zenHours: true,
          client: { select: { id: true, code: true, name: true } },
          minimumWages: {
            where: { effectiveFrom: { lte: today }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }] },
            orderBy: { effectiveFrom: 'desc' },
            take: 1,
          },
        },
      }),
    ]);
    return {
      positions,
      detachments: detachments.map(({ minimumWages, ...d }) => ({
        ...d,
        minimumWage: money(minimumWages[0]?.dailyRate),
        minimumWageSince: isoDate(minimumWages[0]?.effectiveFrom),
      })),
    };
  });
};
