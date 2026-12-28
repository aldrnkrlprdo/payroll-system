import type { Db } from '../../infrastructure/database/prisma.js';

export const referenceRepository = {
  activePositions: (db: Db) => db.position.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),

  /** Active detachments with the minimum wage in force on the day. */
  activeDetachmentsWithWage: (db: Db, day: Date) =>
    db.detachment.findMany({
      where: { isActive: true },
      orderBy: [{ client: { name: 'asc' } }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        buCode: true,
        zenHours: true,
        client: { select: { id: true, code: true, name: true } },
        minimumWages: {
          where: { effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
          orderBy: { effectiveFrom: 'desc' },
          take: 1,
        },
      },
    }),
};

export type ReferenceRepository = typeof referenceRepository;
