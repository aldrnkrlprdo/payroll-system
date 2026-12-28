import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Anchor, Badge, Button, Group, List, Modal, Paper, Select, SimpleGrid, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { AdjustmentInput } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import type { z } from 'zod';
import { EmployeePicker, employeeLabel } from '../../components/EmployeePicker';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, post, put, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifySaved } from '../../lib/forms';
import { dateTime, peso } from '../../lib/reference';
import { periodLabel, usePeriodParam, type Period } from '../periods/api';
import { PeriodSelect } from '../periods/PeriodSelect';
import { AMOUNT_KEYS, type Adjustment, type AmountKey, type PayrollLineRow, type PayrollRun } from './api';
import { BocFileModal } from './BocFileModal';
import { LineDrawer } from './LineDrawer';
import { InfoLabel } from '../../components/InfoLabel';

const notifyError = (err: unknown) =>
  notifications.show({ color: 'red', title: 'Not done', message: err instanceof Error ? err.message : 'Something went wrong' });
const add = (...v: string[]) => v.reduce((n, x) => n + Math.round(Number(x) * 100), 0) / 100;

/** Totals of the given lines, in centavos so they add up exactly like the run's totals. */
const sumLines = (lines: readonly PayrollLineRow[]) =>
  Object.fromEntries(AMOUNT_KEYS.map((k) => [k, add(...lines.map((l) => l[k])).toFixed(2)])) as Record<AmountKey, string>;

const uniqueSorted = (values: Array<string | null>) => [...new Set(values.filter((v): v is string => Boolean(v)))].sort((a, b) => a.localeCompare(b));

/** The employer's contributions on a line or the totals: SSS (with EC), PhilHealth and Pag-IBIG. */
const employerShares = (l: Pick<PayrollLineRow, 'sssEr' | 'sssEc' | 'philhealthEr' | 'pagibigEr'>) => add(l.sssEr, l.sssEc, l.philhealthEr, l.pagibigEr);

/** What the cut-off cost per detachment: gross pay and the employer's contributions. */
function LaborCost({ lines }: { lines: PayrollLineRow[] }) {
  const groups = new Map<string, { client: string; detachment: string; employees: number; gross: number; shares: number }>();
  for (const l of lines) {
    const key = `${l.client ?? ''}|${l.detachment ?? ''}`;
    const g = groups.get(key) ?? { client: l.client ?? '', detachment: l.detachment ?? 'No detachment', employees: 0, gross: 0, shares: 0 };
    g.employees += 1;
    g.gross = add(String(g.gross), l.grossPay);
    g.shares = add(String(g.shares), String(employerShares(l)));
    groups.set(key, g);
  }
  const rows = [...groups.values()].sort((a, b) => a.client.localeCompare(b.client) || a.detachment.localeCompare(b.detachment));
  const table = useTable(rows, {
    detachment: (g) => `${g.detachment} ${g.client}`,
    employees: (g) => g.employees,
    gross: (g) => g.gross,
    shares: (g) => g.shares,
    cost: (g) => add(String(g.gross), String(g.shares)),
  });
  const total = rows.reduce((t, g) => ({ employees: t.employees + g.employees, gross: add(String(t.gross), String(g.gross)), shares: add(String(t.shares), String(g.shares)) }), { employees: 0, gross: 0, shares: 0 });
  const money = (n: number) => peso(n.toFixed(2));
  return (
    <Paper withBorder p="md" mt="md">
      <Text fw={600}>Labor cost per detachment</Text>
      <Text size="sm" c="dimmed" mb="sm">
        Gross pay plus the employer&apos;s SSS (with EC), PhilHealth and Pag-IBIG contributions: what the cut-off cost, to compare with what was billed.
      </Text>
      <Table.ScrollContainer minWidth={640} type="native">
        <Table verticalSpacing="xs" fz="sm">
          <Table.Thead>
            <Table.Tr>
              <SortTh by="detachment" {...table.sortProps}>
                Detachment
              </SortTh>
              <SortTh by="employees" ta="right" {...table.sortProps}>
                Employees
              </SortTh>
              <SortTh by="gross" ta="right" {...table.sortProps}>
                Gross pay
              </SortTh>
              <SortTh by="shares" ta="right" {...table.sortProps}>
                Employer shares
              </SortTh>
              <SortTh by="cost" ta="right" {...table.sortProps}>
                Labor cost
              </SortTh>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {table.rows.map((g) => (
              <Table.Tr key={`${g.client}|${g.detachment}`}>
                <Table.Td>
                  {g.detachment}
                  {g.client && (
                    <Text span size="xs" c="dimmed">
                      {' '}
                      · {g.client}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right">{g.employees}</Table.Td>
                <Table.Td ta="right">{money(g.gross)}</Table.Td>
                <Table.Td ta="right">{money(g.shares)}</Table.Td>
                <Table.Td ta="right" fw={600}>
                  {money(add(String(g.gross), String(g.shares)))}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr fw={700}>
              <Table.Td>Total</Table.Td>
              <Table.Td ta="right">{total.employees}</Table.Td>
              <Table.Td ta="right">{money(total.gross)}</Table.Td>
              <Table.Td ta="right">{money(total.shares)}</Table.Td>
              <Table.Td ta="right">{money(add(String(total.gross), String(total.shares)))}</Table.Td>
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </Table.ScrollContainer>
      <TablePager {...table.pagerProps} noun="detachment" />
    </Paper>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Paper withBorder p="sm">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text fw={700} size="lg">
        {value}
      </Text>
    </Paper>
  );
}

type AdjValues = z.input<typeof AdjustmentInput>;
type AdjOutput = z.output<typeof AdjustmentInput>;

function AdjustmentForm({ period, periods, adjustment, onDone }: { period: Period; periods: Period[]; adjustment?: Adjustment; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<AdjValues, unknown, AdjOutput>({
    resolver: zodResolver(AdjustmentInput),
    defaultValues: adjustment
      ? { employeeId: adjustment.employeeId, periodId: period.id, sourcePeriodId: adjustment.sourcePeriodId, description: adjustment.description, amount: adjustment.amount }
      : { employeeId: 0, periodId: period.id, sourcePeriodId: null, description: '', amount: '' },
  });
  const save = useMutation({
    mutationFn: (v: AdjOutput) => (adjustment ? put(`/payroll/adjustments/${adjustment.id}`, v) : post('/payroll/adjustments', v)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['adjustments'] });
      const done = adjustment ? 'Adjustment updated' : 'Adjustment added';
      notifySaved(period.status === 'LOCKED' ? `${done}. Recompute the payroll to include it.` : done);
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <Stack gap="sm">
        <Controller
          control={form.control}
          name="employeeId"
          render={({ field, fieldState }) => (
            <EmployeePicker
              label="Employee"
              withAsterisk
              value={field.value || null}
              initialLabel={adjustment && employeeLabel(adjustment.employeeName, adjustment.employeeNo)}
              onChange={(v) => field.onChange(v ?? 0)}
              error={fieldState.error ? 'Select the employee' : undefined}
            />
          )}
        />
        <TextInput label="Description" withAsterisk placeholder="e.g. Underpaid night differential, Oct 1-15" {...form.register('description')} error={form.formState.errors.description?.message} />
        <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
          <TextInput
            label={<InfoLabel label="Amount" info="Negative to deduct" />}
            withAsterisk
            placeholder="0.00"
            {...form.register('amount')}
            error={form.formState.errors.amount?.message}
          />
          <Controller
            control={form.control}
            name="sourcePeriodId"
            render={({ field }) => (
              <Select
                label={<InfoLabel label="Corrects period" info="Optional" />}
                clearable
                data={periods.filter((p) => p.id !== period.id).map((p) => ({ value: String(p.id), label: periodLabel(p) }))}
                value={field.value ? String(field.value) : null}
                onChange={(v) => field.onChange(v ? Number(v) : null)}
              />
            )}
          />
        </SimpleGrid>
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            {adjustment ? 'Save' : 'Add adjustment'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function Adjustments({ period, periods }: { period: Period; periods: Period[] }) {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  // undefined: the form is closed; null: adding an adjustment.
  const [editing, setEditing] = useState<Adjustment | null | undefined>(undefined);
  const rows = useQuery({ queryKey: ['adjustments', period.id], queryFn: () => api<Adjustment[]>(`/payroll/adjustments${qs({ periodId: period.id })}`) });
  const table = useTable(rows.data, { employee: (a) => a.employeeName, description: (a) => a.description, amount: (a) => Number(a.amount) });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/payroll/adjustments/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['adjustments'] });
      notifySaved(period.status === 'LOCKED' ? 'Adjustment removed. Recompute the payroll to leave it out.' : 'Adjustment removed');
    },
    onError: notifyError,
  });
  const editable = period.status !== 'FINALIZED' && can('payroll.compute');
  return (
    <Paper withBorder p="md" mt="md">
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={5}>Adjustments</Title>
          <Text size="xs" c="dimmed">
            Corrections paid or deducted in this cut-off, e.g. an underpayment found after a period was finalized.
          </Text>
        </div>
        {editable && (
          <Button size="xs" variant="default" onClick={() => setEditing(null)}>
            Add adjustment
          </Button>
        )}
      </Group>
      {Boolean(rows.data?.length) && (
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <SortTh by="employee" {...table.sortProps}>
                Employee
              </SortTh>
              <SortTh by="description" {...table.sortProps}>
                Adjustment
              </SortTh>
              <SortTh by="amount" ta="right" {...table.sortProps}>
                Amount
              </SortTh>
              {editable && <Table.Th />}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {table.rows.map((a) => (
              <Table.Tr key={a.id}>
                <Table.Td>
                  {a.employeeName}
                  <Text size="xs" c="dimmed">
                    {a.employeeNo}
                  </Text>
                </Table.Td>
                <Table.Td>
                  {a.description}
                  {a.sourcePeriod && (
                    <Text size="xs" c="dimmed">
                      corrects {a.sourcePeriod}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right" c={Number(a.amount) < 0 ? 'red' : undefined}>
                  {peso(a.amount)}
                </Table.Td>
                {editable && (
                  <Table.Td w={80}>
                    <RowActions
                      edit={{ label: 'Edit adjustment', onClick: () => setEditing(a) }}
                      remove={{
                        label: 'Remove adjustment',
                        onClick: () => remove.mutate(a.id),
                        confirm: { title: 'Remove adjustment', confirmLabel: 'Remove', message: `Remove the ${peso(a.amount)} adjustment for ${a.employeeName}: ${a.description}?` },
                      }}
                    />
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <TablePager {...table.pagerProps} noun="adjustment" />
      {rows.data?.length === 0 && (
        <Text size="sm" c="dimmed">
          None.
        </Text>
      )}
      <Modal opened={editing !== undefined} onClose={() => setEditing(undefined)} title={editing ? 'Edit adjustment' : 'Add adjustment'} size="lg">
        {editing !== undefined && <AdjustmentForm period={period} periods={periods} adjustment={editing ?? undefined} onDone={() => setEditing(undefined)} />}
      </Modal>
    </Paper>
  );
}

export function PayrollPage() {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const { periods, period, selectPeriod } = usePeriodParam('latest');
  const [lineId, setLineId] = useState<number | null>(null);
  const [bocOpen, setBocOpen] = useState(false);
  const run = useQuery({
    queryKey: ['payroll-run', period?.id],
    queryFn: () => api<PayrollRun | null>(`/payroll/runs${qs({ periodId: period!.id })}`),
    enabled: Boolean(period),
  });
  const compute = useMutation({
    mutationFn: () => post<{ runId: number; lines: number; warnings: string[] }>('/payroll/runs', { periodId: period!.id }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['payroll-run'] });
      queryClient.invalidateQueries({ queryKey: ['period-checklist'] });
      notifications.show({ color: r.warnings.length ? 'yellow' : 'green', message: `Payroll computed for ${r.lines} employees${r.warnings.length ? ', with warnings' : ''}.` });
    },
    onError: notifyError,
  });

  const r = run.data;
  const t = r?.totals;

  // Filters on the lines: name or employee no., client and detachment.
  const [search, setSearch] = useState('');
  const [client, setClient] = useState<string | null>(null);
  const [detachment, setDetachment] = useState<string | null>(null);
  // A client or detachment picked for one cut-off may have no lines in another.
  useEffect(() => {
    setClient(null);
    setDetachment(null);
  }, [period?.id]);
  const clients = useMemo(() => uniqueSorted(r?.lines.map((l) => l.client) ?? []), [r]);
  const detachments = useMemo(() => uniqueSorted(r?.lines.filter((l) => !client || l.client === client).map((l) => l.detachment) ?? []), [r, client]);
  const filtering = Boolean(search.trim() || client || detachment);
  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (r?.lines ?? []).filter((l) => {
      if (client && l.client !== client) return false;
      if (detachment && l.detachment !== detachment) return false;
      const text = `${l.employeeName} ${l.employeeNo ?? ''}`.toLowerCase();
      return terms.every((w) => text.includes(w));
    });
  }, [r, search, client, detachment]);
  const shown = filtering || !t ? sumLines(filtered) : t;

  const lines = useTable(filtered, {
    employee: (l) => l.employeeName,
    basic: (l) => Number(l.basicPay),
    allowances: (l) => add(l.allowance, l.silIncentive),
    ot: (l) => Number(l.overtimePay),
    nd: (l) => Number(l.nightDiffPay),
    holiday: (l) => Number(l.holidayPay),
    gross: (l) => Number(l.grossPay),
    contributions: (l) => add(l.sssEe, l.philhealthEe, l.pagibigEe),
    tax: (l) => Number(l.withholdingTax),
    loans: (l) => add(l.loanTotal, l.otherDeductions),
    reimbursements: (l) => add(l.reimbursements, l.adjustments),
    net: (l) => Number(l.netPay),
  });
  const confirmCompute = () =>
    modals.openConfirmModal({
      title: r ? 'Recompute payroll' : 'Compute payroll',
      children: <Text size="sm">{r ? 'Replace the draft payroll with a new computation from the approved DTR, leave, expenses and adjustments?' : `Compute the payroll of ${period?.code} from its approved DTR, leave, expenses and adjustments?`}</Text>,
      labels: { confirm: r ? 'Recompute' : 'Compute', cancel: 'Cancel' },
      onConfirm: () => compute.mutate(),
    });

  return (
    <>
      <Title order={3} mb="md">
        Payroll
      </Title>
      <PeriodSelect periods={periods.data} period={period} onChange={selectPeriod}>
        {period?.status === 'LOCKED' && can('payroll.compute') && (
          <Button onClick={confirmCompute} loading={compute.isPending}>
            {r ? 'Recompute' : 'Compute payroll'}
          </Button>
        )}
        {r && (
          <>
            <Button component="a" variant="default" href={`/api/payroll/runs/${r.id}/payslips.pdf`} target="_blank">
              Payslips (PDF)
            </Button>
            {can('reports.export') && (
              <Button component="a" variant="default" href={`/api/reports/payroll-register.xlsx?runId=${r.id}`}>
                Payroll register (Excel)
              </Button>
            )}
            {can('reports.export') && can('employees.readSensitive') && (
              <Button variant="default" onClick={() => setBocOpen(true)}>
                BOC payroll file
              </Button>
            )}
          </>
        )}
      </PeriodSelect>
      {r && <BocFileModal runId={r.id} opened={bocOpen} onClose={() => setBocOpen(false)} />}

      {period?.status === 'OPEN' && (
        <Alert color="blue" mb="md">
          Payroll is computed once the period is locked, after the DTR, leave and expenses are approved.{' '}
          <Anchor component={Link} to={`/periods?period=${period.id}`} inherit>
            Go to the period
          </Anchor>
        </Alert>
      )}

      {r && t && (
        <>
          <Group gap="xs" mb="sm">
            <Badge variant="light" color={r.status === 'FINAL' ? 'green' : 'yellow'}>
              {r.status === 'FINAL' ? 'Final' : 'Draft'}
            </Badge>
            <Text size="sm" c="dimmed">
              Computed {dateTime(r.computedAt)} by {r.computedBy}
              {r.status === 'FINAL' && ` · ${r.payslipsGenerated} payslips stored`}
            </Text>
          </Group>
          {r.warnings.length > 0 && (
            <Alert color="yellow" mb="md" title="Check these">
              <List size="sm">
                {r.warnings.map((w) => (
                  <List.Item key={w}>{w}</List.Item>
                ))}
              </List>
            </Alert>
          )}
          <SimpleGrid cols={{ base: 2, md: 3, lg: 6 }} spacing="sm" mb="md">
            <Stat label="Employees" value={String(r.lineCount)} />
            <Stat label="Gross pay" value={peso(t.grossPay)} />
            <Stat label="Deductions" value={peso(t.totalDeductions)} />
            <Stat label="Net pay" value={peso(t.netPay)} />
            <Stat label="Employer shares" value={peso(employerShares(t).toFixed(2))} />
            <Stat label="Labor cost" value={peso(add(t.grossPay, String(employerShares(t))).toFixed(2))} />
          </SimpleGrid>

          <Paper withBorder p="md">
            <Group gap="sm" mb="sm" align="flex-end">
              <TextInput placeholder="Search name or employee no." value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={260} />
              <Select
                placeholder="All clients"
                data={clients}
                value={client}
                onChange={(v) => {
                  setClient(v);
                  setDetachment(null);
                }}
                clearable
                searchable
                w={200}
              />
              <Select placeholder="All detachments" data={detachments} value={detachment} onChange={setDetachment} clearable searchable w={240} />
              {filtering && (
                <>
                  <Text size="sm" c="dimmed">
                    {filtered.length} of {r.lines.length} employees
                  </Text>
                  <Button
                    variant="subtle"
                    size="xs"
                    onClick={() => {
                      setSearch('');
                      setClient(null);
                      setDetachment(null);
                    }}
                  >
                    Clear filters
                  </Button>
                </>
              )}
            </Group>
            <Table.ScrollContainer minWidth={1300} type="native">
              <Table verticalSpacing="xs" highlightOnHover fz="sm" className="frozen-table">
                <Table.Thead>
                  <Table.Tr>
                    <SortTh by="employee" className="frozen-start" {...lines.sortProps}>
                      Employee
                    </SortTh>
                    <SortTh by="basic" ta="right" {...lines.sortProps}>
                      Basic
                    </SortTh>
                    <SortTh by="allowances" ta="right" title="Allowances set in Settings, e.g. service incentive leave" {...lines.sortProps}>
                      Allowances
                    </SortTh>
                    <SortTh by="ot" ta="right" {...lines.sortProps}>
                      OT
                    </SortTh>
                    <SortTh by="nd" ta="right" {...lines.sortProps}>
                      ND
                    </SortTh>
                    <SortTh by="holiday" ta="right" {...lines.sortProps}>
                      Holiday
                    </SortTh>
                    <SortTh by="gross" ta="right" {...lines.sortProps}>
                      Gross
                    </SortTh>
                    <SortTh by="contributions" ta="right" {...lines.sortProps}>
                      SSS / PH / PI
                    </SortTh>
                    <SortTh by="tax" ta="right" {...lines.sortProps}>
                      Tax
                    </SortTh>
                    <SortTh by="loans" ta="right" title="Loans, and deductions set in Settings, e.g. the cash bond" {...lines.sortProps}>
                      Loans / other
                    </SortTh>
                    <SortTh by="reimbursements" ta="right" {...lines.sortProps}>
                      Reimb. / adj.
                    </SortTh>
                    <SortTh by="net" ta="right" className="frozen-end" {...lines.sortProps}>
                      Net pay
                    </SortTh>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {lines.rows.map((l) => (
                    <Table.Tr key={l.id} style={{ cursor: 'pointer' }} onClick={() => setLineId(l.id)}>
                      <Table.Td className="frozen-start" style={{ whiteSpace: 'nowrap' }}>
                        <Group gap={6} wrap="nowrap">
                          <Text size="sm">{l.employeeName}</Text>
                          {l.officer && (
                            <Badge size="xs" variant="light" color="grape" title="Executive in Settings → Payroll: no DTR needed while Active; paid fixed days">
                              Executive
                            </Badge>
                          )}
                          {l.daysPerMonth ? (
                            <Badge size="xs" variant="light" color="indigo" title={`Executive: paid ${l.daysPerMonth} days a month (${Number(l.fixedPayDays)} this cut-off), not by DTR`}>
                              {l.daysPerMonth}-day
                            </Badge>
                          ) : l.fixedPayDays ? (
                            <Badge size="xs" variant="light" color="gray" title={`Not on timekeeping: paid a fixed ${Number(l.fixedPayDays)} days this cut-off`}>
                              Fixed {Number(l.fixedPayDays)}d
                            </Badge>
                          ) : null}
                        </Group>
                        <Text size="xs" c="dimmed">
                          {[l.employeeNo, l.detachment].filter(Boolean).join(' · ')}
                        </Text>
                      </Table.Td>
                      <Table.Td ta="right">{peso(l.basicPay)}</Table.Td>
                      <Table.Td ta="right">{peso(add(l.allowance, l.silIncentive).toFixed(2))}</Table.Td>
                      <Table.Td ta="right">{peso(l.overtimePay)}</Table.Td>
                      <Table.Td ta="right">{peso(l.nightDiffPay)}</Table.Td>
                      <Table.Td ta="right">{peso(l.holidayPay)}</Table.Td>
                      <Table.Td ta="right" fw={600}>
                        {peso(l.grossPay)}
                      </Table.Td>
                      <Table.Td ta="right">{peso(add(l.sssEe, l.philhealthEe, l.pagibigEe).toFixed(2))}</Table.Td>
                      <Table.Td ta="right">{peso(l.withholdingTax)}</Table.Td>
                      <Table.Td ta="right">{peso(add(l.loanTotal, l.otherDeductions).toFixed(2))}</Table.Td>
                      <Table.Td ta="right">{peso(add(l.reimbursements, l.adjustments).toFixed(2))}</Table.Td>
                      <Table.Td ta="right" fw={700} className="frozen-end">
                        {peso(l.netPay)}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
                <Table.Tfoot>
                  <Table.Tr fw={700}>
                    <Table.Td className="frozen-start">{filtering ? 'Total shown' : 'Total'}</Table.Td>
                    <Table.Td ta="right">{peso(shown.basicPay)}</Table.Td>
                    <Table.Td ta="right">{peso(add(shown.allowance, shown.silIncentive).toFixed(2))}</Table.Td>
                    <Table.Td ta="right">{peso(shown.overtimePay)}</Table.Td>
                    <Table.Td ta="right">{peso(shown.nightDiffPay)}</Table.Td>
                    <Table.Td ta="right">{peso(shown.holidayPay)}</Table.Td>
                    <Table.Td ta="right">{peso(shown.grossPay)}</Table.Td>
                    <Table.Td ta="right">{peso(add(shown.sssEe, shown.philhealthEe, shown.pagibigEe).toFixed(2))}</Table.Td>
                    <Table.Td ta="right">{peso(shown.withholdingTax)}</Table.Td>
                    <Table.Td ta="right">{peso(add(shown.loanTotal, shown.otherDeductions).toFixed(2))}</Table.Td>
                    <Table.Td ta="right">{peso(add(shown.reimbursements, shown.adjustments).toFixed(2))}</Table.Td>
                    <Table.Td ta="right" className="frozen-end">
                      {peso(shown.netPay)}
                    </Table.Td>
                  </Table.Tr>
                </Table.Tfoot>
              </Table>
            </Table.ScrollContainer>
            <TablePager {...lines.pagerProps} noun="employee" />
          </Paper>
          <LaborCost lines={filtered} />
        </>
      )}
      {period && period.status !== 'OPEN' && run.isSuccess && !r && (
        <Paper withBorder p="md">
          <Text c="dimmed">Not computed yet.</Text>
        </Paper>
      )}

      {period && periods.data && <Adjustments period={period} periods={periods.data} />}
      <LineDrawer lineId={lineId} onClose={() => setLineId(null)} />
    </>
  );
}
