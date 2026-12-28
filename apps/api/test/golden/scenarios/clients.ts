import ExcelJS from 'exceljs';
import { expectRecorded } from '../harness.js';
import type { ScenarioContext } from '../scenarios.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Appends a row to a template sheet, by column header. */
function addRow(ws: ExcelJS.Worksheet, cells: Record<string, string | number>) {
  const headers = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''));
  const row = ws.getRow(ws.actualRowCount + 1);
  for (const [header, value] of Object.entries(cells)) {
    const col = headers.indexOf(header);
    if (col < 1) throw new Error(`No column "${header}" on ${ws.name}: ${headers.join(', ')}`);
    row.getCell(col).value = value;
  }
  row.commit();
}

/** Clients and detachments (with their approver rules), billing and add-on rates, and the bulk upload. */
export async function clientsScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `clients-${name}`, method, url, body);
  const DEMO = ids.client!;

  // Users in the other roles, for the approver and uploader rules.
  const user = async (username: string, role: string) =>
    (await admin.request('POST', '/users', { username, fullName: `Test ${role}`, role, password: 'a-long-test-password-1' })).json().id as number;
  const approver = await user('test.approver', 'APPROVER');
  const billing = await user('test.billing', 'BILLING');
  const viewer = await user('test.viewer', 'VIEWER');
  await g('approver-choices', 'GET', '/detachment-approvers');
  await g('uploader-choices', 'GET', '/detachment-uploaders');

  // ─── Clients ──────────────────────────────────────────────────────────────
  await g('create-invalid', 'POST', '/clients', { code: '', name: '' });
  const client = (await g('create', 'POST', '/clients', { code: 'acme', name: 'Acme Retail', address: '2 Test Road', tin: '123-456', paymentTermsDays: 45 })).json().id as number;
  await g('create-duplicate', 'POST', '/clients', { code: 'ACME', name: 'Acme again' });
  await g('update', 'PUT', `/clients/${client}`, { code: 'ACME', name: 'Acme Retail Inc.', vatRegistered: false, paymentTermsDays: 30, isActive: true });
  await g('update-missing', 'PUT', '/clients/999999', { code: 'X', name: 'X' });

  // ─── Detachments ──────────────────────────────────────────────────────────
  const det = { name: 'acme north', buCode: 'A001', dayShiftStart: '07:00', primaryApproverId: approver, secondaryApproverIds: [1] };
  await g('detachment-no-approver', 'POST', `/clients/${client}/detachments`, { name: 'x' });
  await g('detachment-viewer-approver', 'POST', `/clients/${client}/detachments`, { ...det, primaryApproverId: viewer });
  await g('detachment-viewer-uploader', 'POST', `/clients/${client}/detachments`, { ...det, dtrUploaderIds: [viewer] });
  await g('detachment-approver-uploads', 'POST', `/clients/${client}/detachments`, { ...det, dtrUploaderIds: [approver] });
  await g('detachment-missing-client', 'POST', '/clients/999999/detachments', det);
  const detId = (await g('detachment-create', 'POST', `/clients/${client}/detachments`, { ...det, dtrUploaderIds: [billing] })).json().id as number;
  await g('detachment-update', 'PUT', `/detachments/${detId}`, { ...det, name: 'acme north mall', secondaryApproverIds: [], dtrUploaderIds: [billing] });
  await g('detachment-update-missing', 'PUT', '/detachments/999999', det);
  await g('client', 'GET', `/clients/${client}`);

  // ─── Billing rates ────────────────────────────────────────────────────────
  const rate = { detachmentId: detId, category: 'RWD', wageRate: '80.00', agencyFeeRate: '12.00', effectiveFrom: '2026-01-01' };
  const r1 = (await g('rate-create', 'POST', `/clients/${client}/billing-rates`, rate)).json().id as number;
  const r2 = (await g('rate-supersede', 'POST', `/clients/${client}/billing-rates`, { ...rate, wageRate: '85.00', effectiveFrom: '2026-07-01' })).json().id as number;
  await g('rate-update', 'PUT', `/billing-rates/${r2}`, { wageRate: '86.00', agencyFeeRate: '12.50', effectiveFrom: '2026-08-01' });
  await g('rate-update-before-previous', 'PUT', `/billing-rates/${r2}`, { wageRate: '86.00', agencyFeeRate: '12.50', effectiveFrom: '2025-01-01' });
  await g('rates', 'GET', `/clients/${client}/billing-rates`);
  await g('rate-delete', 'DELETE', `/billing-rates/${r2}`);
  await g('rate-delete-missing', 'DELETE', `/billing-rates/${r2}`);
  await g('rates-after', 'GET', `/clients/${client}/billing-rates`);
  // A rate an issued statement billed at stays as it is.
  const demoRates = (await admin.json<{ id: number; effectiveTo: string | null }[]>(`/clients/${DEMO}/billing-rates`)).filter((r) => r.effectiveTo === null);
  await g('rate-update-issued', 'PUT', `/billing-rates/${demoRates[0]!.id}`, { wageRate: '1.00', agencyFeeRate: '1.00', effectiveFrom: '2026-09-01' });
  await g('rate-delete-issued', 'DELETE', `/billing-rates/${demoRates[0]!.id}`);

  // ─── Add-on rates ─────────────────────────────────────────────────────────
  const addOn = { detachmentId: null, name: 'Volume discount', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION', percent: '7.00', effectiveFrom: '2026-01-01' };
  await g('addon-other-client-detachment', 'POST', `/clients/${client}/add-on-rates`, { ...addOn, detachmentId: ids.D001 });
  await g('addon-missing-client', 'POST', '/clients/999999/add-on-rates', addOn);
  const a1 = (await g('addon-create', 'POST', `/clients/${client}/add-on-rates`, addOn)).json().id as number;
  const a2 = (await g('addon-supersede', 'POST', `/clients/${client}/add-on-rates`, { ...addOn, percent: '8.00', effectiveFrom: '2026-06-01' })).json().id as number;
  await g('addon-rename', 'PUT', `/add-on-rates/${a2}`, { ...addOn, name: 'Loyalty discount', percent: '8.00', effectiveFrom: '2026-06-01', isActive: false });
  await g('addon-retime', 'PUT', `/add-on-rates/${a2}`, { ...addOn, percent: '9.00', effectiveFrom: '2026-05-01' });
  await g('addon-move', 'PUT', `/add-on-rates/${a2}`, { ...addOn, detachmentId: detId, percent: '9.00', effectiveFrom: '2026-05-01' });
  await g('addons', 'GET', `/clients/${client}/add-on-rates`);
  await g('addon-delete', 'DELETE', `/add-on-rates/${a1}`);
  await g('addon-delete-missing', 'DELETE', `/add-on-rates/${a1}`);
  await g('addons-after', 'GET', `/clients/${client}/add-on-rates`);

  // ─── Bulk upload ──────────────────────────────────────────────────────────
  const template = await admin.request('GET', '/clients/bulk/template.xlsx?current=1');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template.rawPayload as unknown as ArrayBuffer);
  addRow(wb.getWorksheet('Clients')!, { Code: 'BULK', Name: 'Bulk Client' });
  addRow(wb.getWorksheet('Detachments')!, { 'Client code': 'BULK', Name: 'Bulk Post', 'Primary approver': 'admin' });
  addRow(wb.getWorksheet('Detachments')!, { 'Client code': 'NOPE', Name: 'Orphan Post', 'Primary approver': 'nobody' });
  const bad = Buffer.from(await wb.xlsx.writeBuffer());
  await expectRecorded('clients-bulk-check-errors', await admin.upload('/clients/bulk?commit=0', { name: 'clients.xlsx', type: XLSX, data: bad }));
  await expectRecorded('clients-bulk-commit-errors', await admin.upload('/clients/bulk?commit=1', { name: 'clients.xlsx', type: XLSX, data: bad }));
  const ds = wb.getWorksheet('Detachments')!;
  ds.spliceRows(ds.actualRowCount, 1);
  const good = Buffer.from(await wb.xlsx.writeBuffer());
  await expectRecorded('clients-bulk-check', await admin.upload('/clients/bulk?commit=0', { name: 'clients.xlsx', type: XLSX, data: good }));
  await expectRecorded('clients-bulk-commit', await admin.upload('/clients/bulk?commit=1', { name: 'clients.xlsx', type: XLSX, data: good }));
  await expectRecorded('clients-bulk-not-a-workbook', await admin.upload('/clients/bulk', { name: 'clients.xlsx', type: XLSX, data: Buffer.from('not a workbook') }));
  await g('list-after-bulk', 'GET', '/clients');

  // ─── Removing ─────────────────────────────────────────────────────────────
  await g('detachment-delete-in-use', 'DELETE', `/detachments/${ids.D001}`);
  await g('delete-in-use', 'DELETE', `/clients/${DEMO}`);
  await g('detachment-delete', 'DELETE', `/detachments/${detId}`);
  await g('detachment-delete-missing', 'DELETE', `/detachments/${detId}`);
  await g('delete', 'DELETE', `/clients/${client}`);
  await g('delete-missing', 'DELETE', `/clients/${client}`);
}
