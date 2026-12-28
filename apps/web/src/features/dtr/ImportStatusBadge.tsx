import { Badge } from '@mantine/core';
import { IMPORT_STATUS_LABELS, type ImportStatus } from '@payroll/shared';

const COLORS: Record<ImportStatus, string> = {
  STAGED: 'red',
  VALIDATED: 'blue',
  COMMITTED: 'green',
  DISCARDED: 'gray',
};

export function ImportStatusBadge({ status }: { status: ImportStatus }) {
  return (
    <Badge color={COLORS[status]} variant="light">
      {IMPORT_STATUS_LABELS[status]}
    </Badge>
  );
}
