import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { Client, expectGolden } from './harness.js';
import { writeScenarios } from './scenarios.js';

// Requires GOLDEN_DATABASE_URL: a fresh database with migrations, seed and test-data applied
// (see test/golden/README.md). Never point it at a database you care about: the scenarios write.

const url = process.env.GOLDEN_DATABASE_URL;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'golden-master-admin-pw';

let app: FastifyInstance;
const client = () => new Client(app);
let admin: Client;

/** Ids from the sample data, looked up once so the snapshots read naturally. */
export const ids: Record<string, number> = {};

beforeAll(async () => {
  if (!url) throw new Error('Set GOLDEN_DATABASE_URL to a fresh sample-data database');
  // Freeze "today" so aging, ages and expiry reports do not drift. Only Date is faked.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T03:00:00Z'), shouldAdvanceTime: true });
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    APP_URL: 'http://localhost:5180',
    DATABASE_URL: url,
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY ?? 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    // The suite makes far more requests a minute than a person; login keeps its own limit.
    RATE_LIMIT_PER_MINUTE: '100000',
    LOCAL_STORAGE_DIR: process.env.GOLDEN_STORAGE_DIR ?? './storage-golden',
  });
  const { buildApp } = await import('../../src/app.js');
  app = await buildApp();
  await app.ready();
  admin = client();
  await admin.login('admin', ADMIN_PASSWORD);

  const periods = await admin.json<{ id: number; code: string }[]>('/periods');
  for (const p of periods) ids[p.code] = p.id;
  const run = await admin.json<{ id: number; lines: { id: number }[] }>(`/payroll/runs?periodId=${ids['2026-09-A']}`);
  ids.runA = run.id;
  ids.lineA = run.lines[0]!.id;
  const clients = await admin.json<{ id: number; code: string }[]>('/clients');
  ids.client = clients.find((c) => c.code === 'DEMO')!.id;
  const client0 = await admin.json<{ detachments: { id: number; buCode: string }[] }>(`/clients/${ids.client}`);
  for (const d of client0.detachments) ids[d.buCode] = d.id;
  const employees = await admin.json<{ rows: { id: number; employeeNo: string }[] }>('/employees');
  for (const e of employees.rows) ids[e.employeeNo] = e.id;
  const statements = await admin.json<{ id: number }[] | { items: { id: number }[] }>('/billing/statements');
  ids.statement = (Array.isArray(statements) ? statements : statements.items)[0]!.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  vi.useRealTimers();
});

describe('reads', () => {
  const reads = (): [string, string][] => {
    const A = ids['2026-09-A'];
    const B = ids['2026-09-B'];
    const OCT = ids['2026-10-A'];
    const D1 = ids.D001;
    const E1 = ids['DEMO-001'];
    const filter = `fromPeriodId=${A}&toPeriodId=${B}`;
    return [
      ['auth-me', '/auth/me'],
      ['health', '/health'],
      ['reference', '/reference'],
      ['settings', '/settings'],
      ['users', '/users'],
      ['rates', '/rates'],
      ['holidays', '/holidays?year=2026'],
      ['periods', '/periods'],
      ['period-checklist-A', `/periods/${A}/checklist`],
      ['period-checklist-OCT', `/periods/${OCT}/checklist`],
      ['clients', '/clients'],
      ['client', `/clients/${ids.client}`],
      ['client-billing-rates', `/clients/${ids.client}/billing-rates`],
      ['client-add-on-rates', `/clients/${ids.client}/add-on-rates`],
      ['clients-template', '/clients/bulk/template.xlsx'],
      ['detachment-approvers', '/detachment-approvers'],
      ['detachment-uploaders', '/detachment-uploaders'],
      ['employees', '/employees'],
      ['employees-by-post', `/employees?detachmentId=${D1}`],
      ['employee', `/employees/${E1}`],
      ['employee-allowances', `/employees/${E1}/allowances`],
      ['employee-loans', `/employees/${E1}/loans`],
      ['employee-history', `/employees/${E1}/history`],
      ['employees-template', '/employees/bulk/template.xlsx'],
      ['dtr-imports-OCT', `/dtr/imports?periodId=${OCT}`],
      ['dtr-entries-OCT', `/dtr/entries?periodId=${OCT}`],
      ['dtr-entries-A', `/dtr/entries?periodId=${A}`],
      ['dtr-summary-A', `/dtr/summary?periodId=${A}`],
      ['dtr-template', `/dtr/template?periodId=${OCT}&detachmentId=${D1}`],
      ['dtr-timesheet', `/dtr/timesheet?periodId=${OCT}&employeeId=${E1}`],
      ['leave', '/leave'],
      ['leave-summary', '/leave/summary?year=2026'],
      ['expenses-A', `/expenses?periodId=${A}`],
      ['payroll-runs-A', `/payroll/runs?periodId=${A}`],
      ['payroll-runs-B', `/payroll/runs?periodId=${B}`],
      ['payroll-adjustments-OCT', `/payroll/adjustments?periodId=${OCT}`],
      ['payslips-run-A', `/payroll/runs/${ids.runA}/payslips.pdf`],
      ['payroll-line-A', `/payroll/lines/${ids.lineA}`],
      ['payslip-line-A', `/payroll/lines/${ids.lineA}/payslip.pdf`],
      ['billing-statements', '/billing/statements'],
      ['billing-statements-A', `/billing/statements?periodId=${A}`],
      ['billing-statement', `/billing/statements/${ids.statement}`],
      ['billing-statement-excel', `/billing/statements/${ids.statement}/excel`],
      ['collections-aging', '/collections/aging?asOf=2026-11-15'],
      ['collections-statements', '/collections/statements?asOf=2026-11-15'],
      ['collections-report', '/collections/report.xlsx?asOf=2026-11-15'],
      ['payments', '/payments'],
      ...['employees', 'clients', 'periods', 'payroll', 'billing', 'users', 'rates', 'settings'].map(
        (scope): [string, string] => [`history-${scope}`, `/history?scope=${scope}`],
      ),
      ['dashboard', `/reports/dashboard?${filter}`],
      ['report-billing-summary', `/reports/billing-summary.xlsx?${filter}`],
      ['report-employees', '/reports/employees.xlsx'],
      ['report-payroll-register', `/reports/payroll-register.xlsx?${filter}`],
      ['report-payroll-summary', `/reports/payroll-summary.xlsx?${filter}`],
      ...['SSS', 'PHILHEALTH', 'PAGIBIG', 'TAX'].map((type): [string, string] => [`report-remittance-${type}`, `/reports/remittance.xlsx?month=2026-09&type=${type}`]),
      ['report-overview', `/reports/overview.xlsx?${filter}`],
      ['report-boc', `/reports/boc-payroll?runId=${ids.runA}`],
    ];
  };

  it('every read endpoint returns what it returned before', async () => {
    for (const [name, path] of reads()) await expectGolden(admin, `read-${name}`, 'GET', path);
  }, 300_000);
});

describe('writes', () => {
  it('the write scenarios behave as before', async () => {
    await writeScenarios({ admin, ids, expectGolden, newClient: client });
  }, 600_000);
});
