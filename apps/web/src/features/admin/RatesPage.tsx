import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Anchor, Badge, Button, Group, Modal, MultiSelect, Paper, SegmentedControl, Select, SimpleGrid, Stack, Table, Tabs, Text, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import {
  DAY_TYPE_LABELS,
  HOLIDAY_TYPE_LABELS,
  HolidayInput,
  HolidayType,
  MinimumWageInput,
  MinimumWageUpdateInput,
  type DayType,
  type PayFrequency,
} from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Controller, useForm, type Control, type FieldValues, type Resolver } from 'react-hook-form';
import { Link } from 'react-router-dom';
import type { z, ZodType } from 'zod';
import { DetachmentsSelect } from '../../components/DetachmentsSelect';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { displayDate, peso, useReference } from '../../lib/reference';
import { DailyRateCalculator } from '../../components/DailyRateCalculator';
import { InfoLabel } from '../../components/InfoLabel';

interface Rates {
  sss: { effectiveFrom: string | null; rows: Array<{ rangeFrom: string; rangeTo: string | null; msc: string; ee: string; er: string; ec: string }> };
  tax: { effectiveFrom: string | null; rows: Array<{ frequency: PayFrequency; rangeFrom: string; baseTax: string; rate: string }> };
  payRules: { effectiveFrom: string | null; ndRate: string | null; rows: Array<{ dayType: DayType; dayMultiplier: string; otMultiplier: string }> };
  philhealth: Array<{ id: number; effectiveFrom: string; effectiveTo: string | null; premiumRate: string; eeShare: string; floor: string; ceiling: string }>;
  pagibig: Array<{ id: number; effectiveFrom: string; effectiveTo: string | null; lowThreshold: string; eeRateLow: string; eeRateHigh: string; erRate: string; maxFundSalary: string }>;
  minimumWages: Array<{ id: number; detachmentId: number; detachment: string; client: string; dailyRate: string; wageOrder: string | null; effectiveFrom: string; effectiveTo: string | null }>;
}

interface Holiday {
  id: number;
  date: string;
  name: string;
  type: HolidayType;
  /** None for a national holiday. */
  detachments: Array<{ id: number; name: string }>;
}

const pct = (v: string) => `${(Number(v) * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
const since = (from: string, to: string | null) => (to ? `${displayDate(from)} – ${displayDate(to)}` : `since ${displayDate(from)}`);

/**
 * A small form for one effective-dated rate: text inputs for the fields, a date input for effectiveFrom.
 * With editId it corrects that rate instead of adding one.
 */
function RateForm({
  schema,
  fields,
  defaults,
  url,
  editId,
  onDone,
  extra,
}: {
  schema: ZodType;
  fields: Array<[string, string]>;
  defaults: FieldValues;
  url: string;
  editId?: number;
  onDone: () => void;
  extra?: (control: Control<FieldValues>) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const form = useForm<FieldValues>({ resolver: zodResolver(schema as never) as Resolver<FieldValues>, defaultValues: defaults });
  const save = useMutation({
    mutationFn: (v: FieldValues) => (editId ? put(`${url}/${editId}`, v) : post(url, v)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rates'] });
      queryClient.invalidateQueries({ queryKey: ['reference'] });
      notifySaved(editId ? 'Rate updated' : 'Rate added; the previous one now ends the day before');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const errors = form.formState.errors as Record<string, { message?: string } | undefined>;
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        {extra?.(form.control)}
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          {fields.map(([name, label]) => (
            <TextInput key={name} label={label} withAsterisk={name !== 'wageOrder'} {...form.register(name)} error={errors[name]?.message} />
          ))}
          <Controller
            control={form.control}
            name="effectiveFrom"
            render={({ field, fieldState }) => (
              <DateInput label="Effective from" withAsterisk valueFormat="DD MMM YYYY" value={(field.value as string) || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error ? 'Select the date' : undefined} />
            )}
          />
        </SimpleGrid>
        {editId && (
          <Text size="xs" c="dimmed">
            The rate before it ends the day before the new date. A rate that a finalized payroll used can't change; add a new rate instead.
          </Text>
        )}
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            {editId ? 'Save' : 'Add rate'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function HolidayForm({ holiday, onDone }: { holiday: Holiday | null; onDone: () => void }) {
  const queryClient = useQueryClient();
  type V = z.input<typeof HolidayInput>;
  const form = useForm<V>({
    resolver: zodResolver(HolidayInput),
    defaultValues: holiday
      ? { date: holiday.date, name: holiday.name, type: holiday.type, detachmentIds: holiday.detachments.map((d) => d.id) }
      : { date: '', name: '', type: 'REGULAR', detachmentIds: [] },
  });
  const save = useMutation({
    mutationFn: (v: V) => (holiday ? put(`/holidays/${holiday.id}`, v) : post('/holidays', v)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['holidays'] });
      notifySaved('Holiday saved. Recalculate the DTR hours of open periods it falls in.');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <Controller
          control={form.control}
          name="date"
          render={({ field, fieldState }) => (
            <DateInput label="Date" withAsterisk valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error ? 'Select the date' : undefined} />
          )}
        />
        <TextInput label="Name" withAsterisk {...form.register('name')} error={form.formState.errors.name?.message} />
        <Controller
          control={form.control}
          name="type"
          render={({ field }) => (
            <SegmentedControl data={HolidayType.options.map((t) => ({ value: t, label: HOLIDAY_TYPE_LABELS[t] }))} value={field.value} onChange={field.onChange} />
          )}
        />
        <Controller
          control={form.control}
          name="detachmentIds"
          render={({ field, fieldState }) => (
            <DetachmentsSelect
              label={<InfoLabel label="Detachments" info="The detachments that observe a local holiday. Leave empty for a national holiday." />}
              value={field.value ?? []}
              onChange={field.onChange}
              extra={holiday?.detachments}
              error={fieldState.error?.message}
            />
          )}
        />
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            Save holiday
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function HolidaysTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(String(thisYear));
  const [editing, setEditing] = useState<Holiday | null | undefined>(undefined);
  const holidays = useQuery({ queryKey: ['holidays', year], queryFn: () => api<Holiday[]>(`/holidays${qs({ year })}`) });
  const table = useTable(holidays.data, {
    date: (h) => h.date,
    name: (h) => h.name,
    type: (h) => HOLIDAY_TYPE_LABELS[h.type],
    observed: (h) => (h.detachments.length ? h.detachments.map((d) => d.name).join(', ') : 'National'),
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/holidays/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['holidays'] });
      notifySaved('Holiday deleted. Recalculate the DTR hours of open periods it fell in.');
    },
    onError: notifyError,
  });
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Select w={120} data={[thisYear - 1, thisYear, thisYear + 1].map(String)} value={year} onChange={(v) => v && setYear(v)} allowDeselect={false} />
        {canManage && <Button onClick={() => setEditing(null)}>Add holiday</Button>}
      </Group>
      <Alert color="blue" mb="sm">
        Holidays decide the day type of each DTR shift (and so its pay and billing rate). After adding or changing one, use Recalculate hours on the{' '}
        <Anchor component={Link} to="/dtr/review" inherit>
          DTR review
        </Anchor>{' '}
        page of any open period it falls in.
      </Alert>
      <Table verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <SortTh by="date" {...table.sortProps}>
              Date
            </SortTh>
            <SortTh by="name" {...table.sortProps}>
              Holiday
            </SortTh>
            <SortTh by="type" {...table.sortProps}>
              Type
            </SortTh>
            <SortTh by="observed" {...table.sortProps}>
              Observed at
            </SortTh>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {table.rows.map((h) => (
            <Table.Tr key={h.id}>
              <Table.Td>{displayDate(h.date)}</Table.Td>
              <Table.Td>{h.name}</Table.Td>
              <Table.Td>
                <Badge variant="light" color={h.type === 'REGULAR' ? 'red' : 'blue'}>
                  {HOLIDAY_TYPE_LABELS[h.type]}
                </Badge>
              </Table.Td>
              <Table.Td>{h.detachments.length ? h.detachments.map((d) => d.name).join(', ') : 'National'}</Table.Td>
              <Table.Td>
                {canManage && (
                  <RowActions
                    edit={{ label: 'Edit holiday', onClick: () => setEditing(h) }}
                    remove={{ label: 'Delete holiday', onClick: () => remove.mutate(h.id), confirm: { title: 'Delete holiday', message: `Delete ${h.name}?` } }}
                  />
                )}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
      <TablePager {...table.pagerProps} noun="holiday" />
      {holidays.data?.length === 0 && (
        <Text c="dimmed" ta="center" py="lg">
          No holidays entered for {year}. Every day counts as a regular day until they are.
        </Text>
      )}
      <Modal opened={editing !== undefined} onClose={() => setEditing(undefined)} title={editing ? 'Edit holiday' : 'Add holiday'}>
        {editing !== undefined && <HolidayForm holiday={editing} onDone={() => setEditing(undefined)} />}
      </Modal>
    </Paper>
  );
}

/** The rate form: adding a rate of a kind, or correcting `row`. */
type RateFormState = { kind: 'wage'; row?: Rates['minimumWages'][number] };
type RateKind = RateFormState['kind'];
const RATE_URLS: Record<RateKind, string> = { wage: '/rates/minimum-wages' };
const RATE_LABELS: Record<RateKind, string> = { wage: 'minimum wage' };

export function RatesPage() {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canManage = can('govTables.manage');
  const rates = useQuery({ queryKey: ['rates'], queryFn: () => api<Rates>('/rates') });
  const [rateForm, setRateForm] = useState<RateFormState | null>(null);
  const [frequency, setFrequency] = useState<PayFrequency>('SEMI_MONTHLY');
  const remove = useMutation({
    mutationFn: ({ kind, id }: { kind: RateKind; id: number }) => del(`${RATE_URLS[kind]}/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rates'] });
      queryClient.invalidateQueries({ queryKey: ['reference'] });
      notifySaved('Rate deleted');
    },
    onError: notifyError,
  });
  const r = rates.data;
  // "Effective" sorts by when a rate ends; the one in force has no end and sorts last.
  const wages = useTable(r?.minimumWages, {
    detachment: (w) => `${w.detachment} ${w.client}`,
    rate: (w) => Number(w.dailyRate),
    wageOrder: (w) => w.wageOrder,
    effective: (w) => w.effectiveTo ?? '9999-12-31',
  });
  const tax = useTable(r?.tax.rows.filter((b) => b.frequency === frequency), {
    over: (b) => Number(b.rangeFrom),
    base: (b) => Number(b.baseTax),
    rate: (b) => Number(b.rate),
  });
  const rules = useTable(r?.payRules.rows, {
    dayType: (p) => DAY_TYPE_LABELS[p.dayType],
    day: (p) => Number(p.dayMultiplier),
    ot: (p) => Number(p.dayMultiplier) * Number(p.otMultiplier),
  });
  const addButton = (kind: RateKind) =>
    canManage && (
      <Button size="xs" onClick={() => setRateForm({ kind })}>
        Add new rate
      </Button>
    );
  const actions = (edit: Required<RateFormState>, what: string) =>
    canManage && (
      <Table.Td>
        <RowActions
          edit={{ label: `Edit ${RATE_LABELS[edit.kind]}`, onClick: () => setRateForm(edit) }}
          remove={{
            label: `Delete ${RATE_LABELS[edit.kind]}`,
            onClick: () => remove.mutate({ kind: edit.kind, id: edit.row.id }),
            confirm: {
              title: `Delete ${RATE_LABELS[edit.kind]}`,
              message: `Delete ${what}, ${since(edit.row.effectiveFrom, edit.row.effectiveTo)}? The rate before it, if any, then applies over its dates. A rate that a finalized payroll used can't be deleted.`,
            },
          }}
        />
      </Table.Td>
    );

  return (
    <>
      <Title order={3} mb="md">
        Rates and holidays
      </Title>
      <Tabs defaultValue="holidays" keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="holidays">Holidays</Tabs.Tab>
          <Tabs.Tab value="wages">Minimum wages</Tabs.Tab>
          <Tabs.Tab value="tax">Withholding tax</Tabs.Tab>
          <Tabs.Tab value="rules">Premium pay</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="holidays">
          <HolidaysTab canManage={canManage} />
        </Tabs.Panel>

        <Tabs.Panel value="wages">
          <Paper withBorder p="md">
            <Group justify="space-between" mb="sm">
              <Text size="sm" c="dimmed">
                Daily minimum wage per detachment. Guards on the detachment minimum are paid the rate in force at the detachment they mainly worked at.
              </Text>
              {addButton('wage')}
            </Group>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="detachment" {...wages.sortProps}>
                    Detachment
                  </SortTh>
                  <SortTh by="rate" ta="right" {...wages.sortProps}>
                    Daily rate
                  </SortTh>
                  <SortTh by="wageOrder" {...wages.sortProps}>
                    Wage order
                  </SortTh>
                  <SortTh by="effective" {...wages.sortProps}>
                    Effective
                  </SortTh>
                  {canManage && <Table.Th />}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {wages.rows.map((w) => (
                  <Table.Tr key={w.id} c={w.effectiveTo ? 'dimmed' : undefined}>
                    <Table.Td>
                      {w.detachment}{' '}
                      <Text span size="xs" c="dimmed">
                        {w.client}
                      </Text>
                    </Table.Td>
                    <Table.Td ta="right">{peso(w.dailyRate)}</Table.Td>
                    <Table.Td>{w.wageOrder ?? '—'}</Table.Td>
                    <Table.Td>{since(w.effectiveFrom, w.effectiveTo)}</Table.Td>
                    {actions({ kind: 'wage', row: w }, `the ${w.detachment} minimum wage of ${peso(w.dailyRate)}`)}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            <TablePager {...wages.pagerProps} noun="rate" />
          </Paper>
        </Tabs.Panel>

        <Tabs.Panel value="tax">
          <Paper withBorder p="md">
            <Group justify="space-between" mb="sm">
              <Text size="sm" c="dimmed">
                BIR withholding table effective {r?.tax.effectiveFrom ? displayDate(r.tax.effectiveFrom) : '—'}. Minimum wage earners are exempt.
              </Text>
              <SegmentedControl
                size="xs"
                value={frequency}
                onChange={(v) => setFrequency(v as PayFrequency)}
                data={[
                  { value: 'SEMI_MONTHLY', label: 'Semi-monthly' },
                  { value: 'MONTHLY', label: 'Monthly' },
                  { value: 'WEEKLY', label: 'Weekly' },
                ]}
              />
            </Group>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="over" ta="right" {...tax.sortProps}>
                    Taxable over
                  </SortTh>
                  <SortTh by="base" ta="right" {...tax.sortProps}>
                    Base tax
                  </SortTh>
                  <SortTh by="rate" {...tax.sortProps}>
                    Plus
                  </SortTh>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {tax.rows.map((b) => (
                  <Table.Tr key={b.rangeFrom}>
                    <Table.Td ta="right">{peso(b.rangeFrom)}</Table.Td>
                    <Table.Td ta="right">{peso(b.baseTax)}</Table.Td>
                    <Table.Td>{Number(b.rate) ? `${pct(b.rate)} of the excess` : '—'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            <TablePager {...tax.pagerProps} noun="bracket" />
          </Paper>
        </Tabs.Panel>

        <Tabs.Panel value="rules">
          <Paper withBorder p="md">
            <Text size="sm" c="dimmed" mb="sm">
              Multipliers of the hourly rate per day type (DOLE), effective {r?.payRules.effectiveFrom ? displayDate(r.payRules.effectiveFrom) : '—'}. Night
              differential: {r?.payRules.ndRate ? pct(r.payRules.ndRate) : '—'} of the hourly rate for work between 10 PM and 6 AM.
            </Text>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="dayType" {...rules.sortProps}>
                    Day type
                  </SortTh>
                  <SortTh by="day" ta="right" {...rules.sortProps}>
                    First 8 hours
                  </SortTh>
                  <SortTh by="ot" ta="right" {...rules.sortProps}>
                    Overtime
                  </SortTh>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rules.rows.map((p) => (
                  <Table.Tr key={p.dayType}>
                    <Table.Td>{DAY_TYPE_LABELS[p.dayType]}</Table.Td>
                    <Table.Td ta="right">{pct(p.dayMultiplier)}</Table.Td>
                    <Table.Td ta="right">{pct((Number(p.dayMultiplier) * Number(p.otMultiplier)).toFixed(4))}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            <TablePager {...rules.pagerProps} noun="day type" />
          </Paper>
        </Tabs.Panel>
      </Tabs>

      <Modal
        opened={rateForm !== null}
        onClose={() => setRateForm(null)}
        title={rateForm?.row ? `Edit ${RATE_LABELS[rateForm.kind]}${rateForm.kind === 'wage' ? ` · ${rateForm.row.detachment}` : ''}` : 'Add new rate'}
        size="lg"
      >
        {rateForm?.kind === 'wage' && (
          <RateForm
            schema={rateForm.row ? MinimumWageUpdateInput : MinimumWageInput}
            url={RATE_URLS.wage}
            editId={rateForm.row?.id}
            onDone={() => setRateForm(null)}
            defaults={
              rateForm.row
                ? { dailyRate: rateForm.row.dailyRate, wageOrder: rateForm.row.wageOrder ?? '', effectiveFrom: rateForm.row.effectiveFrom }
                : { detachmentIds: [], dailyRate: '', wageOrder: '', effectiveFrom: '' }
            }
            fields={[['wageOrder', 'Wage order']]}
            extra={(control) => (
              <>
                {/* A wage follows the other wages of its detachment, so the detachment of an existing one stays.
                    A new one is added to each detachment picked. */}
                {!rateForm.row && (
                  <Controller
                    control={control}
                    name="detachmentIds"
                    render={({ field, fieldState }) => (
                      <DetachmentsSelect label="Detachments" withAsterisk value={(field.value as number[]) ?? []} onChange={field.onChange} error={fieldState.error?.message} />
                    )}
                  />
                )}
                <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="sm">
                  <Controller
                    control={control}
                    name="dailyRate"
                    render={({ field, fieldState }) => (
                      <DailyRateCalculator dailyLabel="Daily rate" required daily={field.value as string} onDailyChange={field.onChange} dailyError={fieldState.error?.message} />
                    )}
                  />
                </SimpleGrid>
              </>
            )}
          />
        )}
      </Modal>
    </>
  );
}
