import type { Client, expectGolden as ExpectGolden } from './harness.js';
import { attendanceScenario } from './scenarios/attendance.js';
import { billingScenario } from './scenarios/billing.js';
import { clientsScenario } from './scenarios/clients.js';
import { dtrScenario } from './scenarios/dtr.js';
import { employeesScenario } from './scenarios/employees.js';
import { expensesScenario } from './scenarios/expenses.js';
import { payrollScenario } from './scenarios/payroll.js';
import { payslipsScenario } from './scenarios/payslips.js';
import { govTablesScenario } from './scenarios/gov-tables.js';

export interface ScenarioContext {
  admin: Client;
  ids: Record<string, number>;
  expectGolden: typeof ExpectGolden;
  /** A client with no session yet: log it in as another user. */
  newClient: () => Client;
}

/** Write scenarios, run in order against the shared database after the reads. */
export async function writeScenarios(ctx: ScenarioContext) {
  await govTablesScenario(ctx);
  await attendanceScenario(ctx);
  await expensesScenario(ctx);
  await payslipsScenario(ctx);
  await billingScenario(ctx);
  await payrollScenario(ctx);
  await clientsScenario(ctx);
  await employeesScenario(ctx);
  await dtrScenario(ctx);
}
