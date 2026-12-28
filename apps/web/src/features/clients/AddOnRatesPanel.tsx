import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Badge, Button, Group, Modal, Paper, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { ADD_ON_APPLIES_TO_LABELS, AddOnAppliesTo, AddOnRateInput } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put } from '../../lib/api';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { displayDate } from '../../lib/reference';
import type { AddOnRate, ClientDetail } from './api';

type Values = z.input<typeof AddOnRateInput>;
type Output = z.output<typeof AddOnRateInput>;

const queryKey = (clientId: number) => ['add-on-rates', clientId];

/** "−7%" for a deduction, "+7%" for an add. */
export const signedPercent = (r: Pick<AddOnRate, 'type' | 'percent'>) => `${r.type === 'DEDUCTION' ? '−' : '+'}${Number(r.percent)}%`;

/** A client's add-on rates: contract terms that change the bill, e.g. 7% off total confirmed hours. */
export function AddOnRatesPanel({ client, canWrite }: { client: ClientDetail; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const [modal, setModal] = useState<{ addOn?: AddOnRate } | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const addOns = useQuery({ queryKey: queryKey(client.id), queryFn: () => api<AddOnRate[]>(`/clients/${client.id}/add-on-rates`) });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/add-on-rates/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKey(client.id) });
      notifySaved('Add-on rate deleted');
    },
    onError: notifyError,
  });

  const visible = (addOns.data ?? []).filter((r) => showEnded || !r.effectiveTo);
  // An open-ended "To" is the current one: it sorts after every date.
  const table = useTable(visible, {
    name: (r) => r.name,
    detachment: (r) => r.detachment ?? 'All',
    appliesTo: (r) => AddOnAppliesTo.options.indexOf(r.appliesTo),
    rate: (r) => (r.type === 'DEDUCTION' ? -1 : 1) * Number(r.percent),
    from: (r) => r.effectiveFrom,
    to: (r) => r.effectiveTo ?? '9999-12-31',
    status: (r) => (r.isActive ? 'Active' : 'Inactive'),
  });

  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Switch label="Show ended add-ons" checked={showEnded} onChange={(e) => setShowEnded(e.currentTarget.checked)} />
        {canWrite && (
          <Button size="xs" onClick={() => setModal({})}>
            Add add-on rate
          </Button>
        )}
      </Group>
      {addOns.isError && <Alert color="red">{addOns.error.message}</Alert>}
      <Table.ScrollContainer minWidth={760}>
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <SortTh by="name" {...table.sortProps}>
                Name
              </SortTh>
              <SortTh by="detachment" {...table.sortProps}>
                Detachment
              </SortTh>
              <SortTh by="appliesTo" {...table.sortProps}>
                Applies to
              </SortTh>
              <SortTh by="rate" ta="right" {...table.sortProps}>
                Rate
              </SortTh>
              <SortTh by="from" {...table.sortProps}>
                From
              </SortTh>
              <SortTh by="to" {...table.sortProps}>
                To
              </SortTh>
              <SortTh by="status" {...table.sortProps}>
                Status
              </SortTh>
              {canWrite && <Table.Th />}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {table.rows.map((r) => (
              <Table.Tr key={r.id} c={r.effectiveTo ? 'dimmed' : undefined}>
                <Table.Td fw={500}>{r.name}</Table.Td>
                <Table.Td>{r.detachment ?? 'All'}</Table.Td>
                <Table.Td>{ADD_ON_APPLIES_TO_LABELS[r.appliesTo]}</Table.Td>
                <Table.Td ta="right">{signedPercent(r)}</Table.Td>
                <Table.Td>{displayDate(r.effectiveFrom)}</Table.Td>
                <Table.Td>{r.effectiveTo ? displayDate(r.effectiveTo) : 'Current'}</Table.Td>
                <Table.Td>
                  <Badge variant="light" color={r.isActive ? 'green' : 'gray'}>
                    {r.isActive ? 'Active' : 'Inactive'}
                  </Badge>
                </Table.Td>
                {canWrite && (
                  <Table.Td>
                    <RowActions
                      edit={{ label: 'Edit add-on rate', onClick: () => setModal({ addOn: r }) }}
                      remove={{
                        label: 'Delete add-on rate',
                        onClick: () => remove.mutate(r.id),
                        confirm: {
                          title: 'Delete add-on rate',
                          message: `Delete ${r.name} from ${displayDate(r.effectiveFrom)}? The add-on before it, if any, then applies over its dates.`,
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
      <TablePager {...table.pagerProps} noun="add-on rate" />
      {addOns.isSuccess && visible.length === 0 && (
        <Text c="dimmed" size="sm" ta="center" py="md">
          No add-on rates yet. Add one for a contract discount or surcharge, e.g. 7% off total confirmed hours.
        </Text>
      )}
      <Modal opened={modal !== null} onClose={() => setModal(null)} title={modal?.addOn ? 'Edit add-on rate' : 'Add add-on rate'} size="lg">
        {modal && <AddOnRateForm client={client} addOn={modal.addOn} onDone={() => setModal(null)} />}
      </Modal>
    </Paper>
  );
}

/** Adds an add-on rate, or corrects one. What an existing one applies to stays; add a new one for another field. */
function AddOnRateForm({ client, addOn, onDone }: { client: ClientDetail; addOn?: AddOnRate; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(AddOnRateInput),
    defaultValues: addOn
      ? {
          detachmentId: addOn.detachmentId,
          name: addOn.name,
          appliesTo: addOn.appliesTo,
          type: addOn.type,
          percent: String(Number(addOn.percent)),
          effectiveFrom: addOn.effectiveFrom,
          isActive: addOn.isActive,
        }
      : {
          detachmentId: null,
          name: '',
          appliesTo: 'CONFIRMED_HOURS',
          type: 'DEDUCTION',
          percent: '',
          effectiveFrom: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date()),
          isActive: true,
        },
  });
  const save = useMutation({
    mutationFn: (v: Output) => (addOn ? put(`/add-on-rates/${addOn.id}`, v) : post(`/clients/${client.id}/add-on-rates`, v)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKey(client.id) });
      notifySaved(addOn ? 'Add-on rate updated' : 'Add-on rate added');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const { errors } = form.formState;
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <TextInput label="Name / description" withAsterisk placeholder="Contract discount 2026" {...form.register('name')} error={errors.name?.message} />
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <Controller
            control={form.control}
            name="detachmentId"
            render={({ field, fieldState }) => (
              <Select
                label="Detachment"
                placeholder="All detachments"
                clearable
                data={client.detachments.map((d) => ({ value: String(d.id), label: d.name }))}
                value={field.value ? String(field.value) : null}
                onChange={(v) => field.onChange(v ? Number(v) : null)}
                error={fieldState.error?.message}
              />
            )}
          />
          {addOn ? (
            <TextInput label="Applies to" value={ADD_ON_APPLIES_TO_LABELS[addOn.appliesTo]} readOnly />
          ) : (
            <Controller
              control={form.control}
              name="appliesTo"
              render={({ field }) => (
                <Select
                  label="Applies to"
                  allowDeselect={false}
                  data={AddOnAppliesTo.options.map((a) => ({ value: a, label: ADD_ON_APPLIES_TO_LABELS[a] }))}
                  value={field.value}
                  onChange={field.onChange}
                />
              )}
            />
          )}
          <Controller
            control={form.control}
            name="type"
            render={({ field }) => (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  Type
                </Text>
                <SegmentedControl
                  data={[
                    { value: 'DEDUCTION', label: 'Deduction' },
                    { value: 'ADD', label: 'Add' },
                  ]}
                  value={field.value}
                  onChange={field.onChange}
                />
              </Stack>
            )}
          />
          <TextInput label="Rate" withAsterisk placeholder="7" rightSection="%" {...form.register('percent')} error={errors.percent?.message} />
          <Controller
            control={form.control}
            name="effectiveFrom"
            render={({ field, fieldState }) => (
              <DateInput label="Effective from" withAsterisk valueFormat="DD MMM YYYY" value={field.value || null} onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')} error={fieldState.error?.message} />
            )}
          />
          <Controller
            control={form.control}
            name="isActive"
            render={({ field }) => (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  Status
                </Text>
                <SegmentedControl
                  data={[
                    { value: 'true', label: 'Active' },
                    { value: 'false', label: 'Inactive' },
                  ]}
                  value={String(field.value ?? true)}
                  onChange={(v) => field.onChange(v === 'true')}
                />
              </Stack>
            )}
          />
        </SimpleGrid>
        <Text size="xs" c="dimmed">
          {addOn
            ? 'Changes apply to statements when billing is regenerated. An add-on an issued statement used can only change its name or status.'
            : 'The current add-on for the same detachment and Applies to ends the day before this one starts. Statements take it when billing is generated.'}
        </Text>
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            {addOn ? 'Save' : 'Add add-on rate'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
