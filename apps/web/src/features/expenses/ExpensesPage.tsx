import { zodResolver } from '@hookform/resolvers/zod';
import { ActionIcon, Anchor, Autocomplete, Badge, Button, FileButton, Group, Modal, Paper, Select, SimpleGrid, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { EXPENSE_CATEGORIES, EXPENSE_STATUS_LABELS, ExpenseInput, RECEIPT_TYPES, type ApprovalStatus, type ExpenseStatus } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { EmployeePicker, employeeLabel } from '../../components/EmployeePicker';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifySaved } from '../../lib/forms';
import { displayDate, peso } from '../../lib/reference';
import { usePeriodParam, type Period } from '../periods/api';
import { PeriodSelect } from '../periods/PeriodSelect';

interface ExpenseRow {
  id: number;
  employeeId: number;
  employeeNo: string | null;
  employeeName: string;
  category: string;
  description: string;
  amount: string;
  expenseDate: string;
  status: ExpenseStatus;
  filedBy: string | null;
  decidedBy: string | null;
  attachments: Array<{ id: number; fileName: string; mimeType: string; size: number }>;
}

const STATUS_COLORS: Record<ExpenseStatus, string> = { FILED: 'yellow', APPROVED: 'blue', REJECTED: 'red', PAID: 'green' };
const notifyError = (err: unknown) =>
  notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' });

type Values = z.input<typeof ExpenseInput>;
type Output = z.output<typeof ExpenseInput>;

function ExpenseForm({ period, expense, onDone }: { period: Period; expense?: ExpenseRow; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(ExpenseInput),
    defaultValues: expense
      ? { employeeId: expense.employeeId, periodId: period.id, category: expense.category, description: expense.description, amount: expense.amount, expenseDate: expense.expenseDate }
      : { employeeId: 0, periodId: period.id, category: '', description: '', amount: '', expenseDate: period.startDate },
  });
  const save = useMutation({
    mutationFn: (v: Output) => (expense ? put<{ id: number }>(`/expenses/${expense.id}`, v) : post<{ id: number }>('/expenses', v)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
      notifySaved(expense ? 'Expense updated' : 'Expense filed. Attach the receipt from the list.');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <Controller
          control={form.control}
          name="employeeId"
          render={({ field, fieldState }) => (
            <EmployeePicker
              label="Employee"
              withAsterisk
              value={field.value || null}
              initialLabel={expense && employeeLabel(expense.employeeName, expense.employeeNo)}
              onChange={(v) => field.onChange(v ?? 0)}
              error={fieldState.error ? 'Select the employee' : undefined}
            />
          )}
        />
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <Controller
            control={form.control}
            name="category"
            render={({ field, fieldState }) => (
              <Autocomplete label="Category" withAsterisk data={EXPENSE_CATEGORIES} value={field.value} onChange={field.onChange} error={fieldState.error?.message} />
            )}
          />
          <TextInput label="Amount" withAsterisk placeholder="0.00" {...form.register('amount')} error={form.formState.errors.amount?.message} />
        </SimpleGrid>
        <TextInput label="Description" withAsterisk {...form.register('description')} error={form.formState.errors.description?.message} />
        <Controller
          control={form.control}
          name="expenseDate"
          render={({ field, fieldState }) => (
            <DateInput label="Date of expense" withAsterisk valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error?.message} />
          )}
        />
        <Text size="xs" c="dimmed">
          Reimbursed in the {period.code} payroll once approved. It is not taxed and not part of gross pay.
        </Text>
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            {expense ? 'Save' : 'File expense'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function ExpensesPage() {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const { periods, period, selectPeriod } = usePeriodParam();
  const [status, setStatus] = useState<ExpenseStatus | null>(null);
  // undefined: the form is closed; null: filing a new expense.
  const [editing, setEditing] = useState<ExpenseRow | null | undefined>(undefined);

  const expenses = useQuery({
    queryKey: ['expenses', period?.id, status],
    queryFn: () => api<ExpenseRow[]>(`/expenses${qs({ periodId: period!.id, status })}`),
    enabled: Boolean(period),
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['expenses'] });
    queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
  };
  const decide = useMutation({
    mutationFn: (v: { ids: number[]; decision: ApprovalStatus; remarks?: string }) => post('/expenses/decide', v),
    onSuccess: refresh,
    onError: notifyError,
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/expenses/${id}`),
    onSuccess: () => {
      refresh();
      notifySaved('Expense deleted');
    },
    onError: notifyError,
  });
  const attach = useMutation({
    mutationFn: ({ id, file }: { id: number; file: File }) => {
      const body = new FormData();
      body.append('file', file);
      return api(`/expenses/${id}/attachments`, { method: 'POST', body });
    },
    onSuccess: () => {
      refresh();
      notifySaved('Receipt attached');
    },
    onError: notifyError,
  });
  const detach = useMutation({
    mutationFn: ({ id, attachmentId }: { id: number; attachmentId: number }) => api(`/expenses/${id}/attachments/${attachmentId}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: notifyError,
  });

  const open_ = period?.status === 'OPEN';
  const rows = expenses.data ?? [];
  const table = useTable(expenses.data, {
    employee: (r) => r.employeeName,
    expense: (r) => `${r.category}: ${r.description}`,
    amount: (r) => Number(r.amount),
    receipts: (r) => r.attachments.length,
    status: (r) => EXPENSE_STATUS_LABELS[r.status],
  });
  const total = (s: ExpenseStatus[]) => (rows.filter((r) => s.includes(r.status)).reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0) / 100).toFixed(2);

  const reject = (r: ExpenseRow) => {
    let reason = '';
    modals.openConfirmModal({
      title: 'Reject expense',
      children: <TextInput label="Reason" data-autofocus onChange={(e) => (reason = e.currentTarget.value)} />,
      labels: { confirm: 'Reject', cancel: 'Cancel' },
      confirmProps: { color: 'red' },
      onConfirm: () => decide.mutate({ ids: [r.id], decision: 'REJECTED', remarks: reason.trim() || 'Rejected' }),
    });
  };

  return (
    <>
      <Group justify="space-between" mb="md">
        <Title order={3}>Expenses</Title>
        {can('expenses.file') && open_ && <Button onClick={() => setEditing(null)}>File expense</Button>}
      </Group>
      <PeriodSelect periods={periods.data} period={period} onChange={selectPeriod}>
        <Select
          placeholder="Any status"
          clearable
          w={180}
          data={(['FILED', 'APPROVED', 'REJECTED', 'PAID'] as const).map((s) => ({ value: s, label: EXPENSE_STATUS_LABELS[s] }))}
          value={status}
          onChange={(v) => setStatus(v as ExpenseStatus | null)}
        />
      </PeriodSelect>

      {period && (
        <Paper withBorder p="md">
          <Text size="sm" mb="sm">
            Filed {peso(total(['FILED']))} · Approved {peso(total(['APPROVED']))} · Paid {peso(total(['PAID']))}
          </Text>
          <Table.ScrollContainer minWidth={900}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="employee" {...table.sortProps}>
                    Employee
                  </SortTh>
                  <SortTh by="expense" {...table.sortProps}>
                    Expense
                  </SortTh>
                  <SortTh by="amount" ta="right" {...table.sortProps}>
                    Amount
                  </SortTh>
                  <SortTh by="receipts" {...table.sortProps}>
                    Receipts
                  </SortTh>
                  <SortTh by="status" {...table.sortProps}>
                    Status
                  </SortTh>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {table.rows.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>
                      <Text size="sm">{r.employeeName}</Text>
                      <Text size="xs" c="dimmed">
                        {r.employeeNo}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">
                        {r.category}: {r.description}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {displayDate(r.expenseDate)} · filed by {r.filedBy}
                      </Text>
                    </Table.Td>
                    <Table.Td ta="right">{peso(r.amount)}</Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {r.attachments.map((a) => (
                          <Group key={a.id} gap={4} wrap="nowrap">
                            <Anchor href={`/api/expenses/${r.id}/attachments/${a.id}`} target="_blank" size="sm">
                              {a.fileName}
                            </Anchor>
                            {r.status === 'FILED' && open_ && can('expenses.file') && (
                              <ActionIcon size="xs" variant="subtle" color="red" aria-label="Remove receipt" onClick={() => detach.mutate({ id: r.id, attachmentId: a.id })}>
                                ✕
                              </ActionIcon>
                            )}
                          </Group>
                        ))}
                        {r.status === 'FILED' && open_ && can('expenses.file') && (
                          <FileButton accept={Object.keys(RECEIPT_TYPES).join(',')} onChange={(file) => file && attach.mutate({ id: r.id, file })}>
                            {(props) => (
                              <Anchor component="button" type="button" size="sm" {...props}>
                                + Attach receipt
                              </Anchor>
                            )}
                          </FileButton>
                        )}
                        {r.attachments.length === 0 && r.status !== 'FILED' && (
                          <Text size="sm" c="dimmed">
                            None
                          </Text>
                        )}
                      </Stack>
                    </Table.Td>
                    <Table.Td>
                      <Badge variant="light" color={STATUS_COLORS[r.status]}>
                        {EXPENSE_STATUS_LABELS[r.status]}
                      </Badge>
                      {r.decidedBy && (
                        <Text size="xs" c="dimmed">
                          by {r.decidedBy}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      {open_ && (
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          {can('expenses.approve') && r.status === 'FILED' && (
                            <>
                              <Button size="xs" onClick={() => decide.mutate({ ids: [r.id], decision: 'APPROVED' })}>
                                Approve
                              </Button>
                              <Button size="xs" variant="light" color="red" onClick={() => reject(r)}>
                                Reject
                              </Button>
                            </>
                          )}
                          {can('expenses.approve') && (r.status === 'APPROVED' || r.status === 'REJECTED') && (
                            <Button size="xs" variant="default" onClick={() => decide.mutate({ ids: [r.id], decision: 'PENDING' })}>
                              Back to filed
                            </Button>
                          )}
                          {can('expenses.file') && (
                            <RowActions
                              edit={{
                                label: 'Edit expense',
                                onClick: () => setEditing(r),
                                disabled:
                                  r.status === 'PAID'
                                    ? 'Paid expenses can no longer change'
                                    : r.status !== 'FILED' && `${EXPENSE_STATUS_LABELS[r.status]} expenses go back to filed before they can be edited`,
                              }}
                              remove={{
                                label: 'Delete expense',
                                onClick: () => remove.mutate(r.id),
                                disabled: (r.status === 'APPROVED' || r.status === 'PAID') && `${EXPENSE_STATUS_LABELS[r.status]} expenses can't be deleted`,
                                confirm: { title: 'Delete expense', message: `Delete ${r.employeeName}'s ${peso(r.amount)} ${r.category.toLowerCase()} expense and its receipts?` },
                              }}
                            />
                          )}
                        </Group>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <TablePager {...table.pagerProps} noun="expense" />
          {rows.length === 0 && (
            <Text c="dimmed" ta="center" py="lg">
              No expenses in this cut-off.
            </Text>
          )}
        </Paper>
      )}

      <Modal opened={editing !== undefined} onClose={() => setEditing(undefined)} title={editing ? 'Edit expense' : 'File expense'} size="lg">
        {period && editing !== undefined && <ExpenseForm period={period} expense={editing ?? undefined} onDone={() => setEditing(undefined)} />}
      </Modal>
    </>
  );
}
