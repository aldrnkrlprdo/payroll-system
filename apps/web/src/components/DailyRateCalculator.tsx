import { NumberInput, TextInput } from '@mantine/core';
import type { Settings } from '@payroll/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { InfoLabel } from './InfoLabel';

/**
 * A daily rate with hours and hourly rate beside it: enter the daily or the hourly rate and the other
 * follows through the hours. Only the daily rate is saved; hours start at Settings' hours per day and
 * only help work out the rate, as payroll always divides by Settings' hours per day.
 * Renders three inputs for the parent's grid.
 */
export function DailyRateCalculator({
  daily,
  onDailyChange,
  dailyLabel = 'Daily rate (₱)',
  dailyError,
  placeholder = '695.00',
  required,
  readOnly,
  disabled,
}: {
  daily: string | null | undefined;
  onDailyChange?: (daily: string) => void;
  dailyLabel?: ReactNode;
  dailyError?: string;
  placeholder?: string;
  required?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
}) {
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<Settings>('/settings'),
  });
  const settingsHours = settings.data?.payroll.hoursPerDay ?? 8;
  const [hoursTyped, setHoursTyped] = useState<number | null>(null);
  const hours = hoursTyped ?? settingsHours;
  // What is typed in the hourly rate, until it is left; otherwise it shows the daily rate's.
  const [hourlyTyped, setHourlyTyped] = useState<string | null>(null);
  const hourlyOf = (d: string | null | undefined) => (Number(d) > 0 && hours > 0 ? String(Number((Number(d) / hours).toFixed(4))) : '');
  const locked = readOnly || disabled;

  return (
    <>
      <TextInput
        label={dailyLabel}
        withAsterisk={required}
        placeholder={placeholder}
        readOnly={readOnly}
        disabled={disabled}
        value={daily ?? ''}
        onChange={(e) => {
          setHourlyTyped(null);
          onDailyChange?.(e.currentTarget.value);
        }}
        error={dailyError}
      />
      <NumberInput
        label={
          <InfoLabel
            label="Hours"
            info={`For working out the hourly rate only. Payroll divides the daily rate by ${settingsHours}, the hours per day in Settings.`}
          />
        }
        min={1}
        max={24}
        allowDecimal={false}
        readOnly={readOnly}
        disabled={disabled}
        value={hours}
        onChange={(v) => {
          setHourlyTyped(null);
          setHoursTyped(Number(v) > 0 ? Number(v) : null);
        }}
      />
      <TextInput
        label={<InfoLabel label="Hourly rate (₱)" info="Daily rate ÷ hours. Enter either rate and the other follows." />}
        placeholder={hourlyOf(placeholder)}
        readOnly={readOnly}
        disabled={disabled}
        value={hourlyTyped ?? hourlyOf(daily)}
        onChange={(e) => {
          if (locked) return;
          const value = e.currentTarget.value;
          setHourlyTyped(value);
          const hourly = Number(value);
          onDailyChange?.(value.trim() && hourly > 0 ? (hourly * hours).toFixed(2) : '');
        }}
        onBlur={() => setHourlyTyped(null)}
      />
    </>
  );
}
