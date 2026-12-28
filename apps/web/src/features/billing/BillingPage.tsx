import { Alert, Anchor, Badge, Button, List, Paper, Table, Text, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { STATEMENT_STATUS_LABELS } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { notifyError, notifySaved } from '../../lib/forms';
import { peso } from '../../lib/reference';
import { usePeriodParam } from '../periods/api';
import { PeriodSelect } from '../periods/PeriodSelect';
import { STATEMENT_STATUS_COLORS, type Statement } from './api';

export function BillingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const { periods, period, selectPeriod } = usePeriodParam('latest');
  const [warnings, setWarnings] = useState<string[]>([]);
  const statements = useQuery({
    queryKey: ['statements', period?.id],
    queryFn: () => api<Statement[]>(`/billing/statements${qs({ periodId: period!.id })}`),
    enabled: Boolean(period),
  });
  const table = useTable(statements.data, {
    client: (s) => s.detachment?.name ?? s.client.name,
    statement: (s) => s.statementNo,
    wages: (s) => Number(s.wagesTotal),
    fee: (s) => Number(s.agencyFeeTotal),
    vat: (s) => Number(s.vatAmount),
    total: (s) => Number(s.totalAmount),
    balance: (s) => (s.status === 'ISSUED' ? Number(s.balance) : null),
  });
  const generate = useMutation({
    mutationFn: () => post<{ created: number; warnings: string[] }>('/billing/statements/generate', { periodId: period!.id }),
    onSuccess: (r) => {
      setWarnings(r.warnings);
      queryClient.invalidateQueries({ queryKey: ['statements'] });
      queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
      notifications.show({ color: r.warnings.length ? 'yellow' : 'green', message: `${r.created} draft statements generated.` });
    },
    onError: (err) => notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/billing/statements/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['statements'] });
      queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
      notifySaved('Draft statement deleted');
    },
    onError: notifyError,
  });
  const frozen = period && period.status !== 'OPEN';
  const canManage = can('billing.manage');

  return (
    <>
      <Title order={3} mb="md">
        Billing statements
      </Title>
      <PeriodSelect periods={periods.data} period={period} onChange={(id) => { selectPeriod(id); setWarnings([]); }}>
        {frozen && canManage && (
          <Button
            loading={generate.isPending}
            onClick={() =>
              modals.openConfirmModal({
                title: 'Generate statements',
                children: (
                  <Text size="sm">
                    Draft one statement per detachment from the approved DTR of {period.code}? Existing drafts are replaced; issued statements are kept.
                  </Text>
                ),
                labels: { confirm: 'Generate', cancel: 'Cancel' },
                onConfirm: () => generate.mutate(),
              })
            }
          >
            Generate statements
          </Button>
        )}
        {period && can('reports.export') && (
          <Button component="a" variant="default" href={`/api/reports/billing-summary.xlsx?periodId=${period.id}`}>
            Billing summary (Excel)
          </Button>
        )}
      </PeriodSelect>

      {period?.status === 'OPEN' && (
        <Alert color="blue" mb="md">
          Statements are generated once the period is locked, so the DTR they bill can't change.{' '}
          <Anchor component={Link} to={`/periods?period=${period.id}`} inherit>
            Go to the period
          </Anchor>
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert color="yellow" mb="md" title="Check these" withCloseButton onClose={() => setWarnings([])}>
          <List size="sm">
            {warnings.map((w) => (
              <List.Item key={w}>{w}</List.Item>
            ))}
          </List>
        </Alert>
      )}

      {period && (
        <Paper withBorder p="md">
          <Table.ScrollContainer minWidth={900}>
            <Table highlightOnHover verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <SortTh by="client" {...table.sortProps}>
                    Client / detachment
                  </SortTh>
                  <SortTh by="statement" {...table.sortProps}>
                    Statement
                  </SortTh>
                  <SortTh by="wages" ta="right" {...table.sortProps}>
                    Wages
                  </SortTh>
                  <SortTh by="fee" ta="right" {...table.sortProps}>
                    Agency fee
                  </SortTh>
                  <SortTh by="vat" ta="right" {...table.sortProps}>
                    VAT
                  </SortTh>
                  <SortTh by="total" ta="right" {...table.sortProps}>
                    Total
                  </SortTh>
                  <SortTh by="balance" ta="right" {...table.sortProps}>
                    Balance
                  </SortTh>
                  {canManage && <Table.Th />}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {table.rows.map((s) => (
                  <Table.Tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/billing/statements/${s.id}`)}>
                    <Table.Td>
                      <Text size="sm" fw={500}>
                        {s.detachment?.name ?? s.client.name}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {s.client.code} · {s.client.name}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{s.statementNo ?? '—'}</Text>
                      <Badge size="xs" variant="light" color={STATEMENT_STATUS_COLORS[s.status]}>
                        {STATEMENT_STATUS_LABELS[s.status]}
                      </Badge>
                    </Table.Td>
                    <Table.Td ta="right">{peso(s.wagesTotal)}</Table.Td>
                    <Table.Td ta="right">{peso(s.agencyFeeTotal)}</Table.Td>
                    <Table.Td ta="right">{peso(s.vatAmount)}</Table.Td>
                    <Table.Td ta="right" fw={600}>
                      {peso(s.totalAmount)}
                    </Table.Td>
                    <Table.Td ta="right">{s.status === 'ISSUED' ? peso(s.balance) : '—'}</Table.Td>
                    {canManage && (
                      <Table.Td>
                        <RowActions
                          edit={{
                            label: 'Edit statement',
                            onClick: () => navigate(`/billing/statements/${s.id}`),
                            disabled: s.status !== 'DRAFT' && `${STATEMENT_STATUS_LABELS[s.status]} statements can no longer change`,
                          }}
                          remove={{
                            label: 'Delete draft',
                            onClick: () => remove.mutate(s.id),
                            disabled:
                              s.status === 'ISSUED' ? 'Issued statements are voided from the statement page instead' : s.status === 'VOID' && 'This statement is void',
                            confirm: {
                              title: 'Delete draft statement',
                              message: `Delete the draft for ${s.detachment?.name ?? s.client.name}? Generating the period's statements again drafts it anew.`,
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
          <TablePager {...table.pagerProps} noun="statement" />
          {statements.data?.length === 0 && (
            <Text c="dimmed" ta="center" py="lg">
              No statements for this period yet.
            </Text>
          )}
        </Paper>
      )}
    </>
  );
}
