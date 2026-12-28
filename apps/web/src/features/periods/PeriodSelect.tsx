import { Badge, Group, Select } from '@mantine/core';
import type { ReactNode } from 'react';
import { PERIOD_STATUS_COLORS, PERIOD_STATUS_LABELS, periodLabel, type Period } from './api';

/** The payroll period picker shown at the top of period-based pages, with the period's status. */
export function PeriodSelect({
  periods,
  period,
  onChange,
  children,
}: {
  periods: Period[] | undefined;
  period: Period | null;
  onChange: (id: number) => void;
  /** Extra controls on the same row (e.g. "New period"). */
  children?: ReactNode;
}) {
  return (
    <Group align="flex-end" mb="md" gap="sm">
      <Select
        label="Payroll period"
        w={320}
        allowDeselect={false}
        placeholder={periods?.length === 0 ? 'No periods yet' : undefined}
        data={(periods ?? []).map((p) => ({ value: String(p.id), label: periodLabel(p) }))}
        value={period ? String(period.id) : null}
        onChange={(v) => v && onChange(Number(v))}
      />
      {period && (
        <Badge variant="light" color={PERIOD_STATUS_COLORS[period.status]} mb={8}>
          {PERIOD_STATUS_LABELS[period.status]}
        </Badge>
      )}
      {children}
    </Group>
  );
}
