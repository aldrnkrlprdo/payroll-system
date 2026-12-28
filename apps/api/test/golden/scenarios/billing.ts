import { expectRecorded } from '../harness.js';
import type { ScenarioContext } from '../scenarios.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

type Statement = { id: number; status: string; period: { code: string }; detachment: { buCode: string } | null; guards?: { lines: { id: number }[] }[] };

/** Billing statements (generate, edit, issue, void) and client payments applied to them. */
export async function billingScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `billing-${name}`, method, url, body);
  const p = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `payments-${name}`, method, url, body);
  const B = ids['2026-09-B'];
  const all = await admin.json<Statement[]>('/billing/statements');
  const find = (period: string, buCode: string) => all.find((s) => s.period.code === period && s.detachment?.buCode === buCode)!.id;
  const A1 = find('2026-09-A', 'D001');
  const B1 = find('2026-09-B', 'D001');
  const B2 = find('2026-09-B', 'D002');

  // ─── Statements ───────────────────────────────────────────────────────────
  await g('generate-open-period', 'POST', '/billing/statements/generate', { periodId: ids['2026-10-A'] });
  await g('void-B2', 'POST', `/billing/statements/${B2}/void`);
  await g('void-B2-again', 'POST', `/billing/statements/${B2}/void`);
  await g('generate-B', 'POST', '/billing/statements/generate', { periodId: B });
  const drafts = (await g('list-B-drafts', 'GET', `/billing/statements?periodId=${B}&status=DRAFT`)).json() as Statement[];
  const draft = drafts[0]!.id;
  const detail = (await admin.request('GET', `/billing/statements/${draft}`)).json() as Statement;
  const lineId = detail.guards![0]!.lines[0]!.id;
  await g('update-factor', 'PUT', `/billing/statements/${draft}`, { confirmedFactor: '0.95' });
  await g('update-line', 'PUT', `/billing/statements/${draft}`, { lines: [{ id: lineId, confirmedHours: '10.00' }] });
  await g('update-foreign-line', 'PUT', `/billing/statements/${draft}`, { lines: [{ id: 999999, confirmedHours: '1.00' }] });
  await g('update-invalid-factor', 'PUT', `/billing/statements/${draft}`, { confirmedFactor: '1.5' });
  await g('update-adjustment', 'PUT', `/billing/statements/${draft}`, { adjustments: '-100.00' });
  await g('draft', 'GET', `/billing/statements/${draft}`);
  await g('draft-excel', 'GET', `/billing/statements/${draft}/excel`);
  await g('issue', 'POST', `/billing/statements/${draft}/issue`, { statementDate: '2026-10-05' });
  await g('update-issued', 'PUT', `/billing/statements/${draft}`, { adjustments: '0.00' });
  await g('delete-issued', 'DELETE', `/billing/statements/${draft}`);
  await g('issue-again', 'POST', `/billing/statements/${draft}/issue`, { statementDate: '2026-10-06' });
  await g('delete-missing', 'DELETE', '/billing/statements/999999');
  await g('void-draft-missing', 'POST', '/billing/statements/999999/void');
  await g('list-B-after', 'GET', `/billing/statements?periodId=${B}`);

  // ─── Payments ─────────────────────────────────────────────────────────────
  const pay = { detachmentId: ids.D001, receivedDate: '2026-10-20', amount: '10000.00', method: 'BANK_TRANSFER', referenceNo: 'REF-1' };
  await p('create-over-applied', 'POST', '/payments', { ...pay, allocations: [{ statementId: A1, amount: '10000.01' }] });
  await p('create-other-detachment', 'POST', '/payments', { ...pay, detachmentId: ids.D002, allocations: [{ statementId: A1, amount: '100.00' }] });
  await p('create-over-balance', 'POST', '/payments', { ...pay, amount: '999999.00', allocations: [{ statementId: A1, amount: '999999.00' }] });
  await p('create-not-issued', 'POST', '/payments', { ...pay, detachmentId: ids.D002, allocations: [{ statementId: B2, amount: '100.00' }] });
  await p('create-twice', 'POST', '/payments', { ...pay, allocations: [{ statementId: A1, amount: '1.00' }, { statementId: A1, amount: '1.00' }] });
  await p('create-unknown-detachment', 'POST', '/payments', { ...pay, detachmentId: 999999, allocations: [{ statementId: A1, amount: '1.00' }] });
  const paymentId = (await p('create', 'POST', '/payments', { ...pay, allocations: [{ statementId: A1, amount: '6000.00' }, { statementId: B1, amount: '4000.00' }] })).json().id as number;
  await g('void-paid', 'POST', `/billing/statements/${A1}/void`);

  const image = await expectRecorded('payments-image-upload', await admin.upload(`/payments/${paymentId}/attachments`, { name: 'slip.png', type: 'image/png', data: PNG }));
  const imageId = image.json().id as number;
  await expectRecorded('payments-image-not-image', await admin.upload(`/payments/${paymentId}/attachments`, { name: 'slip.png', type: 'image/png', data: Buffer.from('nope') }));
  await expectRecorded('payments-image-missing-payment', await admin.upload('/payments/999999/attachments', { name: 'slip.png', type: 'image/png', data: PNG }));
  await p('image', 'GET', `/payments/${paymentId}/attachments/${imageId}`);
  await p('image-missing', 'GET', `/payments/${paymentId}/attachments/999999`);
  await p('list', 'GET', '/payments');
  await p('list-D002', 'GET', `/payments?detachmentId=${ids.D002}`);
  await p('image-delete', 'DELETE', `/payments/${paymentId}/attachments/${imageId}`);
  await p('image-delete-missing', 'DELETE', `/payments/${paymentId}/attachments/${imageId}`);

  await p('update-below-applied', 'PUT', `/payments/${paymentId}`, { receivedDate: '2026-10-20', amount: '9999.99', method: 'BANK_TRANSFER' });
  await p('update', 'PUT', `/payments/${paymentId}`, { receivedDate: '2026-10-21', amount: '12000.00', method: 'CHECK', referenceNo: 'CHK-9', notes: 'Replaced' });
  await p('update-missing', 'PUT', '/payments/999999', { receivedDate: '2026-10-21', amount: '1.00', method: 'CASH' });
  await p('collections', 'GET', '/collections/statements?asOf=2026-11-15&includePaid=true');
  await p('collections-D001', 'GET', `/collections/statements?asOf=2026-10-25&detachmentId=${ids.D001}`);
  await p('aging', 'GET', '/collections/aging?asOf=2026-12-31');
  await p('report', 'GET', '/collections/report.xlsx?asOf=2026-11-15');
  await p('delete', 'DELETE', `/payments/${paymentId}`);
  await p('delete-missing', 'DELETE', `/payments/${paymentId}`);
  await p('aging-after', 'GET', '/collections/aging?asOf=2026-12-31');
}
