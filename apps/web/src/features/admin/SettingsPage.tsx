import { zodResolver } from '@hookform/resolvers/zod';
import { ActionIcon, Button, Group, Loader, MultiSelect, NumberInput, Paper, SegmentedControl, Select, SimpleGrid, Stack, Switch, Tabs, TagsInput, Text, TextInput, Title } from '@mantine/core';
import { TimeInput } from '@mantine/dates';
import {
  ALLOWANCE_BASIS_LABELS,
  LEAVE_TYPE_LABELS,
  LeaveType,
  ALLOWANCE_SCOPE_LABELS,
  AllowanceBasis,
  AllowanceScope,
  DEDUCTION_BASE_LABELS,
  DEDUCTION_METHOD_LABELS,
  DeductionBase,
  DeductionMethod,
  BILLING_DEDUCTION_BASE_LABELS,
  BillingDeductionBase,
  ClockTime,
  GOV_AGENCY_LABELS,
  GovAgency,
  SettingsInput,
  shiftLabel,
  shiftRange,
  type AllowanceKind,
  type AllowanceSetting,
  type Settings,
  type ShiftSetting,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { DetachmentsSelect } from '../../components/DetachmentsSelect';
import { EmployeeMultiPicker } from '../../components/EmployeePicker';
import { api, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifySaved } from '../../lib/forms';
import { peso, positionOptions, useReference } from '../../lib/reference';
import { InfoLabel } from '../../components/InfoLabel';

type Values = z.input<typeof SettingsInput>;

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Paper withBorder p="md">
      <Title order={5}>{title}</Title>
      {description && (
        <Text size="sm" c="dimmed" mb="sm">
          {description}
        </Text>
      )}
      {children}
    </Paper>
  );
}

/** Adds shifts as long as the first, starting every so many minutes up to the last start. */
function ShiftRangeForm({ onAdd, onCancel }: { onAdd: (shifts: ShiftSetting[]) => void; onCancel: () => void }) {
  const [first, setFirst] = useState({ start: '06:00', end: '18:00' });
  const [every, setEvery] = useState(15);
  const [last, setLast] = useState('12:00');
  const isTime = (t: string) => ClockTime.safeParse(t).success;
  const shifts = isTime(first.start) && isTime(first.end) && first.start !== first.end && isTime(last) ? shiftRange(first, every, last) : [];
  return (
    <Paper withBorder p="sm" mt="xs">
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="sm">
        <TimeInput label="First shift starts" value={first.start} onChange={(ev) => setFirst({ ...first, start: ev.currentTarget.value })} />
        <TimeInput label="First shift ends" value={first.end} onChange={(ev) => setFirst({ ...first, end: ev.currentTarget.value })} />
        <NumberInput label="Every (minutes)" min={1} max={720} allowDecimal={false} value={every} onChange={(v) => setEvery(Number(v))} />
        <TimeInput label="Last shift starts" value={last} onChange={(ev) => setLast(ev.currentTarget.value)} />
      </SimpleGrid>
      <Group justify="space-between" mt="sm">
        <Text size="xs" c="dimmed">
          {shifts.length ? `${shifts.length} shifts: ${shiftLabel(shifts[0]!)} to ${shiftLabel(shifts.at(-1)!)}` : 'Enter the first shift, how often a shift starts, and the last start.'}
        </Text>
        <Group gap="xs">
          <Button size="xs" variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="xs" disabled={!shifts.length} onClick={() => onAdd(shifts)}>
            Add {shifts.length} shifts
          </Button>
        </Group>
      </Group>
    </Paper>
  );
}

/** A new allowance or deduction: per cut-off, for all employees; an allowance taxable. */
const blankAllowance = (kind: AllowanceKind): AllowanceSetting => ({
  name: '',
  kind,
  amount: '',
  basis: 'PER_CUTOFF',
  taxable: kind === 'EARNING',
  appliesTo: 'ALL',
  ids: [],
  method: 'FIXED',
  percentOf: 'GROSS',
  beforeTax: false,
});

/** The government contributions on the Deductions tab. */
const STATUTORY = [
  ['sss', 'SSS'],
  ['philhealth', 'PhilHealth'],
  ['pagibig', 'Pag-IBIG'],
] as const;

/** Basis choices for a fixed deduction: the ones that make sense for taking money off pay. */
const DEDUCTION_BASES = ['PER_CUTOFF', 'PER_DAY'] as const satisfies readonly AllowanceBasis[];

/** The Settings tabs, one per section of the settings, in order. */
const SETTINGS_TABS = [
  ['company', 'Company'],
  ['payroll', 'Payroll'],
  ['allowances', 'Allowances'],
  ['statutory', 'Deductions'],
  ['shifts', 'Shifts'],
  ['billing', 'Billing'],
  ['bank', 'Bank'],
  ['signatories', 'Signatories'],
  ['loanTypes', 'Loan types'],
  ['leaveCodes', 'Leave codes'],
] as const satisfies ReadonlyArray<readonly [keyof Settings, string]>;
type SettingsTab = (typeof SETTINGS_TABS)[number][0];

function SettingsForm({ settings }: { settings: Settings }) {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const readOnly = !can('settings.manage');
  const form = useForm<Values, unknown, Settings>({ resolver: zodResolver(SettingsInput), defaultValues: settings });
  const signatories = useFieldArray({ control: form.control, name: 'signatories' });
  const loanTypes = useFieldArray({ control: form.control, name: 'loanTypes' });
  const leaveCodes = useFieldArray({ control: form.control, name: 'leaveCodes' });
  const deductions = useFieldArray({ control: form.control, name: 'billing.deductions' });
  const shifts = useFieldArray({ control: form.control, name: 'shifts' });
  const allowances = useFieldArray({ control: form.control, name: 'allowances' });
  const reference = useReference();
  // A days'-pay-a-year allowance in pesos, shown at the highest minimum wage as an example.
  const exampleRate = Math.max(0, ...(reference.data?.detachments ?? []).map((d) => Number(d.minimumWage ?? 0)));
  const cutoffsPerYear = form.watch('payroll.cutoffsPerYear');
  const daysPay = (days: string | undefined) => {
    const n = Number(days);
    if (!(n > 0) || !(cutoffsPerYear > 0)) return undefined;
    const perCutoff = `${(n / cutoffsPerYear).toFixed(4)} day's pay per cut-off`;
    return exampleRate ? `${perCutoff}: ${peso(((exampleRate * n) / cutoffsPerYear).toFixed(2))} at ${peso(exampleRate.toFixed(2))} a day` : perCutoff;
  };
  // A per-cut-off amount less a fifth for each day absent (AWOL, sick or vacation leave).
  const lessAbsencesInfo = (amount: string | undefined) => {
    const n = Number(amount);
    const rule = 'Less a fifth for each day absent (AWOL, sick or vacation leave); nothing from 5 days absent';
    return n > 0 ? `${rule}: ${peso(n.toFixed(2))} less ${peso((n / 5).toFixed(2))} a day absent` : rule;
  };
  // Who an allowance or deduction applies to, and the positions, detachments or employees picked.
  const scopeSelect = (i: number, label: string) => (
    <Controller
      control={form.control}
      name={`allowances.${i}.appliesTo`}
      render={({ field }) => (
        <Select
          label={label}
          readOnly={readOnly}
          allowDeselect={false}
          data={AllowanceScope.options.map((x) => ({ value: x, label: ALLOWANCE_SCOPE_LABELS[x] }))}
          value={field.value}
          onChange={(v) => {
            field.onChange(v);
            form.setValue(`allowances.${i}.ids`, [], { shouldDirty: true });
          }}
        />
      )}
    />
  );
  const scopeIds = (i: number) => (
    <Controller
      control={form.control}
      name={`allowances.${i}.ids`}
      render={({ field }) => {
        const scope = form.watch(`allowances.${i}.appliesTo`);
        const props = { mt: 'xs', readOnly, value: field.value ?? [], onChange: field.onChange, error: e.allowances?.[i]?.ids?.message };
        if (scope === 'POSITIONS')
          return (
            <MultiSelect
              {...props}
              label="Positions"
              searchable
              data={positionOptions(reference.data?.positions ?? [])}
              value={props.value.map(String)}
              onChange={(v) => field.onChange(v.map(Number))}
            />
          );
        if (scope === 'DETACHMENTS') return <DetachmentsSelect {...props} label="Detachments" />;
        if (scope === 'EMPLOYEES') return <EmployeeMultiPicker {...props} label="Employees" />;
        return <></>;
      }}
    />
  );
  const [rangeOpen, setRangeOpen] = useState(false);
  const [tab, setTab] = useState<SettingsTab>('company');
  // Allowances and other deductions share one list; their mistakes show on their own tab.
  const tabHasError = (errors: typeof form.formState.errors, value: SettingsTab) => {
    const rows = Array.isArray(errors.allowances) ? (errors.allowances as unknown[]) : [];
    const rowOf = (kind: AllowanceKind) => rows.some((x, i) => x && form.getValues(`allowances.${i}.kind`) === kind);
    if (value === 'allowances') return rowOf('EARNING');
    if (value === 'statutory') return !!errors.statutory || rowOf('DEDUCTION');
    return !!errors[value];
  };
  // Shifts already listed are skipped.
  const addShifts = (list: ShiftSetting[]) => {
    const listed = form.getValues('shifts') ?? [];
    shifts.append(list.filter((x) => !listed.some((y) => y.start === x.start && y.end === x.end)));
    setRangeOpen(false);
  };
  const save = useMutation({
    mutationFn: (v: Settings) => put<Settings>('/settings', v),
    onSuccess: (saved) => {
      queryClient.setQueryData(['settings'], saved);
      form.reset(saved);
      notifySaved('Settings saved');
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const e = form.formState.errors;
  const num = (
    name:
      | 'payroll.hoursPerDay'
      | 'payroll.cutoffsPerYear'
      | 'payroll.firstCutoffEndDay'
      | 'payroll.vlCreditsPerYear'
      | 'payroll.slCreditsPerYear'
      | 'payroll.headOfficeDaysPerMonth',
    label: string,
    description?: string,
  ) => (
    <Controller
      control={form.control}
      name={name}
      render={({ field, fieldState }) => (
        <NumberInput label={<InfoLabel label={label} info={description} />} readOnly={readOnly} allowDecimal={false} value={field.value} onChange={(v) => field.onChange(Number(v))} error={fieldState.error?.message} />
      )}
    />
  );

  return (
    <form
      onSubmit={form.handleSubmit(
        (v) => save.mutate(v),
        // Show the first tab with a mistake, as it may not be the open one.
        (errors) => setTab(SETTINGS_TABS.find(([value]) => tabHasError(errors, value))?.[0] ?? tab),
      )}
      noValidate
    >
      <Group justify="space-between" mb="md">
        <Title order={3}>Settings</Title>
        {!readOnly && (
          <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>
            Save settings
          </Button>
        )}
      </Group>
      <Stack gap="md">
        <Tabs value={tab} onChange={(v) => v && setTab(v as SettingsTab)} keepMounted>
          <Tabs.List mb="md">
            {SETTINGS_TABS.map(([value, label]) => (
              <Tabs.Tab key={value} value={value} c={tabHasError(e, value) ? 'red' : undefined}>
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value="company">
            <Section title="Company" description="Printed on payslips, registers and billing statements.">
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                <TextInput label="Name" readOnly={readOnly} {...form.register('company.name')} error={e.company?.name?.message} />
                <TextInput label="Type of business" readOnly={readOnly} {...form.register('company.typeOfBusiness')} />
                <TextInput label="Address" readOnly={readOnly} {...form.register('company.address')} />
                <TextInput label="TIN" readOnly={readOnly} {...form.register('company.tin')} />
              </SimpleGrid>
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="bank">
            <Section title="Bank of Commerce" description="For the BOC payroll upload file on the Payroll page, which credits net pay from the mother account to each employee's BOC account on the pay date.">
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                <TextInput
                  label={<InfoLabel label="Company code" info="The 4-digit payroll company code the BOC branch assigned" />}
                  maxLength={4}
                  readOnly={readOnly}
                  {...form.register('bank.bocCompanyCode')}
                  error={e.bank?.bocCompanyCode?.message}
                />
                <TextInput
                  label={<InfoLabel label="Mother account" info="The company's 12-digit BOC account the payroll is debited from" />}
                  readOnly={readOnly}
                  {...form.register('bank.bocMotherAccount')}
                  error={e.bank?.bocMotherAccount?.message}
                />
              </SimpleGrid>
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="payroll">
            <Section title="Payroll" description="Apply to payroll runs computed after saving. Finalized payrolls keep the values they were computed with.">
              <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
                {num('payroll.hoursPerDay', 'Hours per day', 'Hourly rate = daily rate ÷ this')}
                {num('payroll.cutoffsPerYear', 'Cut-offs per year', "24 for semi-monthly pay; divides days' pay a year")}
                {num('payroll.firstCutoffEndDay', 'First cut-off ends on day')}
                {num(
                  'payroll.headOfficeDaysPerMonth',
                  "Executives' days a month",
                  'The executives below are paid these days a month instead of by DTR: 26 → 13 days per semi-monthly cut-off',
                )}
                {num('payroll.vlCreditsPerYear', 'VL credits a year', "Head office staff's paid vacation leave days a year, unless set on the employee. Resets every January; guards have none (no work, no pay)")}
                {num('payroll.slCreditsPerYear', 'SL credits a year', "Head office staff's paid sick leave days a year, unless set on the employee. Resets every January; guards have none (no work, no pay)")}
              </SimpleGrid>
              <Controller
                control={form.control}
                name="payroll.officerEmployeeNos"
                render={({ field }) => (
                  <TagsInput
                    mt="sm"
                    label={
                      <InfoLabel
                        label="Executives (no DTR, fixed pay)"
                        info="Employee numbers of the executives, e.g. the owners. Any format matches: 1, 0001 and 00001 are the same. While Active they need no DTR, DTR uploads flag them, and payroll pays them the head office days a month."
                      />
                    }
                    placeholder={readOnly ? undefined : 'Type an employee no. and press Enter'}
                    readOnly={readOnly}
                    value={field.value ?? []}
                    onChange={field.onChange}
                    splitChars={[',', ' ']}
                  />
                )}
              />
              <Controller
                control={form.control}
                name="payroll.contractualPositionIds"
                render={({ field }) => (
                  <MultiSelect
                    mt="sm"
                    label={
                      <InfoLabel
                        label="Contractual positions"
                        info="Employees in these positions have no SSS, PhilHealth, Pag-IBIG or withholding tax deducted unless ticked on the employee's Deductions tab. The cash bond and other deductions go by the Allowances tab, and loans as usual."
                      />
                    }
                    placeholder={field.value?.length ? undefined : 'None'}
                    searchable
                    readOnly={readOnly}
                    data={positionOptions(reference.data?.positions ?? [])}
                    value={(field.value ?? []).map(String)}
                    onChange={(v) => field.onChange(v.map(Number))}
                  />
                )}
              />
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="allowances">
            <Section
              title="Allowances"
              description="Added to the pay of employees paid in the cut-off, in payroll runs computed after saving, and printed on their payslips. Per day worked: the amount for each day worked (regular hours ÷ hours per day), at a detachment allowance's detachments only. Days' pay a year: the amount is the days, e.g. 5 days service incentive leave = daily rate × 5 ÷ cut-offs per year, paid in cut-offs worked. Taxable allowances count in taxable income. Deductions are on the Deductions tab."
            >
              <Stack gap="sm">
                {allowances.fields.map((f, i) => {
                  if (form.watch(`allowances.${i}.kind`) === 'DEDUCTION') return null;
                  const ae = e.allowances?.[i];
                  const basis = form.watch(`allowances.${i}.basis`);
                  return (
                    <Paper key={f.id} withBorder p="sm" bg="var(--mantine-color-gray-0)">
                      <Group gap="xs" align="flex-start" wrap="nowrap">
                        <SimpleGrid cols={{ base: 1, sm: 2, md: 4 }} spacing="xs" style={{ flex: 1 }}>
                          <TextInput label="Name" placeholder="e.g. Rice allowance" readOnly={readOnly} {...form.register(`allowances.${i}.name`)} error={ae?.name?.message} />
                          <TextInput
                            label={
                              <InfoLabel
                                label={basis === 'DAYS_PER_YEAR' ? 'Days a year' : 'Amount'}
                                info={
                                  basis === 'DAYS_PER_YEAR'
                                    ? daysPay(form.watch(`allowances.${i}.amount`))
                                    : basis === 'PER_CUTOFF_LESS_ABSENCES'
                                      ? lessAbsencesInfo(form.watch(`allowances.${i}.amount`))
                                      : undefined
                                }
                              />
                            }
                            placeholder={basis === 'DAYS_PER_YEAR' ? 'e.g. 5' : 'e.g. 25.00'}
                            readOnly={readOnly}
                            {...form.register(`allowances.${i}.amount`)}
                            error={ae?.amount?.message}
                          />
                          <Controller
                            control={form.control}
                            name={`allowances.${i}.basis`}
                            render={({ field }) => (
                              <Select
                                label="Paid"
                                readOnly={readOnly}
                                allowDeselect={false}
                                data={AllowanceBasis.options.map((b) => ({ value: b, label: ALLOWANCE_BASIS_LABELS[b] }))}
                                value={field.value}
                                onChange={field.onChange}
                              />
                            )}
                          />
                          {scopeSelect(i, 'Paid to')}
                        </SimpleGrid>
                        {!readOnly && (
                          <ActionIcon variant="subtle" color="red" mt={28} aria-label="Remove" onClick={() => allowances.remove(i)}>
                            ✕
                          </ActionIcon>
                        )}
                      </Group>
                      {scopeIds(i)}
                      <Controller
                        control={form.control}
                        name={`allowances.${i}.taxable`}
                        render={({ field }) => (
                          <Switch
                            mt="sm"
                            label={<InfoLabel label="Taxable" info={field.value ? 'Counts in taxable income.' : 'Not taxed, e.g. a de minimis benefit; still part of gross pay.'} />}
                            disabled={readOnly}
                            checked={field.value}
                            onChange={(ev) => field.onChange(ev.currentTarget.checked)}
                          />
                        )}
                      />
                    </Paper>
                  );
                })}
                {!readOnly && allowances.fields.length < 30 && (
                  <Group>
                    <Button size="xs" variant="default" onClick={() => allowances.append(blankAllowance('EARNING'))}>
                      Add allowance
                    </Button>
                  </Group>
                )}
              </Stack>
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="statutory">
            <Stack gap="md">
              <Section
                title="Government contributions"
                description="Taken every cut-off from the pay of employees paid in it, in payroll runs computed after saving. Each share is a percentage of basic pay (with leave pay) or of gross pay, or a fixed amount per cut-off. The employee's share is deducted from pay; the employer's is paid on top of it and counts in labor cost. Before tax: the employee's share lowers taxable income, as the law has it for SSS, PhilHealth and Pag-IBIG."
              >
                <Stack gap="sm">
                  {STATUTORY.map(([key, label]) => {
                    const se = e.statutory?.[key];
                    const enabled = form.watch(`statutory.${key}.enabled`);
                    const method = form.watch(`statutory.${key}.method`);
                    const unit = method === 'PERCENT' ? '%' : '₱ per cut-off';
                    return (
                      <Paper key={key} withBorder p="sm" bg="var(--mantine-color-gray-0)">
                        <Group justify="space-between" mb={enabled ? 'xs' : 0}>
                          <Text fw={600}>{label}</Text>
                          <Controller
                            control={form.control}
                            name={`statutory.${key}.enabled`}
                            render={({ field }) => (
                              <Switch label={field.value ? 'Deducted' : 'Off'} disabled={readOnly} checked={field.value} onChange={(ev) => field.onChange(ev.currentTarget.checked)} />
                            )}
                          />
                        </Group>
                        {enabled && (
                          <>
                            <SimpleGrid cols={{ base: 1, sm: 2, md: key === 'sss' ? 5 : 4 }} spacing="xs">
                              <Controller
                                control={form.control}
                                name={`statutory.${key}.method`}
                                render={({ field }) => (
                                  <Stack gap={4}>
                                    <Text size="sm" fw={500}>
                                      Computed as
                                    </Text>
                                    <SegmentedControl
                                      size="xs"
                                      disabled={readOnly}
                                      data={DeductionMethod.options.map((m) => ({ value: m, label: DEDUCTION_METHOD_LABELS[m] }))}
                                      value={field.value}
                                      onChange={field.onChange}
                                    />
                                  </Stack>
                                )}
                              />
                              {method === 'PERCENT' ? (
                                <Controller
                                  control={form.control}
                                  name={`statutory.${key}.percentOf`}
                                  render={({ field }) => (
                                    <Select
                                      label="Percentage of"
                                      readOnly={readOnly}
                                      allowDeselect={false}
                                      data={DeductionBase.options.map((b) => ({ value: b, label: DEDUCTION_BASE_LABELS[b] }))}
                                      value={field.value}
                                      onChange={field.onChange}
                                    />
                                  )}
                                />
                              ) : (
                                <div />
                              )}
                              <TextInput
                                label={`Employee share (${unit})`}
                                placeholder={method === 'PERCENT' ? 'e.g. 5' : 'e.g. 100.00'}
                                readOnly={readOnly}
                                {...form.register(`statutory.${key}.employee`)}
                                error={se?.employee?.message}
                              />
                              <TextInput
                                label={`Employer share (${unit})`}
                                placeholder={method === 'PERCENT' ? 'e.g. 10' : 'e.g. 100.00'}
                                readOnly={readOnly}
                                {...form.register(`statutory.${key}.employer`)}
                                error={se?.employer?.message}
                              />
                              {key === 'sss' && (
                                <TextInput
                                  label={<InfoLabel label="EC (₱ per cut-off)" info="Employees' Compensation, paid by the employer with the SSS employer share. Blank or 0: none." />}
                                  placeholder="e.g. 5.00"
                                  readOnly={readOnly}
                                  {...form.register('statutory.sss.ec')}
                                  error={e.statutory?.sss?.ec?.message}
                                />
                              )}
                            </SimpleGrid>
                            <Controller
                              control={form.control}
                              name={`statutory.${key}.beforeTax`}
                              render={({ field }) => (
                                <Switch
                                  mt="sm"
                                  label={
                                    <InfoLabel
                                      label={field.value ? 'Before tax' : 'After tax'}
                                      info={field.value ? "The employee's share lowers taxable income." : "Taken from pay after withholding tax; taxable income isn't lowered."}
                                    />
                                  }
                                  disabled={readOnly}
                                  checked={field.value}
                                  onChange={(ev) => field.onChange(ev.currentTarget.checked)}
                                />
                              )}
                            />
                          </>
                        )}
                      </Paper>
                    );
                  })}
                </Stack>
              </Section>

              <Section
                title="Other deductions"
                description="Taken off the pay of employees paid in the cut-off, e.g. a cash bond, in payroll runs computed after saving, and printed on their payslips. A fixed amount is taken per cut-off or per day worked; a percentage of basic or gross pay is taken per cut-off. Before tax: it lowers taxable income."
              >
                <Stack gap="sm">
                  {allowances.fields.map((f, i) => {
                    if (form.watch(`allowances.${i}.kind`) !== 'DEDUCTION') return null;
                    const ae = e.allowances?.[i];
                    const method = form.watch(`allowances.${i}.method`);
                    return (
                      <Paper key={f.id} withBorder p="sm" bg="var(--mantine-color-gray-0)">
                        <Group gap="xs" align="flex-start" wrap="nowrap">
                          <SimpleGrid cols={{ base: 1, sm: 3, md: 5 }} spacing="xs" style={{ flex: 1 }}>
                            <TextInput label="Name" placeholder="e.g. Cash bond" readOnly={readOnly} {...form.register(`allowances.${i}.name`)} error={ae?.name?.message} />
                            <Controller
                              control={form.control}
                              name={`allowances.${i}.method`}
                              render={({ field }) => (
                                <Stack gap={4}>
                                  <Text size="sm" fw={500}>
                                    Computed as
                                  </Text>
                                  <SegmentedControl
                                    size="xs"
                                    disabled={readOnly}
                                    data={DeductionMethod.options.map((m) => ({ value: m, label: DEDUCTION_METHOD_LABELS[m] }))}
                                    value={field.value ?? 'FIXED'}
                                    onChange={(v) => {
                                      field.onChange(v);
                                      if (v === 'PERCENT') form.setValue(`allowances.${i}.basis`, 'PER_CUTOFF', { shouldDirty: true });
                                    }}
                                  />
                                </Stack>
                              )}
                            />
                            <TextInput
                              label={method === 'PERCENT' ? 'Percent (%)' : 'Amount'}
                              placeholder={method === 'PERCENT' ? 'e.g. 2' : 'e.g. 50.00'}
                              readOnly={readOnly}
                              {...form.register(`allowances.${i}.amount`)}
                              error={ae?.amount?.message}
                            />
                            {method === 'PERCENT' ? (
                              <Controller
                                control={form.control}
                                name={`allowances.${i}.percentOf`}
                                render={({ field }) => (
                                  <Select
                                    label="Percentage of"
                                    readOnly={readOnly}
                                    allowDeselect={false}
                                    data={DeductionBase.options.map((b) => ({ value: b, label: DEDUCTION_BASE_LABELS[b] }))}
                                    value={field.value ?? 'GROSS'}
                                    onChange={field.onChange}
                                  />
                                )}
                              />
                            ) : (
                              <Controller
                                control={form.control}
                                name={`allowances.${i}.basis`}
                                render={({ field }) => (
                                  <Select
                                    label="Taken"
                                    readOnly={readOnly}
                                    allowDeselect={false}
                                    data={DEDUCTION_BASES.map((b) => ({ value: b, label: ALLOWANCE_BASIS_LABELS[b] }))}
                                    value={field.value}
                                    onChange={field.onChange}
                                  />
                                )}
                              />
                            )}
                            {scopeSelect(i, 'Taken from')}
                          </SimpleGrid>
                          {!readOnly && (
                            <ActionIcon variant="subtle" color="red" mt={28} aria-label="Remove" onClick={() => allowances.remove(i)}>
                              ✕
                            </ActionIcon>
                          )}
                        </Group>
                        {scopeIds(i)}
                        <Controller
                          control={form.control}
                          name={`allowances.${i}.beforeTax`}
                          render={({ field }) => (
                            <Switch
                              mt="sm"
                              label={
                                <InfoLabel
                                  label={field.value ? 'Before tax' : 'After tax'}
                                  info={field.value ? 'Lowers taxable income.' : "Taken from pay after withholding tax; taxable income isn't lowered."}
                                />
                              }
                              disabled={readOnly}
                              checked={field.value ?? false}
                              onChange={(ev) => field.onChange(ev.currentTarget.checked)}
                            />
                          )}
                        />
                      </Paper>
                    );
                  })}
                  {!readOnly && allowances.fields.length < 30 && (
                    <Group>
                      <Button size="xs" variant="default" onClick={() => allowances.append(blankAllowance('DEDUCTION'))}>
                        Add deduction
                      </Button>
                    </Group>
                  )}
                </Stack>
              </Section>
            </Stack>
          </Tabs.Panel>

          <Tabs.Panel value="shifts">
            <Section
              title="Shifts"
              description="Offered in the DTR template's Shift Schedule, each also as a reliever shift, and numbered in this order on the DTR review. A day's hours are counted from the shift's start. An unpaid break is left out of the hours, halfway through the regular hours: 9:00 AM - 6:00 PM with a 60-minute break pays 8 hours. A code is optional. With no shifts here, the template offers Day and Night."
            >
              <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xs">
                {shifts.fields.map((f, i) => (
                  <Group key={f.id} gap={6} align="flex-start" wrap="nowrap">
                    <Text size="sm" c="dimmed" w={28} ta="right" mt={6}>
                      {i + 1}.
                    </Text>
                    <TextInput
                      w={80}
                      aria-label="Code"
                      placeholder="Code"
                      maxLength={20}
                      readOnly={readOnly}
                      {...form.register(`shifts.${i}.code`)}
                      error={e.shifts?.[i]?.code?.message}
                    />
                    <TimeInput style={{ flex: 1 }} aria-label="Starts" readOnly={readOnly} {...form.register(`shifts.${i}.start`)} error={e.shifts?.[i]?.start?.message} />
                    <Text size="sm" mt={6}>
                      –
                    </Text>
                    <TimeInput style={{ flex: 1 }} aria-label="Ends" readOnly={readOnly} {...form.register(`shifts.${i}.end`)} error={e.shifts?.[i]?.end?.message} />
                    <Controller
                      control={form.control}
                      name={`shifts.${i}.breakMinutes`}
                      render={({ field, fieldState }) => (
                        <NumberInput
                          w={110}
                          aria-label="Unpaid break"
                          suffix=" min break"
                          min={0}
                          max={240}
                          allowDecimal={false}
                          readOnly={readOnly}
                          // Shown as 0 rather than blank: from blank, the arrows step to 0 and would stay blank.
                          value={field.value ?? 0}
                          onChange={(v) => field.onChange(Number(v) || 0)}
                          error={fieldState.error?.message}
                        />
                      )}
                    />
                    {!readOnly && (
                      <ActionIcon variant="subtle" color="red" mt={6} aria-label="Remove" onClick={() => shifts.remove(i)}>
                        ✕
                      </ActionIcon>
                    )}
                  </Group>
                ))}
              </SimpleGrid>
              {(e.shifts?.root?.message ?? e.shifts?.message) && (
                <Text size="xs" c="red" mt={4}>
                  {e.shifts?.root?.message ?? e.shifts?.message}
                </Text>
              )}
              {!readOnly && (
                <>
                  <Group gap="xs" mt="xs">
                    <Button size="xs" variant="default" onClick={() => shifts.append({ start: '06:00', end: '18:00', breakMinutes: 0 })}>
                      Add shift
                    </Button>
                    <Button size="xs" variant="default" onClick={() => setRangeOpen(true)} disabled={rangeOpen}>
                      Add range
                    </Button>
                    {shifts.fields.length > 0 && (
                      <Button size="xs" variant="subtle" color="red" onClick={() => shifts.remove()}>
                        Remove all
                      </Button>
                    )}
                  </Group>
                  {rangeOpen && <ShiftRangeForm onAdd={addShifts} onCancel={() => setRangeOpen(false)} />}
                </>
              )}
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="billing">
            <Section title="Billing">
              <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
                <TextInput label={<InfoLabel label="VAT rate on agency fee" info="e.g. 0.12" />} readOnly={readOnly} {...form.register('billing.vatRate')} error={e.billing?.vatRate?.message} />
                <TextInput label={<InfoLabel label="Statement number prefix" info="e.g. SOA → SOA-2026-0001" />} readOnly={readOnly} {...form.register('billing.statementPrefix')} error={e.billing?.statementPrefix?.message} />
              </SimpleGrid>
              <Text fw={600} size="sm" mt="md">
                Deductions
              </Text>
              <Text size="xs" c="dimmed" mb="xs">
                Taken off the total of every draft statement, e.g. 2% EWT: rate 0.02 of the agency fee. Issued statements keep the deductions they were issued with.
              </Text>
              <Stack gap="xs">
                {deductions.fields.map((f, i) => (
                  <Group key={f.id} gap="xs" align="flex-start" wrap="nowrap">
                    <TextInput placeholder="Name, e.g. 2% EWT" style={{ flex: 1 }} readOnly={readOnly} {...form.register(`billing.deductions.${i}.name`)} error={e.billing?.deductions?.[i]?.name?.message} />
                    <TextInput placeholder="Rate, e.g. 0.02" w={130} readOnly={readOnly} {...form.register(`billing.deductions.${i}.rate`)} error={e.billing?.deductions?.[i]?.rate?.message} />
                    <Controller
                      control={form.control}
                      name={`billing.deductions.${i}.base`}
                      render={({ field }) => (
                        <Select
                          w={190}
                          aria-label="Of"
                          readOnly={readOnly}
                          allowDeselect={false}
                          data={BillingDeductionBase.options.map((b) => ({ value: b, label: `of ${BILLING_DEDUCTION_BASE_LABELS[b].toLowerCase()}` }))}
                          value={field.value}
                          onChange={field.onChange}
                        />
                      )}
                    />
                    {!readOnly && (
                      <ActionIcon variant="subtle" color="red" mt={6} aria-label="Remove" onClick={() => deductions.remove(i)}>
                        ✕
                      </ActionIcon>
                    )}
                  </Group>
                ))}
                {!readOnly && deductions.fields.length < 20 && (
                  <Group>
                    <Button size="xs" variant="default" onClick={() => deductions.append({ name: '', rate: '', base: 'AGENCY_FEE' })}>
                      Add deduction
                    </Button>
                  </Group>
                )}
              </Stack>
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="signatories">
            <Section title="Signatories" description="Printed at the bottom of payroll registers and billing statements, in this order.">
              <Stack gap="xs">
                {signatories.fields.map((f, i) => (
                  <Group key={f.id} gap="xs" align="flex-start" wrap="nowrap">
                    <TextInput placeholder="Name" style={{ flex: 1 }} readOnly={readOnly} {...form.register(`signatories.${i}.name`)} error={e.signatories?.[i]?.name?.message} />
                    <TextInput placeholder="Position" style={{ flex: 1 }} readOnly={readOnly} {...form.register(`signatories.${i}.position`)} />
                    {!readOnly && (
                      <ActionIcon variant="subtle" color="red" mt={6} aria-label="Remove" onClick={() => signatories.remove(i)}>
                        ✕
                      </ActionIcon>
                    )}
                  </Group>
                ))}
                {!readOnly && signatories.fields.length < 5 && (
                  <Group>
                    <Button size="xs" variant="default" onClick={() => signatories.append({ name: '', position: '' })}>
                      Add signatory
                    </Button>
                  </Group>
                )}
              </Stack>
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="loanTypes">
            <Section
              title="Loan types"
              description="Offered for each agency when adding an employee's loan. A loan keeps the type it was entered with when the type is renamed or removed here."
            >
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="lg">
                {GovAgency.options.map((agency) => (
                  <Stack key={agency} gap="xs">
                    <Text fw={600} size="sm">
                      {GOV_AGENCY_LABELS[agency]}
                    </Text>
                    {loanTypes.fields.map(
                      (f, i) =>
                        f.agency === agency && (
                          <Group key={f.id} gap="xs" align="flex-start" wrap="nowrap">
                            <TextInput
                              placeholder="e.g. Salary loan"
                              style={{ flex: 1 }}
                              readOnly={readOnly}
                              {...form.register(`loanTypes.${i}.name`)}
                              error={e.loanTypes?.[i]?.name?.message}
                            />
                            {!readOnly && (
                              <ActionIcon variant="subtle" color="red" mt={6} aria-label="Remove" onClick={() => loanTypes.remove(i)}>
                                ✕
                              </ActionIcon>
                            )}
                          </Group>
                        ),
                    )}
                    {!readOnly && (
                      <Group>
                        <Button size="xs" variant="default" onClick={() => loanTypes.append({ agency, name: '' })}>
                          Add {GOV_AGENCY_LABELS[agency]} loan type
                        </Button>
                      </Group>
                    )}
                  </Stack>
                ))}
              </SimpleGrid>
            </Section>
          </Tabs.Panel>

          <Tabs.Panel value="leaveCodes">
            <Section
              title="Leave codes"
              description="Listed on the Timesheet under the BU/Branch Codes: a day entered in a code's row files that leave type for the day, pending review. Sick and vacation leave follow the employee's group (guards unpaid, head office from credits)."
            >
              <Stack gap="xs">
                {leaveCodes.fields.map((f, i) => (
                  <Group key={f.id} gap="xs" align="flex-start" wrap="nowrap">
                    <TextInput w={110} placeholder="e.g. VL" readOnly={readOnly} {...form.register(`leaveCodes.${i}.code`)} error={e.leaveCodes?.[i]?.code?.message} />
                    <TextInput style={{ flex: 1 }} placeholder="e.g. Vacation leave" readOnly={readOnly} {...form.register(`leaveCodes.${i}.name`)} error={e.leaveCodes?.[i]?.name?.message} />
                    <Controller
                      control={form.control}
                      name={`leaveCodes.${i}.type`}
                      render={({ field }) => (
                        <Select
                          w={190}
                          readOnly={readOnly}
                          allowDeselect={false}
                          aria-label="Leave type"
                          data={LeaveType.options.map((t) => ({ value: t, label: LEAVE_TYPE_LABELS[t] }))}
                          value={field.value}
                          onChange={field.onChange}
                        />
                      )}
                    />
                    {!readOnly && (
                      <ActionIcon variant="subtle" color="red" mt={6} aria-label="Remove" onClick={() => leaveCodes.remove(i)}>
                        ✕
                      </ActionIcon>
                    )}
                  </Group>
                ))}
                {!readOnly && (
                  <Group>
                    <Button size="xs" variant="default" onClick={() => leaveCodes.append({ code: '', name: '', type: 'OTHER' })}>
                      Add leave code
                    </Button>
                  </Group>
                )}
              </Stack>
            </Section>
          </Tabs.Panel>
        </Tabs>
      </Stack>
    </form>
  );
}

export function SettingsPage() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  return (
    settings.data ? (
      <SettingsForm settings={settings.data} />
    ) : (
      <>
        <Title order={3} mb="md">
          Settings
        </Title>
        <Loader />
      </>
    )
  );
}
