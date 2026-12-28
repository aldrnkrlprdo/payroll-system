import { Badge, Drawer, Group, Loader, Paper, SegmentedControl, Select, Table, Text, TextInput, Title } from '@mantine/core';
import {
  APPROVAL_STATUS_LABELS,
  EMPLOYEE_GROUP_LABELS,
  EMPLOYMENT_STATUS_LABELS,
  LEAVE_TYPE_LABELS,
  type ApprovalStatus,
  type EmployeeGroup,
  type EmploymentStatus,
  type LeaveType,
} from '@payroll/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { api, qs } from '../../lib/api';
import { displayDate } from '../../lib/reference';

interface Credit {
  /** Head office only: guards' sick and vacation leave is no work, no pay. */
  credits: number | null;
  used: number;
  pending: number;
  left: number | null;
}

interface SummaryRow {
  employeeId: number;
  employeeNo: string | null;
  employeeName: string;
  group: EmployeeGroup;
  status: EmploymentStatus;
  vacation: Credit;
  sick: Credit;
  /** Approved days per leave code. */
  byCode: Record<string, number>;
  approved: number;
  paid: number;
  unpaid: number;
  pending: number;
}

interface Summary {
  year: number;
  codes: Array<{ code: string; name: string; type: LeaveType }>;
  rows: SummaryRow[];
}

interface LeaveRow {
  id: number;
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
}

const STATUS_COLORS: Record<ApprovalStatus, string> = { PENDING: 'yellow', APPROVED: 'green', REJECTED: 'red' };
const INACTIVE: readonly EmploymentStatus[] = ['RESIGNED', 'RETIRED', 'TERMINATED'];
const days = (n: number) => (n ? String(n) : '—');

/** VL or SL: days used, and for head office what is left of the year's credits. */
function CreditCell({ c }: { c: Credit }) {
  return (
    <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
      {c.credits === null ? (
        <Text size="sm">{days(c.used)}</Text>
      ) : (
        <>
          <Text size="sm" c={c.left === 0 ? 'red.7' : undefined}>
            {c.used} / {c.credits}
          </Text>
          <Text size="xs" c="dimmed">
            {c.left} left
          </Text>
        </>
      )}
      {c.pending > 0 && (
        <Text size="xs" c="yellow.8">
          +{c.pending} pending
        </Text>
      )}
    </Table.Td>
  );
}

/** An employee's leave records for the year. */
function LeaveDrawer({ row, year, onClose }: { row: SummaryRow | null; year: number; onClose: () => void }) {
  const leave = useQuery({
    queryKey: ['leave', 'employee', row?.employeeId, year],
    queryFn: () => api<LeaveRow[]>(`/leave${qs({ employeeId: row!.employeeId, from: `${year}-01-01`, to: `${year}-12-31` })}`),
    enabled: row !== null,
  });
  return (
    <Drawer opened={row !== null} onClose={onClose} position="right" size="lg" title={row ? `${row.employeeName} · ${year} leave` : 'Leave'}>
      {leave.isLoading && <Loader size="sm" />}
      {leave.data && leave.data.length === 0 && <Text c="dimmed">No leave filed in {year}.</Text>}
      {leave.data && leave.data.length > 0 && (
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Dates</Table.Th>
              <Table.Th>Leave</Table.Th>
              <Table.Th ta="right">Days</Table.Th>
              <Table.Th>Pay</Table.Th>
              <Table.Th>Status</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {leave.data.map((l) => (
              <Table.Tr key={l.id}>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>
                  {displayDate(l.startDate)}
                  {l.endDate !== l.startDate && ` – ${displayDate(l.endDate)}`}
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{l.code ? `${l.code} · ${LEAVE_TYPE_LABELS[l.type]}` : LEAVE_TYPE_LABELS[l.type]}</Text>
                  {l.remarks && (
                    <Text size="xs" c="dimmed">
                      {l.remarks}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                  {Number(l.days)}
                  {l.hours !== null && (
                    <Text size="xs" c="dimmed">
                      {Number(l.hours)} hours
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>{l.isPaid ? 'Paid' : 'Unpaid'}</Table.Td>
                <Table.Td>
                  <Badge color={STATUS_COLORS[l.status]} variant="light">
                    {APPROVAL_STATUS_LABELS[l.status]}
                  </Badge>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Drawer>
  );
}

/**
 * Leave summary for a year: per employee, the approved days per leave code, paid and unpaid days,
 * leave filed and not yet approved, and head office staff's VL and SL credits left.
 */
export function LeaveSummaryPage() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [group, setGroup] = useState<'ALL' | EmployeeGroup>('ALL');
  const [search, setSearch] = useState('');
  const [onlyWithLeave, setOnlyWithLeave] = useState<'with' | 'all'>('with');
  const [open, setOpen] = useState<SummaryRow | null>(null);

  const summary = useQuery({ queryKey: ['leave-summary', year], queryFn: () => api<Summary>(`/leave/summary${qs({ year })}`) });
  // Leave codes other than VL and SL, which have their own columns.
  const codes = (summary.data?.codes ?? []).filter((c) => c.type !== 'VACATION' && c.type !== 'SICK');

  const term = search.trim().toLowerCase();
  const filtered = summary.data?.rows.filter(
    (r) =>
      (group === 'ALL' || r.group === group) &&
      (onlyWithLeave === 'all' || r.approved > 0 || r.pending > 0) &&
      (!term || r.employeeName.toLowerCase().includes(term) || (r.employeeNo ?? '').toLowerCase().includes(term)),
  );
  const table = useTable(
    filtered,
    {
      employeeNo: (r) => (r.employeeNo ? Number(r.employeeNo) || r.employeeNo : null),
      employee: (r) => r.employeeName,
      vacation: (r) => r.vacation.used,
      sick: (r) => r.sick.used,
      approved: (r) => r.approved,
      paid: (r) => r.paid,
      unpaid: (r) => r.unpaid,
      pending: (r) => r.pending,
    },
    { by: 'employeeNo', dir: 'asc' },
  );
  const total = (pick: (r: SummaryRow) => number) => Math.round((filtered ?? []).reduce((n, r) => n + pick(r), 0) * 100) / 100;

  return (
    <>
      <Title order={3} mb="md">
        Leave summary
      </Title>
      <Group mb="md" align="flex-end">
        <Select
          label="Year"
          w={110}
          data={Array.from({ length: 5 }, (_, k) => String(thisYear + 1 - k))}
          value={String(year)}
          onChange={(v) => v && setYear(Number(v))}
          allowDeselect={false}
        />
        <SegmentedControl
          value={group}
          onChange={(v) => setGroup(v as typeof group)}
          data={[
            { value: 'ALL', label: 'All' },
            { value: 'GUARD', label: EMPLOYEE_GROUP_LABELS.GUARD },
            { value: 'HEAD_OFFICE', label: EMPLOYEE_GROUP_LABELS.HEAD_OFFICE },
          ]}
        />
        <SegmentedControl
          value={onlyWithLeave}
          onChange={(v) => setOnlyWithLeave(v as typeof onlyWithLeave)}
          data={[
            { value: 'with', label: 'With leave' },
            { value: 'all', label: 'Everyone' },
          ]}
        />
        <TextInput placeholder="Search name or employee no." value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={260} />
      </Group>
      <Paper withBorder p="md">
        <Text size="sm" c="dimmed" mb="sm">
          Approved leave days in {year}, by leave code. Head office VL and SL show days used / credits, and what is left; guards have no credits, so their
          VL and SL is unpaid. Pending is filed and not yet approved. Click an employee to see their leave.
        </Text>
        {summary.isLoading && <Loader size="sm" />}
        {summary.data && (
          <>
            <Table.ScrollContainer minWidth={900 + codes.length * 70}>
              <Table verticalSpacing="xs" highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="employeeNo" {...table.sortProps}>
                      No.
                    </SortTh>
                    <SortTh by="employee" {...table.sortProps}>
                      Employee
                    </SortTh>
                    <SortTh by="vacation" ta="right" {...table.sortProps}>
                      VL
                    </SortTh>
                    <SortTh by="sick" ta="right" {...table.sortProps}>
                      SL
                    </SortTh>
                    {codes.map((c) => (
                      <Table.Th key={c.code} ta="right" title={c.name}>
                        {c.code}
                      </Table.Th>
                    ))}
                    <SortTh by="approved" ta="right" {...table.sortProps}>
                      Total
                    </SortTh>
                    <SortTh by="paid" ta="right" {...table.sortProps}>
                      Paid
                    </SortTh>
                    <SortTh by="unpaid" ta="right" {...table.sortProps}>
                      Unpaid
                    </SortTh>
                    <SortTh by="pending" ta="right" {...table.sortProps}>
                      Pending
                    </SortTh>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {table.rows.map((r) => (
                    <Table.Tr key={r.employeeId} style={{ cursor: 'pointer' }} onClick={() => setOpen(r)}>
                      <Table.Td>{r.employeeNo ?? '—'}</Table.Td>
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <Text size="sm">{r.employeeName}</Text>
                        <Group gap={4}>
                          <Badge size="xs" variant="light" color={r.group === 'HEAD_OFFICE' ? 'indigo' : 'gray'}>
                            {EMPLOYEE_GROUP_LABELS[r.group]}
                          </Badge>
                          {INACTIVE.includes(r.status) && (
                            <Badge size="xs" variant="light" color="red">
                              {EMPLOYMENT_STATUS_LABELS[r.status]}
                            </Badge>
                          )}
                        </Group>
                      </Table.Td>
                      <CreditCell c={r.vacation} />
                      <CreditCell c={r.sick} />
                      {codes.map((c) => (
                        <Table.Td key={c.code} ta="right">
                          {days(r.byCode[c.code] ?? 0)}
                        </Table.Td>
                      ))}
                      <Table.Td ta="right" fw={600}>
                        {days(r.approved)}
                      </Table.Td>
                      <Table.Td ta="right">{days(r.paid)}</Table.Td>
                      <Table.Td ta="right" c={r.unpaid ? 'orange.8' : undefined}>
                        {days(r.unpaid)}
                      </Table.Td>
                      <Table.Td ta="right" c={r.pending ? 'yellow.8' : undefined}>
                        {days(r.pending)}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
                {table.sorted.length > 0 && (
                  <Table.Tfoot>
                    <Table.Tr fw={600}>
                      <Table.Td colSpan={2}>Total ({table.sorted.length})</Table.Td>
                      <Table.Td ta="right">{days(total((r) => r.vacation.used))}</Table.Td>
                      <Table.Td ta="right">{days(total((r) => r.sick.used))}</Table.Td>
                      {codes.map((c) => (
                        <Table.Td key={c.code} ta="right">
                          {days(total((r) => r.byCode[c.code] ?? 0))}
                        </Table.Td>
                      ))}
                      <Table.Td ta="right">{days(total((r) => r.approved))}</Table.Td>
                      <Table.Td ta="right">{days(total((r) => r.paid))}</Table.Td>
                      <Table.Td ta="right">{days(total((r) => r.unpaid))}</Table.Td>
                      <Table.Td ta="right">{days(total((r) => r.pending))}</Table.Td>
                    </Table.Tr>
                  </Table.Tfoot>
                )}
              </Table>
            </Table.ScrollContainer>
            <TablePager {...table.pagerProps} noun="employee" />
            {table.sorted.length === 0 && (
              <Text c="dimmed" ta="center" py="lg">
                {onlyWithLeave === 'with' ? `No leave filed in ${year}.` : 'No employees match.'}
              </Text>
            )}
          </>
        )}
      </Paper>
      <LeaveDrawer row={open} year={year} onClose={() => setOpen(null)} />
    </>
  );
}
