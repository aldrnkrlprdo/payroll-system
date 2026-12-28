import { Paper, SimpleGrid, Table, Text } from '@mantine/core';
import { RATE_TYPE_LABELS } from '@payroll/shared';
import { useQuery } from '@tanstack/react-query';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { api } from '../../lib/api';
import { displayDate, peso } from '../../lib/reference';
import type { EmployeeHistory } from './api';

export function HistoryPanel({ employeeId }: { employeeId: number }) {
  const history = useQuery({ queryKey: ['employee-history', employeeId], queryFn: () => api<EmployeeHistory>(`/employees/${employeeId}/history`) });
  // An open-ended "To" is the current one: it sorts after every date.
  const rates = useTable(history.data?.rates, {
    rate: (r) => (r.rateType === 'AREA_MINIMUM' ? -1 : r.rateType === 'MONTHLY' ? Number(r.monthlyRate) / 26 : Number(r.dailyRate)),
    from: (r) => r.effectiveFrom,
    to: (r) => r.effectiveTo ?? '9999-12-31',
  });
  const deployments = useTable(history.data?.assignments, {
    detachment: (a) => `${a.detachment} (${a.client})`,
    from: (a) => a.startDate,
    to: (a) => a.endDate ?? '9999-12-31',
  });

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }}>
      <Paper withBorder p="md">
        <Text fw={600} mb="sm">
          Rate history
        </Text>
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <SortTh by="rate" {...rates.sortProps}>
                Rate
              </SortTh>
              <SortTh by="from" {...rates.sortProps}>
                From
              </SortTh>
              <SortTh by="to" {...rates.sortProps}>
                To
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rates.rows.map((r) => (
              <Table.Tr key={r.effectiveFrom}>
                <Table.Td>
                  {r.rateType === 'AREA_MINIMUM' ? RATE_TYPE_LABELS.AREA_MINIMUM : r.rateType === 'MONTHLY' ? `${peso(r.monthlyRate)}/month` : `${peso(r.dailyRate)}/day`}
                </Table.Td>
                <Table.Td>{displayDate(r.effectiveFrom)}</Table.Td>
                <Table.Td>{r.effectiveTo ? displayDate(r.effectiveTo) : 'Current'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <TablePager {...rates.pagerProps} noun="rate" />
      </Paper>
      <Paper withBorder p="md">
        <Text fw={600} mb="sm">
          Deployment history
        </Text>
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <SortTh by="detachment" {...deployments.sortProps}>
                Detachment
              </SortTh>
              <SortTh by="from" {...deployments.sortProps}>
                From
              </SortTh>
              <SortTh by="to" {...deployments.sortProps}>
                To
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {deployments.rows.map((a) => (
              <Table.Tr key={`${a.detachment}-${a.startDate}`}>
                <Table.Td>
                  {a.detachment} ({a.client})
                </Table.Td>
                <Table.Td>{displayDate(a.startDate)}</Table.Td>
                <Table.Td>{a.endDate ? displayDate(a.endDate) : 'Current'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <TablePager {...deployments.pagerProps} noun="deployment" />
        {history.data?.assignments.length === 0 && (
          <Text c="dimmed" size="sm">
            Not deployed yet.
          </Text>
        )}
      </Paper>
    </SimpleGrid>
  );
}
