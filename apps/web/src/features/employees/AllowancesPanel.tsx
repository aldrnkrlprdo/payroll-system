import { zodResolver } from '@hookform/resolvers/zod';
import { Badge, Button, Group, Modal, Paper, Radio, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import {
  ALLOWANCE_BASIS_LABELS,
  ALLOWANCE_SCOPE_LABELS,
  AllowanceBasis,
  allowanceInForce,
  type AllowanceKind,
  DEDUCTION_BASE_LABELS,
  EmployeeAllowanceInput,
  statutoryKeyOf,
  type AllowanceSetting,
  type EmployeeAllowanceMode,
  type Settings,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put } from '../../lib/api';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { displayDate, peso, todayIso } from '../../lib/reference';
import type { Employee, EmployeeAllowance } from './api';
import { InfoLabel } from '../../components/InfoLabel';

type FormValues = z.input<typeof EmployeeAllowanceInput>;
type Output = z.output<typeof EmployeeAllowanceInput>;

const MODE_COLORS: Record<EmployeeAllowanceMode, string> = { ADD: 'green', OVERRIDE: 'blue', EXCLUDE: 'gray' };

/** The panel's words: the Allowances tab pays allowances, the Deductions tab takes deductions. */
const TEXT = {
  EARNING: {
    noun: 'allowance',
    settingsTitle: 'Allowances in Settings',
    settingsNote: 'Paid to the employees they apply to. Override one to pay this employee a different amount, or leave it out of their pay.',
    ownTitle: "This employee's allowances",
    ownNote: 'Their own allowances, and overrides of Settings, paid in the cut-offs between the From and Until dates.',
    applied: 'Paid',
    notApplied: 'Not paid',
    exclude: "Don't pay",
    modes: { ADD: 'Own allowance', OVERRIDE: 'Overrides Settings', EXCLUDE: 'Not paid' },
    radios: {
      ADD: 'Own allowance: paid to this employee only',
      OVERRIDE: 'Override an allowance in Settings: paid to this employee at this amount instead',
      EXCLUDE: "Don't pay an allowance in Settings to this employee",
    },
    placeholder: 'e.g. Transportation allowance',
    noSettings: 'No allowances in Settings.',
    noOwn: "No allowances of this employee's own.",
  },
  DEDUCTION: {
    noun: 'deduction',
    settingsTitle: 'Other deductions in Settings',
    settingsNote: 'e.g. the cash bond: taken from the employees they apply to. Override one to take a different amount from this employee, or leave it out.',
    ownTitle: "This employee's other deductions",
    ownNote: 'Their own deductions, and overrides of the deductions in Settings, taken in the cut-offs between the From and Until dates.',
    applied: 'Deducted',
    notApplied: 'Not deducted',
    exclude: "Don't deduct",
    modes: { ADD: 'Own deduction', OVERRIDE: 'Overrides Settings', EXCLUDE: 'Not deducted' },
    radios: {
      ADD: 'Own deduction: taken from this employee only',
      OVERRIDE: 'Override a deduction in Settings: taken from this employee at this amount instead',
      EXCLUDE: "Don't take a deduction in Settings from this employee",
    },
    placeholder: 'e.g. Uniform',
    noSettings: 'No other deductions in Settings.',
    noOwn: "No deductions of this employee's own.",
  },
} as const;

/** "25.00 per day worked", "5 days' pay a year", or a percentage deduction's "2% of gross pay per cut-off". */
function amountText(a: { amount: string | null; basis: AllowanceBasis | null; method?: string; percentOf?: string; kind?: AllowanceKind }): string {
  if (a.kind === 'DEDUCTION' && a.method === 'PERCENT' && a.amount) {
    return `${Number(a.amount)}% of ${DEDUCTION_BASE_LABELS[a.percentOf === 'BASIC' ? 'BASIC' : 'GROSS'].toLowerCase()} per cut-off`;
  }
  if (!a.amount || !a.basis) return '—';
  if (a.basis === 'DAYS_PER_YEAR') return `${Number(a.amount)} days' pay a year`;
  if (a.basis === 'PER_CUTOFF_LESS_ABSENCES') return `${peso(a.amount)} per cut-off, less ${peso((Number(a.amount) / 5).toFixed(2))} a day absent`;
  return `${peso(a.amount)} ${ALLOWANCE_BASIS_LABELS[a.basis].toLowerCase()}`;
}

/** Whether a Settings allowance applies to the employee at their position and current detachment. */
function appliesNow(a: AllowanceSetting, e: Employee): boolean {
  switch (a.appliesTo) {
    case 'ALL':
      return true;
    case 'POSITIONS':
      return a.ids.includes(e.position.id);
    case 'DETACHMENTS':
      return e.detachment !== null && a.ids.includes(e.detachment.id);
    case 'EMPLOYEES':
      return a.ids.includes(e.id);
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * An employee's allowances (kind EARNING, the Allowances tab) or other deductions (kind DEDUCTION,
 * the Deductions tab): those in Settings, which they can override or leave out, and their own.
 * SSS, PhilHealth and Pag-IBIG are the Deductions tab's own section.
 */
export function AllowancesPanel({ employee, readOnly, kind = 'EARNING' }: { employee: Employee; readOnly: boolean; kind?: AllowanceKind }) {
  const t = TEXT[kind];
  const queryClient = useQueryClient();
  const employeeId = employee.id;
  // undefined: the form is closed; null: adding.
  const [editing, setEditing] = useState<EmployeeAllowance | null | undefined>(undefined);
  const allRows = useQuery({ queryKey: ['allowances', employeeId], queryFn: () => api<EmployeeAllowance[]>(`/employees/${employeeId}/allowances`) });
  // SSS, PhilHealth and Pag-IBIG set on the employee are on the Deductions tab.
  const rows = { data: allRows.data?.filter((r) => r.kind === kind && !statutoryKeyOf(r.name)) };
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const fromSettings = (settings.data?.allowances ?? []).filter((a) => a.kind === kind);

  const today = todayIso();
  const current = (rows.data ?? []).filter((r) => allowanceInForce(r, today, today));
  const currentFor = (name: string) => current.find((r) => r.name.toLowerCase() === name.toLowerCase());

  const form = useForm<FormValues, unknown, Output>({ resolver: zodResolver(EmployeeAllowanceInput) });
  const openForm = (row: EmployeeAllowance | null, preset?: { mode: EmployeeAllowanceMode; of: AllowanceSetting }) => {
    const base = preset?.of;
    form.reset(
      row
        ? { ...row, amount: row.amount ?? '', basis: row.basis, endDate: row.endDate, notes: row.notes ?? '' }
        : {
            mode: preset?.mode ?? 'ADD',
            name: base?.name ?? '',
            kind,
            // A percentage's amount is the percent: an override is a peso amount, entered fresh.
            amount: base && base.method !== 'PERCENT' ? base.amount : '',
            basis: base?.basis ?? 'PER_CUTOFF',
            taxable: base?.taxable ?? true,
            startDate: today,
            endDate: null,
            notes: '',
          },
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
      notifySaved(editing ? `${cap(t.noun)} updated` : `${cap(t.noun)} added`);
      close();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });

  const remove = useMutation({
    mutationFn: (id: number) => del(`/allowances/${id}`),
    onSuccess: () => {
      refresh();
      notifySaved(`${cap(t.noun)} deleted`);
    },
    onError: notifyError,
  });

  const mode = form.watch('mode');
  const basis = form.watch('basis');
  // An override or exclusion picks an allowance in Settings, and starts from its amount.
  const pickSetting = (name: string | null) => {
    const a = fromSettings.find((s) => s.name === name);
    form.setValue('name', name ?? '', { shouldDirty: true });
    if (a && form.getValues('mode') === 'OVERRIDE') {
      form.setValue('kind', a.kind);
      form.setValue('amount', a.method === 'PERCENT' ? '' : a.amount);
      form.setValue('basis', a.basis);
      form.setValue('taxable', a.taxable);
    } else if (a) {
      form.setValue('kind', a.kind);
    }
  };
  const settingOptions = fromSettings.map((a) => a.name);
  if (editing && editing.mode !== 'ADD' && !settingOptions.includes(editing.name)) settingOptions.unshift(editing.name);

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
        <Text fw={600}>{t.settingsTitle}</Text>
        <Text size="xs" c="dimmed" mb="sm">
          {t.settingsNote}
        </Text>
        <Table.ScrollContainer minWidth={720}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{cap(t.noun)}</Table.Th>
                <Table.Th>Amount</Table.Th>
                <Table.Th>Applies to</Table.Th>
                <Table.Th>For this employee</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {fromSettings.map((a) => {
                const mine = currentFor(a.name);
                const applies = appliesNow(a, employee);
                return (
                  <Table.Tr key={a.name}>
                    <Table.Td>
                      <Text size="sm">{a.name}</Text>
                      <Text size="xs" c="dimmed">
                        {a.kind === 'EARNING' ? (a.taxable ? 'Taxable' : 'Non-taxable') : a.beforeTax ? 'Before tax' : 'After tax'}
                      </Text>
                    </Table.Td>
                    <Table.Td>{amountText(a)}</Table.Td>
                    <Table.Td>{ALLOWANCE_SCOPE_LABELS[a.appliesTo]}</Table.Td>
                    <Table.Td>
                      {mine?.mode === 'OVERRIDE' ? (
                        <Badge variant="light" color="blue">
                          Overridden: {amountText(mine)}
                        </Badge>
                      ) : mine?.mode === 'EXCLUDE' ? (
                        <Badge variant="light" color="gray">
                          {t.notApplied}
                        </Badge>
                      ) : applies ? (
                        <Badge variant="light" color="green">
                          {t.applied}
                        </Badge>
                      ) : (
                        <Text size="sm" c="dimmed">
                          {a.appliesTo === 'DETACHMENTS' ? 'Only for days at its detachments' : "Doesn't apply"}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      {!readOnly && !mine && (
                        <Group gap={4} justify="flex-end" wrap="nowrap">
                          <Button size="compact-xs" variant="subtle" onClick={() => openForm(null, { mode: 'OVERRIDE', of: a })}>
                            Override
                          </Button>
                          <Button size="compact-xs" variant="subtle" color="red" onClick={() => openForm(null, { mode: 'EXCLUDE', of: a })}>
                            {t.exclude}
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
        {settings.data && fromSettings.length === 0 && (
          <Text c="dimmed" size="sm" ta="center" py="md">
            {t.noSettings}
          </Text>
        )}
      </Paper>

      <Paper withBorder p="md">
        <Group justify="space-between" mb="sm">
          <div>
            <Text fw={600}>{t.ownTitle}</Text>
            <Text size="xs" c="dimmed">
              {t.ownNote}
            </Text>
          </div>
          {!readOnly && (
            <Button size="xs" onClick={() => openForm(null)}>
              Add {t.noun}
            </Button>
          )}
        </Group>
        <Table.ScrollContainer minWidth={820}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{cap(t.noun)}</Table.Th>
                <Table.Th w={190}>Applies as</Table.Th>
                <Table.Th>Amount</Table.Th>
                <Table.Th>From Date</Table.Th>
                <Table.Th>Until Date</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(rows.data ?? []).map((r) => {
                const ended = r.endDate !== null && r.endDate < today;
                return (
                  <Table.Tr key={r.id} c={ended ? 'dimmed' : undefined}>
                    <Table.Td>
                      <Text size="sm">{r.name}</Text>
                      <Text size="xs" c="dimmed">
                        {[r.mode !== 'EXCLUDE' && r.kind === 'EARNING' ? (r.taxable ? 'Taxable' : 'Non-taxable') : null, r.notes].filter(Boolean).join(' · ')}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Badge variant="light" color={MODE_COLORS[r.mode]}>
                        {t.modes[r.mode]}
                      </Badge>
                    </Table.Td>
                    <Table.Td>{r.mode === 'EXCLUDE' ? '—' : amountText(r)}</Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{displayDate(r.startDate)}</Table.Td>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{r.endDate ? displayDate(r.endDate) : 'Ongoing'}</Table.Td>
                    <Table.Td>
                      {!readOnly && (
                        <RowActions
                          edit={{ label: `Edit ${t.noun}`, onClick: () => openForm(r) }}
                          remove={{
                            label: `Delete ${t.noun}`,
                            onClick: () => remove.mutate(r.id),
                            confirm: {
                              title: `Delete ${t.noun}`,
                              message: `Delete ${r.name} (${t.modes[r.mode].toLowerCase()})? Payrolls already computed keep what they ${kind === 'EARNING' ? 'paid' : 'deducted'}; to stop it from a date instead, set its Until Date.`,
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
        {rows.data?.length === 0 && (
          <Text c="dimmed" size="sm" ta="center" py="md">
            {t.noOwn}
          </Text>
        )}
      </Paper>

      <Modal opened={editing !== undefined} onClose={close} title={editing ? `Edit ${t.noun}` : `Add ${t.noun}`} size="lg">
        <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
          <Stack gap="sm">
            <Controller
              control={form.control}
              name="mode"
              render={({ field }) => (
                <Radio.Group
                  label="Applies as"
                  value={field.value}
                  onChange={(v) => {
                    // Own allowances have their own name; the others name one in Settings.
                    if ((v === 'ADD') !== (field.value === 'ADD')) form.setValue('name', '');
                    field.onChange(v);
                  }}
                >
                  <Stack gap={6} mt={6}>
                    <Radio value="ADD" label={t.radios.ADD} />
                    <Radio value="OVERRIDE" label={t.radios.OVERRIDE} />
                    <Radio value="EXCLUDE" label={t.radios.EXCLUDE} />
                  </Stack>
                </Radio.Group>
              )}
            />
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
              {mode === 'ADD' ? (
                <TextInput label="Name" withAsterisk placeholder={t.placeholder} {...form.register('name')} error={errors.name?.message} />
              ) : (
                <Controller
                  control={form.control}
                  name="name"
                  render={({ field, fieldState }) => (
                    <Select
                      label={`${cap(t.noun)} in Settings`}
                      withAsterisk
                      placeholder="Select"
                      data={settingOptions}
                      nothingFoundMessage={t.noSettings}
                      value={field.value || null}
                      onChange={pickSetting}
                      error={fieldState.error?.message}
                    />
                  )}
                />
              )}
            </SimpleGrid>
            {mode !== 'EXCLUDE' && (
              <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
                <TextInput
                  label={basis === 'DAYS_PER_YEAR' ? 'Days a year' : 'Amount (₱)'}
                  withAsterisk
                  placeholder={basis === 'DAYS_PER_YEAR' ? 'e.g. 5' : 'e.g. 25.00'}
                  {...form.register('amount')}
                  error={errors.amount?.message}
                />
                <Controller
                  control={form.control}
                  name="basis"
                  render={({ field, fieldState }) => (
                    <Select
                      label="Paid"
                      withAsterisk
                      allowDeselect={false}
                      data={AllowanceBasis.options.map((b) => ({ value: b, label: ALLOWANCE_BASIS_LABELS[b] }))}
                      value={field.value ?? null}
                      onChange={field.onChange}
                      error={fieldState.error?.message}
                    />
                  )}
                />
              </SimpleGrid>
            )}
            {mode !== 'EXCLUDE' && kind === 'EARNING' && (
              <Controller
                control={form.control}
                name="taxable"
                render={({ field }) => (
                  <Switch
                    label={<InfoLabel label="Taxable" info={field.value ? 'Counts in taxable income.' : 'Not taxed, e.g. a de minimis benefit; still part of gross pay.'} />}
                    checked={Boolean(field.value)}
                    onChange={(ev) => field.onChange(ev.currentTarget.checked)}
                  />
                )}
              />
            )}
            <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
              {dateField('startDate', 'From Date', true)}
              {dateField('endDate', 'Until Date', false)}
            </SimpleGrid>
            <TextInput label="Notes" {...form.register('notes')} />
            <Text size="xs" c="dimmed">
              Used by payroll runs computed from now on, in the cut-offs between the From and Until dates; payrolls already computed keep what they{' '}
              {kind === 'EARNING' ? 'paid' : 'deducted'} until recomputed. Per day worked counts the days at all detachments, or for an override of a detachment allowance, the days at its
              detachments.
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
