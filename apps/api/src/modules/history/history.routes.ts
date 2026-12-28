import { hasPermission, HISTORY_SCOPES, HistoryQuery, type HistoryPage } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';
import { requireAuth } from '../../core/auth/index.js';
import { forbidden } from '../../core/http/index.js';
import { historyWhere, periodsOf, toHistoryEntry } from './history.service.js';

// The history panel: what was done on a page, newest first, for users who can open the page.

export const historyRoutes: FastifyPluginAsync = async (app) => {
  app.get('/history', { preHandler: requireAuth }, async (req): Promise<HistoryPage> => {
    const q = HistoryQuery.parse(req.query);
    if (!HISTORY_SCOPES[q.scope].permissions.some((p) => hasPermission(req.user!.role, p))) throw forbidden();
    const loanIds =
      q.scope === 'employees' && q.subjectId
        ? (await prisma.employeeLoan.findMany({ where: { employeeId: q.subjectId }, select: { id: true } })).map((l) => l.id)
        : [];
    const rows = await prisma.auditLog.findMany({
      where: historyWhere(q.scope, { subjectId: q.subjectId, loanIds, before: q.before }),
      include: { user: { select: { fullName: true } } },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
    });
    const page = rows.slice(0, q.limit);
    const periods = await periodsOf(prisma, page);
    const entries = page.map((row) => toHistoryEntry(row, periods.get(row.id) ?? null));
    return { entries, next: rows.length > q.limit ? entries.at(-1)!.id : null };
  });
};
