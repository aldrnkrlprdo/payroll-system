import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Anchor, Button, Grid, Group, Loader, Paper, Select, SimpleGrid, Stack, Tabs, Text, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { daysPerCutoff, monthlyToDaily, EMPLOYEE_GROUP_LABELS, EMPLOYMENT_STATUS_LABELS, EmployeeGroup, EmployeeInput, type Settings, EmploymentStatus, MARITAL_STATUS_LABELS, MaritalStatus, RATE_TYPE_LABELS, RateType, TAX_STATUS_CODES } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Controller, useForm, type Control, type FieldPath } from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { z } from 'zod';
import { api, post, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifySaved } from '../../lib/forms';
import { peso, positionOptions, useReference } from '../../lib/reference';
import type { Employee } from './api';
import { HistoryPanel } from './HistoryPanel';
import { AllowancesPanel } from './AllowancesPanel';
import { DeductionsPanel } from './DeductionsPanel';
import { LoansPanel } from './LoansPanel';
import { StatusBadge } from './StatusBadge';
import { DailyRateCalculator } from '../../components/DailyRateCalculator';
import { InfoLabel } from '../../components/InfoLabel';

type FormValues = z.input<typeof EmployeeInput>;
type Output = z.output<typeof EmployeeInput>;

const EMPTY: FormValues = {
  employeeNo: '',
  lastName: '',
  firstName: '',
  middleName: '',
  suffix: '',
  taxStatus: null,
  maritalStatus: null,
  dateOfBirth: null,
  bankAccount: '',
  tin: '',
  sssNo: '',
  philhealthNo: '',
  pagibigNo: '',
  licenseNo: '',
  licenseExpiry: null,
  dateHired: null,
  positionId: 0,
  detachmentId: null,
  status: 'NEWLY_HIRED',
  statusEffectiveDate: null,
  payFrequency: 'SEMI_MONTHLY',
  group: 'GUARD',
  vlCredits: '',
  slCredits: '',
  rateType: 'AREA_MINIMUM',
  dailyRate: '',
  monthlyRate: '',
};

function toFormValues(e: Employee): FormValues {
  return {
    employeeNo: e.employeeNo ?? '',
    lastName: e.lastName,
    firstName: e.firstName,
    middleName: e.middleName ?? '',
    suffix: e.suffix ?? '',
    taxStatus: (e.taxStatus as FormValues['taxStatus']) ?? null,
    maritalStatus: e.maritalStatus,
    dateOfBirth: e.dateOfBirth,
    bankAccount: e.bankAccount ?? '',
    tin: e.tin ?? '',
    sssNo: e.sssNo ?? '',
    philhealthNo: e.philhealthNo ?? '',
    pagibigNo: e.pagibigNo ?? '',
    licenseNo: e.licenseNo ?? '',
    licenseExpiry: e.licenseExpiry,
    dateHired: e.dateHired,
    positionId: e.position.id,
    detachmentId: e.detachment?.id ?? null,
    status: e.status,
    statusEffectiveDate: e.statusEffectiveDate,
    payFrequency: e.payFrequency,
    group: e.group,
    vlCredits: e.vlCredits ?? '',
    slCredits: e.slCredits ?? '',
    rateType: e.rate?.rateType ?? 'AREA_MINIMUM',
    dailyRate: e.rate?.dailyRate ?? '',
    monthlyRate: e.rate?.monthlyRate ?? '',
  };
}

/** A field label with its note behind an "i" icon, e.g. "Detachment (i)" → "Minimum wage ₱600.00/day". */
function withNote(label: string, note?: string, required = false) {
  return (
    <InfoLabel
      label={
        <>
          {label}
          {required && <span style={{ color: 'var(--mantine-color-error)' }}> *</span>}
        </>
      }
      info={note}
    />
  );
}

function DateField({ control, name, label }: { control: Control<FormValues>; name: FieldPath<FormValues>; label: string }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <DateInput
          label={label}
          valueFormat="DD MMM YYYY"
          clearable
          value={(field.value as string | null) || null}
          onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : null)}
          onBlur={field.onBlur}
          error={fieldState.error?.message}
        />
      )}
    />
  );
}

export function EmployeeFormPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const readOnly = !can('employees.write');
  const reference = useReference();

  const employee = useQuery({
    queryKey: ['employee', id],
    queryFn: () => api<Employee>(`/employees/${id}`),
    enabled: !isNew,
  });

  const form = useForm<FormValues, unknown, Output>({ resolver: zodResolver(EmployeeInput), defaultValues: EMPTY });
  const { register, control, handleSubmit, reset, watch, setError, formState } = form;
  const errors = formState.errors;

  useEffect(() => {
    if (employee.data) reset(toFormValues(employee.data));
  }, [employee.data, reset]);

  const save = useMutation({
    mutationFn: (values: Output) => (isNew ? post<Employee>('/employees', values) : put<Employee>(`/employees/${id}`, values)),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['employees'] });
      queryClient.setQueryData(['employee', String(saved.id)], saved);
      notifySaved(isNew ? 'Employee created' : 'Employee updated');
      if (isNew) navigate(`/employees/${saved.id}`, { replace: true });
    },
    onError: (err) => handleSaveError(err, setError),
  });

  // Hooks before the early returns below, so every render calls the same hooks.
  const group = watch('group');
  // The head office VL/SL credits in Settings.
  const settingsCredits = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<Settings>('/settings'),
  });

  if (!isNew && employee.isPending) return <Loader />;
  if (!isNew && employee.isError) return <Alert color="red">{employee.error.message}</Alert>;

  const rateType = watch('rateType');
  // A monthly salary's daily rate divides it by the days a month in Settings (26 by default).
  const daysPerMonth = settingsCredits.data?.payroll.headOfficeDaysPerMonth ?? 26;
  const detachmentId = watch('detachmentId');
  const detachment = reference.data?.detachments.find((d) => d.id === detachmentId);
  const e = employee.data;

  const formBody = (
    <form onSubmit={handleSubmit((v) => save.mutate(v))} noValidate>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
        <Stack>
          <Paper withBorder>
            <div className="form-section__head">
              PERSONAL INFORMATION
            </div>
            <SimpleGrid cols={{ base: 1, sm: 2 }} p="md" spacing="md" verticalSpacing="xs">
              <TextInput label="Last name" withAsterisk {...register('lastName')} error={errors.lastName?.message} />
              <TextInput label={withNote('Bank account', '12-digit BOC account, for the BOC payroll file')} {...register('bankAccount')} error={errors.bankAccount?.message} />
              <TextInput label="First name" withAsterisk {...register('firstName')} error={errors.firstName?.message} />
              <TextInput label="TIN number" placeholder="000-000-000" {...register('tin')} error={errors.tin?.message} />
              <Grid gutter="xs">
                <Grid.Col span={8}>
                  <TextInput label="Middle name" {...register('middleName')} error={errors.middleName?.message} />
                </Grid.Col>
                <Grid.Col span={4}>
                  <TextInput label="Suffix" placeholder="JR." {...register('suffix')} error={errors.suffix?.message} />
                </Grid.Col>
              </Grid>
              <TextInput label="SSS number" placeholder="00-0000000-0" {...register('sssNo')} error={errors.sssNo?.message} />
              <TextInput label="Employee ID" {...register('employeeNo')} error={errors.employeeNo?.message} />
              <TextInput label="PhilHealth number" {...register('philhealthNo')} error={errors.philhealthNo?.message} />
              <Controller
                control={control}
                name="taxStatus"
                render={({ field, fieldState }) => (
                  <Select
                    label={<InfoLabel label="Tax status" info="Legacy code from the masterfile (H, M2, …)" />}
                    clearable
                    data={[...TAX_STATUS_CODES]}
                    value={field.value ?? null}
                    onChange={field.onChange}
                    error={fieldState.error?.message}
                  />
                )}
              />
              <TextInput label="Pag-IBIG number" {...register('pagibigNo')} error={errors.pagibigNo?.message} />
              <DateField control={control} name="dateOfBirth" label="Date of birth" />
              <TextInput label="License number" {...register('licenseNo')} error={errors.licenseNo?.message} />
              <Controller
                control={control}
                name="maritalStatus"
                render={({ field, fieldState }) => (
                  <Select
                    label={<InfoLabel label="Marital status" info="A single parent has no PhilHealth employee share and no withholding tax deducted from their pay." />}
                    clearable
                    data={MaritalStatus.options.map((m) => ({ value: m, label: MARITAL_STATUS_LABELS[m] }))}
                    value={field.value ?? null}
                    onChange={field.onChange}
                    error={fieldState.error?.message}
                  />
                )}
              />
            </SimpleGrid>
            {e?.sensitiveMasked && (
              <Text size="xs" c="dimmed" px="md" pb="sm">
                Government IDs and bank details are hidden for your role.
              </Text>
            )}
          </Paper>

          <Paper withBorder>
            <div className="form-section__head">
              EMPLOYMENT INFORMATION
            </div>
            {group === 'HEAD_OFFICE' && (
              <Alert color="indigo" py={6} variant="light" mx="md" mt="md">
                <Text size="sm">
                  Paid by DTR on a {daysPerMonth}-day month: with a Monthly salary rate, the daily rate is the salary ÷ {daysPerMonth}. VL and SL are paid
                  from the VL and SL credits below; no SIL. Only the executives in Settings → Payroll are paid {daysPerMonth} days a month (
                  {daysPerCutoff(daysPerMonth, watch('payFrequency') ?? 'SEMI_MONTHLY')} per cut-off) without DTR.
                </Text>
              </Alert>
            )}
            <SimpleGrid cols={{ base: 1, sm: 2 }} p="md" spacing="md" verticalSpacing="xs">
              <DateField control={control} name="dateHired" label="Date hired" />
              <Controller
                control={control}
                name="positionId"
                render={({ field, fieldState }) => (
                  <Select
                    label="Position"
                    withAsterisk
                    searchable
                    data={positionOptions(reference.data?.positions ?? [])}
                    value={field.value ? String(field.value) : null}
                    onChange={(v) => field.onChange(v ? Number(v) : 0)}
                    error={fieldState.error ? 'Select a position' : undefined}
                  />
                )}
              />
              <Controller
                control={control}
                name="detachmentId"
                render={({ field, fieldState }) => (
                  <Select
                    label={withNote('Detachment', detachment ? `Minimum wage ${peso(detachment.minimumWage)}/day` : 'Not deployed')}
                    searchable
                    clearable
                    data={(reference.data?.detachments ?? []).map((d) => ({ value: String(d.id), label: `${d.name} (${d.client.code})` }))}
                    value={field.value ? String(field.value) : null}
                    onChange={(v) => field.onChange(v ? Number(v) : null)}
                    error={fieldState.error?.message}
                  />
                )}
              />
              <Group grow align="flex-start">
                <Controller
                  control={control}
                  name="status"
                  render={({ field }) => (
                    <Select
                      label="Status"
                      withAsterisk
                      allowDeselect={false}
                      data={EmploymentStatus.options.map((s) => ({ value: s, label: EMPLOYMENT_STATUS_LABELS[s] }))}
                      value={field.value}
                      onChange={field.onChange}
                    />
                  )}
                />
                <DateField control={control} name="statusEffectiveDate" label="Effectivity" />
              </Group>
              <Controller
                control={control}
                name="payFrequency"
                render={({ field }) => (
                  <Select
                    label="Payroll frequency"
                    allowDeselect={false}
                    data={[
                      { value: 'SEMI_MONTHLY', label: 'Semi-monthly' },
                      { value: 'WEEKLY', label: 'Weekly' },
                      { value: 'MONTHLY', label: 'Monthly' },
                    ]}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
              <Controller
                control={control}
                name="group"
                render={({ field }) => (
                  <Select
                    label={withNote(
                      'Employee group',
                      'Guards: sick and vacation leave is no work, no pay, and lowers their SIL. Head office: sick and vacation leave is paid from their yearly credits (unpaid beyond them), and no SIL.',
                    )}
                    allowDeselect={false}
                    data={EmployeeGroup.options.map((g) => ({ value: g, label: EMPLOYEE_GROUP_LABELS[g] }))}
                    value={field.value ?? 'GUARD'}
                    onChange={field.onChange}
                  />
                )}
              />
              {group === 'HEAD_OFFICE' && (
                <Group grow align="flex-start">
                  <TextInput
                    label={withNote('VL credits a year', 'Empty takes the number in Settings')}
                    placeholder={settingsCredits.data ? `${settingsCredits.data.payroll.vlCreditsPerYear} (Settings)` : 'As in Settings'}
                    {...register('vlCredits')}
                    error={errors.vlCredits?.message}
                  />
                  <TextInput
                    label={withNote('SL credits a year', 'Empty takes the number in Settings')}
                    placeholder={settingsCredits.data ? `${settingsCredits.data.payroll.slCreditsPerYear} (Settings)` : 'As in Settings'}
                    {...register('slCredits')}
                    error={errors.slCredits?.message}
                  />
                </Group>
              )}
              <DateField control={control} name="licenseExpiry" label="License expiry date" />
              <Controller
                control={control}
                name="rateType"
                render={({ field }) => (
                  <Select
                    label="Rate wage"
                    allowDeselect={false}
                    data={RateType.options.map((t) => ({ value: t, label: RATE_TYPE_LABELS[t] }))}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
              {rateType === 'MONTHLY' ? (
                <>
                  <TextInput
                    label={withNote('Monthly salary (₱)', `Paid per day of DTR at this ÷ ${daysPerMonth}, the days a month in Settings → Payroll`, true)}
                    placeholder="26000.00"
                    readOnly={readOnly}
                    {...register('monthlyRate')}
                    error={errors.monthlyRate?.message}
                  />
                  <DailyRateCalculator
                    dailyLabel={`Daily rate (₱, ÷ ${daysPerMonth})`}
                    daily={Number(watch('monthlyRate')) > 0 ? monthlyToDaily(Number(watch('monthlyRate')), daysPerMonth).toFixed(2) : ''}
                    placeholder="Monthly ÷ days"
                    disabled
                  />
                </>
              ) : rateType !== 'AREA_MINIMUM' ? (
                <Controller
                  control={control}
                  name="dailyRate"
                  render={({ field, fieldState }) => (
                    <DailyRateCalculator
                      dailyLabel={withNote(
                        'Daily rate (₱)',
                        detachment?.minimumWage ? `The detachment's minimum wage is ${peso(detachment.minimumWage)}; payroll flags a rate below it` : undefined,
                        true,
                      )}
                      daily={field.value}
                      onDailyChange={field.onChange}
                      dailyError={fieldState.error?.message}
                      readOnly={readOnly}
                    />
                  )}
                />
              ) : (
                <DailyRateCalculator dailyLabel="Daily rate (₱)" daily={detachment?.minimumWage} placeholder="Set by the detachment" disabled />
              )}
            </SimpleGrid>
          </Paper>
        </Stack>
      </fieldset>

      {!readOnly && (
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => reset(e ? toFormValues(e) : EMPTY)} disabled={!formState.isDirty}>
            Clear
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </Group>
      )}
    </form>
  );

  return (
    <>
      <Anchor component={Link} to="/employees" size="sm">
        ← Employees
      </Anchor>
      <Group justify="space-between" mt={4} mb="md">
        <Title order={3}>{isNew ? 'New employee' : e?.fullName}</Title>
        {e && <StatusBadge status={e.status} />}
      </Group>

      {isNew ? (
        formBody
      ) : (
        <Tabs defaultValue="profile" keepMounted={false}>
          <Tabs.List mb="md">
            <Tabs.Tab value="profile">Profile</Tabs.Tab>
            <Tabs.Tab value="loans">Loans</Tabs.Tab>
            <Tabs.Tab value="allowances">Allowances</Tabs.Tab>
            <Tabs.Tab value="deductions">Deductions</Tabs.Tab>
            <Tabs.Tab value="history">Rate and deployment history</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="profile">{formBody}</Tabs.Panel>
          <Tabs.Panel value="loans">
            <LoansPanel employeeId={Number(id)} readOnly={readOnly} />
          </Tabs.Panel>
          <Tabs.Panel value="allowances">{e && <AllowancesPanel employee={e} readOnly={readOnly} />}</Tabs.Panel>
          <Tabs.Panel value="deductions">{e && <DeductionsPanel employee={e} readOnly={readOnly} />}</Tabs.Panel>
          <Tabs.Panel value="history">
            <HistoryPanel employeeId={Number(id)} />
          </Tabs.Panel>
        </Tabs>
      )}
    </>
  );
}
