import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface Reference {
  positions: Array<{ id: number; code: string; name: string }>;
  /** zenHours: the DTR comes as Zen Hours rather than the OIC/SIC DTR Summary. minimumWage: the one in force today. */
  detachments: Array<{
    id: number;
    name: string;
    buCode: string | null;
    zenHours: boolean;
    client: { id: number; code: string; name: string };
    minimumWage: string | null;
    minimumWageSince: string | null;
  }>;
}

/** Detachments as multi-select options, grouped by client. */
export function detachmentOptions(detachments: Reference['detachments']) {
  const groups = new Map<string, Array<{ value: string; label: string }>>();
  for (const d of detachments) groups.set(d.client.name, [...(groups.get(d.client.name) ?? []), { value: String(d.id), label: d.name }]);
  return [...groups].map(([group, items]) => ({ group, items }));
}

/** Positions as select options. */
export const positionOptions = (positions: Reference['positions']) => positions.map((p) => ({ value: String(p.id), label: p.name }));

export function useReference() {
  return useQuery({ queryKey: ['reference'], queryFn: () => api<Reference>('/reference'), staleTime: 5 * 60_000 });
}

/** Peso amount for display, e.g. "₱1,537.73". */
export function peso(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const [whole, cents = '00'] = value.split('.');
  return `₱${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents.padEnd(2, '0')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-08" → "08 Oct 2026", the same format as the date inputs. */
export function displayDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

/** Timestamp in Philippine time, e.g. "Oct 10, 2026, 2:15 PM". */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
}

/** Hours for display: "8.00" → "8", "3.67" → "3.67". */
export function hrs(value: string | number | null | undefined): string {
  return value === null || value === undefined ? '—' : String(Number(value));
}

/** Today in the Philippines as "YYYY-MM-DD". */
export function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}
