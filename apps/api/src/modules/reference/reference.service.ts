import type { Db } from '../../infrastructure/database/prisma.js';
import { isoDate, money, todayManila, toDate } from '../../shared/format.js';
import type { ReferenceRepository } from './reference.repository.js';

export function createReferenceService({ db, repo }: { db: Db; repo: ReferenceRepository }) {
  return {
    /** Lookup lists for forms: positions, and detachments with their current minimum wage. */
    async lookups() {
      const today = toDate(todayManila())!;
      const [positions, detachments] = await Promise.all([repo.activePositions(db), repo.activeDetachmentsWithWage(db, today)]);
      return {
        positions,
        detachments: detachments.map(({ minimumWages, ...d }) => ({
          ...d,
          minimumWage: money(minimumWages[0]?.dailyRate),
          minimumWageSince: isoDate(minimumWages[0]?.effectiveFrom),
        })),
      };
    },
  };
}

export type ReferenceService = ReturnType<typeof createReferenceService>;
