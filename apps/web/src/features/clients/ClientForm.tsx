import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Group, NumberInput, SimpleGrid, Switch, TextInput } from '@mantine/core';
import { ClientInput } from '@payroll/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { post, put } from '../../lib/api';
import { handleSaveError, notifySaved } from '../../lib/forms';
import type { Client } from './api';

type FormValues = z.input<typeof ClientInput>;
type Output = z.output<typeof ClientInput>;

export function ClientForm({ client, onDone }: { client?: Client; onDone: (saved: Client) => void }) {
  const queryClient = useQueryClient();
  const form = useForm<FormValues, unknown, Output>({
    resolver: zodResolver(ClientInput),
    defaultValues: client ?? { code: '', name: '', address: '', tin: '', vatRegistered: true, paymentTermsDays: 30, isActive: true },
  });

  const save = useMutation({
    mutationFn: (v: Output) => (client ? put<Client>(`/clients/${client.id}`, v) : post<Client>('/clients', v)),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['clients'] });
      queryClient.invalidateQueries({ queryKey: ['client', String(saved.id)] });
      notifySaved(client ? 'Client updated' : 'Client created');
      onDone(saved);
    },
    onError: (err) => handleSaveError(err, form.setError),
  });

  const { errors } = form.formState;
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
        <TextInput label="Code" withAsterisk placeholder="ACME" {...form.register('code')} error={errors.code?.message} />
        <TextInput label="TIN" {...form.register('tin')} error={errors.tin?.message} />
      </SimpleGrid>
      <TextInput mt="sm" label="Name" withAsterisk {...form.register('name')} error={errors.name?.message} />
      <TextInput mt="sm" label="Address" {...form.register('address')} error={errors.address?.message} />
      <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm" mt="sm">
        <Controller
          control={form.control}
          name="paymentTermsDays"
          render={({ field, fieldState }) => (
            <NumberInput label="Payment terms (days)" min={0} max={180} value={field.value} onChange={(v) => field.onChange(Number(v) || 0)} error={fieldState.error?.message} />
          )}
        />
        <Group gap="lg" mt={28}>
          {/* Mantine's Switch keeps its own checked state, so it needs the value passed in; register() alone shows it off. */}
          <Controller
            control={form.control}
            name="vatRegistered"
            render={({ field }) => <Switch label="VAT-registered" checked={field.value} onChange={(e) => field.onChange(e.currentTarget.checked)} />}
          />
          <Controller
            control={form.control}
            name="isActive"
            render={({ field }) => <Switch label="Active" checked={field.value} onChange={(e) => field.onChange(e.currentTarget.checked)} />}
          />
        </Group>
      </SimpleGrid>
      <Group justify="flex-end" mt="md">
        <Button type="submit" loading={save.isPending}>
          Save
        </Button>
      </Group>
    </form>
  );
}
