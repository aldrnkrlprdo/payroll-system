import { expectValue } from '../harness.js';
import type { ScenarioContext } from '../scenarios.js';

/**
 * Payslips: the data behind the PDFs (compared in full, the PDFs only by type), before and after
 * September A is finalized, and queueing the stored PDFs of a final run.
 */
export async function payslipsScenario({ admin, ids, expectGolden }: ScenarioContext) {
  const g = (name: string, method: 'GET' | 'POST', url: string) => expectGolden(admin, `payslips-${name}`, method, url);
  // Imported here: the app's modules read the configuration when loaded, after the test has set it.
  const payslips = await import('../../../src/modules/payslips/payslips.service.js');
  const runA = ids.runA!;
  const lineA = ids.lineA!;
  const runB = (await admin.json<{ id: number }>(`/payroll/runs?periodId=${ids['2026-09-B']}`)).id;

  await expectValue('payslips-data-run-A-draft', await payslips.loadPayslips({ runId: runA }));
  await g('queue-draft', 'POST', `/payroll/runs/${runA}/payslips`);
  await g('queue-missing', 'POST', '/payroll/runs/999999/payslips');
  await g('line-missing', 'GET', '/payroll/lines/999999/payslip.pdf');
  await g('run-missing', 'GET', '/payroll/runs/999999/payslips.pdf');

  await g('finalize-A', 'POST', `/periods/${ids['2026-09-A']}/finalize`);
  await expectValue('payslips-data-run-A-final', await payslips.loadPayslips({ runId: runA }));
  await expectValue('payslips-data-line-A', await payslips.loadPayslips({ id: lineA }));
  // September B's year to date now counts September A's final payroll.
  await expectValue('payslips-data-run-B', await payslips.loadPayslips({ runId: runB }));
  await g('queue-final', 'POST', `/payroll/runs/${runA}/payslips`);
  await g('run-A-final-pdf', 'GET', `/payroll/runs/${runA}/payslips.pdf`);
  await g('line-A-final-pdf', 'GET', `/payroll/lines/${lineA}/payslip.pdf`);

  // The worker job, run in place: stores each final payslip, then serves the stored copy.
  await expectValue('payslips-generated-run-A', { stored: await payslips.generateRunPayslips(runA) });
  await g('line-A-stored-pdf', 'GET', `/payroll/lines/${lineA}/payslip.pdf`);
}
