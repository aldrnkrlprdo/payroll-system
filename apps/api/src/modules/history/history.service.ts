import { hasPermission, HISTORY_SCOPES, type HistoryPage, HistoryQuery, type Role } from '@payroll/shared';

type Query = ReturnType<typeof HistoryQuery.parse>;
import { forbidden } from '../../core/http/index.js';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { HistoryRepository } from './history.repository.js';
import { historyWhere, periodsOf, toHistoryEntry } from './history.rules.js';

// The history panel: what was done on a page, newest first, for users who can open the page.

export function createHistoryService({ db, repo }: { db: Db; repo: HistoryRepository }) {
  return {
    async page(role: Role, q: Query): Promise<HistoryPage> {
      if (!HISTORY_SCOPES[q.scope].permissions.some((p) => hasPermission(role, p))) throw forbidden();
      const loanIds = q.scope === 'employees' && q.subjectId ? await repo.loanIdsOf(db, q.subjectId) : [];
      const rows = await repo.entries(db, historyWhere(q.scope, { subjectId: q.subjectId, loanIds, before: q.before }), q.limit + 1);
      const page = rows.slice(0, q.limit);
      const periods = await periodsOf(repo.periodLookup(db), page);
      const entries = page.map((row) => toHistoryEntry(row, periods.get(row.id) ?? null));
      return { entries, next: rows.length > q.limit ? entries.at(-1)!.id : null };
    },
  };
}

export type HistoryService = ReturnType<typeof createHistoryService>;
