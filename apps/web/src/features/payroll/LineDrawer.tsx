import { Badge, Button, Drawer, Group, Loader, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { allowanceLabel, HourCategory, hourCategoryName, isDeductionLine, lineAllowances, loanName, type AllowanceLine } from '@payroll/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '../../lib/api';
import { hrs, peso } from '../../lib/reference';
import type { PayrollLineDetail } from './api';

/** An allowance or deduction row, with the days and rate of a per-day one, or the days absent it was reduced for. */
const allowanceRow = (a: AllowanceLine): [string, string] => [
  `${allowanceLabel(a)}${a.days ? ` (${hrs(a.days)} days × ${peso(a.rate)})` : a.absences ? ` (${peso(a.rate)} less ${hrs(a.absences)} days absent)` : ''}`,
  a.amount,
];

type Row = [ReactNode, string | null | undefined, boolean?];

/** Adds amounts to the centavo. */
const sum = (...values: Array<string | null | undefined>) => (values.reduce((n, v) => n + Math.round(Number(v ?? 0) * 100), 0) / 100).toFixed(2);

function Rows({ rows }: { rows: Row[] }) {
  return (
    <Table verticalSpacing={4} fz="sm">
      <Table.Tbody>
        {rows.map(([label, value, bold], i) => (
          <Table.Tr key={i} fw={bold ? 700 : undefined}>
            <Table.Td>{label}</Table.Td>
            <Table.Td ta="right">{peso(value)}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

/** One employee's payroll line in full. */
export function LineDrawer({ lineId, onClose }: { lineId: number | null; onClose: () => void }) {
  const line = useQuery({
    queryKey: ['payroll-line', lineId],
    queryFn: () => api<PayrollLineDetail>(`/payroll/lines/${lineId}`),
    enabled: lineId !== null,
  });
  const l = line.data;
  const allowances = l ? lineAllowances(l.details.allowances, l) : [];
  const nz = (v: string | undefined) => Number(v ?? 0) !== 0;

  return (
    <Drawer opened={lineId !== null} onClose={onClose} position="right" size="xl" title={l ? l.employeeName : 'Payroll line'}>
      {!l ? (
        <Loader />
      ) : (
        <Stack gap="md">
          <div>
            <Text size="sm" c="dimmed">
              {[l.employeeNo, l.position, l.detachment].filter(Boolean).join(' · ')}
            </Text>
            <Group gap="xs" mt={4}>
              <Badge variant="light">{l.period.code}</Badge>
              <Badge variant="light" color={l.runStatus === 'FINAL' ? 'green' : 'yellow'}>
                {l.runStatus === 'FINAL' ? 'Final' : 'Draft'}
              </Badge>
              {l.minimumWageEarner && (
                <Badge variant="light" color="gray">
                  Minimum wage earner
                </Badge>
              )}
              {l.officer && (
                <Badge variant="light" color="grape" title="Executive in Settings → Payroll: no DTR needed while Active">
                  Executive · no DTR
                </Badge>
              )}
              {l.daysPerMonth ? (
                <Badge variant="light" color="indigo" title="Executives are paid the executives' days a month in Settings → Payroll, not by DTR">
                  {l.daysPerMonth}-day month · {Number(l.fixedPayDays)} days this cut-off
                </Badge>
              ) : l.fixedPayDays ? (
                <Badge variant="light" color="gray" title="Not on timekeeping: the employee's Fixed days per cut-off">
                  Fixed {Number(l.fixedPayDays)} days
                </Badge>
              ) : null}
              {l.details.exempt && (
                <Badge variant="light" color="grape" title={l.details.exempt}>
                  Single parent
                </Badge>
              )}
              {l.details.overrides && (
                <Badge variant="light" color="blue" title={l.details.overrides}>
                  Own deductions
                </Badge>
              )}
              {l.details.contractual && (
                <Badge variant="light" color="orange" title={l.details.contractual}>
                  Contractual
                </Badge>
              )}
            </Group>
            <Text size="sm" mt="xs">
              Daily rate {peso(l.dailyRate)} (
              {l.details.rateType === 'FIXED_DAILY'
                ? 'fixed'
                : l.details.rateType === 'MONTHLY'
                  ? 'monthly salary ÷ days a month'
                : l.details.rateType === 'ABOVE_MINIMUM'
                  ? 'above minimum'
                  : `${l.details.wageDetachment ?? l.details.area?.replace(/_/g, ' ') ?? ''} minimum`.trimStart()}
              ) · hourly {Number(l.hourlyRate).toFixed(4)}
            </Text>
          </div>

          <div>
            <Title order={6} mb={4}>
              Hours and pay
            </Title>
            <Table.ScrollContainer minWidth={640}>
              <Table verticalSpacing={4} fz="sm">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Category</Table.Th>
                    <Table.Th ta="right">Hours</Table.Th>
                    <Table.Th ta="right">Pay</Table.Th>
                    <Table.Th ta="right">Night diff.</Table.Th>
                    <Table.Th ta="right">Payroll rate</Table.Th>
                    <Table.Th ta="right">Billing rate</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {HourCategory.options
                    .filter((c) => l.details.categories[c])
                    .map((c) => {
                      const v = l.details.categories[c]!;
                      // Paid per hour, night differential included, beside what the client is billed for the hour.
                      const paid = Number(v.hours) > 0 ? (Number(v.amount) + Number(v.nightDiff || 0)) / Number(v.hours) : null;
                      const billed = l.billingRates[c] ? Number(l.billingRates[c]) : null;
                      return (
                        <Table.Tr key={c}>
                          <Table.Td>{hourCategoryName(c)}</Table.Td>
                          <Table.Td ta="right">{hrs(v.hours)}</Table.Td>
                          <Table.Td ta="right">{peso(v.amount)}</Table.Td>
                          <Table.Td ta="right">{nz(v.nightDiff) ? peso(v.nightDiff) : '—'}</Table.Td>
                          <Table.Td ta="right">{paid !== null ? peso(paid.toFixed(2)) : '—'}</Table.Td>
                          <Table.Td ta="right">{billed !== null ? peso(billed.toFixed(2)) : '—'}</Table.Td>
                        </Table.Tr>
                      );
                    })}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </div>

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            <div>
              <Title order={6} mb={4}>
                Earnings
              </Title>
              <Rows
                rows={[
                  ['Basic pay', l.basicPay],
                  ...(nz(l.leavePay) ? [[`Paid leave (${hrs(l.details.leaveDays)} days)`, l.leavePay] as [string, string]] : []),
                  ['Night differential', l.nightDiffPay],
                  ['Overtime', l.overtimePay],
                  // Only earlier payrolls have rest-day pay: a guard's rest day is now paid as a regular day.
                  ...(nz(l.restDayPay) ? [['Rest day', l.restDayPay] as [string, string]] : []),
                  ['Holiday', l.holidayPay],
                  ...allowances.filter((a) => !isDeductionLine(a)).map(allowanceRow),
                  ['Gross pay', l.grossPay, true],
                ]}
              />
            </div>
            <div>
              <Title order={6} mb={4}>
                Deductions
              </Title>
              <Rows
                rows={[
                  ...(l.sss?.eeRegular != null
                    ? [
                        [`SSS Premium${l.sssMsc ? ` (MSC ${peso(l.sssMsc)})` : ''}`, l.sss.eeRegular] as Row,
                        ...(Number(l.sss.eeMpf) ? [['SSS MPF (WISP)', l.sss.eeMpf] as Row] : []),
                      ]
                    : [[`SSS${l.sssMsc ? ` (MSC ${peso(l.sssMsc)})` : ''}`, l.sssEe] as Row]),
                  ['PhilHealth', l.philhealthEe],
                  ['Pag-IBIG', l.pagibigEe],
                  ['Withholding tax', l.withholdingTax],
                  ...allowances.filter(isDeductionLine).map(allowanceRow),
                  ...l.loans.map(
                    (x) =>
                      [
                        <Group key={0} justify="space-between" gap="xs" wrap="nowrap">
                          <span>{loanName(x.agency, x.type)}</span>
                          {x.balance && (
                            <Text span size="sm" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                              (Bal. {peso(x.balance)})
                            </Text>
                          )}
                        </Group>,
                        x.amount,
                      ] as [ReactNode, string],
                  ),
                  ['Total deductions', l.totalDeductions, true],
                ]}
              />
            </div>
          </SimpleGrid>

          {(l.expenses.length > 0 || l.adjustmentItems.length > 0) && (
            <div>
              <Title order={6} mb={4}>
                Added to net pay
              </Title>
              <Rows
                rows={[
                  ...l.expenses.map((e) => [`Reimbursement: ${e.category}, ${e.description}`, e.amount] as [string, string]),
                  ...l.adjustmentItems.map((a) => [`Adjustment: ${a.description}`, a.amount] as [string, string]),
                ]}
              />
            </div>
          )}

          <Group
            justify="space-between"
            p="sm"
            style={{
              background: 'var(--mantine-color-gray-1)',
              borderRadius: 6,
            }}
          >
            <Text fw={700}>Net pay</Text>
            <Text fw={700} size="lg">
              {peso(l.netPay)}
            </Text>
          </Group>

          <div>
            <Title order={6} mb={4}>
              Employer shares
            </Title>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              <Rows
                rows={[
                  ...(l.sss
                    ? [['SSS Premium', l.sss.erRegular] as Row, ...(Number(l.sss.erMpf) ? [['SSS MPF (WISP)', l.sss.erMpf] as Row] : []), ['SSS EC', l.sss.ec] as Row]
                    : [['SSS (incl. EC)', (Number(l.sssEr) + Number(l.sssEc)).toFixed(2)] as Row]),
                  ['PhilHealth', l.philhealthEr],
                  ['Pag-IBIG', l.pagibigEr],
                  ['Total employer shares', sum(l.sssEr, l.sssEc, l.philhealthEr, l.pagibigEr), true],
                ]}
              />
            </SimpleGrid>
            <Text size="xs" c="dimmed" mt={4}>
              Paid by the company on top of the employee's pay, not deducted from it.
              {l.sssMsc ? " Each cut-off books half of the month's contributions, employee and employer." : ' As set in Settings → Deductions when computed.'}
              {l.details.firstHalf &&
                ` This cut-off books the month's contributions less what the 1st cut-off booked (${l.details.firstHalf.source}): basic ${peso(l.details.firstHalf.basicPay)}, SSS ${peso(l.details.firstHalf.sss)}, PhilHealth ${peso(l.details.firstHalf.philhealth)}, Pag-IBIG ${peso(l.details.firstHalf.pagibig)}.`}
            </Text>
          </div>

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            <div>
              <Title order={6} mb={4}>
                Employee year to date ({l.ytd.year})
              </Title>
              <Rows
                rows={[
                  ['Gross pay', l.ytd.employee.grossPay],
                  ['SSS', l.ytd.employee.sss],
                  ['PhilHealth', l.ytd.employee.philhealth],
                  ['Pag-IBIG', l.ytd.employee.pagibig],
                  ['Withholding tax', l.ytd.employee.withholdingTax],
                ]}
              />
            </div>
            <div>
              <Title order={6} mb={4}>
                Employer year to date ({l.ytd.year})
              </Title>
              <Rows
                rows={[
                  ['SSS (incl. EC)', l.ytd.employer.sss],
                  ['PhilHealth', l.ytd.employer.philhealth],
                  ['Pag-IBIG', l.ytd.employer.pagibig],
                  ['Total employer shares', sum(l.ytd.employer.sss, l.ytd.employer.philhealth, l.ytd.employer.pagibig), true],
                ]}
              />
            </div>
          </SimpleGrid>
          <Text size="xs" c="dimmed" mt={-8}>
            Year to date: this cut-off and the finalized payrolls of earlier cut-offs paid in {l.ytd.year}.
          </Text>

          <Group>
            <Button component="a" href={`/api/payroll/lines/${l.id}/payslip.pdf`} target="_blank" variant="default">
              Payslip (PDF)
            </Button>
          </Group>
        </Stack>
      )}
    </Drawer>
  );
}
