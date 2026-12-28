import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Anchor, Badge, Button, Group, List, Modal, Paper, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useDisclosure } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { PeriodUpdateInput } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import type { z } from 'zod';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { dateTime, displayDate } from '../../lib/reference';
import { NewPeriodForm } from './NewPeriodForm';
import { PERIOD_STATUS_COLORS, PERIOD_STATUS_LABELS, usePeriodParam, type Period, type PeriodChecklist } from './api';

function Step({ title, children, to, link }: { title: string; children: ReactNode; to?: string; link?: string }) {
  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" mb={4}>
        <Text fw={600} size="sm">
          {title}
        </Text>
        {to && (
          <Anchor component={Link} to={to} size="sm">
            {link ?? 'Open'}
          </Anchor>
        )}
      </Group>
      {children}
    </Paper>
  );
}

/**
 * A finalized period whose payslips are not all stored yet. Shown inline (not only as a toast) so the
 * problem and the action to fix it stay on the page until the payslips exist.
 */
function MissingPayslips({ periodId, runId, stored, expected, canQueue }: { periodId: number; runId: number; stored: number; expected: number; canQueue: boolean }) {
  const queryClient = useQueryClient();
  const queue = useMutation({
    mutationFn: () => post(`/payroll/runs/${runId}/payslips`),
    onSuccess: () => {
      notifySaved('Payslip generation queued. Refresh in a minute to see them.');
      queryClient.invalidateQueries({ queryKey: ['period-checklist', periodId] });
    },
    onError: notifyError,
  });
  return (
    <Alert color="yellow" title="Payslips not all stored" mt="sm">
      <Stack gap="xs">
        <Text size="sm">
          {stored} of {expected} payslips are stored. Generation may still be running, or the background job could not be queued.
        </Text>
        {canQueue && (
          <Group>
            <Button size="xs" variant="light" loading={queue.isPending} onClick={() => queue.mutate()}>
              Queue payslips
            </Button>
          </Group>
        )}
      </Stack>
    </Alert>
  );
}

function Checklist({ period }: { period: Period }) {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const checklist = useQuery({ queryKey: ['period-checklist', period.id], queryFn: () => api<PeriodChecklist>(`/periods/${period.id}/checklist`) });
  const action = useMutation({
    mutationFn: (kind: 'lock' | 'reopen' | 'finalize') => post<{ status: string; runId?: number; payslipsQueued?: boolean }>(`/periods/${period.id}/${kind}`),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['periods'] });
      queryClient.invalidateQueries({ queryKey: ['period-checklist', period.id] });
      queryClient.invalidateQueries({ queryKey: ['payroll-run'] });
      notifications.show({ color: 'green', message: `Period ${period.code} is now ${r.status.toLowerCase()}.` });
      if (r.payslipsQueued === false) {
        // The checklist shows the lasting notice and the "Queue payslips" action; this only announces it.
        notifications.show({ color: 'yellow', autoClose: false, title: 'Payslips not generated yet', message: 'The payslip job could not be queued. See the period checklist to queue it again.' });
      }
    },
    onError: (err) => notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' }),
  });
  const c = checklist.data;
  const q = `?period=${period.id}`;

  const confirm = (kind: 'lock' | 'reopen' | 'finalize', title: string, text: string, color?: string) =>
    modals.openConfirmModal({
      title,
      children: <Text size="sm">{text}</Text>,
      labels: { confirm: title, cancel: 'Cancel' },
      confirmProps: { color },
      onConfirm: () => action.mutate(kind),
    });

  const blockers = c
    ? [
        c.dtr.pending > 0 && `${c.dtr.pending} employees have DTR entries pending review`,
        c.expenses.filed > 0 && `${c.expenses.filed} expenses await approval`,
        c.pendingLeave > 0 && `${c.pendingLeave} leave requests await approval`,
      ].filter((b): b is string => Boolean(b))
    : [];

  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={4}>{period.code}</Title>
          <Text size="sm" c="dimmed">
            {displayDate(period.startDate)} to {displayDate(period.endDate)} · pay date {displayDate(period.payDate)}
          </Text>
        </div>
        <Badge size="lg" variant="light" color={PERIOD_STATUS_COLORS[period.status]}>
          {PERIOD_STATUS_LABELS[period.status]}
        </Badge>
      </Group>

      {c && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm" mb="md">
          <Step title="DTR" to={`/dtr/review${q}`} link="Review">
            <Text size="sm">
              {c.dtr.approved} employees approved · {c.dtr.pending} pending · {c.dtr.rejected} with rejections
            </Text>
            {c.uncommittedImports > 0 && (
              <Text size="xs" c="dimmed">
                {c.uncommittedImports} uploads not committed (they don't block the lock)
              </Text>
            )}
          </Step>
          <Step title="Leave" to={`/dtr/review${q}`} link="Review">
            <Text size="sm">{c.pendingLeave ? `${c.pendingLeave} leave requests pending` : 'No pending leave'}</Text>
          </Step>
          <Step title="Expenses" to={`/expenses${q}`}>
            <Text size="sm">
              {c.expenses.filed} filed · {c.expenses.approved} approved · {c.expenses.paid} paid
            </Text>
          </Step>
          <Step title="Payroll" to={`/payroll${q}`}>
            <Text size="sm">
              {c.payroll
                ? `${c.payroll.status === 'FINAL' ? 'Final' : 'Draft'} · ${c.payroll.lines} employees · computed ${dateTime(c.payroll.computedAt)}`
                : 'Not computed yet'}
            </Text>
          </Step>
          <Step title="Billing" to={`/billing${q}`}>
            <Text size="sm">
              {c.statements.issued} issued · {c.statements.draft} drafts
            </Text>
          </Step>
        </SimpleGrid>
      )}

      {period.status === 'OPEN' && (
        <Stack gap="xs">
          {blockers.length > 0 && (
            <Alert color="yellow" title="Before locking">
              <List size="sm">
                {blockers.map((b) => (
                  <List.Item key={b}>{b}</List.Item>
                ))}
              </List>
            </Alert>
          )}
          {can('periods.lockFinalize') && (
            <Group>
              <Button
                disabled={blockers.length > 0}
                loading={action.isPending}
                onClick={() =>
                  confirm('lock', 'Lock period', `Lock ${period.code}? DTR, leave, expenses and adjustments can no longer change, and payroll can be computed. An admin can reopen it if something must be corrected.`)
                }
              >
                Lock period
              </Button>
            </Group>
          )}
        </Stack>
      )}
      {period.status === 'LOCKED' && (
        <Group>
          {can('periods.lockFinalize') && (
            <Button
              disabled={!c?.payroll}
              loading={action.isPending}
              onClick={() =>
                confirm('finalize', 'Finalize period', `Finalize ${period.code}? The payroll becomes final and can't change, reimbursements are marked paid, and payslips are stored. Later corrections are made as adjustments in an open period.`)
              }
            >
              Finalize period
            </Button>
          )}
          {can('periods.reopen') && (
            <Button
              variant="default"
              loading={action.isPending}
              onClick={() =>
                confirm('reopen', 'Reopen period', `Reopen ${period.code}? The draft payroll and draft billing statements are removed and must be computed again after the corrections.`, 'red')
              }
            >
              Reopen
            </Button>
          )}
          {!c?.payroll && (
            <Text size="sm" c="dimmed">
              Compute the payroll before finalizing.
            </Text>
          )}
        </Group>
      )}
      {period.status === 'FINALIZED' && (
        <Text size="sm" c="dimmed">
          Finalized {dateTime(period.finalizedAt)}. Corrections go in as payroll adjustments in an open period.
        </Text>
      )}
      {period.status === 'FINALIZED' && c?.payroll?.status === 'FINAL' && c.payroll.payslipsStored < c.payroll.lines && (
        <MissingPayslips
          periodId={period.id}
          runId={c.payroll.runId}
          stored={c.payroll.payslipsStored}
          expected={c.payroll.lines}
          canQueue={can('payroll.compute')}
        />
      )}
    </Paper>
  );
}

type PayDateValues = z.input<typeof PeriodUpdateInput>;

function PayDateForm({ period, onDone }: { period: Period; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<PayDateValues>({ resolver: zodResolver(PeriodUpdateInput), defaultValues: { payDate: period.payDate } });
  const save = useMutation({
    mutationFn: (v: PayDateValues) => put<{ recompute: boolean }>(`/periods/${period.id}`, v),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['periods'] });
      notifySaved(r.recompute ? 'Pay date changed. Recompute the payroll: government rates are taken on the pay date.' : 'Pay date changed');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {displayDate(period.startDate)} to {displayDate(period.endDate)}. The cut-off dates follow from the period code; only the pay date can change.
        </Text>
        <Controller
          control={form.control}
          name="payDate"
          render={({ field, fieldState }) => (
            <DateInput label="Pay date" withAsterisk valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error?.message} />
          )}
        />
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function PeriodsPage() {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canManage = can('payroll.compute');
  const [opened, { open, close }] = useDisclosure();
  const [editing, setEditing] = useState<Period | null>(null);
  const { periods, period, selectPeriod } = usePeriodParam();
  const table = useTable(periods.data, { code: (p) => p.code, cutoff: (p) => p.startDate, payDate: (p) => p.payDate, status: (p) => PERIOD_STATUS_LABELS[p.status] });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/periods/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['periods'] });
      notifySaved('Period deleted');
    },
    onError: notifyError,
  });

  return (
    <>
      <Group justify="space-between" mb="md">
        <Title order={3}>Payroll periods</Title>
        {canManage && <Button onClick={open}>New period</Button>}
      </Group>
      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
        <Paper withBorder p="md">
          <Table highlightOnHover verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <SortTh by="code" {...table.sortProps}>
                  Period
                </SortTh>
                <SortTh by="cutoff" {...table.sortProps}>
                  Cut-off
                </SortTh>
                <SortTh by="payDate" {...table.sortProps}>
                  Pay date
                </SortTh>
                {/* The badge would otherwise shrink to "OP…" in the half-width panel. */}
                <SortTh by="status" w={110} {...table.sortProps}>
                  Status
                </SortTh>
                {canManage && <Table.Th />}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {table.rows.map((p) => (
                <Table.Tr
                  key={p.id}
                  style={{ cursor: 'pointer' }}
                  bg={p.id === period?.id ? 'var(--mantine-color-gray-1)' : undefined}
                  onClick={() => selectPeriod(p.id)}
                >
                  <Table.Td fw={600} style={{ whiteSpace: 'nowrap' }}>
                    {p.code}
                  </Table.Td>
                  <Table.Td>
                    {displayDate(p.startDate).slice(0, 6)} – {displayDate(p.endDate)}
                  </Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>{displayDate(p.payDate)}</Table.Td>
                  <Table.Td style={{ whiteSpace: 'nowrap' }}>
                    <Badge variant="light" color={PERIOD_STATUS_COLORS[p.status]}>
                      {PERIOD_STATUS_LABELS[p.status]}
                    </Badge>
                  </Table.Td>
                  {canManage && (
                    <Table.Td>
                      <RowActions
                        edit={{
                          label: 'Change pay date',
                          onClick: () => setEditing(p),
                          disabled: p.status === 'FINALIZED' && 'A finalized period can no longer change',
                        }}
                        remove={{
                          label: 'Delete period',
                          onClick: () => remove.mutate(p.id),
                          disabled: p.status !== 'OPEN' && `Only an open period can be deleted; ${p.code} is ${PERIOD_STATUS_LABELS[p.status].toLowerCase()}`,
                          confirm: {
                            title: 'Delete period',
                            message: `Delete ${p.code}? Only a period created by mistake, with no DTR, expenses or payroll in it, can be deleted.`,
                          },
                        }}
                      />
                    </Table.Td>
                  )}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <TablePager {...table.pagerProps} noun="period" />
          {periods.data?.length === 0 && (
            <Text c="dimmed" ta="center" py="lg">
              No payroll periods yet.
            </Text>
          )}
        </Paper>
        {period && <Checklist period={period} />}
      </SimpleGrid>

      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={`Change pay date · ${editing?.code ?? ''}`}>
        {editing && <PayDateForm period={editing} onDone={() => setEditing(null)} />}
      </Modal>

      <Modal opened={opened} onClose={close} title="New payroll period">
        <NewPeriodForm
          onDone={(id) => {
            close();
            selectPeriod(id);
          }}
        />
      </Modal>
    </>
  );
}
