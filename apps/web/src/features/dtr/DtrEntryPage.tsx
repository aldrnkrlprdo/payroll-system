import { Alert, Paper, Text, Title } from '@mantine/core';
import { useAuth } from '../../lib/auth';
import { usePeriodParam } from '../periods/api';
import { PeriodSelect } from '../periods/PeriodSelect';
import { TimesheetEditor } from './TimesheetEditor';

/**
 * DTR Entry: the signed-in employee enters their own Timesheet for a cut-off. Only an account
 * linked to an employee (on the Users page) can; saved shifts are pending review on DTR Review.
 */
export function DtrEntryPage() {
  const { user, noDtr } = useAuth();
  const { periods, period, selectPeriod } = usePeriodParam();

  return (
    <>
      <Title order={3} mb="md">
        DTR Entry
      </Title>
      {noDtr ? (
        <Alert color="indigo">You are an executive: payroll pays you fixed days every cut-off, so you have no DTR to enter.</Alert>
      ) : !user?.employeeId ? (
        <Alert color="yellow">Your account is not linked to an employee, so it has no DTR to enter. Ask an admin to link it on the Users page.</Alert>
      ) : (
        <>
          <PeriodSelect periods={periods.data} period={period} onChange={selectPeriod} />
          <Paper withBorder p="md">
            <Text fw={600} size="sm" mb="sm">
              {user.fullName} · Timesheet
            </Text>
            {period && period.status !== 'OPEN' ? (
              <Text c="dimmed" size="sm">
                This period is {period.status.toLowerCase()}, so its DTR can no longer change.
              </Text>
            ) : period ? (
              <TimesheetEditor key={period.id} period={period} />
            ) : (
              <Text c="dimmed" size="sm">
                No payroll period yet.
              </Text>
            )}
          </Paper>
        </>
      )}
    </>
  );
}
