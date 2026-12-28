import type { ScenarioContext } from '../scenarios.js';
import { expectRecorded } from '../harness.js';

/** A 1×1 PNG: passes the receipt signature check. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** Expenses: filing, receipts, decisions and the refusals for locked periods and decided expenses. */
export async function expensesScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `expense-${name}`, method, url, body);
  const OCT = ids['2026-10-A'];
  const input = { employeeId: ids['DEMO-001'], periodId: OCT, category: 'Transport', description: 'Taxi to client site', amount: '350.00', expenseDate: '2026-10-05' };

  await g('create-locked', 'POST', '/expenses', { ...input, periodId: ids['2026-09-A'] });
  await g('create-invalid', 'POST', '/expenses', { ...input, amount: '0' });
  await g('create-unknown-employee', 'POST', '/expenses', { ...input, employeeId: 999999 });
  const id = (await g('create', 'POST', '/expenses', input)).json().id as number;
  const other = (await g('create-second', 'POST', '/expenses', { ...input, employeeId: ids['DEMO-002'], amount: '120.50', category: 'Meals' })).json().id as number;
  await g('update', 'PUT', `/expenses/${id}`, { ...input, amount: '375.00', description: 'Taxi to and from client site' });
  await g('update-to-locked', 'PUT', `/expenses/${id}`, { ...input, periodId: ids['2026-09-A'] });

  const receipt = await expectRecorded('expense-receipt-upload', await admin.upload(`/expenses/${id}/attachments`, { name: 'receipt.png', type: 'image/png', data: PNG }));
  const attId = receipt.json().id as number;
  await expectRecorded('expense-receipt-not-image', await admin.upload(`/expenses/${id}/attachments`, { name: 'receipt.png', type: 'image/png', data: Buffer.from('not an image') }));
  await expectRecorded('expense-receipt-missing-expense', await admin.upload('/expenses/999999/attachments', { name: 'r.png', type: 'image/png', data: PNG }));
  await g('receipt-download', 'GET', `/expenses/${id}/attachments/${attId}`);
  await g('receipt-download-missing', 'GET', `/expenses/${id}/attachments/999999`);
  await g('list', 'GET', `/expenses?periodId=${OCT}`);
  await g('list-invalid', 'GET', '/expenses');
  await g('receipt-delete', 'DELETE', `/expenses/${id}/attachments/${attId}`);

  await g('reject-without-reason', 'POST', '/expenses/decide', { ids: [id], decision: 'REJECTED' });
  await g('approve', 'POST', '/expenses/decide', { ids: [id], decision: 'APPROVED' });
  await g('update-approved', 'PUT', `/expenses/${id}`, input);
  await g('delete-approved', 'DELETE', `/expenses/${id}`);
  await g('reject', 'POST', '/expenses/decide', { ids: [other], decision: 'REJECTED', remarks: 'No receipt' });
  await g('list-approved', 'GET', `/expenses?periodId=${OCT}&status=APPROVED`);
  await g('reopen', 'POST', '/expenses/decide', { ids: [id], decision: 'PENDING' });
  await g('delete', 'DELETE', `/expenses/${id}`);
  await g('delete-missing', 'DELETE', `/expenses/${id}`);
  await g('list-after', 'GET', `/expenses?periodId=${OCT}`);
}
