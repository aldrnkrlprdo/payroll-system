import type { ScenarioContext } from '../scenarios.js';

/** Payroll runs (compute and recompute, refused outside locked periods) and adjustments. */
export async function payrollScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => expectGolden(admin, `payroll-${name}`, method, url, body);
  const A = ids['2026-09-A'];
  const B = ids['2026-09-B'];
  const OCT = ids['2026-10-A'];
  const adj = { employeeId: ids['DEMO-001'], periodId: B, description: 'Underpaid holiday, 2026-09-A', amount: '250.00', sourcePeriodId: A };

  await g('compute-open', 'POST', '/payroll/runs', { periodId: OCT });
  await g('compute-finalized', 'POST', '/payroll/runs', { periodId: A });
  await g('compute-invalid', 'POST', '/payroll/runs', { periodId: 'B' });

  await g('adjustment-same-period', 'POST', '/payroll/adjustments', { ...adj, sourcePeriodId: B });
  await g('adjustment-finalized', 'POST', '/payroll/adjustments', { ...adj, periodId: A, sourcePeriodId: null });
  await g('adjustment-unknown-employee', 'POST', '/payroll/adjustments', { ...adj, employeeId: 999999 });
  await g('adjustment-zero', 'POST', '/payroll/adjustments', { ...adj, amount: '0.00' });
  const id = (await g('adjustment-create', 'POST', '/payroll/adjustments', adj)).json().id as number;
  const oct = (await g('adjustment-create-october', 'POST', '/payroll/adjustments', { ...adj, periodId: OCT, amount: '-75.50', description: 'Uniform' })).json().id as number;
  await g('adjustment-update', 'PUT', `/payroll/adjustments/${id}`, { ...adj, amount: '300.00' });
  await g('adjustment-move-to-finalized', 'PUT', `/payroll/adjustments/${id}`, { ...adj, periodId: A, sourcePeriodId: null });
  await g('adjustment-update-missing', 'PUT', '/payroll/adjustments/999999', adj);
  await g('adjustments-B', 'GET', `/payroll/adjustments?periodId=${B}`);
  await g('adjustment-delete', 'DELETE', `/payroll/adjustments/${oct}`);
  await g('adjustment-delete-missing', 'DELETE', `/payroll/adjustments/${oct}`);
  await g('adjustments-october', 'GET', `/payroll/adjustments?periodId=${OCT}`);

  // Recompute September B: its draft run is replaced and the adjustment is paid.
  await g('compute-B', 'POST', '/payroll/runs', { periodId: B });
  const run = (await g('run-B', 'GET', `/payroll/runs?periodId=${B}`)).json() as { lines: { id: number; employeeId: number }[] };
  const line = run.lines.find((l) => l.employeeId === ids['DEMO-001'])!;
  await g('line-B-adjusted', 'GET', `/payroll/lines/${line.id}`);
  await g('line-missing', 'GET', '/payroll/lines/999999');
  await g('run-none', 'GET', `/payroll/runs?periodId=${OCT}`);
  await g('runs-invalid', 'GET', '/payroll/runs');
}
