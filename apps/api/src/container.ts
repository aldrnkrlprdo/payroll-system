import { inTransaction, prisma } from './infrastructure/database/prisma.js';
import { argon2Hasher } from './infrastructure/security/password.js';
import { fileStorage } from './infrastructure/storage/storage.js';
import { enqueue, QUEUES } from './infrastructure/queue/jobs.js';
import { logger } from './infrastructure/logging/logger.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { govTablesRepository } from './modules/gov-tables/gov-tables.repository.js';
import { createGovTablesService } from './modules/gov-tables/gov-tables.service.js';
import { attendanceRepository } from './modules/attendance/attendance.repository.js';
import { createAttendanceService } from './modules/attendance/attendance.service.js';
import { expensesRepository } from './modules/expenses/expenses.repository.js';
import { createExpensesService } from './modules/expenses/expenses.service.js';
import { payslipsRepository } from './modules/payslips/payslips.repository.js';
import { createPayslipsService } from './modules/payslips/payslips.service.js';
import { sssPartsOf } from './modules/payroll/payroll.sss.js';
import { billingRepository } from './modules/billing/billing.repository.js';
import { createBillingService } from './modules/billing/billing.service.js';
import { paymentsRepository } from './modules/payments/payments.repository.js';
import { createPaymentsService } from './modules/payments/payments.service.js';
import { computePayrollRun } from './modules/payroll/payroll.compute.js';
import { payrollRepository } from './modules/payroll/payroll.repository.js';
import { createPayrollService } from './modules/payroll/payroll.service.js';
import { createDashboardService } from './modules/reports/dashboard.service.js';
import { createReportsService } from './modules/reports/reports.service.js';
import { createClientImport } from './modules/clients/clients.import.js';
import { clientsRepository } from './modules/clients/clients.repository.js';
import { createClientsService } from './modules/clients/clients.service.js';
import { createEmployeeImport } from './modules/employees/employees.import.js';
import { employeesRepository } from './modules/employees/employees.repository.js';
import { createEmployeesService } from './modules/employees/employees.service.js';
import { createDtrEntriesService } from './modules/dtr/dtr.entries.service.js';
import { createDtrImportsService } from './modules/dtr/dtr.imports.service.js';
import { historyRepository } from './modules/history/history.repository.js';
import { createHistoryService } from './modules/history/history.service.js';
import { referenceRepository } from './modules/reference/reference.repository.js';
import { createReferenceService } from './modules/reference/reference.service.js';
import { recalculateEntries } from './modules/dtr/dtr.recalculate.js';
import { periodsRepository } from './modules/periods/periods.repository.js';
import { createPeriodsService } from './modules/periods/periods.service.js';
import { lockPeriodRow } from './shared/period-status.js';
import { usersRepository } from './modules/users/users.repository.js';
import { createUsersService } from './modules/users/users.service.js';
import { getSettings, saveSettings } from './shared/settings.js';

// Composition root: the one place that wires concrete infrastructure into services.
// Routes take services from here; tests build services with fakes instead.

const payslips = createPayslipsService({
  db: prisma,
  repo: payslipsRepository,
  storage: fileStorage,
  getSettings,
  sssPartsOf,
  queueStore: (runId) => enqueue(QUEUES.payslips, { runId }),
});

const payments = createPaymentsService({ db: prisma, repo: paymentsRepository, transaction: inTransaction, storage: fileStorage, getSettings });
const payroll = createPayrollService({ db: prisma, repo: payrollRepository, transaction: inTransaction, compute: computePayrollRun, sssPartsOf, payslips });

export const container = {
  storage: fileStorage,
  users: createUsersService({ db: prisma, repo: usersRepository, hasher: argon2Hasher, transaction: inTransaction }),
  auth: createAuthService({
    db: prisma,
    users: usersRepository,
    hasher: argon2Hasher,
    settings: getSettings,
    dummyHash: argon2Hasher.hash('not-a-real-password'),
  }),
  periods: createPeriodsService({
    db: prisma,
    repo: periodsRepository,
    transaction: inTransaction,
    lockRow: lockPeriodRow,
    recalculateEntries,
    queuePayslips: (runId) => enqueue(QUEUES.payslips, { runId }),
    onQueueError: (err) => logger.error({ err }, 'could not queue payslip generation'),
  }),
  reference: createReferenceService({ db: prisma, repo: referenceRepository }),
  govTables: createGovTablesService({
    db: prisma,
    repo: govTablesRepository,
    transaction: inTransaction,
    recalculateEntries,
    settings: { get: getSettings, save: saveSettings },
  }),
  dtrEntries: createDtrEntriesService({ db: prisma, transaction: inTransaction, getSettings, recalculateEntries }),
  dtrImports: createDtrImportsService({ db: prisma, transaction: inTransaction, storage: fileStorage, getSettings }),
  employees: createEmployeesService({ db: prisma, repo: employeesRepository, transaction: inTransaction, getSettings }),
  employeeImport: createEmployeeImport({ db: prisma, transaction: inTransaction }),
  clients: createClientsService({ db: prisma, repo: clientsRepository, transaction: inTransaction }),
  clientImport: createClientImport({ db: prisma, transaction: inTransaction }),
  history: createHistoryService({ db: prisma, repo: historyRepository }),
  billing: createBillingService({ db: prisma, repo: billingRepository, transaction: inTransaction, getSettings }),
  payments,
  payslips,
  payroll,
  reports: createReportsService({ db: prisma, getSettings, loadRun: payroll.loadRun }),
  dashboard: createDashboardService({ db: prisma, getSettings, receivables: payments.receivables }),
  expenses: createExpensesService({ db: prisma, repo: expensesRepository, transaction: inTransaction, storage: fileStorage }),
  attendance: createAttendanceService({ db: prisma, repo: attendanceRepository, transaction: inTransaction, getSettings }),
};

export type Container = typeof container;
