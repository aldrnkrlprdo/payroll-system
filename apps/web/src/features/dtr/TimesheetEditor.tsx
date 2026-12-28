import { Alert, Button, Group, Loader, Menu, Select, Stack, Table, Text, TextInput, UnstyledButton } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import type { ApprovalStatus, HourCategory, LeaveCodeSetting, TimesheetInput } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, put, qs } from '../../lib/api';
import { notifyError } from '../../lib/forms';
import { hrs, useReference } from '../../lib/reference';
import { byMonth, dayMarks, headCell, periodDays, shiftCell, type Holiday } from './timesheet';

/** What the editor needs of an entry: its branch, day, shift and hours. */
interface TimesheetEntry {
  detachment: { id: number; name: string; buCode: string | null; zenHours: boolean };
  workDate: string;
  timeIn: string | null;
  shiftKey: string | null;
  hours: Partial<Record<HourCategory, string>>;
  status: ApprovalStatus;
  /** Saved but not submitted for approval yet: DTR Review doesn't see it. */
  draft: boolean;
  /** The reviewer's reason, on a rejected shift. */
  remarks: string | null;
}

interface TimesheetData {
  entries: TimesheetEntry[];
  holidays: Holiday[];
  /** code: what the Shift Code row shows; label: the shift in full, as the list offers it. */
  shiftChoices: Array<{ key: string; code: string; label: string }>;
  /** The employee's detachments during the cut-off (Zen Hours ones left out), listed even before any hours. */
  assignedDetachments: Array<{ id: number; name: string; buCode: string | null }>;
  /** The shift each day starts on: the Day shift of their detachment, if Settings has it. */
  defaultShift: string | null;
  /** Settings → Leave codes, which can be added as rows under the branches. */
  leaveCodes: LeaveCodeSetting[];
  /** A day of leave: leave cells take up to this many hours. */
  hoursPerDay: number;
  /** The employee's leave per code and day, in hours; only pending one-day leave filed here can change. */
  leave: Array<{ id: number; code: string; date: string; hours: string; remarks: string | null; status: ApprovalStatus; draft: boolean; editable: boolean; note: string | null }>;
}

type Branch = { id: number; name: string; buCode: string | null };

const cellKey = (detachmentId: number, date: string) => `${detachmentId}|${date}`;
const rejectedCell = { background: 'var(--mantine-color-red-1)' } as const;
const draftCell = { background: 'var(--mantine-color-blue-0)' } as const;
// The row's code fills its BU/Branch Code cell, with the menu arrow at the right.
const rowLabel = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  width: '100%',
  whiteSpace: 'nowrap',
  fontSize: 'var(--mantine-font-size-sm)',
  padding: '2px 4px',
} as const;
const entryHoursTotal = (e: TimesheetEntry) => Object.values(e.hours).reduce((n, v) => n + Number(v), 0);
const HOURS = /^\d{1,2}(\.\d{1,2})?$/;

/**
 * The signed-in employee's own Timesheet for a cut-off, editable: the hours per branch and day, and each
 * day's shift in the Shift Code row. Saving keeps the changed days as a draft only the employee
 * sees; submitting sends the drafts to DTR Review. Rejected days show in red with the reason, to
 * correct and submit again; cut-off totals don't show and stay as they are.
 */
function Grid({ period, data, onReset }: { period: { id: number; startDate: string; endDate: string }; data: TimesheetData; onReset: () => void }) {
  const queryClient = useQueryClient();
  const reference = useReference();
  const days = [...periodDays(period.startDate, period.endDate)];
  const counted = data.entries.filter((e) => e.status !== 'REJECTED' && e.timeIn !== null);
  // Days with only rejected shifts show their hours in red, to correct and send for review again.
  const countedKeys = new Set(counted.map((e) => cellKey(e.detachment.id, e.workDate)));
  const rejected = data.entries.filter((e) => e.status === 'REJECTED' && e.timeIn !== null && !countedKeys.has(cellKey(e.detachment.id, e.workDate)));
  const rejectedReason = new Map(rejected.map((e) => [cellKey(e.detachment.id, e.workDate), e.remarks ?? 'No reason given']));

  // The employee's assigned detachments first, then any other branch they have hours at.
  const [branches, setBranches] = useState<Branch[]>(() => [
    ...new Map([...data.assignedDetachments, ...counted.map((e) => e.detachment), ...rejected.map((e) => e.detachment)].map((d) => [d.id, { id: d.id, name: d.name, buCode: d.buCode }])).values(),
  ]);
  const [cells, setCells] = useState<Record<string, string>>(() => {
    const out: Record<string, number> = {};
    for (const e of [...counted, ...rejected]) out[cellKey(e.detachment.id, e.workDate)] = (out[cellKey(e.detachment.id, e.workDate)] ?? 0) + entryHoursTotal(e);
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, hrs(v.toFixed(2))]));
  });
  // Each day's saved shift, else the employee's detachment's Day shift.
  const [shifts, setShifts] = useState<Record<string, string>>(() => ({
    ...(data.defaultShift ? Object.fromEntries(days.map((d) => [d, data.defaultShift!])) : {}),
    ...Object.fromEntries([...rejected, ...counted].filter((e) => e.shiftKey).map((e) => [e.workDate, e.shiftKey!])),
  }));
  const approved = new Set(counted.filter((e) => e.status === 'APPROVED').map((e) => cellKey(e.detachment.id, e.workDate)));
  // Saved but not submitted yet.
  const drafts = new Set(counted.filter((e) => e.draft).map((e) => cellKey(e.detachment.id, e.workDate)));

  // Leave rows under the branches: the codes the employee has leave under, then any added.
  const [leaveRows, setLeaveRows] = useState<string[]>(() => [...new Set(data.leave.map((l) => l.code))]);
  const leaveKey = (code: string, date: string) => `${code}|${date}`;
  const [leaveCells, setLeaveCells] = useState<Record<string, string>>(() => {
    const out: Record<string, number> = {};
    for (const l of data.leave) out[leaveKey(l.code, l.date)] = (out[leaveKey(l.code, l.date)] ?? 0) + Number(l.hours);
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, hrs(v.toFixed(2))]));
  });
  // Cells that can't change here: approved leave, or older leave filed over several days.
  const leaveLocked = new Map<string, string>();
  for (const l of data.leave) {
    if (!l.editable) leaveLocked.set(leaveKey(l.code, l.date), l.note ?? 'Approved: return it to pending to change it');
  }
  const leaveDrafts = new Set(data.leave.filter((l) => l.draft).map((l) => leaveKey(l.code, l.date)));
  // Rejected leave shows in red with the reason, to correct (or keep) and submit again, or clear.
  const leaveRejected = new Map(data.leave.filter((l) => l.status === 'REJECTED').map((l) => [leaveKey(l.code, l.date), l.remarks ?? 'No reason given']));
  const draftDays = drafts.size + leaveDrafts.size;
  const leaveName = (code: string) => data.leaveCodes.find((c) => c.code === code)?.name ?? code;
  // Leave is in hours, like the branches, up to a day's hours.
  const invalidLeave = (v: string | undefined) => !!v?.trim() && (!HOURS.test(v.trim()) || Number(v) <= 0 || Number(v) > data.hoursPerDay);
  const leaveHours = (v: string | undefined) => (v && !invalidLeave(v) ? Number(v) : 0);
  const leaveTotal = (code: string) => days.reduce((n, d) => n + leaveHours(leaveCells[leaveKey(code, d)]), 0);
  const { style: dayStyle, title: dayTitle } = dayMarks(data.holidays, new Set(branches.map((b) => b.id)));

  const hoursOf = (v: string | undefined) => (v && HOURS.test(v.trim()) ? Number(v) : 0);
  const invalid = (v: string | undefined) => !!v?.trim() && (!HOURS.test(v.trim()) || Number(v) > 24);
  const dayTotal = (d: string) => branches.reduce((n, b) => n + hoursOf(cells[cellKey(b.id, d)]), 0);
  // The day's hours worked and on leave, for the Total row.
  const dayAll = (d: string) => dayTotal(d) + leaveRows.reduce((n, code) => n + leaveHours(leaveCells[leaveKey(code, d)]), 0);
  const branchTotal = (id: number) => days.reduce((n, d) => n + hoursOf(cells[cellKey(id, d)]), 0);
  const num = (v: number) => (v ? hrs(v.toFixed(2)) : '');
  const missingShift = days.filter((d) => dayTotal(d) > 0 && !shifts[d]);
  const hasInvalid = Object.values(cells).some(invalid) || Object.values(leaveCells).some(invalidLeave);

  const addable = (reference.data?.detachments ?? []).filter((d) => !d.zenHours && !branches.some((b) => b.id === d.id));
  const addableLeave = data.leaveCodes.filter((c) => !leaveRows.includes(c.code));

  // Rows can be changed to another branch or leave code, or removed, unless they hold approved days.
  const branchLocked = (id: number) => days.some((d) => approved.has(cellKey(id, d)));
  const leaveRowLocked = (code: string) => days.some((d) => leaveLocked.has(leaveKey(code, d)));
  const moveKeys = (values: Record<string, string>, from: string, to: string | null) =>
    Object.fromEntries(
      Object.entries(values).flatMap(([k, v]) => {
        const [row, date] = k.split('|') as [string, string];
        if (row !== from) return [[k, v]];
        return to === null ? [] : [[`${to}|${date}`, v]];
      }),
    );
  const changeBranch = (id: number, to: Branch | null) => {
    setBranches((list) => (to ? list.map((b) => (b.id === id ? to : b)) : list.filter((b) => b.id !== id)));
    setCells((c) => moveKeys(c, String(id), to ? String(to.id) : null));
  };
  const changeLeave = (code: string, to: string | null) => {
    setLeaveRows((list) => (to ? list.map((c) => (c === code ? to : c)) : list.filter((c) => c !== code)));
    setLeaveCells((c) => moveKeys(c, code, to));
  };
  const rowMenu = (label: string, title: string, locked: boolean, change: Array<{ value: string; label: string }>, onChange: (value: string | null) => void) => (
    <Menu position="bottom-start" withinPortal shadow="sm" disabled={locked}>
      <Menu.Target>
        <UnstyledButton style={rowLabel} title={locked ? `${title}. It has approved days, so it can't be changed or removed here.` : `${title}. Click to change or remove the row.`}>
          <span>{label}</span>
          {!locked && <span style={{ opacity: 0.6 }}>▾</span>}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown mah={320} style={{ overflowY: 'auto' }}>
        {change.length > 0 && <Menu.Label>Change to</Menu.Label>}
        {change.map((o) => (
          <Menu.Item key={o.value} onClick={() => onChange(o.value)}>
            {o.label}
          </Menu.Item>
        ))}
        {change.length > 0 && <Menu.Divider />}
        <Menu.Item color="red" onClick={() => onChange(null)}>
          Remove row
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
  const submit = () =>
    modals.openConfirmModal({
      title: 'Submit for approval',
      children: (
        <Text size="sm">
          Save the timesheet and send it to DTR Review for approval? Days you change after submitting go back to draft until you submit again.
        </Text>
      ),
      labels: { confirm: 'Submit', cancel: 'Cancel' },
      onConfirm: () => save.mutate(true),
    });
  const save = useMutation({
    mutationFn: (submit: boolean) => {
      const body: TimesheetInput = {
        periodId: period.id,
        submit,
        shifts: Object.fromEntries(Object.entries(shifts).filter(([d]) => dayTotal(d) > 0)),
        cells: branches.flatMap((b) => days.filter((d) => hoursOf(cells[cellKey(b.id, d)]) > 0).map((d) => ({ detachmentId: b.id, date: d, hours: cells[cellKey(b.id, d)]!.trim() }))),
        leave: leaveRows.flatMap((code) => days.filter((d) => leaveHours(leaveCells[leaveKey(code, d)]) > 0).map((d) => ({ code, date: d, hours: leaveCells[leaveKey(code, d)]!.trim() }))),
      };
      return put<{ removed: number; created: number; leaveRemoved: number; leaveCreated: number; submitted: number }>('/dtr/timesheet', body);
    },
    onSuccess: (r, submit) => {
      queryClient.invalidateQueries({ queryKey: ['dtr-entries'] });
      queryClient.invalidateQueries({ queryKey: ['dtr-summary'] });
      queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
      queryClient.invalidateQueries({ queryKey: ['leave'] });
      if (submit) {
        notifications.show({ color: 'green', message: r.submitted ? `Submitted for approval: ${r.submitted} shifts and days of leave are now in DTR Review.` : 'Nothing new to submit.' });
        return;
      }
      const parts = [
        r.created || r.removed ? `${r.created} shifts saved${r.removed ? `, ${r.removed} replaced or removed` : ''}` : '',
        r.leaveCreated || r.leaveRemoved ? `${r.leaveCreated} days of leave saved${r.leaveRemoved ? `, ${r.leaveRemoved} replaced or removed` : ''}` : '',
      ].filter(Boolean);
      notifications.show({
        color: 'green',
        message: parts.length ? `${parts.join('; ')} as a draft. Submit for approval when the timesheet is complete.` : 'No changes.',
      });
    },
    onError: notifyError,
  });

  return (
    <Stack gap="sm">
      {rejected.length + leaveRejected.size > 0 && (
        <Alert
          color="red"
          py="xs"
          title={`${rejectedReason.size + leaveRejected.size} rejected ${rejectedReason.size + leaveRejected.size === 1 ? 'day' : 'days'} to correct`}
        >
          <Stack gap={2}>
            {[...new Map(rejected.map((e) => [cellKey(e.detachment.id, e.workDate), e])).values()].map((e) => (
              <Text key={cellKey(e.detachment.id, e.workDate)} size="sm">
                {e.workDate} at {e.detachment.buCode ?? e.detachment.name}: {e.remarks ?? 'No reason given'}
              </Text>
            ))}
            {[...leaveRejected].map(([key, reason]) => (
              <Text key={key} size="sm">
                {key.split('|')[1]} {key.split('|')[0]} leave: {reason}
              </Text>
            ))}
            <Text size="xs" c="dimmed">
              They are in red below. Correct the hours or shift (or keep them) and submit for approval again; clear a day to drop it.
            </Text>
          </Stack>
        </Alert>
      )}
      {draftDays > 0 && (
        <Alert color="blue" py="xs">
          {draftDays} {draftDays === 1 ? 'day is' : 'days are'} saved as a draft (shaded blue): not in DTR Review yet. Submit for approval when the timesheet is complete.
        </Alert>
      )}
      <Table.ScrollContainer minWidth={130 + days.length * 52 + 56}>
        <Table withTableBorder withColumnBorders verticalSpacing={2} horizontalSpacing={2} fz="sm">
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
                <Table.Td>
                  {rowMenu(
                    b.buCode ?? b.name,
                    b.name,
                    branchLocked(b.id),
                    addable.map((d) => ({ value: String(d.id), label: d.buCode ? `${d.buCode} · ${d.name}` : d.name })),
                    (v) => {
                      const d = v ? addable.find((x) => String(x.id) === v) : null;
                      changeBranch(b.id, d ? { id: d.id, name: d.name, buCode: d.buCode } : null);
                    },
                  )}
                </Table.Td>
                {days.map((d) => {
                  const key = cellKey(b.id, d);
                  return (
                    <Table.Td key={d} style={rejectedReason.has(key) ? rejectedCell : drafts.has(key) ? draftCell : dayStyle(d)} p={2}>
                      <TextInput
                        size="xs"
                        variant="unstyled"
                        styles={{ input: { textAlign: 'center', minHeight: 24, height: 24 } }}
                        value={cells[key] ?? ''}
                        disabled={approved.has(key)}
                        title={
                          approved.has(key)
                            ? 'Approved: return it to pending to change it'
                            : rejectedReason.has(key)
                              ? `Rejected: ${rejectedReason.get(key)}. Correct it and submit it again, or clear it.`
                              : drafts.has(key)
                                ? 'Draft: saved, not submitted for approval yet'
                                : undefined
                        }
                        error={invalid(cells[key])}
                        aria-label={`${b.buCode ?? b.name}, ${d}`}
                        onChange={(e) => {
                          const v = e.currentTarget.value;
                          setCells((c) => ({ ...c, [key]: v }));
                        }}
                      />
                    </Table.Td>
                  );
                })}
                <Table.Td ta="center">{num(branchTotal(b.id))}</Table.Td>
              </Table.Tr>
            ))}
            {leaveRows.map((code) => (
              <Table.Tr key={`leave-${code}`}>
                <Table.Td style={shiftCell}>
                  {rowMenu(
                    code,
                    `${leaveName(code)}: hours of leave, e.g. ${data.hoursPerDay} for a day or ${data.hoursPerDay / 2} for half`,
                    leaveRowLocked(code),
                    addableLeave.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` })),
                    (v) => changeLeave(code, v),
                  )}
                </Table.Td>
                {days.map((d) => {
                  const key = leaveKey(code, d);
                  const locked = leaveLocked.get(key);
                  return (
                    <Table.Td key={d} style={leaveRejected.has(key) ? rejectedCell : leaveDrafts.has(key) ? draftCell : { ...shiftCell, ...dayStyle(d) }} p={2}>
                      <TextInput
                        size="xs"
                        variant="unstyled"
                        styles={{ input: { textAlign: 'center', minHeight: 24, height: 24 } }}
                        value={leaveCells[key] ?? ''}
                        disabled={!!locked}
                        title={
                          locked ??
                          (leaveRejected.has(key)
                            ? `Rejected: ${leaveRejected.get(key)}. Correct it (or keep it) and submit to send it for review again, or clear it.`
                            : leaveDrafts.has(key)
                              ? 'Draft: saved, not submitted for approval yet'
                              : undefined)
                        }
                        error={invalidLeave(leaveCells[key])}
                        aria-label={`${leaveName(code)}, ${d}`}
                        onChange={(e) => {
                          const v = e.currentTarget.value;
                          setLeaveCells((c) => ({ ...c, [key]: v }));
                        }}
                      />
                    </Table.Td>
                  );
                })}
                <Table.Td ta="center" style={shiftCell} title="Hours of leave">
                  {num(leaveTotal(code))}
                </Table.Td>
              </Table.Tr>
            ))}
            <Table.Tr>
              <Table.Td colSpan={days.length + 2} p={4}>
                <Select
                  size="xs"
                  w={280}
                  placeholder="Add a branch or leave"
                  searchable
                  value={null}
                  data={[
                    { group: 'Branches', items: addable.map((d) => ({ value: `b:${d.id}`, label: d.buCode ? `${d.buCode} · ${d.name}` : d.name })) },
                    { group: 'Leave', items: addableLeave.map((c) => ({ value: `l:${c.code}`, label: `${c.code} · ${c.name}` })) },
                  ].filter((g) => g.items.length)}
                  onChange={(v) => {
                    if (v?.startsWith('l:')) {
                      const code = v.slice(2);
                      setLeaveRows((list) => [...list, code]);
                      return;
                    }
                    const d = addable.find((x) => `b:${x.id}` === v);
                    if (d) setBranches((list) => [...list, { id: d.id, name: d.name, buCode: d.buCode }]);
                  }}
                />
              </Table.Td>
            </Table.Tr>
            <Table.Tr>
              <Table.Td style={headCell} title="Hours worked and on leave">
                Total
              </Table.Td>
              {days.map((d) => (
                <Table.Td key={d} ta="center" style={headCell}>
                  {num(dayAll(d))}
                </Table.Td>
              ))}
              <Table.Td ta="center" style={headCell}>
                {num(days.reduce((n, d) => n + dayAll(d), 0))}
              </Table.Td>
            </Table.Tr>
            <Table.Tr>
              <Table.Td style={{ ...shiftCell, whiteSpace: 'nowrap' }}>Shift Code</Table.Td>
              {days.map((d) => (
                <Table.Td key={d} style={shiftCell} p={2}>
                  <Select
                    size="xs"
                    variant="unstyled"
                    comboboxProps={{ width: 220, position: 'bottom-start' }}
                    rightSectionWidth={0}
                    rightSectionPointerEvents="none"
                    styles={{ input: { textAlign: 'center', minHeight: 24, height: 24, paddingInline: 0 } }}
                    placeholder="–"
                    clearable={false}
                    data={data.shiftChoices.map((c) => ({ value: c.key, label: c.code }))}
                    renderOption={({ option }) => data.shiftChoices.find((c) => c.key === option.value)?.label ?? option.label}
                    value={shifts[d] ?? null}
                    error={missingShift.includes(d)}
                    aria-label={`Shift on ${d}`}
                    onChange={(v) => setShifts((s) => ({ ...s, ...(v ? { [d]: v } : {}) }))}
                  />
                </Table.Td>
              ))}
              <Table.Td style={shiftCell} />
            </Table.Tr>
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <Text size="xs" c="dimmed">
        Enter the hours worked per branch and day, and pick each worked day's shift in the Shift Code row. Hours past 8 are overtime, counted from the shift's start;
        a shift's break in Settings is added after. For leave, add its code as a row and enter the hours on each day off, up to a day's {data.hoursPerDay} hours (e.g. {data.hoursPerDay / 2} for half a day). Click a row's
        code to change it to another branch or leave, or to remove it. Save draft keeps your changes to yourself; Submit for approval sends them to DTR Review.
        Approved days can't be changed here: ask for them to be returned to pending first.
      </Text>
      {missingShift.length > 0 && (
        <Alert color="yellow" py="xs">
          Pick the shift for {missingShift.map((d) => Number(d.slice(8))).join(', ')}.
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onReset}>
          Discard changes
        </Button>
        <Button variant="light" loading={save.isPending && save.variables === false} disabled={missingShift.length > 0 || hasInvalid || save.isPending} onClick={() => save.mutate(false)}>
          Save draft
        </Button>
        <Button loading={save.isPending && save.variables === true} disabled={missingShift.length > 0 || hasInvalid || save.isPending} onClick={submit}>
          Submit for approval
        </Button>
      </Group>
    </Stack>
  );
}

/** Loads the signed-in employee's own Timesheet for the cut-off and edits it. It starts over from what is saved after a save or a discard. */
export function TimesheetEditor({ period }: { period: { id: number; startDate: string; endDate: string } }) {
  const [discarded, setDiscarded] = useState(0);
  const data = useQuery({
    queryKey: ['dtr-entries', period.id, 'timesheet'],
    queryFn: () => api<TimesheetData>(`/dtr/timesheet${qs({ periodId: period.id })}`),
    // Start from what is saved now, not a cached copy.
    gcTime: 0,
  });
  if (data.isPending) return <Loader />;
  if (data.isError) return <Alert color="red">{data.error.message}</Alert>;
  return <Grid key={`${data.dataUpdatedAt}-${discarded}`} period={period} data={data.data} onReset={() => setDiscarded((n) => n + 1)} />;
}
