import { zodResolver } from '@hookform/resolvers/zod';
import { Badge, Button, Group, Modal, Paper, Radio, Select, SimpleGrid, Stack, Table, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import {
  AGENCY_DEDUCT_ON,
  DEFAULT_LOAN_TERM_MONTHS,
  GOV_AGENCY_LABELS,
  GovAgency,
  LOAN_STATUS_LABELS,
  LoanDeactivateInput,
  LoanInput,
  loanName,
  LoanStatus,
  loanUntilDate,
  type Settings,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put } from '../../lib/api';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { displayDate, peso, todayIso } from '../../lib/reference';
import type { Loan } from './api';
import { InfoLabel } from '../../components/InfoLabel';

type FormValues = z.input<typeof LoanInput>;
type Output = z.output<typeof LoanInput>;
type DeactivateValues = z.input<typeof LoanDeactivateInput>;

// `short` is for the grid.
const DEDUCT_ON = [
  { value: 'FIRST', label: '1st cut-off (1-15), 25th payroll', short: '25th payroll' },
  { value: 'SECOND', label: '2nd cut-off (16-end), 10th payroll', short: '10th payroll' },
  { value: 'BOTH', label: 'Every cut-off', short: 'Every cut-off' },
];

const STATUS_COLORS: Record<LoanStatus, string> = { ACTIVE: 'green', ON_HOLD: 'yellow', PAID: 'blue', INACTIVE: 'gray' };

function DeactivateForm({ loan, onDone }: { loan: Loan; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<DeactivateValues>({ resolver: zodResolver(LoanDeactivateInput), defaultValues: { endDate: todayIso() } });
  const deactivate = useMutation({
    mutationFn: (v: DeactivateValues) => post<Loan>(`/loans/${loan.id}/deactivate`, v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      notifySaved('Loan deactivated');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => deactivate.mutate(v))} noValidate>
      <Stack gap="sm">
        <Text size="sm">
          {loanName(loan.agency, loan.type)}, {peso(loan.amortization)} per deduction from {displayDate(loan.startDate)}.
        </Text>
        <Controller
          control={form.control}
          name="endDate"
          render={({ field, fieldState }) => (
            <DateInput
              label={<InfoLabel label="Deactivate date" info="Kept as the Until Date. Payroll computed from now on, including recomputed drafts, no longer deducts the loan; finalized payrolls keep their deductions." />}
              withAsterisk
              valueFormat="DD MMM YYYY"
              value={field.value || null}
              onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')}
              error={fieldState.error ? (fieldState.error.message ?? 'Select the date') : undefined}
            />
          )}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" color="red" loading={deactivate.isPending}>
            Deactivate
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function LoansPanel({ employeeId, readOnly }: { employeeId: number; readOnly: boolean }) {
  const queryClient = useQueryClient();
  // undefined: the form is closed; null: adding a loan.
  const [editing, setEditing] = useState<Loan | null | undefined>(undefined);
  const [deactivating, setDeactivating] = useState<Loan | null>(null);
  const loans = useQuery({ queryKey: ['loans', employeeId], queryFn: () => api<Loan[]>(`/employees/${employeeId}/loans`) });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const table = useTable(loans.data, {
    type: (l) => `${GOV_AGENCY_LABELS[l.agency]} ${l.type}`,
    principal: (l) => (l.principal ? Number(l.principal) : null),
    amortization: (l) => Number(l.amortization),
    deductOn: (l) => DEDUCT_ON.find((d) => d.value === l.deductOn)?.short,
    granted: (l) => l.grantedDate,
    from: (l) => l.startDate,
    until: (l) => l.endDate,
    status: (l) => LOAN_STATUS_LABELS[l.status],
  });

  const form = useForm<FormValues, unknown, Output>({ resolver: zodResolver(LoanInput) });
  const openForm = (loan: Loan | null) => {
    form.reset(
      loan
        ? {
            agency: loan.agency,
            type: loan.type,
            status: loan.status,
            // Loans entered before the granted date was asked for have none yet.
            grantedDate: loan.grantedDate ?? '',
            amortization: loan.amortization,
            deductOn: loan.deductOn,
            startDate: loan.startDate,
            endDate: loan.endDate,
            principal: loan.principal,
            notes: loan.notes ?? '',
          }
        : {
            agency: 'SSS',
            type: '',
            status: 'ACTIVE',
            grantedDate: '',
            amortization: '',
            deductOn: AGENCY_DEDUCT_ON.SSS,
            startDate: todayIso(),
            endDate: loanUntilDate(todayIso()),
            principal: null,
            notes: '',
          },
    );
    setEditing(loan);
  };
  const close = () => setEditing(undefined);

  // The loan types of the chosen agency in Settings, plus the loan's own type if it has since been taken off the list.
  const agency = form.watch('agency');
  const typeOptions = (settings.data?.loanTypes ?? []).filter((t) => t.agency === agency).map((t) => t.name);
  if (editing && editing.agency === agency && !typeOptions.includes(editing.type)) typeOptions.unshift(editing.type);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['loans', employeeId] });

  const save = useMutation({
    mutationFn: (values: Output) => (editing ? put<Loan>(`/loans/${editing.id}`, values) : post<Loan>(`/employees/${employeeId}/loans`, values)),
    onSuccess: () => {
      refresh();
      notifySaved(editing ? 'Loan updated' : 'Loan added');
      close();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });

  const remove = useMutation({
    mutationFn: (loanId: number) => del(`/loans/${loanId}`),
    onSuccess: () => {
      refresh();
      notifySaved('Loan deleted');
    },
    onError: notifyError,
  });

  const { errors } = form.formState;
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Text fw={600}>Loan amortizations</Text>
        {!readOnly && <Button size="xs" onClick={() => openForm(null)}>Add loan</Button>}
      </Group>
      <Table.ScrollContainer minWidth={1040}>
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <SortTh by="type" {...table.sortProps}>
                Loan type
              </SortTh>
              <SortTh by="principal" ta="right" {...table.sortProps}>
                Total loan
              </SortTh>
              <SortTh by="amortization" ta="right" {...table.sortProps}>
                Per deduction
              </SortTh>
              <SortTh by="deductOn" {...table.sortProps}>
                Deducted on
              </SortTh>
              <SortTh by="granted" {...table.sortProps}>
                Granted Date
              </SortTh>
              <SortTh by="from" {...table.sortProps}>
                From Date
              </SortTh>
              <SortTh by="until" {...table.sortProps}>
                Until Date
              </SortTh>
              {/* Badges otherwise shrink to "ACTI…" when the panel is narrow. */}
              <SortTh by="status" w={110} {...table.sortProps}>
                Status
              </SortTh>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {table.rows.map((l) => (
              <Table.Tr key={l.id} c={l.status === 'PAID' || l.status === 'INACTIVE' ? 'dimmed' : undefined}>
                <Table.Td>
                  <Text size="sm">{l.type}</Text>
                  <Text size="xs" c="dimmed">
                    {GOV_AGENCY_LABELS[l.agency]}
                  </Text>
                </Table.Td>
                <Table.Td ta="right">{l.principal ? peso(l.principal) : '—'}</Table.Td>
                <Table.Td ta="right">{peso(l.amortization)}</Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{DEDUCT_ON.find((d) => d.value === l.deductOn)?.short}</Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{displayDate(l.grantedDate)}</Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{displayDate(l.startDate)}</Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{displayDate(l.endDate)}</Table.Td>
                <Table.Td>
                  <Badge variant="light" color={STATUS_COLORS[l.status]}>
                    {LOAN_STATUS_LABELS[l.status]}
                  </Badge>
                </Table.Td>
                <Table.Td>
                  {!readOnly && (
                    <Group gap={4} justify="flex-end" wrap="nowrap">
                      {(l.status === 'ACTIVE' || l.status === 'ON_HOLD') && (
                        <Button size="compact-xs" variant="subtle" color="red" onClick={() => setDeactivating(l)}>
                          Deactivate
                        </Button>
                      )}
                      <RowActions
                        edit={{ label: 'Edit loan', onClick: () => openForm(l) }}
                        remove={{
                          label: 'Delete loan',
                          onClick: () => remove.mutate(l.id),
                          confirm: {
                            title: 'Delete loan',
                            message:
                              l.status === 'ACTIVE' || l.status === 'ON_HOLD'
                                ? `Delete this ${loanName(l.agency, l.type)}? Only a loan entered by mistake can be deleted; one already deducted in payroll must be deactivated first.`
                                : `Delete this ${loanName(l.agency, l.type)}? Payslips and payroll registers keep the amounts already deducted.`,
                          },
                        }}
                      />
                    </Group>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <TablePager {...table.pagerProps} noun="loan" />
      {loans.data?.length === 0 && (
        <Text c="dimmed" size="sm" ta="center" py="md">
          No loans on record.
        </Text>
      )}

      <Modal opened={editing !== undefined} onClose={close} title={editing ? 'Edit loan' : 'Add loan'} size="lg">
        <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <Stack gap="sm">
            <Controller
              control={form.control}
              name="agency"
              render={({ field }) => (
                <Radio.Group
                  label="Gov't agency"
                  withAsterisk
                  value={field.value}
                  onChange={(v) => {
                    field.onChange(v);
                    // Loan types and the usual cut-off differ per agency; the cut-off can still be changed.
                    form.setValue('type', '');
                    form.setValue('deductOn', AGENCY_DEDUCT_ON[v as GovAgency], { shouldDirty: true });
                  }}
                >
                  <Group mt={6}>
                    {GovAgency.options.map((a) => (
                      <Radio key={a} value={a} label={GOV_AGENCY_LABELS[a]} />
                    ))}
                  </Group>
                </Radio.Group>
              )}
            />
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
              <Controller
                control={form.control}
                name="type"
                render={({ field, fieldState }) => (
                  <Select
                    label="Loan type"
                    withAsterisk
                    placeholder="Select"
                    data={typeOptions}
                    nothingFoundMessage="No loan types for this agency. Add them in Settings."
                    value={field.value || null}
                    onChange={(v) => field.onChange(v ?? '')}
                    error={fieldState.error?.message}
                  />
                )}
              />
              <Controller
                control={form.control}
                name="status"
                render={({ field }) => (
                  <Select
                    label="Loan status"
                    withAsterisk
                    allowDeselect={false}
                    data={LoanStatus.options.map((s) => ({ value: s, label: LOAN_STATUS_LABELS[s] }))}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
              <TextInput
                label={<InfoLabel label="Total loan amount (₱)" info="The amount the agency granted. Payslips show it with what has been paid and the balance left." />}
                placeholder="36905.52"
                {...form.register('principal', { setValueAs: (v: string | null) => (v?.trim() ? v.trim() : null) })}
                error={errors.principal?.message}
              />
              <TextInput label="Amount per deduction (₱)" withAsterisk placeholder="1537.73" {...form.register('amortization')} error={errors.amortization?.message} />
              <Controller
                control={form.control}
                name="deductOn"
                render={({ field }) => <Select label="Deduct on" allowDeselect={false} data={DEDUCT_ON} value={field.value} onChange={field.onChange} />}
              />
            </SimpleGrid>
            <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="sm">
              <Controller
                control={form.control}
                name="grantedDate"
                render={({ field, fieldState }) => (
                  <DateInput
                    label="Loan Granted Date"
                    withAsterisk
                    valueFormat="DD MMM YYYY"
                    value={field.value || null}
                    onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')}
                    error={fieldState.error?.message}
                  />
                )}
              />
              <Controller
                control={form.control}
                name="startDate"
                render={({ field, fieldState }) => (
                  <DateInput
                    label="From Date"
                    withAsterisk
                    valueFormat="DD MMM YYYY"
                    value={field.value || null}
                    onChange={(v) => {
                      const from = v ? String(v).slice(0, 10) : '';
                      field.onChange(from);
                      // The usual term follows the first deduction; the Until Date can still be changed.
                      if (from) form.setValue('endDate', loanUntilDate(from), { shouldDirty: true });
                    }}
                    error={fieldState.error ? 'Select the date' : undefined}
                  />
                )}
              />
              <Controller
                control={form.control}
                name="endDate"
                render={({ field, fieldState }) => (
                  <DateInput
                    label="Until Date"
                    placeholder="Ongoing"
                    valueFormat="DD MMM YYYY"
                    clearable
                    value={(field.value as string | null) || null}
                    onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : null)}
                    error={fieldState.error?.message}
                  />
                )}
              />
            </SimpleGrid>
            <TextInput label="Notes" {...form.register('notes')} />
            <Text size="xs" c="dimmed">
              Deduct on follows the agency: SSS loans on the 10th payroll (16th–end cut-off), Pag-IBIG loans on the 25th (1st–15th cut-off). The Until
              Date fills in {DEFAULT_LOAN_TERM_MONTHS} months from the From Date. Change either for an exception. Only Active loans are deducted, in the
              cut-offs between the From Date and Until Date; On hold, Paid and Inactive loans are not.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                {editing ? 'Save' : 'Add loan'}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>

      <Modal opened={deactivating !== null} onClose={() => setDeactivating(null)} title="Deactivate loan">
        {deactivating && <DeactivateForm loan={deactivating} onDone={() => setDeactivating(null)} />}
      </Modal>
    </Paper>
  );
}
