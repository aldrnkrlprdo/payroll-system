import type { ScenarioContext } from '../scenarios.js';

/** Leave: the DTR Review list, the summary and approval, including refusals for closed periods. */
export async function attendanceScenario({ admin, ids, expectGolden }: ScenarioContext) {
  // Imported here: the database client reads its URL when loaded, after the test has set it.
  const { prisma } = await import('../../../src/infrastructure/database/prisma.js');
  const g = (name: string, method: 'GET' | 'POST', url: string, body?: unknown) => expectGolden(admin, `leave-${name}`, method, url, body);

  // Leave as DTR Entry files it: two in the open October cut-off, one in locked September.
  const base = { type: 'VACATION' as const, code: 'VL', days: '1.0000', hours: '8.00', isPaid: false, status: 'PENDING' as const, draft: false };
  const emp = (no: string) => ids[no] ?? (() => { throw new Error(`No employee ${no}`); })();
  const day = (d: string) => new Date(`${d}T00:00:00Z`);
  const open1 = await prisma.leaveRecord.create({ data: { ...base, employeeId: emp('DEMO-001'), startDate: day('2026-10-07'), endDate: day('2026-10-07') } });
  const open2 = await prisma.leaveRecord.create({ data: { ...base, type: 'SICK', code: 'SL', employeeId: emp('DEMO-002'), startDate: day('2026-10-08'), endDate: day('2026-10-09'), days: '2.0000', hours: '16.00' } });
  const locked = await prisma.leaveRecord.create({ data: { ...base, employeeId: emp('DEMO-003'), startDate: day('2026-09-03'), endDate: day('2026-09-03') } });
  await prisma.leaveRecord.create({ data: { ...base, employeeId: emp('DEMO-004'), startDate: day('2026-10-10'), endDate: day('2026-10-10'), draft: true } });

  await g('list', 'GET', '/leave');
  await g('list-pending-october', 'GET', '/leave?status=PENDING&from=2026-10-01&to=2026-10-15');
  await g('list-by-post', 'GET', `/leave?detachmentIds=${ids.D001},${ids.D002}&from=2026-10-01&to=2026-10-15`);
  await g('list-review', 'GET', '/leave?review=true');
  await g('list-invalid', 'GET', '/leave?status=MAYBE');

  await g('decide-locked', 'POST', '/leave/decide', { ids: [locked.id], decision: 'APPROVED' });
  await g('decide-empty', 'POST', '/leave/decide', { ids: [], decision: 'APPROVED' });
  await g('approve', 'POST', '/leave/decide', { ids: [open1.id, open2.id], decision: 'APPROVED', remarks: 'ok' });
  await g('reject', 'POST', '/leave/decide', { ids: [open2.id], decision: 'REJECTED', remarks: '' });
  await g('reopen', 'POST', '/leave/decide', { ids: [open2.id], decision: 'PENDING' });
  await g('decide-missing', 'POST', '/leave/decide', { ids: [999999], decision: 'APPROVED' });

  await g('summary', 'GET', '/leave/summary?year=2026');
  await g('summary-other-year', 'GET', '/leave/summary?year=2025');
  await g('summary-invalid', 'GET', '/leave/summary?year=abc');
}
