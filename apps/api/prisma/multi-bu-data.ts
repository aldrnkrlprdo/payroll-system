import { EmployeeInput, type HourCategory } from '@payroll/shared';
import { config } from '../src/config/env.js';
import { prisma } from '../src/infrastructure/database/prisma.js';
import { isoDate, toDate } from '../src/shared/format.js';
import { entryHours, loadHolidays } from '../src/modules/dtr/dtr.validation.js';
import { employeeColumns } from '../src/modules/employees/employees.domain.js';

// Test data for DTR review of employees who work at more than one BU in a cut-off. It uses the open
// cut-off and the detachments already in the database: a post with two BU codes under the same name
// (e.g. CITI SQUARE MALABON) and one other post. With no such post yet it adds a 2nd BU (code MBU-2)
// of CITISQUARE under a test client MBUTEST. Three guards, all marked MBU-, with pending DTR:
//   MBU-001  assigned to the post's 1st BU; weekdays there, Saturdays at its 2nd BU
//   MBU-002  assigned to the other post; Mondays and Tuesdays at the 2nd BU, other weekdays at home
//   MBU-003  assigned to the 2nd BU; alternates the two BUs, Fridays at the other post
//   npm run db:test-data:multi-bu                   creates it in the open cut-off (latest if several)
//   npm run db:test-data:multi-bu -- --period CODE  creates it in that open cut-off
//   npm run db:test-data:multi-bu -- --remove       removes it again

const PREFIX = 'MBU-';
/** BU code of the 2nd BU the script adds when no post has two yet; removed with the data. */
const SECOND_BU = 'MBU-2';
/** The client that 2nd BU goes under. */
const TEST_CLIENT = 'MBUTEST';
const REMARKS = 'Test data (multiple BU)';
const DAY = { timeIn: '06:00', timeOut: '18:00', rgHours: 8 };

type Post = 'A1' | 'A2' | 'B';
const GUARDS: Array<{ employeeNo: string; lastName: string; firstName: string; home: Post; post: (day: Date) => Post | null }> = [
  { employeeNo: 'MBU-001', lastName: 'MULTIBU', firstName: 'ALPHA', home: 'A1', post: (d) => (d.getUTCDay() === 0 ? null : d.getUTCDay() === 6 ? 'A2' : 'A1') },
  { employeeNo: 'MBU-002', lastName: 'MULTIBU', firstName: 'BRAVO', home: 'B', post: (d) => (d.getUTCDay() === 0 ? null : [1, 2].includes(d.getUTCDay()) ? 'A2' : 'B') },
  { employeeNo: 'MBU-003', lastName: 'MULTIBU', firstName: 'CHARLIE', home: 'A2', post: (d) => (d.getUTCDay() === 0 ? null : d.getUTCDay() === 5 ? 'B' : d.getUTCDate() % 2 ? 'A1' : 'A2') },
];

function* days(from: Date, to: Date) {
  for (let d = new Date(from); d <= to; d = new Date(d.getTime() + 86_400_000)) yield d;
}

async function create() {
  if (config.NODE_ENV === 'production') throw new Error('Test data is for development databases only.');
  if (await prisma.employee.count({ where: { employeeNo: { startsWith: PREFIX } } })) {
    throw new Error(`Test data is already there (${PREFIX} employees). Remove it first with: npm run db:test-data:multi-bu -- --remove`);
  }

  const code = process.argv.includes('--period') ? process.argv[process.argv.indexOf('--period') + 1] : undefined;
  const period = await prisma.payrollPeriod.findFirst({ where: { status: 'OPEN', ...(code ? { code } : {}) }, orderBy: { startDate: 'desc' } });
  if (!period) throw new Error(code ? `No open cut-off ${code}.` : 'No open cut-off. Open one first.');

  // A post with two BU codes under one name, and another post (OIC/SIC DTR, not Zen Hours).
  const detachments = await prisma.detachment.findMany({
    where: { isActive: true, zenHours: false },
    select: { id: true, name: true, buCode: true, client: { select: { code: true } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const byName = new Map<string, typeof detachments>();
  for (const d of detachments) byName.set(d.name.trim().toUpperCase(), [...(byName.get(d.name.trim().toUpperCase()) ?? []), d]);
  let pair = [...byName.values()].find((list) => list.length >= 2);
  if (!pair) {
    // None yet: add a 2nd BU of a post (CITISQUARE when there is one), with the same minimum wage.
    // A name is unique per client, so it goes under a test client of its own, as it does when two
    // clients have a post of the same name.
    const base = detachments.find((d) => /CITI/i.test(d.name)) ?? detachments[0];
    if (!base) throw new Error('No active OIC/SIC detachment to add a 2nd BU to.');
    const full = await prisma.detachment.findUniqueOrThrow({ where: { id: base.id }, include: { minimumWages: true } });
    const client = await prisma.client.create({ data: { code: TEST_CLIENT, name: 'Multiple BU test client', paymentTermsDays: 30 } });
    const copy = await prisma.detachment.create({
      data: { clientId: client.id, name: full.name, buCode: SECOND_BU, dayShiftStart: full.dayShiftStart, nightShiftStart: full.nightShiftStart },
      select: { id: true, name: true, buCode: true, client: { select: { code: true } } },
    });
    for (const w of full.minimumWages) {
      await prisma.minimumWage.create({ data: { detachmentId: copy.id, dailyRate: w.dailyRate, wageOrder: w.wageOrder, effectiveFrom: w.effectiveFrom } });
    }
    console.log(`Added detachment ${copy.name} (BU ${SECOND_BU}) next to #${base.id}, as the post's 2nd BU.`);
    pair = [base, copy];
  }
  const other = detachments.find((d) => d.name.trim().toUpperCase() !== pair[0]!.name.trim().toUpperCase());
  if (!other) throw new Error('Needs one more active detachment with another name.');
  const posts: Record<Post, (typeof detachments)[number]> = { A1: pair[0]!, A2: pair[1]!, B: other };

  const position = await prisma.position.findFirst({ where: { code: { in: ['SECURITY_GUARD', 'LADY_GUARD'] } } }) ?? (await prisma.position.findFirstOrThrow({ where: { code: { not: 'CONTRACTUAL' } } }));
  const start = isoDate(period.startDate)!;
  const end = isoDate(period.endDate)!;

  const made = await prisma.$transaction(
    async (tx) => {
      const holidays = new Map<Post, Awaited<ReturnType<typeof loadHolidays>>>();
      for (const [key, d] of Object.entries(posts) as Array<[Post, { id: number }]>) holidays.set(key, await loadHolidays(tx, d.id, start, end));
      const out: string[] = [];
      for (const [i, g] of GUARDS.entries()) {
        const input = EmployeeInput.parse({
          employeeNo: g.employeeNo,
          lastName: g.lastName,
          firstName: g.firstName,
          dateHired: '2025-01-06',
          positionId: position.id,
          detachmentId: posts[g.home].id,
          status: 'ACTIVE',
          payFrequency: 'SEMI_MONTHLY',
          rateType: 'AREA_MINIMUM',
          tin: `98800000${i + 1}`,
        });
        const employee = await tx.employee.create({ data: employeeColumns(input) });
        await tx.employeeRate.create({ data: { employeeId: employee.id, rateType: 'AREA_MINIMUM', effectiveFrom: toDate('2025-01-06')! } });
        await tx.employeeAssignment.create({ data: { employeeId: employee.id, detachmentId: posts[g.home].id, startDate: toDate('2025-01-06')! } });

        const where = new Map<Post, number>();
        for (const day of days(period.startDate, period.endDate)) {
          const post = g.post(day);
          if (!post) continue;
          const workDate = isoDate(day)!;
          const shift = { workDate, timeIn: DAY.timeIn, timeOut: DAY.timeOut, scheduledIn: null, scheduledOut: null, isRestDay: false, regularMinutes: DAY.rgHours * 60 };
          const calc = entryHours(shift, holidays.get(post)!);
          const entry = await tx.dtrEntry.create({
            data: {
              periodId: period.id,
              employeeId: employee.id,
              detachmentId: posts[post].id,
              workDate: day,
              timeIn: shift.timeIn,
              timeOut: shift.timeOut,
              regularMinutes: shift.regularMinutes,
              dayType: calc.dayType,
              lateMinutes: calc.lateMinutes,
              undertimeMinutes: calc.undertimeMinutes,
              status: 'PENDING',
              remarks: REMARKS,
            },
          });
          await tx.dtrEntryHours.createMany({
            data: Object.entries(calc.hours).map(([category, hours]) => ({ entryId: entry.id, category: category as HourCategory, hours: hours.toFixed(2) })),
          });
          where.set(post, (where.get(post) ?? 0) + 1);
        }
        const label = (p: Post) => `${posts[p].name} ${posts[p].buCode ?? `#${posts[p].id}`}`;
        out.push(
          `  ${g.employeeNo} ${g.lastName}, ${g.firstName}: assigned to ${label(g.home)}; ` +
            [...where].map(([p, n]) => `${n} days at ${label(p)}`).join(', '),
        );
      }
      return out;
    },
    { timeout: 60_000 },
  );
  console.log(`Created 3 guards with pending DTR in ${period.code}:\n${made.join('\n')}`);
}

async function remove() {
  const employees = (await prisma.employee.findMany({ where: { employeeNo: { startsWith: PREFIX } }, select: { id: true } })).map((e) => e.id);
  const added = await prisma.detachment.findMany({ where: { buCode: SECOND_BU }, select: { id: true } });
  if (!employees.length && !added.length) {
    console.log('No multiple-BU test data to remove.');
    return;
  }
  if (added.length && (await prisma.dtrEntry.count({ where: { detachmentId: { in: added.map((d) => d.id) }, employeeId: { notIn: employees } } }))) {
    throw new Error(`Detachment BU ${SECOND_BU} now has other DTR. Remove that first.`);
  }
  const other = await Promise.all([
    prisma.payrollLine.count({ where: { employeeId: { in: employees } } }),
    prisma.leaveRecord.count({ where: { employeeId: { in: employees } } }),
    prisma.expense.count({ where: { employeeId: { in: employees } } }),
  ]);
  if (other.some((n) => n > 0)) throw new Error('The MBU- guards now have payroll, leave or expenses. Remove those first.');
  await prisma.$transaction(async (tx) => {
    await tx.dtrEntry.deleteMany({ where: { employeeId: { in: employees } } });
    await tx.employee.deleteMany({ where: { id: { in: employees } } });
    if (added.length) {
      const ids = added.map((d) => d.id);
      await tx.minimumWage.deleteMany({ where: { detachmentId: { in: ids } } });
      await tx.employeeAssignment.deleteMany({ where: { detachmentId: { in: ids } } });
      await tx.detachment.deleteMany({ where: { id: { in: ids } } });
    }
    await tx.client.deleteMany({ where: { code: TEST_CLIENT, detachments: { none: {} } } });
  });
  console.log(`Removed ${employees.length} MBU- guards and their DTR${added.length ? `, and detachment BU ${SECOND_BU}` : ''}.`);
}

(process.argv.includes('--remove') ? remove() : create())
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
