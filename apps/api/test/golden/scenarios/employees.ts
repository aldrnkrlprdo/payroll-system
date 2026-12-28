import ExcelJS from 'exceljs';
import { addSheetRow, expectRecorded, XLSX } from '../harness.js';
import type { ScenarioContext } from '../scenarios.js';

/** Employees (list sorts, CRUD, sensitive fields), loans, allowances and the bulk upload. */
export async function employeesScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `employees-${name}`, method, url, body);
  const E1 = ids['DEMO-001']!;
  const guard = {
    employeeNo: 'T-100',
    lastName: 'dela cruz',
    firstName: 'pedro',
    middleName: 'reyes',
    positionId: 2,
    detachmentId: ids.D002,
    status: 'ACTIVE',
    payFrequency: 'SEMI_MONTHLY',
    rateType: 'AREA_MINIMUM',
    dateHired: '2026-10-01',
    tin: '123456789',
    sssNo: '3412345678',
    philhealthNo: '123456789012',
    pagibigNo: '123456789012',
  };

  // ─── List sorts ───────────────────────────────────────────────────────────
  for (const sort of ['employeeNo', 'detachment', 'position', 'dateHired', 'status']) await g(`list-${sort}-desc`, 'GET', `/employees?sort=${sort}&dir=desc`);
  await g('list-search', 'GET', '/employees?search=santos,%20juan');
  await g('list-page-2', 'GET', '/employees?pageSize=2&page=2');
  await g('list-invalid', 'GET', '/employees?sort=salary');

  // ─── Create, update, delete ───────────────────────────────────────────────
  await g('create-invalid', 'POST', '/employees', { ...guard, sssNo: '12', lastName: '' });
  await g('create-fixed-without-rate', 'POST', '/employees', { ...guard, rateType: 'FIXED_DAILY' });
  const id = (await g('create', 'POST', '/employees', guard)).json().id as number;
  await g('create-duplicate-number', 'POST', '/employees', { ...guard, lastName: 'Other' });
  await g('get', 'GET', `/employees/${id}`);
  await g('get-missing', 'GET', '/employees/999999');
  await g('update-rate-and-post', 'PUT', `/employees/${id}`, { ...guard, rateType: 'FIXED_DAILY', dailyRate: '750.00', detachmentId: ids.D001, tin: '987654321' });
  await g('update-monthly', 'PUT', `/employees/${id}`, { ...guard, rateType: 'MONTHLY', monthlyRate: '25000.00', group: 'HEAD_OFFICE', detachmentId: null, vlCredits: '5', slCredits: '5' });
  await g('update-missing', 'PUT', '/employees/999999', guard);
  await g('contractual-deductions', 'PUT', `/employees/${id}/contractual-deductions`, { deductions: ['SSS', 'TAX', 'SSS'] });
  await g('contractual-deductions-invalid', 'PUT', `/employees/${id}/contractual-deductions`, { deductions: ['GSIS'] });
  await g('history', 'GET', `/employees/${id}/history`);

  // ─── Loans ────────────────────────────────────────────────────────────────
  const loan = { agency: 'SSS', type: 'Salary loan', status: 'ACTIVE', grantedDate: '2026-10-01', amortization: '500.00', deductOn: 'BOTH', startDate: '2026-10-16', principal: '12000.00' };
  await g('loan-unknown-type', 'POST', `/employees/${id}/loans`, { ...loan, type: 'Housing loan' });
  await g('loan-granted-after-start', 'POST', `/employees/${id}/loans`, { ...loan, grantedDate: '2026-11-01' });
  await g('loan-missing-employee', 'POST', '/employees/999999/loans', loan);
  const loanId = (await g('loan-create', 'POST', `/employees/${id}/loans`, loan)).json().id as number;
  await g('loan-update', 'PUT', `/loans/${loanId}`, { ...loan, amortization: '600.00', notes: 'Corrected' });
  await g('loan-deactivate-early', 'POST', `/loans/${loanId}/deactivate`, { endDate: '2026-01-01' });
  await g('loan-deactivate', 'POST', `/loans/${loanId}/deactivate`, { endDate: '2026-12-31' });
  await g('loans', 'GET', `/employees/${id}/loans`);
  await g('loan-delete', 'DELETE', `/loans/${loanId}`);
  await g('loan-delete-missing', 'DELETE', `/loans/${loanId}`);
  // A loan payroll deducts can't go until it is deactivated.
  const deducted = (await admin.json<{ id: number }[]>(`/employees/${E1}/loans`))[0]!.id;
  await g('loan-delete-deducted', 'DELETE', `/loans/${deducted}`);

  // ─── Allowances ───────────────────────────────────────────────────────────
  const own = { mode: 'ADD', name: 'Transport', kind: 'EARNING', amount: '40.00', basis: 'PER_DAY', taxable: false, startDate: '2026-10-01' };
  await g('allowance-settings-name', 'POST', `/employees/${id}/allowances`, { ...own, name: 'Cash bond' });
  await g('allowance-override-unknown', 'POST', `/employees/${id}/allowances`, { ...own, mode: 'OVERRIDE', name: 'Rice' });
  await g('allowance-missing-employee', 'POST', '/employees/999999/allowances', own);
  const a1 = (await g('allowance-create', 'POST', `/employees/${id}/allowances`, own)).json().id as number;
  await g('allowance-overlap', 'POST', `/employees/${id}/allowances`, { ...own, startDate: '2026-11-01' });
  const a2 = (await g('allowance-exclude', 'POST', `/employees/${id}/allowances`, { mode: 'EXCLUDE', name: 'cash bond', kind: 'DEDUCTION', startDate: '2026-10-01', endDate: '2026-12-31' })).json().id as number;
  await g('allowance-override-statutory', 'POST', `/employees/${id}/allowances`, { mode: 'OVERRIDE', name: 'sss', kind: 'DEDUCTION', amount: '100.00', basis: 'PER_CUTOFF', startDate: '2026-10-01' });
  await g('allowance-update', 'PUT', `/allowances/${a1}`, { ...own, amount: '45.00', endDate: '2026-12-31', notes: '' });
  await g('allowances', 'GET', `/employees/${id}/allowances`);
  await g('allowance-delete', 'DELETE', `/allowances/${a2}`);
  await g('allowance-delete-missing', 'DELETE', `/allowances/${a2}`);

  // ─── Bulk upload ──────────────────────────────────────────────────────────
  await g('template-current', 'GET', '/employees/bulk/template.xlsx?current=1');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await admin.request('GET', '/employees/bulk/template.xlsx')).rawPayload as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Employees')!;
  const base = { Position: 'Security Guard', Detachment: 'DEMO POST PASIG (DEMO)', Status: 'Active', 'Rate type': 'Detachment minimum wage', 'Pay frequency': 'Semi-monthly' };
  addSheetRow(ws, { ...base, 'Employee ID': 'T-200', 'Last name': 'Bulk', 'First name': 'Ana', 'Date hired': '2026-10-01', 'SSS No.': '3400000001' });
  addSheetRow(ws, { ...base, 'Employee ID': 'T-201', 'Last name': 'Bulk', 'First name': 'Ben', Position: 'Astronaut' });
  const bad = Buffer.from(await wb.xlsx.writeBuffer());
  await expectRecorded('employees-bulk-check-errors', await admin.upload('/employees/bulk?commit=0', { name: 'employees.xlsx', type: XLSX, data: bad }));
  await expectRecorded('employees-bulk-commit-errors', await admin.upload('/employees/bulk?commit=1', { name: 'employees.xlsx', type: XLSX, data: bad }));
  ws.spliceRows(ws.actualRowCount, 1);
  addSheetRow(ws, { 'Record No.': id, 'Last name': 'Dela Cruz', 'First name': 'Pedro', Status: 'Resigned', 'Status effective date': '2026-11-30' });
  const good = Buffer.from(await wb.xlsx.writeBuffer());
  await expectRecorded('employees-bulk-check', await admin.upload('/employees/bulk?commit=0', { name: 'employees.xlsx', type: XLSX, data: good }));
  await expectRecorded('employees-bulk-commit', await admin.upload('/employees/bulk?commit=1', { name: 'employees.xlsx', type: XLSX, data: good }));
  await g('list-after-bulk', 'GET', '/employees?search=bulk');
  await g('get-after-bulk', 'GET', `/employees/${id}`);

  // ─── Removing ─────────────────────────────────────────────────────────────
  await g('delete-in-use', 'DELETE', `/employees/${E1}`);
  await g('delete', 'DELETE', `/employees/${id}`);
  await g('delete-missing', 'DELETE', `/employees/${id}`);
}
