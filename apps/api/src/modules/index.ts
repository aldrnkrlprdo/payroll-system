import type { FastifyPluginAsync } from 'fastify';
import { attendanceRoutes } from './attendance/attendance.routes.js';
import { authRoutes } from './auth/auth.routes.js';
import { billingRoutes } from './billing/billing.routes.js';
import { clientBulkRoutes } from './clients/clients.import.routes.js';
import { clientRoutes } from './clients/clients.routes.js';
import { dtrEntryRoutes } from './dtr/dtr-entries.routes.js';
import { dtrRoutes } from './dtr/dtr.routes.js';
import { employeeBulkRoutes } from './employees/employees.import.routes.js';
import { employeeRoutes } from './employees/employees.routes.js';
import { expenseRoutes } from './expenses/expenses.routes.js';
import { govTableRoutes } from './gov-tables/gov-tables.routes.js';
import { healthRoutes } from './health/health.routes.js';
import { historyRoutes } from './history/history.routes.js';
import { paymentRoutes } from './payments/payments.routes.js';
import { payrollRoutes } from './payroll/payroll.routes.js';
import { payslipRoutes } from './payslips/payslips.routes.js';
import { periodRoutes } from './periods/periods.routes.js';
import { referenceRoutes } from './reference/reference.routes.js';
import { dashboardRoutes } from './reports/dashboard.routes.js';
import { reportRoutes } from './reports/reports.routes.js';
import { userRoutes } from './users/users.routes.js';

/** A feature module: a name (for logs and docs) and the routes it mounts under /api. */
export interface ApiModule {
  name: string;
  routes: FastifyPluginAsync[];
}

/** Module registry. Adding a feature means adding its module here; app.ts needs no change. */
export const modules: ApiModule[] = [
  { name: 'health', routes: [healthRoutes] },
  { name: 'auth', routes: [authRoutes] },
  { name: 'users', routes: [userRoutes] },
  { name: 'reference', routes: [referenceRoutes] },
  { name: 'employees', routes: [employeeRoutes, employeeBulkRoutes] },
  { name: 'clients', routes: [clientRoutes, clientBulkRoutes] },
  { name: 'gov-tables', routes: [govTableRoutes] },
  { name: 'periods', routes: [periodRoutes] },
  { name: 'dtr', routes: [dtrRoutes, dtrEntryRoutes] },
  { name: 'attendance', routes: [attendanceRoutes] },
  { name: 'expenses', routes: [expenseRoutes] },
  { name: 'payroll', routes: [payrollRoutes] },
  { name: 'payslips', routes: [payslipRoutes] },
  { name: 'billing', routes: [billingRoutes] },
  { name: 'payments', routes: [paymentRoutes] },
  { name: 'reports', routes: [reportRoutes, dashboardRoutes] },
  { name: 'history', routes: [historyRoutes] },
];
