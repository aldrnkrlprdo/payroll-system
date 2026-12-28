import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Group, SegmentedControl, Stack, Text } from '@mantine/core';
import { DateInput, MonthPickerInput } from '@mantine/dates';
import { cutoffDates, PERIOD_HALF_LABELS, PeriodHalf, PeriodInput } from '@payroll/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { post } from '../../lib/api';
import { handleSaveError, notifySaved } from '../../lib/forms';
import { displayDate } from '../../lib/reference';

type Values = z.input<typeof PeriodInput>;
type Output = z.output<typeof PeriodInput>;

export function NewPeriodForm({ onDone }: { onDone: (id: number) => void }) {
  const queryClient = useQueryClient();
  const form = useForm<Values, unknown, Output>({
    resolver: zodResolver(PeriodInput),
    defaultValues: { month: '', half: 'FIRST', payDate: '' },
  });
  const [month, half] = form.watch(['month', 'half']);
  const dates = month ? cutoffDates(month, half) : null;

  const save = useMutation({
    mutationFn: (v: Output) => post<{ id: number; code: string }>('/periods', v),
    onSuccess: (p) => {
      queryClient.invalidateQueries({ queryKey: ['periods'] });
      notifySaved(`Period ${p.code} created`);
      onDone(p.id);
    },
    onError: (err) => handleSaveError(err, form.setError),
  });

  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <Controller
          control={form.control}
          name="month"
          render={({ field, fieldState }) => (
            <MonthPickerInput
              label="Month"
              withAsterisk
              valueFormat="MMMM YYYY"
              value={field.value ? `${field.value}-01` : null}
              onChange={(v) => field.onChange(v ? String(v).slice(0, 7) : '')}
              error={fieldState.error?.message}
            />
          )}
        />
        <Controller
          control={form.control}
          name="half"
          render={({ field }) => (
            <SegmentedControl
              data={PeriodHalf.options.map((h) => ({ value: h, label: PERIOD_HALF_LABELS[h] }))}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        {dates && (
          <Text size="sm" c="dimmed">
            {dates.code}: {displayDate(dates.startDate)} to {displayDate(dates.endDate)}
          </Text>
        )}
        <Controller
          control={form.control}
          name="payDate"
          render={({ field, fieldState }) => (
            <DateInput
              label="Pay date"
              withAsterisk
              valueFormat="DD MMM YYYY"
              value={field.value || null}
              onChange={(v) => field.onChange(v ? String(v).slice(0, 10) : '')}
              error={fieldState.error ? 'Select the pay date' : undefined}
            />
          )}
        />
        <Group justify="flex-end" mt="xs">
          <Button type="submit" loading={save.isPending}>
            Create period
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
