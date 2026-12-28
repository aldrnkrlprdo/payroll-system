import {
  Alert,
  Badge,
  Button,
  Grid,
  Group,
  Modal,
  MultiSelect,
  Paper,
  ScrollArea,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  APPROVAL_STATUS_LABELS,
  BILLING_SUMMARY_GROUPS,
  LEAVE_TYPE_LABELS,
  type LeaveType,
  BILLING_SUMMARY_HEADINGS,
  HourCategory,
  hourCategoryName,
  type ApprovalStatus,
  type DayType,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, post, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { notifyError } from '../../lib/forms';
import { hrs } from '../../lib/reference';
import { usePeriodParam } from '../periods/api';
import { PeriodSelect } from '../periods/PeriodSelect';
import { byMonth, dayMarks, headCell, periodDays, shiftCell, type Holiday } from './timesheet';

interface Entry {
  id: number;
  employeeId: number;
  employeeNo: string | null;
  employeeName: string;
  position: string;
  /** zenHours: the detachment's DTR comes as Zen Hours, so it shows in the Zen Hours timesheet. */
  detachment: { id: number; name: string; buCode: string | null; zenHours: boolean };
  /** The cut-off's first day for cut-off totals. */
  workDate: string;
  /** Shift, times and the rest are null for cut-off totals (a Zen Hours upload): hours for the whole cut-off. */
  shift: 'DAY' | 'NIGHT' | null;
  /** Its code in the Settings shift list, or its number there when it has none; matched by start time. */
  shiftCode: string | null;
  timeIn: string | null;
  timeOut: string | null;
  scheduledIn: string | null;
  scheduledOut: string | null;
  isRestDay: boolean;
  regularHours: string | null;
  dayType: DayType;
  lateMinutes: number;
  undertimeMinutes: number;
  hours: Partial<Record<HourCategory, string>>;
  status: ApprovalStatus;
  remarks: string | null;
  decidedBy: string | null;
  /** The viewer's own data entry (their own DTR, or from a DTR upload they made): someone else decides it. */
  own: boolean;
}

interface DetachmentSummary {
  detachmentId: number;
  name: string;
  client: string;
  pending: number;
  approved: number;
  rejected: number;
  /** Whether the user is the detachment's primary or secondary approver. */
  approver: 'PRIMARY' | 'SECONDARY' | null;
}

/**
 * The detachment filter's options: one per name, so a post with several BU codes (e.g. CITI SQUARE
 * MALABON) is picked once, with every detachment of that name behind it.
 */
function detachmentOptions(summary: readonly DetachmentSummary[]) {
  const groups = new Map<string, { label: string; ids: number[]; approver: DetachmentSummary['approver'] }>();
  for (const d of summary) {
    const key = d.name.trim().toUpperCase();
    const g = groups.get(key) ?? { label: d.name.trim(), ids: [], approver: null };
    g.ids.push(d.detachmentId);
    if (d.approver === 'PRIMARY' || (d.approver && !g.approver)) g.approver = d.approver;
    groups.set(key, g);
  }
  return [...groups.entries()]
    .map(([key, g]) => ({ ...g, key }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Leave filed for the cut-off on DTR Entry, submitted for approval. */
interface Leave {
  id: number;
  employeeId: number;
  employeeNo: string | null;
  employeeName: string;
  position: string;
  type: LeaveType;
  code: string | null;
  startDate: string;
  endDate: string;
  days: string;
  /** The hours entered on the Timesheet; null when filed in days. */
  hours: string | null;
  isPaid: boolean;
  status: ApprovalStatus;
  remarks: string | null;
  /** The viewer's own data entry: someone else decides it. */
  own: boolean;
}

/** One employee's DTR and leave in the period, for the list on the left. */
interface EmployeeDtr {
  employeeId: number;
  employeeNo: string | null;
  name: string;
  position: string;
  entries: Entry[];
  leave: Leave[];
  hours: number;
  /** Pending and rejected shifts and leave. */
  pending: number;
  rejected: number;
}

/** As on the client's OIC/SIC DTR: 1 is the Day shift, 2 the Night shift. */
const SHIFT_CODES = { DAY: 1, NIGHT: 2 } as const;

/** A shift's code on the DTR: its code or number in the Settings list, D or N when it isn't on the list, or 1 / 2 with no list. */
const shiftCode = (e: Entry, shiftsListed: boolean) =>
  !e.shift ? [] : shiftsListed ? [e.shiftCode ?? (e.shift === 'NIGHT' ? 'N' : 'D')] : [String(SHIFT_CODES[e.shift])];

/** Paid hours of a shift: its regular and overtime hours over all categories. */
const entryHoursTotal = (e: Entry) => Object.values(e.hours).reduce((n, v) => n + Number(v), 0);
const branchCode = (d: Entry['detachment']) => d.buCode ?? d.name;
/**
 * Whether an entry shows in the Zen Hours timesheet rather than the OIC/SIC DTR: it is at a Zen
 * Hours detachment, or it is cut-off totals, which have no days to show by.
 */
const inZenHours = (e: Entry) => e.detachment.zenHours || e.timeIn === null;

function byEmployee(entries: Entry[], leave: Leave[]): EmployeeDtr[] {
  const map = new Map<number, EmployeeDtr>();
  const rowOf = (id: number, employeeNo: string | null, name: string, position: string) => {
    const row = map.get(id) ?? { employeeId: id, employeeNo, name, position, entries: [], leave: [], hours: 0, pending: 0, rejected: 0 };
    map.set(id, row);
    return row;
  };
  for (const e of entries) {
    const row = rowOf(e.employeeId, e.employeeNo, e.employeeName, e.position);
    row.entries.push(e);
    if (e.status === 'PENDING') row.pending++;
    if (e.status === 'REJECTED') row.rejected++;
    else row.hours += entryHoursTotal(e);
  }
  for (const l of leave) {
    const row = rowOf(l.employeeId, l.employeeNo, l.employeeName, l.position);
    row.leave.push(l);
    if (l.status === 'PENDING') row.pending++;
    if (l.status === 'REJECTED') row.rejected++;
    else row.hours += leaveHoursOf(l);
  }
  for (const row of map.values()) row.leave.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Hours of a day's leave when Settings' hours of a day aren't at hand: as in Settings → Payroll by default. */
const HOURS_PER_DAY = 8;
/** Leave's hours: as entered on the Timesheet or in the upload, else its days in hours. */
const leaveHoursOf = (l: Leave) => (l.hours !== null ? Number(l.hours) : Number(l.days) * HOURS_PER_DAY);
/** Leave's hours on one day of it. */
function leaveHoursOn(l: Leave, day: string): number {
  if (day < l.startDate || day > l.endDate) return 0;
  const span = Math.round((Date.parse(`${l.endDate}T00:00:00Z`) - Date.parse(`${l.startDate}T00:00:00Z`)) / 86_400_000) + 1;
  return leaveHoursOf(l) / span;
}

/** Asks why pending DTR is rejected: the reason is kept on each entry for the uploader to see. */
function RejectModal({
  rejecting,
  loading,
  onClose,
  onReject,
}: {
  rejecting: { ids: number[]; whose: string } | null;
  loading: boolean;
  onClose: () => void;
  onReject: (remarks: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Modal opened={rejecting !== null} onClose={onClose} title="Reject pending DTR" onExitTransitionEnd={() => setReason('')}>
      <Text size="sm" mb="sm">
        Reject {rejecting?.ids.length} pending DTR entries of {rejecting?.whose}? Rejected shifts are not paid or billed. Return them to pending to review them again.
      </Text>
      <Textarea
        label="Reason"
        withAsterisk
        autosize
        minRows={2}
        maxLength={300}
        placeholder="e.g. Hours don't match the client's logbook"
        value={reason}
        onChange={(e) => setReason(e.currentTarget.value)}
        data-autofocus
      />
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button color="red" loading={loading} disabled={!reason.trim()} onClick={() => onReject(reason.trim())}>
          Reject
        </Button>
      </Group>
    </Modal>
  );
}

const pendingCell = { background: 'var(--mantine-color-yellow-1)' } as const;

/** Branch rows each timesheet (OIC/SIC DTR and Zen Hours) always shows; blank rows make up the rest. */
const MIN_TIMESHEET_ROWS = 10;

/**
 * One employee's shifts in the layout of the client's OIC/SIC DTR: a row per branch, a column per
 * day of the cut-off, the day's total, and the shift worked. Rejected shifts are left out, and so
 * are cut-off totals, which have no days.
 */
function DtrMatrix({
  entries,
  leave,
  days,
  shiftsListed,
  holidays,
}: {
  entries: Entry[];
  leave: Leave[];
  days: string[];
  shiftsListed: boolean;
  holidays: Holiday[];
}) {
  const counted = entries.filter((e) => e.status !== 'REJECTED' && e.timeIn !== null);
  // Leave rows under the branches, one per leave code, as on DTR Entry; rejected leave is left out.
  const leaveCounted = leave.filter((l) => l.status !== 'REJECTED');
  const codeOf = (l: Leave) => l.code ?? LEAVE_TYPE_LABELS[l.type];
  const leaveCodes = [...new Set(leaveCounted.map(codeOf))];
  const leaveCell = (code: string | null, day: string) => {
    const list = leaveCounted.filter((l) => (code === null || codeOf(l) === code) && leaveHoursOn(l, day) > 0);
    return { hours: list.reduce((n, l) => n + leaveHoursOn(l, day), 0), pending: list.some((l) => l.status === 'PENDING') };
  };
  const leaveTotal = (code: string | null) => days.reduce((n, d) => n + leaveCell(code, d).hours, 0);
  const branches = [...new Map(counted.map((e) => [e.detachment.id, e.detachment])).values()];
  // National holidays, and local ones observed at a branch the employee worked at.
  const { style: dayStyle, title: dayTitle } = dayMarks(holidays, new Set(entries.map((e) => e.detachment.id)));
  const cell = (detachmentId: number | null, day: string) => {
    const list = counted.filter((e) => e.workDate === day && (detachmentId === null || e.detachment.id === detachmentId));
    return { hours: list.reduce((n, e) => n + entryHoursTotal(e), 0), pending: list.some((e) => e.status === 'PENDING'), list };
  };
  const total = (detachmentId: number | null) => days.reduce((n, d) => n + cell(detachmentId, d).hours, 0);
  const num = (v: number) => (v ? hrs(v.toFixed(2)) : '');

  return (
    <Table.ScrollContainer minWidth={130 + days.length * 36 + 56}>
      <Table withTableBorder withColumnBorders verticalSpacing={4} horizontalSpacing={4} fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th rowSpan={2} style={{ ...headCell, whiteSpace: 'nowrap' }} ta="center">
              BU/Branch Code
            </Table.Th>
            {byMonth(days).map(([month, span]) => (
              <Table.Th key={month} colSpan={span} style={headCell} ta="center">
                {month}
              </Table.Th>
            ))}
            <Table.Th rowSpan={2} style={headCell} ta="center">
              Total
            </Table.Th>
          </Table.Tr>
          <Table.Tr>
            {days.map((d) => (
              <Table.Th key={d} style={{ ...headCell, ...dayStyle(d) }} ta="center" title={dayTitle(d)}>
                {Number(d.slice(8))}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {branches.map((b) => (
            <Table.Tr key={b.id}>
              <Table.Td title={b.name} style={{ whiteSpace: 'nowrap' }}>
                {branchCode(b)}
              </Table.Td>
              {days.map((d) => {
                const c = cell(b.id, d);
                return (
                  <Table.Td key={d} ta="center" style={c.pending ? pendingCell : dayStyle(d)}>
                    {num(c.hours)}
                  </Table.Td>
                );
              })}
              <Table.Td ta="center">{num(total(b.id))}</Table.Td>
            </Table.Tr>
          ))}
          {leaveCodes.map((code) => (
            <Table.Tr key={`leave-${code}`}>
              <Table.Td style={{ ...shiftCell, whiteSpace: 'nowrap' }} title={`${code} leave, in hours`}>
                {code}
              </Table.Td>
              {days.map((d) => {
                const c = leaveCell(code, d);
                return (
                  <Table.Td key={d} ta="center" style={c.pending ? pendingCell : { ...shiftCell, ...dayStyle(d) }}>
                    {num(c.hours)}
                  </Table.Td>
                );
              })}
              <Table.Td ta="center" style={shiftCell}>
                {num(leaveTotal(code))}
              </Table.Td>
            </Table.Tr>
          ))}
          {Array.from({ length: Math.max(0, MIN_TIMESHEET_ROWS - branches.length - leaveCodes.length) }, (_, i) => (
            <Table.Tr key={`blank-${i}`}>
              <Table.Td>&nbsp;</Table.Td>
              {days.map((d) => (
                <Table.Td key={d} style={dayStyle(d)} />
              ))}
              <Table.Td />
            </Table.Tr>
          ))}
          <Table.Tr>
            <Table.Td style={headCell} title="Hours worked and on leave">
              Total
            </Table.Td>
            {days.map((d) => (
              <Table.Td key={d} ta="center" style={headCell}>
                {num(cell(null, d).hours + leaveCell(null, d).hours)}
              </Table.Td>
            ))}
            <Table.Td ta="center" style={headCell}>
              {num(total(null) + leaveTotal(null))}
            </Table.Td>
          </Table.Tr>
          <Table.Tr>
            <Table.Td style={{ ...shiftCell, whiteSpace: 'nowrap' }}>Shift Code</Table.Td>
            {days.map((d) => (
              <Table.Td key={d} ta="center" style={shiftCell}>
                {[...new Set(cell(null, d).list.flatMap((e) => shiftCode(e, shiftsListed)))]
                  .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }))
                  .join(', ')}
              </Table.Td>
            ))}
            <Table.Td style={shiftCell} />
          </Table.Tr>
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

/**
 * The timesheet's first and last columns stay put while the hours scroll between them. The table's
 * collapsed borders don't move with a sticky cell, so its inner edge is drawn as a shadow.
 */
const frozenFirst = { position: 'sticky', left: 0, zIndex: 1, background: 'var(--mantine-color-body)', boxShadow: 'inset -1px 0 0 var(--table-border-color)' } as const;
const frozenLast = { position: 'sticky', right: 0, zIndex: 1, background: 'var(--mantine-color-body)', boxShadow: 'inset 1px 0 0 var(--table-border-color)' } as const;

/**
 * One employee's hours per category for the cut-off, in the layout of the client's billing summary
 * and the Zen Hours template: a row per branch. Shifts and cut-off totals both count; rejected
 * entries are left out.
 */
function ZenHoursTable({ entries }: { entries: Entry[] }) {
  const counted = entries.filter((e) => e.status !== 'REJECTED');
  const branches = [...new Map(counted.map((e) => [e.detachment.id, e.detachment])).values()];
  const cell = (detachmentId: number | null, category: HourCategory) => {
    const list = counted.filter((e) => e.hours[category] && (detachmentId === null || e.detachment.id === detachmentId));
    return { hours: list.reduce((n, e) => n + Number(e.hours[category]), 0), pending: list.some((e) => e.status === 'PENDING') };
  };
  const total = (detachmentId: number | null) => HourCategory.options.reduce((n, c) => n + cell(detachmentId, c).hours, 0);
  const num = (v: number) => (v ? hrs(v.toFixed(2)) : '');
  const nowrap = { ...headCell, whiteSpace: 'nowrap' } as const;

  return (
    <Table.ScrollContainer minWidth={130 + HourCategory.options.length * 64 + 56}>
      <Table withTableBorder withColumnBorders verticalSpacing={4} horizontalSpacing={4} fz="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th rowSpan={2} style={{ ...frozenFirst, ...nowrap }} ta="center">
              BU/Branch Code
            </Table.Th>
            {BILLING_SUMMARY_GROUPS.map(([group, span]) => (
              <Table.Th key={group} colSpan={span} style={nowrap} ta="center">
                {group}
              </Table.Th>
            ))}
            <Table.Th rowSpan={2} style={{ ...frozenLast, ...headCell }} ta="center">
              Total
            </Table.Th>
          </Table.Tr>
          <Table.Tr>
            {HourCategory.options.map((c) => (
              <Table.Th key={c} style={nowrap} ta="center" title={hourCategoryName(c)}>
                {BILLING_SUMMARY_HEADINGS[c]}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {branches.map((b) => (
            <Table.Tr key={b.id}>
              <Table.Td title={b.name} style={{ ...frozenFirst, whiteSpace: 'nowrap' }}>
                {branchCode(b)}
              </Table.Td>
              {HourCategory.options.map((c) => {
                const x = cell(b.id, c);
                return (
                  <Table.Td key={c} ta="center" style={x.pending ? pendingCell : undefined}>
                    {num(x.hours)}
                  </Table.Td>
                );
              })}
              <Table.Td ta="center" style={frozenLast}>
                {num(total(b.id))}
              </Table.Td>
            </Table.Tr>
          ))}
          {Array.from({ length: Math.max(0, MIN_TIMESHEET_ROWS - branches.length) }, (_, i) => (
            <Table.Tr key={`blank-${i}`}>
              <Table.Td style={frozenFirst}>&nbsp;</Table.Td>
              {HourCategory.options.map((c) => (
                <Table.Td key={c} />
              ))}
              <Table.Td style={frozenLast} />
            </Table.Tr>
          ))}
          <Table.Tr>
            <Table.Td style={{ ...frozenFirst, ...headCell }}>Total</Table.Td>
            {HourCategory.options.map((c) => (
              <Table.Td key={c} ta="center" style={headCell}>
                {num(cell(null, c).hours)}
              </Table.Td>
            ))}
            <Table.Td ta="center" style={{ ...frozenLast, ...headCell }}>
              {num(total(null))}
            </Table.Td>
          </Table.Tr>
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export function DtrReviewPage() {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const { periods, periodId, period, selectPeriod } = usePeriodParam();
  // Undefined until the user picks a detachment: until then the page opens on their own (below).
  // Holds option keys (detachment names), each standing for every detachment of that name.
  const [pickedDetachments, setDetachmentIds] = useState<string[] | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'ALL' | 'PENDING'>('ALL');
  const [employeeId, setEmployeeId] = useState<number | null>(null);

  const summary = useQuery({
    queryKey: ['dtr-summary', periodId],
    queryFn: () => api<DetachmentSummary[]>(`/dtr/summary${qs({ periodId })}`),
    enabled: periodId !== null,
  });
  // An approver opens on the detachments they approve; anyone else (or an approver with none in
  // the period) on all of them, which an empty selection means.
  const options = detachmentOptions(summary.data ?? []);
  const own = options.filter((o) => o.approver).map((o) => o.key);
  const pickedKeys = pickedDetachments ?? own;
  const detachmentIds = options.filter((o) => pickedKeys.includes(o.key)).flatMap((o) => o.ids.map(String));
  const entries = useQuery({
    queryKey: ['dtr-entries', periodId, detachmentIds],
    queryFn: () =>
      api<{ entries: Entry[]; shiftsListed: boolean; holidays: Holiday[] }>(`/dtr/entries${qs({ periodId, detachmentIds: detachmentIds.join(',') })}`),
    // Wait for the summary to know the approver's own detachment.
    enabled: periodId !== null && (pickedDetachments !== undefined || !summary.isPending),
  });
  // Leave submitted for the cut-off, of the employees assigned to the detachments picked.
  const leave = useQuery({
    queryKey: ['leave', 'review', periodId, detachmentIds],
    queryFn: () => api<Leave[]>(`/leave${qs({ from: period!.startDate, to: period!.endDate, detachmentIds: detachmentIds.join(',') || undefined, review: 'true' })}`),
    enabled: period !== null && period !== undefined && (pickedDetachments !== undefined || !summary.isPending),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['dtr-entries'] });
    queryClient.invalidateQueries({ queryKey: ['leave'] });
    queryClient.invalidateQueries({ queryKey: ['leave-summary'] });
    queryClient.invalidateQueries({ queryKey: ['dtr-summary'] });
    queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
  };
  // Decides shifts and leave together: ids are DTR entries, leaveIds leave records.
  const decide = useMutation({
    mutationFn: async (v: { ids: number[]; leaveIds?: number[]; decision: ApprovalStatus; remarks?: string }) => {
      const { leaveIds = [], ...rest } = v;
      const shifts = v.ids.length ? await post<{ updated: number }>('/dtr/entries/decide', rest) : { updated: 0 };
      const leaveDone = leaveIds.length ? await post<{ updated: number }>('/leave/decide', { ...rest, ids: leaveIds }) : { updated: 0 };
      return { shifts: shifts.updated, leave: leaveDone.updated };
    },
    onSuccess: (r, v) => {
      refresh();
      const parts = [r.shifts ? `${r.shifts} entries` : '', r.leave ? `${r.leave} leave` : ''].filter(Boolean).join(' and ');
      notifications.show({ color: 'green', message: `${parts || 'Nothing'} ${APPROVAL_STATUS_LABELS[v.decision].toLowerCase()}.` });
    },
    onError: (err) => {
      refresh();
      notifyError(err);
    },
  });
  const recalc = useMutation({
    mutationFn: () => post<{ entries: number; changed: number }>('/dtr/entries/recalculate', { periodId }),
    onSuccess: (r) => {
      refresh();
      notifications.show({ color: 'green', message: `${r.changed} of ${r.entries} entries changed after recalculating with the holiday calendar.` });
    },
    onError: notifyError,
  });

  const open = period?.status === 'OPEN';
  // The page lists only the detachments the user reviews (by role or as approver), so all of it is theirs to decide.
  const canDecide = open;
  // The pending entries and leave being rejected, while the reason is asked for.
  const [rejecting, setRejecting] = useState<{ ids: number[]; leaveIds: number[]; whose: string } | null>(null);

  const all = byEmployee(entries.data?.entries ?? [], leave.data ?? []);
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = all.filter((e) => terms.every((t) => `${e.name} ${e.employeeNo ?? ''}`.toLowerCase().includes(t)));
  const listed = show === 'PENDING' ? matching.filter((e) => e.pending > 0) : matching;
  const current = listed.find((e) => e.employeeId === employeeId) ?? listed[0] ?? null;
  const days = period ? [...periodDays(period.startDate, period.endDate)] : [];
  // The viewer's own data entry is decided by another approver, so it is left out of every decision.
  const decidable = <T extends { own: boolean }>(list: readonly T[]) => list.filter((x) => !x.own);
  const listedWithPending = listed.filter((e) => decidable(e.entries).some((x) => x.status === 'PENDING') || decidable(e.leave).some((x) => x.status === 'PENDING')).length;
  const listedPending = listed.flatMap((e) => decidable(e.entries).filter((x) => x.status === 'PENDING').map((x) => x.id));
  const listedPendingLeave = listed.flatMap((e) => decidable(e.leave).filter((x) => x.status === 'PENDING').map((x) => x.id));
  const ownPending = decidable(current?.entries ?? []).filter((e) => e.status === 'PENDING').map((e) => e.id);
  const ownDecided = decidable(current?.entries ?? []).filter((e) => e.status !== 'PENDING').map((e) => e.id);
  const ownPendingLeave = decidable(current?.leave ?? []).filter((l) => l.status === 'PENDING').map((l) => l.id);
  const ownDecidedLeave = decidable(current?.leave ?? []).filter((l) => l.status !== 'PENDING').map((l) => l.id);
  const myEntry = (current?.entries ?? []).some((e) => e.own) || (current?.leave ?? []).some((l) => l.own);
  const count = (shifts: number, leaveCount: number) =>
    [shifts ? `${shifts} DTR entries` : '', leaveCount ? `${leaveCount} leave` : ''].filter(Boolean).join(' and ');
  const oicEntries = current?.entries.filter((e) => !inZenHours(e)) ?? [];
  const zenEntries = current?.entries.filter(inZenHours) ?? [];

  const returnToPending = (ids: number[], leaveIds: number[], whose: string) =>
    modals.openConfirmModal({
      title: 'Return DTR to pending',
      children: (
        <Text size="sm">
          Return {count(ids.length, leaveIds.length)} of {whose}, approved or rejected, to pending? They go back for review, and approved ones are left out of payroll until
          approved again.
        </Text>
      ),
      labels: { confirm: 'Return to pending', cancel: 'Cancel' },
      onConfirm: () => decide.mutate({ ids, leaveIds, decision: 'PENDING' }),
    });

  const approveAll = (pendingIds: number[], pendingLeave: number[], whose: string) =>
    modals.openConfirmModal({
      title: 'Approve pending DTR',
      children: (
        <Text size="sm">
          Approve {count(pendingIds.length, pendingLeave.length)} pending of {whose}?
        </Text>
      ),
      labels: { confirm: 'Approve', cancel: 'Cancel' },
      onConfirm: () => decide.mutate({ ids: pendingIds, leaveIds: pendingLeave, decision: 'APPROVED' }),
    });

  return (
    <>
      <RejectModal
        rejecting={rejecting}
        loading={decide.isPending}
        onClose={() => setRejecting(null)}
        onReject={(remarks) => decide.mutate({ ids: rejecting!.ids, leaveIds: rejecting!.leaveIds, decision: 'REJECTED', remarks }, { onSuccess: () => setRejecting(null) })}
      />
      <Group justify="space-between" mb="md">
        <Title order={3}>DTR review</Title>
        {can('dtr.upload') && open && (
          <Button variant="default" loading={recalc.isPending} onClick={() => recalc.mutate()}>
            Recalculate hours
          </Button>
        )}
      </Group>
      <PeriodSelect
        periods={periods.data}
        period={period}
        onChange={(id) => {
          selectPeriod(id);
          setEmployeeId(null);
          setDetachmentIds(undefined);
        }}
      />
      {period && !open && (
        <Text size="sm" c="dimmed" mb="sm">
          This period is {period.status.toLowerCase()}, so its DTR can no longer change.
        </Text>
      )}

      <Grid gutter="md" align="flex-start">
        <Grid.Col span={{ base: 12, md: 4, lg: 3 }}>
          <Paper withBorder p="sm">
            <Stack gap="xs">
              <MultiSelect
                placeholder={pickedKeys.length ? undefined : 'All detachments'}
                clearable
                searchable
                data={options.map((o) => ({
                  value: o.key,
                  label: o.approver ? `${o.label} (${o.approver === 'PRIMARY' ? 'primary' : 'secondary'} approver)` : o.label,
                }))}
                value={pickedKeys}
                onChange={(v) => {
                  setDetachmentIds(v);
                  setEmployeeId(null);
                }}
              />
              <TextInput placeholder="Search name or employee ID" value={search} onChange={(e) => setSearch(e.currentTarget.value)} />
              <SegmentedControl
                fullWidth
                size="xs"
                value={show}
                onChange={(v) => setShow(v as 'ALL' | 'PENDING')}
                data={[
                  { value: 'ALL', label: `All (${matching.length})` },
                  { value: 'PENDING', label: `With pending (${matching.filter((e) => e.pending > 0).length})` },
                ]}
              />
              {canDecide && listedPending.length + listedPendingLeave.length > 0 && (
                <Button size="xs" variant="light" onClick={() => approveAll(listedPending, listedPendingLeave, `the ${listedWithPending} employees listed`)}>
                  Approve all pending ({listedWithPending})
                </Button>
              )}
            </Stack>
            <ScrollArea.Autosize mah="calc(100vh - 340px)" mt="sm" type="auto">
              <Stack gap={2}>
                {listed.map((e) => {
                  const active = e.employeeId === current?.employeeId;
                  return (
                    <UnstyledButton
                      key={e.employeeId}
                      onClick={() => setEmployeeId(e.employeeId)}
                      p="xs"
                      style={{
                        borderRadius: 6,
                        background: active ? 'var(--mantine-color-gray-1)' : undefined,
                        borderLeft: `3px solid ${active ? 'var(--red)' : 'transparent'}`,
                      }}
                    >
                      <Group justify="space-between" wrap="nowrap" gap="xs">
                        <div style={{ minWidth: 0 }}>
                          <Text size="sm" fw={500} truncate>
                            {e.name}
                          </Text>
                          <Text size="xs" c="dimmed" truncate>
                            {[e.employeeNo, e.position].filter(Boolean).join(' · ')}
                          </Text>
                        </div>
                        <Stack gap={2} align="flex-end" style={{ flexShrink: 0 }}>
                          <Text size="xs" c="dimmed">
                            {hrs(e.hours.toFixed(2))} h
                          </Text>
                          {e.pending > 0 ? (
                            <Badge size="xs" variant="light" color="yellow">
                              {e.pending} pending
                            </Badge>
                          ) : e.rejected > 0 ? (
                            <Badge size="xs" variant="light" color="red">
                              {e.rejected} rejected
                            </Badge>
                          ) : (
                            <Badge size="xs" variant="light" color="green">
                              Approved
                            </Badge>
                          )}
                        </Stack>
                      </Group>
                    </UnstyledButton>
                  );
                })}
                {listed.length === 0 && (
                  <Text c="dimmed" size="sm" ta="center" py="lg">
                    {entries.isLoading || leave.isLoading ? 'Loading…' : 'No DTR entries or leave to show.'}
                  </Text>
                )}
              </Stack>
            </ScrollArea.Autosize>
          </Paper>
        </Grid.Col>

        <Grid.Col span={{ base: 12, md: 8, lg: 9 }}>
          {!current ? (
            <Paper withBorder p="lg">
              <Text c="dimmed" ta="center">
                {entries.isLoading ? 'Loading…' : 'Pick an employee on the left to see their DTR.'}
              </Text>
            </Paper>
          ) : (
            <Paper withBorder p="md">
              <Group justify="space-between" align="flex-start" mb="sm">
                <div>
                  <Title order={4}>{current.name}</Title>
                  <Text size="sm" c="dimmed">
                    {[current.employeeNo, current.position].filter(Boolean).join(' · ')} · {hrs(current.hours.toFixed(2))} hours in {period?.code}
                  </Text>
                </div>
                {canDecide && ownPending.length + ownDecided.length + ownPendingLeave.length + ownDecidedLeave.length > 0 && (
                  <Group gap="xs">
                    {ownDecided.length + ownDecidedLeave.length > 0 && (
                      <Button size="xs" variant="default" onClick={() => returnToPending(ownDecided, ownDecidedLeave, current.name)}>
                        Return to pending
                      </Button>
                    )}
                    {ownPending.length + ownPendingLeave.length > 0 && (
                      <Button
                        size="xs"
                        variant="light"
                        color="red"
                        onClick={() => setRejecting({ ids: ownPending, leaveIds: ownPendingLeave, whose: current.name })}
                      >
                        Reject
                      </Button>
                    )}
                    {ownPending.length + ownPendingLeave.length > 0 && (
                      <Button size="xs" onClick={() => approveAll(ownPending, ownPendingLeave, current.name)}>
                        Approve
                      </Button>
                    )}
                  </Group>
                )}
              </Group>
              {canDecide && myEntry && (
                <Alert color="yellow" variant="light" mb="sm" p="xs">
                  <Text size="sm">
                    {ownPending.length + ownDecided.length + ownPendingLeave.length + ownDecidedLeave.length > 0 ? 'Some of this DTR is' : 'This DTR is'} your own data entry (your
                    own DTR, or from a DTR upload you made), so you can't approve, reject or return it. Another approver has to decide it.
                  </Text>
                </Alert>
              )}
              {(oicEntries.length > 0 || current.leave.some((l) => l.status !== 'REJECTED')) && (
                <>
                  <Text fw={600} size="sm" mb={6}>
                    Timesheet
                  </Text>
                  <DtrMatrix entries={oicEntries} leave={current.leave} days={days} shiftsListed={entries.data?.shiftsListed ?? false} holidays={entries.data?.holidays ?? []} />
                  <Text size="xs" c="dimmed" mt={6} mb="md">
                    {entries.data?.shiftsListed
                      ? 'Shift Code: its code in Settings → Shifts (its number there when it has none), or D / N for a Day or Night shift not on the list.'
                      : 'Shift Code: 1 = Day, 2 = Night.'}{' '}
                    Gray days are weekends and red days holidays (point at a day for its name). Leave rows (VL, SL…) are hours of leave, counted in the
                    Total. Yellow cells are still pending review; rejected shifts and leave are left out.
                  </Text>
                </>
              )}
              {zenEntries.length > 0 && (
                <>
                  <Text fw={600} size="sm" mb={6}>
                    Zen Hours timesheet
                  </Text>
                  <ZenHoursTable entries={zenEntries} />
                  <Text size="xs" c="dimmed" mt={6}>
                    Hours per category for the whole cut-off, as on the client's billing summary. Yellow cells are still pending review; rejected
                    entries are left out.
                  </Text>
                </>
              )}
            </Paper>
          )}
        </Grid.Col>
      </Grid>
    </>
  );
}
