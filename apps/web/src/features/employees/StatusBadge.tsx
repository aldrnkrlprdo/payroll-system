import { Badge } from '@mantine/core';
import { EMPLOYMENT_STATUS_LABELS, type EmploymentStatus } from '@payroll/shared';

const COLORS: Record<EmploymentStatus, string> = {
  ACTIVE: 'green',
  NEWLY_HIRED: 'blue',
  FLOATING: 'yellow',
  RESHUFFLED: 'teal',
  ON_LEAVE: 'violet',
  AWOL: 'red',
  RESIGNED: 'gray',
  RETIRED: 'gray',
  TERMINATED: 'dark',
};

export function StatusBadge({ status }: { status: EmploymentStatus }) {
  return (
    <Badge color={COLORS[status]} variant="light">
      {EMPLOYMENT_STATUS_LABELS[status]}
    </Badge>
  );
}
