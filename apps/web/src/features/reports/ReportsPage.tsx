import { BarChart } from '@mantine/charts';
import { Alert, Badge, Button, Group, Loader, Menu, Paper, SegmentedControl, Select, SimpleGrid, Stack, Table, Tabs, Text, Title } from '@mantine/core';
import { AGING_BUCKET_LABELS, AgingBucket, EMPLOYMENT_STATUS_LABELS, EmploymentStatus, LICENSE_WARNING_MONTHS } from '@payroll/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { todayIso, useReference } from '../../lib/reference';
import { periodLabel, usePeriods } from '../periods/api';

// Reports dashboard. One filter bar (cut-offs or a year, client, detachment) applies to every tab; each
// tab shows its own figures and generates its own reports from the same filters, so a download matches
// the screen.


interface Dashboard {
  range: string;
  periods: Array<{ id: number; code: string; month: string; endDate: string; runStatus: 'DRAFT' | 'FINAL' | null }>;
  payroll: {
    employees: number;
    grossPay: number;
    deductions: number;
    netPay: number;
    employerShares: number;
    laborCost: number;
    government: Record<'sss' | 'philhealth' | 'pagibig', { employee: number; employer: number }> & { tax: number };
    perPeriod: Array<{ code: string; computed: boolean; employees: number; grossPay: number; netPay: number; employerShares: number }>;
    byDetachment: Array<{ client: string; detachment: string; employees: number; grossPay: number; employerShares: number; laborCost: number }>;
  };
  billing: {
    statements: number;
    drafts: number;
    wages: number;
    agencyFee: number;
    vat: number;
    total: number;
    perPeriod: Array<{ code: string; total: number }>;
    byClient: Array<{ code: string; name: string; total: number }>;
  };
  receivables: { asOf: string; statements: number; total: number; overdue: number; buckets: Record<AgingBucket, number> };
  employees: { byStatus: Record<EmploymentStatus, number>; licensesExpired: number; licensesExpiring: number };
}

type Tab = 'overview' | 'payroll' | 'billing' | 'employees';
const TABS: Tab[] = ['overview', 'payroll', 'billing', 'employees'];

const REMITTANCES = [
  { value: 'SSS', label: 'SSS' },
  { value: 'PHILHEALTH', label: 'PhilHealth' },
  { value: 'PAGIBIG', label: 'Pag-IBIG' },
  { value: 'TAX', label: 'Withholding tax' },
];

const pesoFmt = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 });
const compactFmt = new Intl.NumberFormat('en-PH', { notation: 'compact', maximumFractionDigits: 1 });
const peso = (v: number) => pesoFmt.format(v);
const pesoShort = (v: number) => `₱${compactFmt.format(v)}`;
const num = { style: { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' } };

function Kpi({ label, value, hint, color }: { label: string; value: string; hint?: ReactNode; color?: string }) {
  return (
    <Paper withBorder p="md">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text size="xl" fw={700} c={color} mt={4} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </Text>
      {hint && (
        <Text size="xs" c="dimmed" mt={2}>
          {hint}
        </Text>
      )}
    </Paper>
  );
}

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md">
      <Title order={5}>{title}</Title>
      {description && (
        <Text size="xs" c="dimmed" mb="sm">
          {description}
        </Text>
      )}
      {children}
    </Paper>
  );
}

/** A tab's heading with its own download: the tab's report, built from the same filters. */
function TabHeader({
  title,
  description,
  report,
  href,
  canExport,
  extra,
}: {
  title: string;
  description: string;
  report: string;
  href: string | null;
  canExport: boolean;
  /** The tab's other reports, shown beside its main download. */
  extra?: ReactNode;
}) {
  return (
    <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
      <div>
        <Title order={4}>{title}</Title>
        <Text size="sm" c="dimmed">
          {description}
        </Text>
      </div>
      {canExport && (
        <Stack gap={2} align="flex-end">
          <Group gap="xs" justify="flex-end" wrap="wrap">
            {extra}
            <Button component="a" href={href ?? undefined} disabled={!href} color="brand.7">
              Download {report}
            </Button>
          </Group>
          {!href && (
            <Text size="xs" c="dimmed">
              Nothing to report in these cut-offs.
            </Text>
          )}
        </Stack>
      )}
    </Group>
  );
}

function EmptyRow({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <Table.Tr>
      <Table.Td colSpan={cols}>
        <Text size="sm" c="dimmed">
          {children}
        </Text>
      </Table.Td>
    </Table.Tr>
  );
}

export function ReportsPage() {
  const { can } = useAuth();
  const periods = usePeriods();
  const reference = useReference();

  // The tab is in the URL (?tab=), so a link or a reload opens the same one.
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'overview';
  const setTab = (t: Tab) =>
    setParams(
      (p) => {
        p.set('tab', t);
        return p;
      },
      { replace: true },
    );

  // ── Filters ──
  const [mode, setMode] = useState<'range' | 'year'>('range');
  const [fromPeriod, setFromPeriod] = useState<string | null>(null);
  const [toPeriod, setToPeriod] = useState<string | null>(null);
  const [year, setYear] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [detachmentId, setDetachmentId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  // Periods come newest first. Default: the last six cut-offs, and the latest year.
  useEffect(() => {
    const list = periods.data;
    if (!list?.length || toPeriod) return;
    setToPeriod(String(list[0]!.id));
    setFromPeriod(String(list[Math.min(5, list.length - 1)]!.id));
    setYear(list[0]!.code.slice(0, 4));
  }, [periods.data, toPeriod]);

  const periodOptions = (periods.data ?? []).map((p) => ({ value: String(p.id), label: periodLabel(p) }));
  const years = [...new Set((periods.data ?? []).map((p) => p.code.slice(0, 4)))];
  const clients = useMemo(() => {
    const seen = new Map<number, { value: string; label: string }>();
    for (const d of reference.data?.detachments ?? []) seen.set(d.client.id, { value: String(d.client.id), label: `${d.client.code} — ${d.client.name}` });
    return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [reference.data]);
  const detachments = (reference.data?.detachments ?? [])
    .filter((d) => !clientId || String(d.client.id) === clientId)
    .map((d) => ({ value: String(d.id), label: clientId ? d.name : `${d.name} (${d.client.code})` }));

  // Employment status only means something on the Employees tab: pay already computed counts everyone paid.
  const filter = {
    ...(mode === 'year' ? { year } : { fromPeriodId: fromPeriod, toPeriodId: toPeriod }),
    clientId,
    detachmentId,
    status: tab === 'employees' ? status : null,
  };
  const ready = mode === 'year' ? Boolean(year) : Boolean(fromPeriod && toPeriod);
  const dashboard = useQuery({
    queryKey: ['reports-dashboard', filter],
    queryFn: () => api<Dashboard>(`/reports/dashboard${qs(filter)}`),
    enabled: ready && can('reports.read'),
    placeholderData: (prev) => prev,
  });
  const data = dashboard.data;

  if (!can('reports.read')) {
    return (
      <Text c="dimmed" p="md">
        Your role cannot view reports.
      </Text>
    );
  }

  const computed = data?.periods.filter((p) => p.runStatus) ?? [];
  const drafts = computed.filter((p) => p.runStatus === 'DRAFT').length;
  const notComputed = (data?.periods.length ?? 0) - computed.length;
  const statusLabel = status ? EMPLOYMENT_STATUS_LABELS[status as EmploymentStatus] : 'All statuses';
  const trend =
    data?.payroll.perPeriod.map((p, i) => ({
      code: p.code,
      'Gross pay': p.grossPay,
      'Net pay': p.netPay,
      'Employer shares': p.employerShares,
      'Labor cost': p.grossPay + p.employerShares,
      Billed: data.billing.perPeriod[i]?.total ?? 0,
    })) ?? [];

  const canExport = can('reports.export');
  const scope = { clientId, detachmentId };
  // Each tab's own report, from the same filters.
  const periodFilter = mode === 'year' ? { year } : { fromPeriodId: fromPeriod, toPeriodId: toPeriod };
  // Receivables as of the end of the range, or today when the range runs past it.
  const rangeEnd = data?.periods.at(-1)?.endDate;
  const collectionsAsOf = rangeEnd && rangeEnd < todayIso() ? rangeEnd : todayIso();
  const download = {
    register: computed.length ? `/api/reports/payroll-register.xlsx${qs({ ...periodFilter, ...scope })}` : null,
    collections: `/api/collections/report.xlsx${qs({ asOf: collectionsAsOf, ...scope })}`,
    overview: `/api/reports/overview.xlsx${qs(filter)}`,
    payroll: computed.length ? `/api/reports/payroll-summary.xlsx${qs(filter)}` : null,
    billing: data?.billing.statements ? `/api/reports/billing-summary.xlsx${qs(filter)}` : null,
    employees: `/api/reports/employees.xlsx${qs({ status, ...scope })}`,
  };

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={3}>Reports</Title>
          <Text size="sm" c="dimmed">
            {data ? `${data.range} · ${computed.length} of ${data.periods.length} cut-offs computed` : 'Choose the cut-offs to report on.'}
          </Text>
        </div>
        {dashboard.isFetching && <Loader size="sm" />}
      </Group>

      {/* ── Filter bar: applies to every tab ── */}
      <Paper withBorder p="md">
        <Group align="flex-end" gap="sm" wrap="wrap">
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Period
            </Text>
            <SegmentedControl
              value={mode}
              onChange={(v) => setMode(v as 'range' | 'year')}
              data={[
                { value: 'range', label: 'Cut-offs' },
                { value: 'year', label: 'Year' },
              ]}
            />
          </Stack>
          {mode === 'range' ? (
            <>
              <Select label="From" w={260} data={periodOptions} value={fromPeriod} onChange={setFromPeriod} searchable allowDeselect={false} />
              <Select label="To" w={260} data={periodOptions} value={toPeriod} onChange={setToPeriod} searchable allowDeselect={false} />
            </>
          ) : (
            <Select label="Year" w={120} data={years} value={year} onChange={setYear} allowDeselect={false} />
          )}
          <Select
            label="Client"
            placeholder="All clients"
            clearable
            searchable
            w={240}
            data={clients}
            value={clientId}
            onChange={(v) => {
              setClientId(v);
              setDetachmentId(null);
            }}
          />
          <Select label="Detachment" placeholder="All detachments" clearable searchable w={240} data={detachments} value={detachmentId} onChange={setDetachmentId} />
        </Group>
      </Paper>

      {dashboard.isError && <Alert color="red">{(dashboard.error as Error).message}</Alert>}

      <Tabs value={tab} onChange={(v) => v && setTab(v as Tab)}>
        <Tabs.List mb="md">
          <Tabs.Tab value="overview">Overview</Tabs.Tab>
          <Tabs.Tab value="payroll">Payroll</Tabs.Tab>
          <Tabs.Tab value="billing">Billing &amp; collections</Tabs.Tab>
          <Tabs.Tab value="employees">Employees</Tabs.Tab>
        </Tabs.List>

        {data && (drafts > 0 || notComputed > 0) && (tab === 'overview' || tab === 'payroll') && (
          <Alert color="yellow" variant="light" py="xs" mb="md">
            {[drafts > 0 && `${drafts} cut-off${drafts > 1 ? 's are' : ' is'} still draft`, notComputed > 0 && `${notComputed} not computed yet (counted as zero)`]
              .filter(Boolean)
              .join('; ')}
            .
          </Alert>
        )}

        {data && (
          <>
            {/* ── Overview: the headline figures and the margin ── */}
            <Tabs.Panel value="overview">
              <Stack gap="md">
                <TabHeader
                  title="Overview"
                  description="The headline figures of the cut-offs and the margin over labor cost."
                  report="overview"
                  href={download.overview}
                  canExport={canExport}
                />
                <SimpleGrid cols={{ base: 1, xs: 2, lg: 4 }} spacing="md">
                  <Kpi label="Labor cost" value={peso(data.payroll.laborCost)} hint={`${data.payroll.employees} employees paid`} />
                  <Kpi label="Billed" value={peso(data.billing.total)} hint={`${data.billing.statements} statements`} />
                  <Kpi
                    label="Billed less labor cost"
                    value={peso(data.billing.total - data.payroll.laborCost)}
                    color={data.billing.total < data.payroll.laborCost ? 'brand.7' : 'teal.8'}
                    hint="Before VAT and other costs"
                  />
                  <Kpi
                    label="Receivables"
                    value={peso(data.receivables.total)}
                    color={data.receivables.overdue > 0 ? 'brand.7' : undefined}
                    hint={`Overdue ${pesoShort(data.receivables.overdue)} · as of today`}
                  />
                </SimpleGrid>
                <Panel title="Billed vs labor cost" description="What the clients were billed against what the guards cost, per cut-off.">
                  <BarChart
                    h={280}
                    data={trend}
                    dataKey="code"
                    series={[
                      { name: 'Billed', color: 'teal.7' },
                      { name: 'Labor cost', color: 'brand.7' },
                    ]}
                    valueFormatter={pesoShort}
                    withLegend
                    tickLine="y"
                    xAxisProps={{ interval: 'preserveStartEnd' }}
                  />
                </Panel>
              </Stack>
            </Tabs.Panel>

            {/* ── Payroll ── */}
            <Tabs.Panel value="payroll">
              <Stack gap="md">
                <TabHeader
                  title="Payroll"
                  description="Pay, contributions and labor cost over the cut-offs, by the detachment each guard was paid under."
                  report="payroll summary"
                  href={download.payroll}
                  canExport={canExport}
                  extra={
                    <>
                      <Button variant="default" component="a" href={download.register ?? undefined} disabled={!download.register}>
                        Payroll register
                      </Button>
                      <RemittanceMenu period={periodFilter} disabled={!computed.length} />
                    </>
                  }
                />
                <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
                  <Kpi label="Gross pay" value={peso(data.payroll.grossPay)} hint={`${data.payroll.employees} employees paid`} />
                  <Kpi label="Net pay" value={peso(data.payroll.netPay)} hint={`Deductions ${pesoShort(data.payroll.deductions)}`} />
                  <Kpi label="Labor cost" value={peso(data.payroll.laborCost)} hint={`Employer shares ${pesoShort(data.payroll.employerShares)}`} />
                </SimpleGrid>
                <Panel title="Payroll per cut-off" description="Gross pay, net pay and the employer's contributions.">
                  <BarChart
                    h={260}
                    data={trend}
                    dataKey="code"
                    series={[
                      { name: 'Gross pay', color: 'graphite.7' },
                      { name: 'Net pay', color: 'graphite.4' },
                      { name: 'Employer shares', color: 'brand.5' },
                    ]}
                    valueFormatter={pesoShort}
                    withLegend
                    tickLine="y"
                    xAxisProps={{ interval: 'preserveStartEnd' }}
                  />
                </Panel>
                <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
                  <Panel title="Government contributions" description="Employee and employer shares over the cut-offs.">
                    <Table verticalSpacing={6} fz="sm">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th />
                          <Table.Th {...num}>Employee</Table.Th>
                          <Table.Th {...num}>Employer</Table.Th>
                          <Table.Th {...num}>Total</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {(
                          [
                            ['SSS (with EC)', data.payroll.government.sss],
                            ['PhilHealth', data.payroll.government.philhealth],
                            ['Pag-IBIG', data.payroll.government.pagibig],
                          ] as const
                        ).map(([label, g]) => (
                          <Table.Tr key={label}>
                            <Table.Td>{label}</Table.Td>
                            <Table.Td {...num}>{peso(g.employee)}</Table.Td>
                            <Table.Td {...num}>{peso(g.employer)}</Table.Td>
                            <Table.Td {...num}>{peso(g.employee + g.employer)}</Table.Td>
                          </Table.Tr>
                        ))}
                        <Table.Tr>
                          <Table.Td>Withholding tax</Table.Td>
                          <Table.Td {...num}>{peso(data.payroll.government.tax)}</Table.Td>
                          <Table.Td {...num}>—</Table.Td>
                          <Table.Td {...num}>{peso(data.payroll.government.tax)}</Table.Td>
                        </Table.Tr>
                      </Table.Tbody>
                    </Table>
                  </Panel>
                  <Panel title="Labor cost per detachment" description="Highest first. The payroll summary report has every detachment.">
                    <Table.ScrollContainer minWidth={480}>
                      <Table verticalSpacing={6} fz="sm" striped>
                        <Table.Thead>
                          <Table.Tr>
                            <Table.Th>Detachment</Table.Th>
                            <Table.Th {...num}>Employees</Table.Th>
                            <Table.Th {...num}>Gross pay</Table.Th>
                            <Table.Th {...num}>Labor cost</Table.Th>
                          </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                          {[...data.payroll.byDetachment]
                            .sort((a, b) => b.laborCost - a.laborCost)
                            .slice(0, 10)
                            .map((g) => (
                              <Table.Tr key={`${g.client}|${g.detachment}`}>
                                <Table.Td>
                                  {g.detachment}{' '}
                                  <Text span size="xs" c="dimmed">
                                    {g.client}
                                  </Text>
                                </Table.Td>
                                <Table.Td {...num}>{g.employees}</Table.Td>
                                <Table.Td {...num}>{peso(g.grossPay)}</Table.Td>
                                <Table.Td {...num}>{peso(g.laborCost)}</Table.Td>
                              </Table.Tr>
                            ))}
                          {!data.payroll.byDetachment.length && <EmptyRow cols={4}>No payroll in these cut-offs.</EmptyRow>}
                        </Table.Tbody>
                      </Table>
                    </Table.ScrollContainer>
                  </Panel>
                </SimpleGrid>
              </Stack>
            </Tabs.Panel>

            {/* ── Billing & collections ── */}
            <Tabs.Panel value="billing">
              <Stack gap="md">
                <TabHeader
                  title="Billing & collections"
                  description="What the clients were billed in the cut-offs, and what they still owe today."
                  report="billing summary"
                  href={download.billing}
                  canExport={canExport}
                  extra={
                    <Button variant="default" component="a" href={download.collections} title={`Unpaid statements and their aging as of ${collectionsAsOf}`}>
                      Collection report
                    </Button>
                  }
                />
                <SimpleGrid cols={{ base: 1, xs: 2, lg: 4 }} spacing="md">
                  <Kpi label="Billed" value={peso(data.billing.total)} hint={`${data.billing.statements} statements${data.billing.drafts ? `, ${data.billing.drafts} draft` : ''}`} />
                  <Kpi label="Agency fee" value={peso(data.billing.agencyFee)} hint={`Wages ${pesoShort(data.billing.wages)}`} />
                  <Kpi
                    label="Receivables"
                    value={peso(data.receivables.total)}
                    hint={`${data.receivables.statements} unpaid statements · as of today`}
                  />
                  <Kpi label="Overdue" value={peso(data.receivables.overdue)} color={data.receivables.overdue > 0 ? 'brand.7' : undefined} hint="Past the due date" />
                </SimpleGrid>
                <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
                  <Panel title="Billed per client" description="Statements of the cut-offs (draft and issued), highest first.">
                    <Table verticalSpacing={6} fz="sm" striped>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Client</Table.Th>
                          <Table.Th {...num}>Billed</Table.Th>
                          <Table.Th {...num}>Share</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {data.billing.byClient.slice(0, 10).map((c) => (
                          <Table.Tr key={c.code}>
                            <Table.Td>
                              {c.code}{' '}
                              <Text span size="xs" c="dimmed">
                                {c.name}
                              </Text>
                            </Table.Td>
                            <Table.Td {...num}>{peso(c.total)}</Table.Td>
                            <Table.Td {...num}>{data.billing.total ? `${Math.round((c.total / data.billing.total) * 100)}%` : '—'}</Table.Td>
                          </Table.Tr>
                        ))}
                        {!data.billing.byClient.length && <EmptyRow cols={3}>No statements in these cut-offs.</EmptyRow>}
                      </Table.Tbody>
                    </Table>
                  </Panel>
                  <Panel title="Receivables aging" description="Unpaid issued statements as of today, of any cut-off.">
                    <BarChart
                      h={220}
                      data={AgingBucket.options.map((b) => ({ bucket: AGING_BUCKET_LABELS[b], Balance: data.receivables.buckets[b] }))}
                      dataKey="bucket"
                      series={[{ name: 'Balance', color: 'brand.7' }]}
                      valueFormatter={pesoShort}
                      tickLine="y"
                    />
                  </Panel>
                </SimpleGrid>
              </Stack>
            </Tabs.Panel>

            {/* ── Employees ── */}
            <Tabs.Panel value="employees">
              <Stack gap="md">
                <TabHeader
                  title="Employees"
                  description="Headcount and licenses today, within the client and detachment."
                  report="employee list"
                  href={download.employees}
                  canExport={canExport}
                />
                <Group align="flex-end" gap="sm">
                  <Select
                    label="Employment status"
                    placeholder="All statuses"
                    clearable
                    w={200}
                    data={EmploymentStatus.options.map((s) => ({ value: s, label: EMPLOYMENT_STATUS_LABELS[s] }))}
                    value={status}
                    onChange={setStatus}
                  />
                  <Text size="xs" c="dimmed" pb={8}>
                    Applies to the license counts and the employee list.
                  </Text>
                </Group>
                <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
                  <Kpi label="Active employees" value={String(data.employees.byStatus.ACTIVE + data.employees.byStatus.NEWLY_HIRED)} hint="Active and newly hired, today" />
                  <Kpi
                    label="Licenses expired"
                    value={String(data.employees.licensesExpired)}
                    color={data.employees.licensesExpired ? 'brand.7' : undefined}
                    hint={statusLabel}
                  />
                  <Kpi label={`Expiring within ${LICENSE_WARNING_MONTHS} months`} value={String(data.employees.licensesExpiring)} hint={statusLabel} />
                </SimpleGrid>
                <Panel title="Headcount" description="Employees by status today, within the client and detachment.">
                  <Group gap={6}>
                    {EmploymentStatus.options
                      .filter((s) => data.employees.byStatus[s] > 0)
                      .map((s) => (
                        <Badge key={s} variant="light" color={s === 'ACTIVE' || s === 'NEWLY_HIRED' ? 'teal' : 'graphite'} size="lg" radius="sm">
                          {EMPLOYMENT_STATUS_LABELS[s]}: {data.employees.byStatus[s]}
                        </Badge>
                      ))}
                  </Group>
                </Panel>
              </Stack>
            </Tabs.Panel>
          </>
        )}
      </Tabs>
    </Stack>
  );
}

/** Government remittance of every month in the range, a sheet each: the agency is the one choice left. Company-wide. */
function RemittanceMenu({ period, disabled }: { period: Record<string, string | null | undefined>; disabled: boolean }) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <Button variant="default" disabled={disabled}>
          Government remittance
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Every month of the cut-offs · company-wide</Menu.Label>
        {REMITTANCES.map((r) => (
          <Menu.Item key={r.value} component="a" href={`/api/reports/remittance.xlsx${qs({ ...period, type: r.value })}`}>
            {r.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
