import type { ScenarioContext } from '../scenarios.js';

/** Rates, minimum wages, holidays and settings: supersession, corrections and refusals. */
export async function govTablesScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `gov-${name}`, method, url, body);

  // A new PhilHealth rate must start after the current one; then it ends the current one.
  await g('philhealth-too-early', 'POST', '/rates/philhealth', { effectiveFrom: '2000-01-01', premiumRate: '0.05', eeShare: '0.5', floor: '10000.00', ceiling: '100000.00' });
  const ph = await g('philhealth-create', 'POST', '/rates/philhealth', { effectiveFrom: '2027-01-01', premiumRate: '0.055', eeShare: '0.5', floor: '10000.00', ceiling: '110000.00' });
  const phId = ph.json().id as number;
  await g('philhealth-update', 'PUT', `/rates/philhealth/${phId}`, { effectiveFrom: '2027-02-01', premiumRate: '0.055', eeShare: '0.5', floor: '10000.00', ceiling: '120000.00' });
  await g('philhealth-invalid', 'POST', '/rates/philhealth', { effectiveFrom: 'soon' });

  const pi = await g('pagibig-create', 'POST', '/rates/pagibig', { effectiveFrom: '2027-01-01', lowThreshold: '1500.00', eeRateLow: '0.01', eeRateHigh: '0.02', erRate: '0.02', maxFundSalary: '10000.00' });
  const piId = pi.json().id as number;
  await g('pagibig-delete', 'DELETE', `/rates/pagibig/${piId}`);

  const mw = await g('wage-create', 'POST', '/rates/minimum-wages', { detachmentIds: [ids.D001, ids.D002], dailyRate: '700.00', wageOrder: 'WO-TEST', effectiveFrom: '2027-01-01' });
  const [mw1] = mw.json().ids as number[];
  await g('wage-unknown-post', 'POST', '/rates/minimum-wages', { detachmentIds: [999999], dailyRate: '700.00', effectiveFrom: '2027-01-01' });
  await g('wage-update', 'PUT', `/rates/minimum-wages/${mw1}`, { dailyRate: '710.00', wageOrder: 'WO-TEST-2', effectiveFrom: '2027-01-15' });
  await g('wage-delete', 'DELETE', `/rates/minimum-wages/${mw1}`);
  await g('wage-missing', 'DELETE', '/rates/minimum-wages/999999');
  await g('rates-after', 'GET', '/rates');

  // A holiday inside the open cut-off re-rates its shifts.
  const h = await g('holiday-create', 'POST', '/holidays', { date: '2026-10-05', name: 'Test holiday', type: 'SPECIAL', detachmentIds: [] });
  const hId = h.json().id as number;
  await g('holiday-update', 'PUT', `/holidays/${hId}`, { date: '2026-10-06', name: 'Test holiday (moved)', type: 'REGULAR', detachmentIds: [ids.D001] });
  await g('dtr-entries-after-holiday', 'GET', `/dtr/entries?periodId=${ids['2026-10-A']}`);
  await g('holiday-delete', 'DELETE', `/holidays/${hId}`);
  await g('holiday-missing', 'PUT', '/holidays/999999', { date: '2026-10-06', name: 'x', type: 'REGULAR' });
  await g('holidays-after', 'GET', '/holidays?year=2026');

  const settings = await admin.json('/settings');
  await g('settings-update', 'PUT', '/settings', { ...settings, company: { ...settings.company, address: '1 Sample Street' } });
  await g('settings-invalid', 'PUT', '/settings', { company: 5 });
}
