import { Alert, Anchor, Badge, Button, Group, Loader, Modal, Paper, SegmentedControl, Stack, Table, Text, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { APPROVAL_STATUS_LABELS, HOUR_CATEGORY_INFO, HourCategory, isSummaryRow, isZenHoursRow, type ApprovalStatus, type DtrRawRow } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { EmployeePicker, employeeLabel } from '../../components/EmployeePicker';
import { api, post } from '../../lib/api';
import { displayDate } from '../../lib/reference';
import { dateTime, periodLabel, type DtrImportDetail, type DtrImportLeave, type DtrImportRow, type DtrRowResult } from './api';
import { ImportStatusBadge } from './ImportStatusBadge';

type Filter = 'all' | 'errors' | 'warnings';

const LEAVE_STATUS_COLORS: Record<ApprovalStatus, string> = { PENDING: 'yellow', APPROVED: 'green', REJECTED: 'red' };

/** The file's leave: a leave code in a day's RG cell, filed for approval in DTR Review on commit. */
function LeaveRows({ leave, committed }: { leave: DtrImportLeave[]; committed: boolean }) {
  return (
    <Paper withBorder p="md" mb="md">
      <Text fw={600} size="sm" mb={4}>
        Leave ({leave.length})
      </Text>
      <Text size="xs" c="dimmed" mb="sm">
        {committed
          ? 'Filed for approval: it shows in DTR Review, then in the Leave Summary and payroll once approved.'
          : 'A leave code in a day\'s RG cell (VL, or VL 4 for 4 hours). Committing files it for approval in DTR Review, replacing leave of the same code and day that isn\'t approved yet.'}
      </Text>
      <Table.ScrollContainer minWidth={700}>
        <Table verticalSpacing={4} fz="sm">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Row</Table.Th>
              <Table.Th>Employee</Table.Th>
              <Table.Th>Date</Table.Th>
              <Table.Th>Leave</Table.Th>
              <Table.Th ta="right">Hours</Table.Th>
              <Table.Th>{committed ? 'Status' : 'Check'}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {leave.map((l, k) => {
              const errors = l.issues.filter((i) => i.severity === 'error');
              return (
                <Table.Tr key={k} style={errors.length ? { background: 'var(--mantine-color-red-0)' } : undefined}>
                  <Table.Td>{l.rowNumber}</Table.Td>
                  <Table.Td>
                    {l.employeeName ?? '—'}
                    {l.employeeNo && (
                      <Text size="xs" c="dimmed">
                        ID {l.employeeNo}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>{l.date ? displayDate(l.date) : '—'}</Table.Td>
                  <Table.Td>{l.code}</Table.Td>
                  <Table.Td ta="right">{hrs(l.hours)}</Table.Td>
                  <Table.Td>
                    {l.status ? (
                      <Badge size="xs" variant="light" color={LEAVE_STATUS_COLORS[l.status]}>
                        {APPROVAL_STATUS_LABELS[l.status]}
                      </Badge>
                    ) : l.issues.length ? (
                      l.issues.map((i, n) => (
                        <Text key={n} size="xs" c={i.severity === 'error' ? 'red.7' : 'yellow.8'}>
                          {i.message}
                        </Text>
                      ))
                    ) : (
                      <Text size="xs" c={committed ? 'dimmed' : 'green.7'}>
                        {committed ? 'Not filed (approved leave already there)' : 'OK'}
                      </Text>
                    )}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Paper>
  );
}

/** "8.00" → "8", "3.67" → "3.67" */
const hrs = (v: string) => String(Number(v));

/** Hours per category added up over the rows, in the billing template's order. */
function totalHours(rows: readonly DtrImportRow[]): Array<[HourCategory, string]> {
  const cents = new Map<HourCategory, number>();
  for (const r of rows) {
    for (const [cat, v] of Object.entries(r.result?.hours ?? {}) as Array<[HourCategory, string]>) {
      cents.set(cat, (cents.get(cat) ?? 0) + Math.round(Number(v) * 100));
    }
  }
  return (Object.keys(HOUR_CATEGORY_INFO) as HourCategory[])
    .filter((c) => cents.has(c))
    .map((c) => [c, hrs((cents.get(c)! / 100).toFixed(2))]);
}

function HoursCell({ result }: { result: DtrRowResult | null }) {
  if (!result) return <Text c="dimmed">—</Text>;
  return (
    <Stack gap={2}>
      <Text size="sm">
        {Object.entries(result.hours)
          .map(([cat, v]) => `${HOUR_CATEGORY_INFO[cat as HourCategory].label} ${hrs(v)}`)
          .join(' · ')}
      </Text>
      {(result.lateMinutes > 0 || result.undertimeMinutes > 0) && (
        <Text size="xs" c="orange.8">
          {[result.lateMinutes && `Late ${result.lateMinutes} min`, result.undertimeMinutes && `Undertime ${result.undertimeMinutes} min`]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      )}
    </Stack>
  );
}

/** A Zen Hours row's hours as uploaded, including any that couldn't be read. */
function ZenHoursCell({ raw }: { raw: DtrRawRow }) {
  return (
    <Text size="sm">
      {HourCategory.options
        .filter((c) => raw[c] !== undefined)
        .map((c) => `${HOUR_CATEGORY_INFO[c].label} ${raw[c]}`)
        .join(' · ')}
    </Text>
  );
}

export function DtrImportPage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter | null>(null);
  const detail = useQuery({ queryKey: ['dtr-import', id], queryFn: () => api<DtrImportDetail>(`/dtr/imports/${id}`) });
  // Opens on the rows with errors when there are any.
  const activeFilter: Filter = filter ?? (detail.data?.errorCount ? 'errors' : 'all');
  const filtered = (detail.data?.rows ?? []).filter((r) =>
    activeFilter === 'errors'
      ? r.issues.some((i) => i.severity === 'error')
      : activeFilter === 'warnings'
        ? r.issues.some((i) => i.severity === 'warning')
        : true,
  );
  const table = useTable(filtered, {
    row: (r) => r.rowNumber,
    employee: (r) => r.employeeName ?? r.raw.employeeName,
    position: (r) => r.raw.position,
    date: (r) => r.raw.date,
    time: (r) => r.raw.timeIn,
    schedule: (r) => r.raw.scheduledIn ?? r.raw.shiftSchedule,
    hours: (r) => (r.result ? Object.values(r.result.hours).reduce((n, h) => n + Number(h), 0) : null),
    issues: (r) => r.issues.length,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['dtr-import', id] });
    queryClient.invalidateQueries({ queryKey: ['dtr-imports'] });
    queryClient.invalidateQueries({ queryKey: ['periods'] });
  };
  const action = useMutation({
    mutationFn: (kind: 'commit' | 'discard' | 'revalidate') =>
      post<{ entries?: number; entriesRemoved?: number; leaveRemoved?: number; errorCount?: number; leave?: { filed: number; replaced: number; kept: string[] } }>(
        `/dtr/imports/${id}/${kind}`,
      ),
    onSuccess: (r, kind) => {
      refresh();
      queryClient.invalidateQueries({ queryKey: ['leave'] });
      queryClient.invalidateQueries({ queryKey: ['leave-summary'] });
      const leaveNote = r.leave?.filed ? ` ${r.leave.filed} days of leave filed for approval.` : '';
      const keptNote = r.leave?.kept.length ? ` Not filed: ${r.leave.kept.join('; ')}.` : '';
      const message =
        kind === 'commit'
          ? `${r.entries} DTR entries added.${leaveNote} They now wait for review and approval.${keptNote}`
          : kind === 'discard'
            ? r.entriesRemoved || r.leaveRemoved
              ? `Import discarded and its ${r.entriesRemoved ?? 0} DTR entries${r.leaveRemoved ? ` and ${r.leaveRemoved} days of leave` : ''} removed.`
              : 'Import discarded.'
            : r.errorCount
              ? `${r.errorCount} rows still have errors.`
              : 'All rows passed the checks.';
      notifications.show({ color: kind === 'revalidate' && r.errorCount ? 'yellow' : 'green', message });
    },
    onError: (err) => {
      refresh(); // a refused commit has re-checked the rows
      notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' });
    },
  });

  // Matching a Zen Hours row to an employee by hand; the server remembers it for the client.
  const [matching, setMatching] = useState<DtrImportRow | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const startMatch = (r: DtrImportRow) => {
    setMatching(r);
    setPick(r.employeeId);
  };
  const match = useMutation({
    mutationFn: (v: { rowId: number; employeeId: number }) =>
      post<{ rowCount: number; errorCount: number }>(`/dtr/imports/${id}/rows/${v.rowId}/match`, { employeeId: v.employeeId }),
    onSuccess: (r) => {
      refresh();
      setMatching(null);
      notifications.show({
        color: r.errorCount ? 'yellow' : 'green',
        message: `Matched, and remembered for this client's later uploads. ${r.errorCount ? `${r.errorCount} rows still have errors.` : 'All rows passed the checks.'}`,
      });
    },
    onError: (err) => notifications.show({ color: 'red', title: 'Not matched', message: err instanceof Error ? err.message : 'Something went wrong' }),
  });

  if (!detail.data) return detail.isError ? <Text c="red">{detail.error.message}</Text> : <Loader />;
  const d = detail.data;
  const open = d.status === 'STAGED' || d.status === 'VALIDATED';
  const periodOpen = d.period.status === 'OPEN';
  const validRows = d.rows.filter((r) => r.isValid).length;
  const validLeave = d.leave.filter((l) => !l.issues.some((i) => i.severity === 'error')).length;
  const leaveNote = validLeave ? ` and ${validLeave} days of leave` : '';
  // Hours of the leave without errors, shown with the hours worked.
  const leaveHours = d.leave.filter((l) => !l.issues.some((i) => i.severity === 'error')).reduce((n, l) => n + Number(l.hours), 0);
  const zenHours = d.rows.some((r) => isZenHoursRow(r.raw));

  const totals = totalHours(d.rows);

  const confirmCommit = () =>
    modals.openConfirmModal({
      title: 'Commit DTR',
      children: (
        <Text size="sm">
          {zenHours
            ? `Add the cut-off hours of ${validRows} guards for ${d.detachment.name} to the ${d.period.code} DTR?`
            : `Add ${validRows} shifts${leaveNote} for ${d.detachment.name} to the ${d.period.code} DTR?`}{' '}
          They will wait for review and approval.
        </Text>
      ),
      labels: { confirm: 'Commit', cancel: 'Cancel' },
      onConfirm: () => action.mutate('commit'),
    });
  const confirmDiscard = () =>
    modals.openConfirmModal({
      title: 'Discard import',
      children: (
        <Text size="sm">
          {d.status === 'COMMITTED'
            ? `Remove this file's ${validRows} DTR entries${leaveNote} from ${d.period.code}? Upload a corrected file afterwards to replace them.`
            : 'Discard this upload? Nothing from it is in the DTR.'}
        </Text>
      ),
      labels: { confirm: 'Discard', cancel: 'Cancel' },
      confirmProps: { color: 'red' },
      onConfirm: () => action.mutate('discard'),
    });

  return (
    <>
      <Anchor component={Link} to={`/dtr?period=${d.period.id}`} size="sm">
        ← DTR uploads
      </Anchor>
      <Group justify="space-between" align="flex-start" mt="xs" mb="md">
        <div>
          <Group gap="sm">
            <Title order={3}>{d.originalName}</Title>
            <ImportStatusBadge status={d.status} />
          </Group>
          <Text size="sm" c="dimmed" mt={4}>
            {d.detachment.name} · {periodLabel(d.period)} · uploaded {dateTime(d.createdAt)} by {d.uploadedBy}
            {d.committedAt && ` · committed ${dateTime(d.committedAt)}`}
          </Text>
        </div>
        <Group gap="xs">
          {d.errorCount > 0 && (
            <Button component="a" variant="default" href={`/api/dtr/imports/${d.id}/report`}>
              Download check report
            </Button>
          )}
          {open && (
            <Button variant="default" onClick={() => action.mutate('revalidate')} loading={action.isPending && action.variables === 'revalidate'}>
              Check again
            </Button>
          )}
          {d.status !== 'DISCARDED' && (open || periodOpen) && (
            <Button variant="subtle" color="red" onClick={confirmDiscard}>
              Discard
            </Button>
          )}
          {open && periodOpen && (
            <Button onClick={confirmCommit} disabled={d.errorCount > 0} loading={action.isPending && action.variables === 'commit'}>
              Commit {validRows} rows{validLeave ? ` + ${validLeave} leave` : ''}
            </Button>
          )}
        </Group>
      </Group>

      {d.status === 'STAGED' && (
        <Alert color="red" mb="md">
          {d.errorCount} of {d.rowCount + d.leave.length} rows{d.leave.length ? ' and days of leave' : ''} have errors, so this file can't be committed. Correct them in your file, or in the
          check report (it can be uploaded as it is), and upload it again. If the problem was in the masterfile, such as a missing
          employee, fix that and click Check again.
        </Alert>
      )}
      {d.status === 'VALIDATED' && (
        <Alert color="blue" mb="md">
          All {d.rowCount} rows{d.leave.length ? ` and ${d.leave.length} days of leave` : ''} passed{d.warningCount ? `, ${d.warningCount} with warnings to look at` : ''}. Review the hours below,
          then commit to add them to the DTR.
        </Alert>
      )}
      {d.status === 'COMMITTED' && (
        <Alert color="green" mb="md">
          These {zenHours ? 'cut-off hours' : 'shifts'}
          {d.leave.length ? ' and leave' : ''} are in the {d.period.code} DTR and wait for review and approval.
        </Alert>
      )}
      {d.status === 'DISCARDED' && (
        <Alert color="gray" mb="md">
          This upload was discarded. Nothing from it is in the DTR.
        </Alert>
      )}

      {(totals.length > 0 || leaveHours > 0) && (
        <Paper withBorder p="sm" mb="md">
          <Text size="sm">
            <Text span fw={600}>
              {d.status === 'COMMITTED' ? 'Total hours' : d.errorCount ? 'Total hours of the rows without errors' : 'Total hours if committed'}:
            </Text>{' '}
            {[...totals.map(([cat, v]) => `${HOUR_CATEGORY_INFO[cat].label} ${v}`), ...(leaveHours > 0 ? [`Leave ${hrs(leaveHours.toFixed(2))}`] : [])].join(' · ')}
          </Text>
        </Paper>
      )}

      {d.leave.length > 0 && <LeaveRows leave={d.leave} committed={d.status === 'COMMITTED'} />}

      <Paper withBorder p="md">
        <Group justify="space-between" mb="sm">
          <SegmentedControl
            size="xs"
            value={activeFilter}
            onChange={(v) => {
              setFilter(v as Filter);
              table.pagerProps.onPage(1);
            }}
            data={[
              { value: 'all', label: `All rows (${d.rowCount})` },
              { value: 'errors', label: `Errors (${d.errorCount})` },
              { value: 'warnings', label: `Warnings (${d.warningCount})` },
            ]}
          />
        </Group>
        {zenHours ? (
          <Table.ScrollContainer minWidth={900}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="row" ta="right" {...table.sortProps}>
                    Row
                  </SortTh>
                  <SortTh by="employee" {...table.sortProps}>
                    Employee
                  </SortTh>
                  <SortTh by="position" {...table.sortProps}>
                    Position
                  </SortTh>
                  <SortTh by="hours" {...table.sortProps}>
                    Hours for the cut-off
                  </SortTh>
                  <SortTh by="issues" {...table.sortProps}>
                    Issues
                  </SortTh>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {table.rows.map((r) => (
                  <Table.Tr key={r.id} bg={r.isValid ? undefined : 'red.0'}>
                    <Table.Td ta="right" c="dimmed">
                      {r.rowNumber}
                    </Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      <Text size="sm" fw={r.employeeId ? 500 : undefined} c={r.employeeId ? undefined : 'red.8'}>
                        {r.employeeName ?? 'No employee matched'}
                      </Text>
                      <Text size="xs" c="dimmed">
                        In the file: {[r.raw.employeeName && `"${r.raw.employeeName}"`, r.raw.employeeNo && `ID ${r.raw.employeeNo}`].filter(Boolean).join(' · ') || '—'}
                      </Text>
                      {open && periodOpen && (
                        <Button size="compact-xs" variant="subtle" px={0} onClick={() => startMatch(r)}>
                          {r.employeeId ? 'Change employee' : 'Pick employee'}
                        </Button>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{r.raw.position ?? '—'}</Text>
                    </Table.Td>
                    <Table.Td>
                      <ZenHoursCell raw={r.raw} />
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {r.issues.map((i, n) => (
                          <Text key={n} size="xs" c={i.severity === 'error' ? 'red.8' : 'yellow.9'}>
                            {i.message}
                          </Text>
                        ))}
                      </Stack>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        ) : (
          <Table.ScrollContainer minWidth={1080}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="row" ta="right" {...table.sortProps}>
                    Row
                  </SortTh>
                  <SortTh by="employee" {...table.sortProps}>
                    Employee
                  </SortTh>
                  <SortTh by="date" {...table.sortProps}>
                    Date
                  </SortTh>
                  <SortTh by="time" {...table.sortProps}>
                    Time
                  </SortTh>
                  <SortTh by="schedule" {...table.sortProps}>
                    Schedule
                  </SortTh>
                  <SortTh by="hours" {...table.sortProps}>
                    Hours
                  </SortTh>
                  <SortTh by="issues" {...table.sortProps}>
                    Issues
                  </SortTh>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {table.rows.map((r) => (
                  <Table.Tr key={r.id} bg={r.isValid ? undefined : 'red.0'}>
                    <Table.Td ta="right" c="dimmed">
                      {r.rowNumber}
                    </Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      <Text size="sm">{r.employeeName ?? r.raw.employeeName ?? '—'}</Text>
                      <Text size="xs" c="dimmed">
                        {r.raw.employeeNo ?? 'No Employee No'}
                      </Text>
                    </Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      <Group gap={6} wrap="nowrap">
                        <Text size="sm">{r.raw.date && /^\d{4}-\d{2}-\d{2}$/.test(r.raw.date) ? displayDate(r.raw.date) : (r.raw.date ?? '—')}</Text>
                        {r.raw.restDay === 'Y' && (
                          <Badge size="xs" variant="light" color="grape" style={{ flexShrink: 0 }}>
                            Rest day
                          </Badge>
                        )}
                      </Group>
                    </Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      <Text size="sm">
                        {r.raw.timeIn ?? '—'} – {r.raw.timeOut ?? '—'}
                      </Text>
                      {isSummaryRow(r.raw) && (
                        <Text size="xs" c="dimmed">
                          RG {r.raw.regularHours ?? '—'} · OT {r.raw.overtimeHours ?? '—'}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      <Text size="sm" c={r.raw.scheduledIn ? undefined : 'dimmed'}>
                        {r.raw.scheduledIn ? `${r.raw.scheduledIn} – ${r.raw.scheduledOut ?? '—'}` : (r.raw.shiftSchedule ?? '—')}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <HoursCell result={r.result} />
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {r.issues.map((i, n) => (
                          <Text key={n} size="xs" c={i.severity === 'error' ? 'red.8' : 'yellow.9'}>
                            {i.message}
                          </Text>
                        ))}
                      </Stack>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        <TablePager {...table.pagerProps} noun="row" />
        {table.rows.length === 0 && (
          <Text c="dimmed" ta="center" py="lg">
            No rows to show.
          </Text>
        )}
      </Paper>

      <Modal opened={matching !== null} onClose={() => setMatching(null)} title="Pick the employee">
        {matching && (
          <Stack>
            <Text size="sm">
              Row {matching.rowNumber} of the file:{' '}
              <Text span fw={600}>
                {matching.raw.employeeName ?? '—'}
              </Text>
              {matching.raw.employeeNo && ` · ID ${matching.raw.employeeNo}`}
            </Text>
            <EmployeePicker
              key={matching.id}
              label="Employee"
              value={pick}
              onChange={setPick}
              initialLabel={matching.employeeName ? employeeLabel(matching.employeeName, matching.employeeNo) : undefined}
            />
            <Text size="xs" c="dimmed">
              This name{matching.raw.employeeNo ? ' and ID are' : ' is'} remembered for {d.detachment.client}: its later Zen Hours uploads will find the
              employee by {matching.raw.employeeNo ? 'them' : 'it'}.
            </Text>
            <Group justify="flex-end">
              <Button disabled={!pick} loading={match.isPending} onClick={() => match.mutate({ rowId: matching.id, employeeId: pick! })}>
                Match
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
