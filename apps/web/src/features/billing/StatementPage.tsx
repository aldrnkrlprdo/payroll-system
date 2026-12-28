import { Alert, Anchor, Badge, Button, Group, Loader, Modal, Paper, SimpleGrid, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { HOUR_CATEGORY_INFO, STATEMENT_STATUS_LABELS } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { api, post, put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { displayDate, hrs, peso, todayIso } from '../../lib/reference';
import { STATEMENT_STATUS_COLORS, type StatementDetail } from './api';

const notifyError = (err: unknown) =>
  notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' });

function Total({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <Group justify="space-between">
      <Text size="sm" fw={bold ? 700 : undefined}>
        {label}
      </Text>
      <Text size="sm" fw={bold ? 700 : undefined}>
        {peso(value)}
      </Text>
    </Group>
  );
}


export function StatementPage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const [factor, setFactor] = useState('');
  const [adjustment, setAdjustment] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [issuing, setIssuing] = useState(false);
  const [issueDate, setIssueDate] = useState<string>(todayIso());
  const st = useQuery({ queryKey: ['statement', id], queryFn: () => api<StatementDetail>(`/billing/statements/${id}`) });
  // Guards sort and page with their category lines; the per-hour rates differ line by line, so they don't sort.
  const sum = (lines: StatementDetail['guards'][number]['lines'], key: 'rendered' | 'confirmed' | 'wages' | 'agencyFee') => lines.reduce((n, l) => n + Number(l[key]), 0);
  const guards = useTable(st.data?.guards, {
    guard: (g) => g.name,
    rendered: (g) => sum(g.lines, 'rendered'),
    confirmed: (g) => sum(g.lines, 'confirmed'),
    wages: (g) => sum(g.lines, 'wages'),
    fee: (g) => sum(g.lines, 'agencyFee'),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['statement', id] });
    queryClient.invalidateQueries({ queryKey: ['statements'] });
    queryClient.invalidateQueries({ queryKey: ['receivables'] });
  };
  const update = useMutation({
    mutationFn: (body: { confirmedFactor?: string; lines?: Array<{ id: number; confirmedHours: string }>; adjustments?: string }) => put(`/billing/statements/${id}`, body),
    onSuccess: () => {
      refresh();
      setEdits({});
      setAdjustment(null);
      notifications.show({ color: 'green', message: 'Statement updated' });
    },
    onError: notifyError,
  });
  const issue = useMutation({
    mutationFn: () => post<{ statementNo: string }>(`/billing/statements/${id}/issue`, { statementDate: issueDate }),
    onSuccess: (r) => {
      refresh();
      setIssuing(false);
      notifications.show({ color: 'green', message: `Issued as ${r.statementNo}` });
    },
    onError: notifyError,
  });
  const voidIt = useMutation({ mutationFn: () => post(`/billing/statements/${id}/void`), onSuccess: refresh, onError: notifyError });

  if (!st.data) return st.isError ? <Text c="red">{st.error.message}</Text> : <Loader />;
  const s = st.data;
  const draft = s.status === 'DRAFT' && can('billing.manage');
  const editCount = Object.keys(edits).length;

  return (
    <>
      <Anchor component={Link} to={`/billing?period=${s.period.id}`} size="sm">
        ← Billing statements
      </Anchor>
      <Group justify="space-between" align="flex-start" mt="xs" mb="md">
        <div>
          <Group gap="sm">
            <Title order={3}>{s.statementNo ?? 'Draft statement'}</Title>
            <Badge variant="light" color={STATEMENT_STATUS_COLORS[s.status]}>
              {STATEMENT_STATUS_LABELS[s.status]}
            </Badge>
          </Group>
          <Text size="sm" c="dimmed" mt={4}>
            {s.client.code} · {s.client.name} · {s.detachment?.name}
            {s.detachment?.buCode ? ` (${s.detachment.buCode})` : ''} · {s.period.code}, {displayDate(s.period.startDate)} to {displayDate(s.period.endDate)}
          </Text>
          {s.status === 'ISSUED' && (
            <Text size="sm" c="dimmed">
              Dated {displayDate(s.statementDate)} · due {displayDate(s.dueDate)} ({s.client.paymentTermsDays} days)
            </Text>
          )}
        </div>
        <Group gap="xs">
          <Button component="a" variant="default" href={`/api/billing/statements/${s.id}/excel`}>
            Excel
          </Button>
          {draft && <Button onClick={() => setIssuing(true)}>Issue statement</Button>}
          {s.status === 'ISSUED' && can('billing.manage') && Number(s.paid) === 0 && (
            <Button
              variant="subtle"
              color="red"
              onClick={() =>
                modals.openConfirmModal({
                  title: 'Void statement',
                  children: <Text size="sm">Void {s.statementNo}? Its number stays used. Generate the period's statements again to bill the detachment anew.</Text>,
                  labels: { confirm: 'Void', cancel: 'Cancel' },
                  confirmProps: { color: 'red' },
                  onConfirm: () => voidIt.mutate(),
                })
              }
            >
              Void
            </Button>
          )}
        </Group>
      </Group>

      <SimpleGrid cols={{ base: 1, md: draft ? 2 : 1 }} spacing="md" mb="md">
        <Paper withBorder p="md" maw={draft ? undefined : 480}>
          <Stack gap={4}>
            <Total label="Wages" value={s.wagesTotal} />
            <Total label="Agency fee" value={s.agencyFeeTotal} />
            {s.addOns
              .filter((a) => a.appliesTo === 'AMOUNT')
              .map((a) => (
                <Total key={a.name} label={`${a.type === 'ADD' ? 'Add' : 'Less'}: ${a.name} (${Number(a.percent)}%)`} value={a.amount} />
              ))}
            <Total label={`VAT on agency fee (${Math.round(Number(s.vatRate) * 100)}%)`} value={s.vatAmount} />
            {Number(s.adjustments) !== 0 && <Total label="Adjustments" value={s.adjustments} />}
            {s.deductions.map((x) => (
              <Total key={x.name} label={`Less: ${x.name}`} value={`-${x.amount}`} />
            ))}
            <Total label="Total amount due" value={s.totalAmount} bold />
            {s.status === 'ISSUED' && (
              <>
                <Total label="Paid" value={s.paid} />
                <Total label="Balance" value={s.balance} bold />
              </>
            )}
          </Stack>
        </Paper>
        {draft && (
          <Paper withBorder p="md">
            <Text size="sm" fw={600} mb={4}>
              Confirmed hours
            </Text>
            <Text size="xs" c="dimmed" mb="xs">
              Wages are billed on confirmed hours, the agency fee on rendered hours. Apply the client's confirmation factor to every line (e.g. 0.93),
              or correct single lines below.
            </Text>
            <Group align="flex-end" gap="xs">
              <TextInput label="Factor" placeholder="0.93" w={100} value={factor} onChange={(e) => setFactor(e.currentTarget.value)} />
              <Button variant="default" disabled={!factor} loading={update.isPending} onClick={() => update.mutate({ confirmedFactor: factor })}>
                Apply to all lines
              </Button>
            </Group>
            <Group align="flex-end" gap="xs" mt="sm">
              <TextInput label="Statement adjustment" placeholder="0.00" w={160} value={adjustment ?? s.adjustments} onChange={(e) => setAdjustment(e.currentTarget.value)} />
              <Button variant="default" disabled={adjustment === null} loading={update.isPending} onClick={() => update.mutate({ adjustments: adjustment ?? '0' })}>
                Save
              </Button>
            </Group>
          </Paper>
        )}
      </SimpleGrid>

      {draft && editCount > 0 && (
        <Alert color="blue" mb="sm">
          <Group justify="space-between">
            <Text size="sm">{editCount} changed lines</Text>
            <Group gap="xs">
              <Button size="xs" variant="default" onClick={() => setEdits({})}>
                Discard
              </Button>
              <Button size="xs" loading={update.isPending} onClick={() => update.mutate({ lines: Object.entries(edits).map(([lineId, confirmedHours]) => ({ id: Number(lineId), confirmedHours })) })}>
                Save changes
              </Button>
            </Group>
          </Group>
        </Alert>
      )}

      <Paper withBorder p="md">
        <Table.ScrollContainer minWidth={1150}>
          <Table verticalSpacing={4} fz="sm">
            <Table.Thead>
              <Table.Tr>
                <SortTh by="guard" {...guards.sortProps}>
                  Guard / category
                </SortTh>
                <SortTh by="rendered" ta="right" {...guards.sortProps}>
                  Rendered hrs
                </SortTh>
                <SortTh by="confirmed" ta="right" {...guards.sortProps}>
                  Confirmed hrs
                </SortTh>
                <Table.Th ta="right">Payroll rate</Table.Th>
                <Table.Th ta="right">Wage rate</Table.Th>
                <Table.Th ta="right">Fee rate</Table.Th>
                <Table.Th ta="right">Billing rate</Table.Th>
                <SortTh by="wages" ta="right" {...guards.sortProps}>
                  Wages
                </SortTh>
                <SortTh by="fee" ta="right" {...guards.sortProps}>
                  Agency fee
                </SortTh>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {guards.rows.map((g) => (
                <Fragment key={g.employeeId}>
                  <Table.Tr bg="var(--mantine-color-gray-0)">
                    <Table.Td colSpan={9} fw={600}>
                      {g.name}{' '}
                      <Text span size="xs" c="dimmed" fw={400}>
                        {g.employeeNo} · {g.position}
                      </Text>
                    </Table.Td>
                  </Table.Tr>
                  {g.lines.map((l) => (
                    <Table.Tr key={l.id}>
                      <Table.Td pl="lg">{HOUR_CATEGORY_INFO[l.category].label}</Table.Td>
                      <Table.Td ta="right">{hrs(l.rendered)}</Table.Td>
                      <Table.Td ta="right">
                        {draft ? (
                          <TextInput
                            size="xs"
                            w={90}
                            ml="auto"
                            styles={{ input: { textAlign: 'right' } }}
                            value={edits[l.id] ?? l.confirmed}
                            onChange={(e) => {
                              // Read now: the event's target is gone by the time the updater runs.
                              const value = e.currentTarget.value;
                              setEdits((prev) => ({ ...prev, [l.id]: value }));
                            }}
                          />
                        ) : (
                          hrs(l.confirmed)
                        )}
                      </Table.Td>
                      <Table.Td ta="right" c="dimmed">
                        {l.payrollRate ? peso(l.payrollRate) : '—'}
                      </Table.Td>
                      <Table.Td ta="right" c={Number(l.wageRate) === 0 ? 'red' : undefined}>
                        {peso(l.wageRate)}
                      </Table.Td>
                      <Table.Td ta="right">{peso(l.agencyFeeRate)}</Table.Td>
                      <Table.Td ta="right">{peso((Number(l.wageRate) + Number(l.agencyFeeRate)).toFixed(2))}</Table.Td>
                      <Table.Td ta="right">{peso(l.wages)}</Table.Td>
                      <Table.Td ta="right">{peso(l.agencyFee)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Fragment>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        <TablePager {...guards.pagerProps} noun="guard" />
      </Paper>

      <Modal opened={issuing} onClose={() => setIssuing(false)} title="Issue statement">
        <Stack>
          <Text size="sm">
            Issuing numbers the statement and starts its {s.client.paymentTermsDays}-day payment terms. It can't be edited afterwards, only voided.
          </Text>
          <DateInput label="Statement date" valueFormat="DD MMM YYYY" value={issueDate} onChange={(v) => setIssueDate(v ? String(v).slice(0, 10) : '')} />
          <Group justify="flex-end">
            <Button disabled={!issueDate} loading={issue.isPending} onClick={() => issue.mutate()}>
              Issue
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
