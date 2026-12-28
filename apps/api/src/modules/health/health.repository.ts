import type { Db } from '../../infrastructure/database/prisma.js';

export const healthRepository = {
  /** Resolves when the database answers a trivial query. */
  ping: async (db: Db) => {
    await db.$queryRaw`SELECT 1`;
  },
};
