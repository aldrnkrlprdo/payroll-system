import { zodResolver } from '@hookform/resolvers/zod';
import { Badge, Button, Checkbox, Group, Modal, Paper, Radio, Select, SimpleGrid, Stack, Table, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import {
  allowanceInForce,
  CONTRACTUAL_DEDUCTION_LABELS,
  ContractualDeduction,
  EmployeeAllowanceInput,
  STATUTORY_DEDUCTION_NAMES,
  statutoryKeyOf,
  type EmployeeAllowanceMode,
  type Settings,
  type StatutoryKey,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put } from '../../lib/api';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { displayDate, peso, todayIso } from '../../lib/reference';
import { AllowancesPanel } from './AllowancesPanel';
import type { Employee, EmployeeAllowance } from './api';

type FormValues = z.input<typeof EmployeeAllowanceInput>;
type Output = z.output<typeof EmployeeAllowanceInput>;

const KEYS = Object.keys(STATUTORY_DEDUCTION_NAMES) as StatutoryKey[];
const MODE_LABELS: Partial<Record<EmployeeAllowanceMode, string>> = { OVERRIDE: 'Overrides Settings', EXCLUDE: 'Not deducted' };
const MODE_COLORS: Partial<Record<EmployeeAllowanceMode, string>> = { OVERRIDE: 'blue', EXCLUDE: 'gray' };

/** The employee's share as Settings → Deductions sets it, e.g. "5% of basic pay" or "₱100.00 per cut-off". */
function shareText(rule: Settings['statutory'][StatutoryKey]): string {
  if (!rule.enabled) return 'Turned off in Settings';
  return rule.method === 'PERCENT' ? `${Number(rule.employee)}% of ${rule.percentOf === 'BASIC' ? 'basic' : 'gross'} pay` : `${peso(rule.employee)} per cut-off`;
}

/**
 * An employee's SSS, PhilHealth and Pag-IBIG: the shares in Settings, overridden on their record
 * with a fixed amount per cut-off or not deducted, in the format of the Allowances tab. Their rows
 * are employee allowances named for the deduction. A contractual employee (Settings → Payroll) has
 * no overrides, only the deductions ticked here.
 */
export function DeductionsPanel({ employee, readOnly }: { employee: Employee; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const employeeId = employee.id;
  // undefined: the form is closed; null: adding.
  const [editing, setEditing] = useState<EmployeeAllowance | null | undefined>(undefined);
  const allRows = useQuery({ queryKey: ['allowances', employeeId], queryFn: () => api<EmployeeAllowance[]>(`/employees/${employeeId}/allowances`) });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const rows = (allRows.data ?? []).filter((r) => statutoryKeyOf(r.name));

  const today = todayIso();
  const currentFor = (name: string) => rows.find((r) => r.name.toLowerCase() === name.toLowerCase() && allowanceInForce(r, today, today));

  const form = useForm<FormValues, unknown, Output>({ resolver: zodResolver(EmployeeAllowanceInput) });
  const openForm = (row: EmployeeAllowance | null, preset?: { mode: EmployeeAllowanceMode; name: string }) => {
    form.reset(
      row
        ? { ...row, amount: row.amount ?? '', basis: row.basis ?? 'PER_CUTOFF', endDate: row.endDate, notes: row.notes ?? '' }
        : { mode: preset?.mode ?? 'OVERRIDE', name: preset?.name ?? '', kind: 'DEDUCTION', amount: '', basis: 'PER_CUTOFF', taxable: false, startDate: today, endDate: null, notes: '' },
    );
    setEditing(row);
  };
  const close = () => setEditing(undefined);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['allowances', employeeId] });

  const save = useMutation({
    mutationFn: (values: Output) =>
      editing ? put<EmployeeAllowance>(`/allowances/${editing.id}`, values) : post<EmployeeAllowance>(`/employees/${employeeId}/allowances`, values),
    onSuccess: () => {
      refresh();
      notifySaved(editing ? 'Deduction updated' : 'Deduction added');
      close();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/allowances/${id}`),
    onSuccess: () => {
      refresh();
      notifySaved('Deduction deleted');
    },
    onError: notifyError,
  });

  if (!settings.data) return null;
  // The cash bond and other deductions in Settings follow, for contractual employees too.
  const others = <AllowancesPanel employee={employee} readOnly={readOnly} kind="DEDUCTION" />;
  if (settings.data.payroll.contractualPositionIds.includes(employee.position.id)) {
    return (
      <Stack gap="md">
        <ContractualDeductions employee={employee} readOnly={readOnly} />
        {others}
      </Stack>
    );
  }

  const statutory = settings.data.statutory;
  const singleParent = employee.maritalStatus === 'SINGLE_PARENT';
  const mode = form.watch('mode');
  const { errors } = form.formState;
  const dateField = (name: 'startDate' | 'endDate', label: string, required: boolean) => (
    <Controller
      control={form.control}
      name={name}
      render={({ field, fieldState }) => (
        <DateInput
          label={label}
          withAsterisk={required}
          placeholder={required ? undefined : 'Ongoing'}
          clearable={!required}
          valueFormat="DD MMM YYYY"
          value={(field.value as string | null) || null}
          onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : required ? '' : null)}
          error={fieldState.error ? (fieldState.error.message ?? 'Select the date') : undefined}
        />
      )}
    />
  );

  return (
    <Stack gap="md">
      <Paper withBorder p="md">
        <Text fw={600}>Mandatory deductions</Text>
        <Text size="xs" c="dimmed" mb="sm">
          The employee&apos;s SSS, PhilHealth and Pag-IBIG shares, as Settings → Deductions sets them. Override one to deduct a fixed amount per cut-off
          from this employee instead, or don&apos;t deduct it. The employer&apos;s shares stay as computed.
        </Text>
        <Table.ScrollContainer minWidth={640}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Deduction</Table.Th>
                <Table.Th>Employee share</Table.Th>
                <Table.Th>For this employee</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {KEYS.map((k) => {
                const name = STATUTORY_DEDUCTION_NAMES[k];
                const rule = statutory[k];
                const mine = currentFor(name);
                return (
                  <Table.Tr key={k}>
                    <Table.Td>{name}</Table.Td>
                    <Table.Td>{shareText(rule)}</Table.Td>
                    <Table.Td>
                      {!rule.enabled ? (
                        <Text size="sm" c="dimmed">
                          Not deducted from anyone
                        </Text>
                      ) : mine?.mode === 'OVERRIDE' ? (
                        <Badge variant="light" color="blue">
                          Overridden: {peso(mine.amount ?? '0')} per cut-off
                        </Badge>
                      ) : mine?.mode === 'EXCLUDE' ? (
                        <Badge variant="light" color="gray">
                          Not deducted
                        </Badge>
                      ) : k === 'philhealth' && singleParent ? (
                        <Badge variant="light" color="grape">
                          Not deducted (single parent)
                        </Badge>
                      ) : (
                        <Badge variant="light" color="green">
                          Deducted
                        </Badge>
                      )}
                    </Table.Td>
                    <Table.Td>
                      {!readOnly && !mine && rule.enabled && (
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          <Button size="compact-xs" variant="subtle" onClick={() => openForm(null, { mode: 'OVERRIDE', name })}>
                            Override
                          </Button>
                          <Button size="compact-xs" variant="subtle" color="red" onClick={() => openForm(null, { mode: 'EXCLUDE', name })}>
                            Don&apos;t deduct
                          </Button>
                        </Group>
                      )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </Paper>

      <Paper withBorder p="md">
        <Group justify="space-between" mb="sm">
          <div>
            <Text fw={600}>This employee&apos;s mandatory deductions</Text>
            <Text size="xs" c="dimmed">
              Overrides of SSS, PhilHealth and Pag-IBIG, taken in the cut-offs between the From and Until dates.
            </Text>
          </div>
          {!readOnly && (
            <Button size="xs" onClick={() => openForm(null)}>
              Add override
            </Button>
          )}
        </Group>
        <Table.ScrollContainer minWidth={720}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Deduction</Table.Th>
                <Table.Th w={190}>Applies as</Table.Th>
                <Table.Th>Amount</Table.Th>
                <Table.Th>From Date</Table.Th>
                <Table.Th>Until Date</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => {
                const ended = r.endDate !== null && r.endDate < today;
                return (
                  <Table.Tr key={r.id} c={ended ? 'dimmed' : undefined}>
                    <Table.Td>
                      <Text size="sm">{r.name}</Text>
                      {r.notes && (
                        <Text size="xs" c="dimmed">
                          {r.notes}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Badge variant="light" color={MODE_COLORS[r.mode] ?? 'gray'}>
                        {MODE_LABELS[r.mode] ?? r.mode}
                      </Badge>
                    </Table.Td>
                    <Table.Td>{r.mode === 'EXCLUDE' || !r.amount ? '—' : `${peso(r.amount)} per cut-off`}</Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{displayDate(r.startDate)}</Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{r.endDate ? displayDate(r.endDate) : 'Ongoing'}</Table.Td>
                    <Table.Td>
                      {!readOnly && (
                        <RowActions
                          edit={{ label: 'Edit deduction', onClick: () => openForm(r) }}
                          remove={{
                            label: 'Delete deduction',
                            onClick: () => remove.mutate(r.id),
                            confirm: {
                              title: 'Delete deduction',
                              message: `Delete ${r.name} (${(MODE_LABELS[r.mode] ?? r.mode).toLowerCase()})? Payrolls already computed keep what they deducted; to stop it from a date instead, set its Until Date.`,
                            },
                          }}
                        />
                      )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {allRows.data && rows.length === 0 && (
          <Text c="dimmed" size="sm" ta="center" py="md">
            No overrides: the shares in Settings are deducted.
          </Text>
        )}
      </Paper>

      {others}

      <Modal opened={editing !== undefined} onClose={close} title={editing ? 'Edit deduction' : 'Add override'} size="lg">
        <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <Stack gap="sm">
            <Controller
              control={form.control}
              name="mode"
              render={({ field }) => (
                <Radio.Group label="Applies as" value={field.value} onChange={field.onChange}>
                  <Stack gap={6} mt={6}>
                    <Radio value="OVERRIDE" label="Override: deduct this amount per cut-off from this employee instead" />
                    <Radio value="EXCLUDE" label="Don't deduct it from this employee" />
                  </Stack>
                </Radio.Group>
              )}
            />
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
              <Controller
                control={form.control}
                name="name"
                render={({ field, fieldState }) => (
                  <Select
                    label="Deduction"
                    withAsterisk
                    placeholder="Select"
                    allowDeselect={false}
                    data={KEYS.map((k) => STATUTORY_DEDUCTION_NAMES[k])}
                    value={field.value || null}
                    onChange={(v) => field.onChange(v ?? '')}
                    error={fieldState.error?.message}
                  />
                )}
              />
              {mode === 'OVERRIDE' && (
                <TextInput label="Amount per cut-off (₱)" withAsterisk placeholder="e.g. 300.00" {...form.register('amount')} error={errors.amount?.message} />
              )}
            </SimpleGrid>
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
              {dateField('startDate', 'From Date', true)}
              {dateField('endDate', 'Until Date', false)}
            </SimpleGrid>
            <TextInput label="Notes" {...form.register('notes')} />
            <Text size="xs" c="dimmed">
              Used by payroll runs computed from now on, in the cut-offs between the From and Until dates; payrolls already computed keep what they
              deducted until recomputed. Not deducted in a cut-off with no pay.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" loading={save.isPending}>
                {editing ? 'Save' : 'Add'}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}

/** A contractual employee's government deductions: none taken unless ticked. */
function ContractualDeductions({ employee, readOnly }: { employee: Employee; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [ticked, setTicked] = useState<ContractualDeduction[]>(employee.contractualDeductions);
  useEffect(() => setTicked(employee.contractualDeductions), [employee.contractualDeductions]);
  const dirty = [...ticked].sort().join() !== [...employee.contractualDeductions].sort().join();
  const save = useMutation({
    mutationFn: () => put<Employee>(`/employees/${employee.id}/contractual-deductions`, { deductions: ticked }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['employee', String(employee.id)], saved);
      queryClient.invalidateQueries({ queryKey: ['employee'] });
      notifySaved('Deductions saved');
    },
    onError: notifyError,
  });
  return (
    <Paper withBorder p="md">
      <Text fw={600}>Deductions</Text>
      <Text size="xs" c="dimmed" mb="sm">
        Contractual ({employee.position.name}): no SSS, PhilHealth, Pag-IBIG or withholding tax is deducted unless ticked here. The cash bond and other
        deductions go by the Allowances tab, and loans as usual.
      </Text>
      <Checkbox.Group value={ticked} onChange={(v) => setTicked(v as ContractualDeduction[])}>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md" verticalSpacing="xs">
          {ContractualDeduction.options.map((x) => (
            <Checkbox key={x} value={x} label={CONTRACTUAL_DEDUCTION_LABELS[x]} disabled={readOnly} />
          ))}
        </SimpleGrid>
      </Checkbox.Group>
      {!readOnly && (
        <Group justify="flex-end" mt="md">
          <Button variant="default" disabled={!dirty} onClick={() => setTicked(employee.contractualDeductions)}>
            Reset
          </Button>
          <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </Group>
      )}
    </Paper>
  );
}
