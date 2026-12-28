import type { PeriodHalf, PeriodStatus } from '@payroll/shared';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { displayDate } from '../../lib/reference';

export interface Period {
  id: number;
  code: string;
  half: PeriodHalf;
  startDate: string;
  endDate: string;
  payDate: string;
  status: PeriodStatus;
  lockedAt: string | null;
  finalizedAt: string | null;
  committedImports: number;
}

export interface PeriodChecklist {
  dtr: { pending: number; approved: number; rejected: number };
  uncommittedImports: number;
  expenses: { filed: number; approved: number; paid: number };
  pendingLeave: number;
  payroll: { runId: number; status: 'DRAFT' | 'FINAL'; computedAt: string; lines: number; payslipsStored: number } | null;
  statements: { draft: number; issued: number };
}

export function usePeriods() {
  return useQuery({ queryKey: ['periods'], queryFn: () => api<Period[]>('/periods') });
}

export const PERIOD_STATUS_LABELS: Record<PeriodStatus, string> = { OPEN: 'Open', LOCKED: 'Locked', FINALIZED: 'Finalized' };
export const PERIOD_STATUS_COLORS: Record<PeriodStatus, string> = { OPEN: 'green', LOCKED: 'orange', FINALIZED: 'gray' };

/** "2026-10-A · 01 Oct – 15 Oct 2026" */
export function periodLabel(p: Pick<Period, 'code' | 'startDate' | 'endDate'>): string {
  return `${p.code} · ${displayDate(p.startDate).slice(0, 6)} – ${displayDate(p.endDate)}`;
}

/**
 * The period selected in the URL (?period=), else a sensible default: the latest open period, or
 * the latest one. Pages share the parameter, so a period chosen on one page carries to the next.
 */
export function usePeriodParam(prefer: 'open' | 'latest' = 'open') {
  const periods = usePeriods();
  const [params, setParams] = useSearchParams();
  const fromUrl = Number(params.get('period')) || null;
  const fallback = (prefer === 'open' ? periods.data?.find((p) => p.status === 'OPEN') : undefined) ?? periods.data?.[0];
  const periodId = fromUrl ?? fallback?.id ?? null;
  const period = periods.data?.find((p) => p.id === periodId) ?? null;
  const selectPeriod = (id: number) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('period', String(id));
        return next;
      },
      { replace: true },
    );
  return { periods, periodId: period?.id ?? null, period, selectPeriod };
}
