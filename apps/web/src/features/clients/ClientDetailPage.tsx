import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Anchor, Badge, Button, Group, Loader, Modal, MultiSelect, Paper, Select, SimpleGrid, Switch, Table, Tabs, Text, TextInput, Title } from '@mantine/core';
import { DateInput, TimeInput } from '@mantine/dates';
import { useDisclosure } from '@mantine/hooks';
import { BillingRateInput, BillingRateUpdateInput, clock12, DetachmentInput, HOUR_CATEGORY_INFO, HourCategory, ROLE_LABELS, shiftChoice, type Role, type Settings, type ShiftSetting } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Link, useParams } from 'react-router-dom';
import type { z } from 'zod';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { displayDate, peso } from '../../lib/reference';
import type { BillingRate, ClientDetail, Detachment } from './api';
import { AddOnRatesPanel } from './AddOnRatesPanel';
import { ClientForm } from './ClientForm';
import { InfoLabel } from '../../components/InfoLabel';

type DetachmentValues = z.input<typeof DetachmentInput>;

/** The shifts in Settings → Shifts, one per start time: a detachment keeps only when its Day and Night shifts start. */
function useShifts() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const shifts = (settings.data?.shifts ?? []).filter((s, i, all) => all.findIndex((x) => x.start === s.start) === i);
  return { shifts, loaded: settings.isSuccess };
}

/** A detachment's shift by its start time: the code of the Settings shift starting then, else the time. */
const shiftName = (shifts: readonly ShiftSetting[], start: string) => {
  const i = shifts.findIndex((s) => s.start === start);
  return i < 0 ? clock12(start) : shifts[i]!.code || String(i + 1);
};

/** Picks a shift in Settings for the detachment's Day or Night shift; the form keeps its start time. */
function ShiftSelect({ label, shifts, value, onChange, error }: { label: string; shifts: readonly ShiftSetting[]; value: string; onChange: (start: string) => void; error?: string }) {
  const known = shifts.some((s) => s.start === value);
  return (
    <Select
      label={label}
      withAsterisk
      allowDeselect={false}
      data={[
        ...shifts.map((s) => ({ value: s.start, label: shiftChoice(s) })),
        // A start time saved before that no shift in Settings has.
        ...(value && !known ? [{ value, label: `${clock12(value)} (not in Settings)` }] : []),
      ]}
      value={value || null}
      onChange={(v) => v && onChange(v)}
      error={error}
    />
  );
}
type DetachmentOutput = z.output<typeof DetachmentInput>;
type UserChoice = { id: number; fullName: string; username: string; role: Role };

function DetachmentForm({ clientId, detachment, onDone }: { clientId: number; detachment?: Detachment; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<DetachmentValues, unknown, DetachmentOutput>({
    resolver: zodResolver(DetachmentInput),
    defaultValues: detachment
      ? {
          name: detachment.name,
          buCode: detachment.buCode ?? '',
          dayShiftStart: detachment.dayShiftStart,
          zenHours: detachment.zenHours,
          isActive: detachment.isActive,
          // Required, but empty on a detachment saved before approvers were added.
          primaryApproverId: detachment.primaryApproverId as number,
          secondaryApproverIds: detachment.secondaryApproverIds,
          dtrUploaderIds: detachment.dtrUploaderIds,
        }
      : { name: '', buCode: '', dayShiftStart: '06:00', zenHours: false, isActive: true, primaryApproverId: null as unknown as number, secondaryApproverIds: [], dtrUploaderIds: [] },
  });
  const { shifts, loaded: shiftsLoaded } = useShifts();
  const approvers = useQuery({
    queryKey: ['detachment-approvers'],
    queryFn: () => api<UserChoice[]>('/detachment-approvers'),
  });
  const uploaders = useQuery({
    queryKey: ['detachment-uploaders'],
    queryFn: () => api<UserChoice[]>('/detachment-uploaders'),
  });
  // A user since made inactive or given another role stays listed while set.
  const choices = (users: UserChoice[] | undefined, set: Array<{ id: number; fullName: string } | null | undefined>) =>
    [
      ...(users ?? []).map((u) => ({ value: String(u.id), label: `${u.fullName} · ${ROLE_LABELS[u.role]}` })),
      ...set
        .filter((u): u is { id: number; fullName: string } => !!u && !users?.some((a) => a.id === u.id))
        .map((u) => ({ value: String(u.id), label: u.fullName })),
    ].filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i);
  // Nobody both uploads and approves a detachment's DTR: each list leaves out who is in the other.
  const uploaderIds = (form.watch('dtrUploaderIds') ?? []).map(String);
  const approverIds = [form.watch('primaryApproverId'), ...(form.watch('secondaryApproverIds') ?? [])].filter(Boolean).map(String);
  const approverOptions = choices(approvers.data, [detachment?.primaryApprover, ...(detachment?.secondaryApprovers ?? [])]).filter((o) => !uploaderIds.includes(o.value));
  const uploaderOptions = choices(uploaders.data, detachment?.dtrUploaders ?? []).filter((o) => !approverIds.includes(o.value));
  const save = useMutation({
    mutationFn: (v: DetachmentOutput) =>
      detachment ? put(`/detachments/${detachment.id}`, v) : post(`/clients/${clientId}/detachments`, v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client', String(clientId)] });
      queryClient.invalidateQueries({ queryKey: ['reference'] });
      notifySaved('Detachment saved');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <TextInput label="Name" withAsterisk placeholder="ACME NORTH" {...form.register('name')} error={form.formState.errors.name?.message} />
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm" mt="sm">
        <TextInput label="BU / branch code" placeholder="A201" {...form.register('buCode')} />
      </SimpleGrid>
      <Text size="xs" c="dimmed" mt={4}>
        Its minimum wage and local holidays are set under Rates and holidays.
      </Text>
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm" mt="sm">
        {shifts.length || !shiftsLoaded ? (
          <Controller
            control={form.control}
            name="dayShiftStart"
            render={({ field, fieldState }) => (
              <ShiftSelect label="Shift code" shifts={shifts} value={field.value ?? ''} onChange={field.onChange} error={fieldState.error?.message} />
            )}
          />
        ) : (
          <TimeInput label="Shift starts" withAsterisk {...form.register('dayShiftStart')} error={form.formState.errors.dayShiftStart?.message} />
        )}
      </SimpleGrid>
      <Text size="xs" c="dimmed" mt={4}>
        {shifts.length ? 'A shift in Settings → Shifts. ' : 'Settings lists no shifts yet, so enter the time. '}A DTR's Day shift starts then and its Night
        shift 12 hours later. RG and OT hours are counted from the shift's start, which decides the night differential (10PM to 6AM).
      </Text>
      <Controller
        control={form.control}
        name="primaryApproverId"
        render={({ field, fieldState }) => (
          <Select
            mt="sm"
            label="Primary approver"
            withAsterisk
            searchable
            data={approverOptions}
            value={field.value ? String(field.value) : null}
            onChange={(v) => field.onChange(v ? Number(v) : null)}
            error={fieldState.error?.message}
          />
        )}
      />
      <Controller
        control={form.control}
        name="secondaryApproverIds"
        render={({ field, fieldState }) => (
          <MultiSelect
            mt="sm"
            label="Secondary approvers"
            placeholder={field.value?.length ? undefined : 'None'}
            searchable
            clearable
            data={approverOptions.filter((o) => o.value !== String(form.watch('primaryApproverId')))}
            value={(field.value ?? []).map(String)}
            onChange={(v) => field.onChange(v.map(Number))}
            error={fieldState.error?.message}
          />
        )}
      />
      <Text size="xs" c="dimmed" mt={4}>
        The users who approve this detachment's DTR; secondary approvers stand in when the primary is away. Time & Expense and Billing users listed
        here approve only the detachments they're on.
      </Text>
      <Controller
        control={form.control}
        name="dtrUploaderIds"
        render={({ field, fieldState }) => (
          <MultiSelect
            mt="sm"
            label="DTR uploaders"
            placeholder={field.value?.length ? undefined : 'None'}
            searchable
            clearable
            data={uploaderOptions}
            value={(field.value ?? []).map(String)}
            onChange={(v) => field.onChange(v.map(Number))}
            error={fieldState.error?.message}
          />
        )}
      />
      <Text size="xs" c="dimmed" mt={4}>
        Approver and Billing users who upload this detachment's DTR: they see and upload only the detachments they're on. Time & Expense uploads every
        detachment's. An uploader can't also approve the detachment; another approver decides it.
      </Text>
      <Controller
        control={form.control}
        name="zenHours"
        render={({ field }) => (
          <Switch
            mt="md"
            label={<InfoLabel label="Zen Hours" info="The DTR comes as each guard's hours per category for the cut-off, as on the client's billing summary. DTR upload gives the Zen Hours template and DTR review shows the Zen Hours timesheet, instead of the OIC/SIC DTR Summary." />}
            checked={field.value}
            onChange={(e) => field.onChange(e.currentTarget.checked)}
          />
        )}
      />
      <Controller
        control={form.control}
        name="isActive"
        render={({ field }) => <Switch mt="md" label="Active" checked={field.value} onChange={(e) => field.onChange(e.currentTarget.checked)} />}
      />
      <Group justify="flex-end" mt="md">
        <Button type="submit" loading={save.isPending}>
          Save
        </Button>
      </Group>
    </form>
  );
}

type RateValues = z.input<typeof BillingRateInput>;
type RateOutput = z.output<typeof BillingRateInput>;

function BillingRateForm({ client, onDone }: { client: ClientDetail; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<RateValues, unknown, RateOutput>({
    resolver: zodResolver(BillingRateInput),
    defaultValues: {
      detachmentId: null,
      category: 'RWD',
      wageRate: '',
      agencyFeeRate: '',
      effectiveFrom: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()),
    },
  });
  const save = useMutation({
    mutationFn: (v: RateOutput) => post(`/clients/${client.id}/billing-rates`, v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['billing-rates', client.id] });
      notifySaved('Billing rate added');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
        <Controller
          control={form.control}
          name="detachmentId"
          render={({ field }) => (
            <Select
              label="Detachment"
              placeholder="All detachments"
              clearable
              data={client.detachments.map((d) => ({ value: String(d.id), label: d.name }))}
              value={field.value ? String(field.value) : null}
              onChange={(v) => field.onChange(v ? Number(v) : null)}
            />
          )}
        />
        <Controller
          control={form.control}
          name="category"
          render={({ field }) => (
            <Select
              label="Hour category"
              allowDeselect={false}
              searchable
              data={HourCategory.options.map((c) => ({ value: c, label: HOUR_CATEGORY_INFO[c].label }))}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <TextInput label="Wage rate per hour (₱)" placeholder="92.85" {...form.register('wageRate')} error={errors.wageRate?.message} />
        <TextInput label="Agency fee per hour (₱)" placeholder="18.57" {...form.register('agencyFeeRate')} error={errors.agencyFeeRate?.message} />
        <Controller
          control={form.control}
          name="effectiveFrom"
          render={({ field, fieldState }) => (
            <DateInput label="Effective from" valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error?.message} />
          )}
        />
      </SimpleGrid>
      <Text size="xs" c="dimmed" mt="sm">
        The current rate for the same detachment and category ends the day before this one starts.
      </Text>
      <Group justify="flex-end" mt="md">
        <Button type="submit" loading={save.isPending}>
          Add rate
        </Button>
      </Group>
    </form>
  );
}

type RateEditValues = z.input<typeof BillingRateUpdateInput>;
type RateEditOutput = z.output<typeof BillingRateUpdateInput>;

/** Corrects a billing rate's amounts or start. What it applies to stays; add a new rate for something else. */
function BillingRateEditForm({ clientId, rate, onDone }: { clientId: number; rate: BillingRate; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<RateEditValues, unknown, RateEditOutput>({
    resolver: zodResolver(BillingRateUpdateInput),
    defaultValues: { wageRate: rate.wageRate, agencyFeeRate: rate.agencyFeeRate, effectiveFrom: rate.effectiveFrom },
  });
  const save = useMutation({
    mutationFn: (v: RateEditOutput) => put(`/billing-rates/${rate.id}`, v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['billing-rates', clientId] });
      notifySaved('Billing rate updated');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Text size="sm" mb="sm">
        {HOUR_CATEGORY_INFO[rate.category].label} · {rate.detachment ?? 'All detachments'} · {rate.position ?? 'All positions'}
      </Text>
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
        <TextInput label="Wage rate per hour (₱)" withAsterisk {...form.register('wageRate')} error={errors.wageRate?.message} />
        <TextInput label="Agency fee per hour (₱)" withAsterisk {...form.register('agencyFeeRate')} error={errors.agencyFeeRate?.message} />
        <Controller
          control={form.control}
          name="effectiveFrom"
          render={({ field, fieldState }) => (
            <DateInput label="Effective from" withAsterisk valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error?.message} />
          )}
        />
      </SimpleGrid>
      <Text size="xs" c="dimmed" mt="sm">
        The rate before it ends the day before the new date. A rate an issued statement was billed at can't change; add a new rate instead.
      </Text>
      <Group justify="flex-end" mt="md">
        <Button type="submit" loading={save.isPending}>
          Save
        </Button>
      </Group>
    </form>
  );
}

export function ClientDetailPage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canWrite = can('clients.write');
  const [editOpen, edit] = useDisclosure();
  const [rateOpen, rate] = useDisclosure();
  const [editingRate, setEditingRate] = useState<BillingRate | null>(null);
  const [detachmentModal, setDetachmentModal] = useState<{ detachment?: Detachment } | null>(null);
  const [showEnded, setShowEnded] = useState(false);

  const client = useQuery({ queryKey: ['client', id], queryFn: () => api<ClientDetail>(`/clients/${id}`) });
  const rates = useQuery({
    queryKey: ['billing-rates', Number(id)],
    queryFn: () => api<BillingRate[]>(`/clients/${id}/billing-rates`),
  });
  const removeDetachment = useMutation({
    mutationFn: (detachmentId: number) => del(`/detachments/${detachmentId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client', id] });
      queryClient.invalidateQueries({ queryKey: ['billing-rates', Number(id)] });
      queryClient.invalidateQueries({ queryKey: ['add-on-rates', Number(id)] });
      queryClient.invalidateQueries({ queryKey: ['reference'] });
      notifySaved('Detachment deleted');
    },
    onError: notifyError,
  });
  const removeRate = useMutation({
    mutationFn: (rateId: number) => del(`/billing-rates/${rateId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['billing-rates', Number(id)] });
      notifySaved('Billing rate deleted');
    },
    onError: notifyError,
  });

  const { shifts } = useShifts();
  const posts = useTable(client.data?.detachments, {
    name: (d) => d.name,
    buCode: (d) => d.buCode,
    wage: (d) => (d.minimumWage ? Number(d.minimumWage) : null),
    shifts: (d) => d.dayShiftStart,
    approvers: (d) => d.primaryApprover?.fullName ?? null,
    deployed: (d) => d.deployedGuards,
    status: (d) => (d.isActive ? 'Active' : 'Inactive'),
  });
  const visibleRates = (rates.data ?? []).filter((r) => showEnded || !r.effectiveTo);
  // An open-ended "To" is the current one: it sorts after every date.
  const rateTable = useTable(visibleRates, {
    category: (r) => HourCategory.options.indexOf(r.category),
    detachment: (r) => r.detachment ?? 'All',
    position: (r) => r.position ?? 'All',
    wage: (r) => Number(r.wageRate),
    fee: (r) => Number(r.agencyFeeRate),
    from: (r) => r.effectiveFrom,
    to: (r) => r.effectiveTo ?? '9999-12-31',
  });

  if (client.isPending) return <Loader />;
  if (client.isError) return <Alert color="red">{client.error.message}</Alert>;
  const c = client.data;

  return (
    <>
      <Anchor component={Link} to="/clients" size="sm">
        ← Clients
      </Anchor>
      <Group justify="space-between" mt={4} mb="md">
        <div>
          <Title order={3}>{c.name}</Title>
          <Text c="dimmed" size="sm">
            {c.code} · {c.vatRegistered ? 'VAT-registered' : 'Non-VAT'} · {c.paymentTermsDays}-day terms
          </Text>
        </div>
        {canWrite && (
          <Button variant="default" onClick={edit.open}>
            Edit client
          </Button>
        )}
      </Group>

      <Tabs defaultValue="detachments">
        <Tabs.List mb="md">
          <Tabs.Tab value="detachments">Detachments</Tabs.Tab>
          <Tabs.Tab value="rates">Billing rates</Tabs.Tab>
          <Tabs.Tab value="addons">Add-on rates</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="detachments">
          <Paper withBorder p="md">
            <Group justify="space-between" mb="sm">
              <Text fw={600}>Posts and branches</Text>
              {canWrite && (
                <Button size="xs" onClick={() => setDetachmentModal({})}>
                  Add detachment
                </Button>
              )}
            </Group>
            <Table verticalSpacing="xs" highlightOnHover={canWrite}>
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="name" {...posts.sortProps}>
                    Name
                  </SortTh>
                  <SortTh by="buCode" {...posts.sortProps}>
                    BU code
                  </SortTh>
                  <SortTh by="wage" ta="right" {...posts.sortProps}>
                    Minimum wage
                  </SortTh>
                  <SortTh by="shifts" {...posts.sortProps}>
                    Shift code
                  </SortTh>
                  <SortTh by="approvers" {...posts.sortProps}>
                    Approvers
                  </SortTh>
                  <SortTh by="deployed" ta="right" {...posts.sortProps}>
                    Deployed
                  </SortTh>
                  <SortTh by="status" {...posts.sortProps}>
                    Status
                  </SortTh>
                  {canWrite && <Table.Th />}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {posts.rows.map((d) => (
                  <Table.Tr key={d.id} style={canWrite ? { cursor: 'pointer' } : undefined} onClick={() => canWrite && setDetachmentModal({ detachment: d })}>
                    <Table.Td fw={500}>
                      <Group gap={6} wrap="nowrap">
                        {d.name}
                        {d.zenHours && (
                          <Badge size="xs" variant="light" color="grape" title="The DTR comes as Zen Hours">
                            Zen Hours
                          </Badge>
                        )}
                      </Group>
                    </Table.Td>
                    <Table.Td>{d.buCode ?? '—'}</Table.Td>
                    <Table.Td ta="right">{d.minimumWage ? `${peso(d.minimumWage)}/day` : '—'}</Table.Td>
                    <Table.Td>
                      {shiftName(shifts, d.dayShiftStart)}
                    </Table.Td>
                    <Table.Td>
                      {d.primaryApprover?.fullName ?? '—'}
                      {d.secondaryApprovers.length > 0 && (
                        <Text span size="xs" c="dimmed">
                          {' '}
                          / {d.secondaryApprovers.map((a) => a.fullName).join(', ')}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td ta="right">{d.deployedGuards}</Table.Td>
                    <Table.Td>
                      <Badge variant="light" color={d.isActive ? 'green' : 'gray'}>
                        {d.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </Table.Td>
                    {canWrite && (
                      <Table.Td>
                        <RowActions
                          edit={{ label: 'Edit detachment', onClick: () => setDetachmentModal({ detachment: d }) }}
                          remove={{
                            label: 'Delete detachment',
                            onClick: () => removeDetachment.mutate(d.id),
                            disabled:
                              d.deployedGuards > 0 && `${d.deployedGuards} ${d.deployedGuards === 1 ? 'guard is' : 'guards are'} deployed here. Mark it inactive instead.`,
                            confirm: {
                              title: 'Delete detachment',
                              message: `Delete ${d.name} and its billing and add-on rates? A detachment with deployment, DTR, payroll or billing records can't be deleted; mark it inactive instead.`,
                            },
                          }}
                        />
                      </Table.Td>
                    )}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
            <TablePager {...posts.pagerProps} noun="detachment" />
            {c.detachments.length === 0 && (
              <Text c="dimmed" size="sm" ta="center" py="md">
                No detachments yet.
              </Text>
            )}
          </Paper>
        </Tabs.Panel>

        <Tabs.Panel value="rates">
          <Paper withBorder p="md">
            <Group justify="space-between" mb="sm">
              <Switch label="Show ended rates" checked={showEnded} onChange={(e) => setShowEnded(e.currentTarget.checked)} />
              {canWrite && (
                <Button size="xs" onClick={rate.open}>
                  Add rate
                </Button>
              )}
            </Group>
            <Table.ScrollContainer minWidth={720}>
              <Table verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="category" {...rateTable.sortProps}>
                      Category
                    </SortTh>
                    <SortTh by="detachment" {...rateTable.sortProps}>
                      Detachment
                    </SortTh>
                    <SortTh by="position" {...rateTable.sortProps}>
                      Position
                    </SortTh>
                    <SortTh by="wage" ta="right" {...rateTable.sortProps}>
                      Wage/hr
                    </SortTh>
                    <SortTh by="fee" ta="right" {...rateTable.sortProps}>
                      Agency fee/hr
                    </SortTh>
                    <SortTh by="from" {...rateTable.sortProps}>
                      From
                    </SortTh>
                    <SortTh by="to" {...rateTable.sortProps}>
                      To
                    </SortTh>
                    {canWrite && <Table.Th />}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rateTable.rows.map((r) => (
                    <Table.Tr key={r.id} c={r.effectiveTo ? 'dimmed' : undefined}>
                      <Table.Td fw={500}>{HOUR_CATEGORY_INFO[r.category].label}</Table.Td>
                      <Table.Td>{r.detachment ?? 'All'}</Table.Td>
                      <Table.Td>{r.position ?? 'All'}</Table.Td>
                      <Table.Td ta="right">{peso(r.wageRate)}</Table.Td>
                      <Table.Td ta="right">{peso(r.agencyFeeRate)}</Table.Td>
                      <Table.Td>{displayDate(r.effectiveFrom)}</Table.Td>
                      <Table.Td>{r.effectiveTo ? displayDate(r.effectiveTo) : 'Current'}</Table.Td>
                      {canWrite && (
                        <Table.Td>
                          <RowActions
                            edit={{ label: 'Edit billing rate', onClick: () => setEditingRate(r) }}
                            remove={{
                              label: 'Delete billing rate',
                              onClick: () => removeRate.mutate(r.id),
                              confirm: {
                                title: 'Delete billing rate',
                                message: `Delete the ${HOUR_CATEGORY_INFO[r.category].label} rate from ${displayDate(r.effectiveFrom)}? The rate before it, if any, then applies over its dates.`,
                              },
                            }}
                          />
                        </Table.Td>
                      )}
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            <TablePager {...rateTable.pagerProps} noun="rate" />
            {visibleRates.length === 0 && (
              <Text c="dimmed" size="sm" ta="center" py="md">
                No billing rates yet. Add one rate per hour category (RWD, RWD-OT, RWN, …).
              </Text>
            )}
          </Paper>
        </Tabs.Panel>

        <Tabs.Panel value="addons">
          <AddOnRatesPanel client={c} canWrite={canWrite} />
        </Tabs.Panel>
      </Tabs>

      <Modal opened={editOpen} onClose={edit.close} title="Edit client" size="lg">
        <ClientForm client={c} onDone={edit.close} />
      </Modal>
      <Modal opened={detachmentModal !== null} onClose={() => setDetachmentModal(null)} title={detachmentModal?.detachment ? 'Edit detachment' : 'Add detachment'}>
        {detachmentModal && <DetachmentForm clientId={c.id} detachment={detachmentModal.detachment} onDone={() => setDetachmentModal(null)} />}
      </Modal>
      <Modal opened={rateOpen} onClose={rate.close} title="Add billing rate" size="lg">
        <BillingRateForm client={c} onDone={rate.close} />
      </Modal>
      <Modal opened={editingRate !== null} onClose={() => setEditingRate(null)} title="Edit billing rate" size="lg">
        {editingRate && <BillingRateEditForm clientId={c.id} rate={editingRate} onDone={() => setEditingRate(null)} />}
      </Modal>
    </>
  );
}
