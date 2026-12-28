import { categoryPay, dec, dolePayRules, hourlyRate } from '@payroll/payroll-engine';
import { cutoffDates, type DtrRawRow, EmployeeInput, HourCategory } from '@payroll/shared';
import { config } from '../src/config/env.js';
import { prisma } from '../src/infrastructure/database/prisma.js';
import { isoDate, toDate } from '../src/shared/format.js';
import { getSettings } from '../src/shared/settings.js';
import { generateStatements, nextStatementNo } from '../src/modules/billing/billing.statements.js';
import { entryHours, loadHolidays, totalsByDayType } from '../src/modules/dtr/dtr.validation.js';
import { employeeColumns } from '../src/modules/employees/employees.domain.js';
import { computePayrollRun } from '../src/modules/payroll/payroll.compute.js';

// Sample data for trying the app out: a DEMO client with three posts, eight guards (one an OIC working
// two posts), their loans, the September 2026 payroll (both cut-offs) computed from approved DTR,
// and the client's billing rates and issued statements for September, unpaid, so payments can be
// recorded against them. October's 1st cut-off is left open, its DTR pending review: OIC/SIC DTR
// Summary shifts at D001 and D002, and Zen Hours cut-off totals at D003. Everything is marked DEMO.
//   npm run db:test-data             creates it (refuses if it is already there)
//   npm run db:test-data -- --remove removes it again

const CLIENT = 'DEMO';
const MONTH = '2026-09';
const OPEN_MONTH = '2026-10';
// The 1st-15th cut-off is paid on the 25th, the 16th-end cut-off on the 10th of the next month.
const PERIODS = [
  { ...cutoffDates(MONTH, 'FIRST'), half: 'FIRST', payDate: '2026-09-25', open: false },
  { ...cutoffDates(MONTH, 'SECOND'), half: 'SECOND', payDate: '2026-10-10', open: false },
  { ...cutoffDates(OPEN_MONTH, 'FIRST'), half: 'FIRST', payDate: '2026-10-25', open: true },
] as const;
const PERIOD_CODES = PERIODS.map((p) => p.code);

/** The DEMO posts, by BU/branch code. */
const BRANCHES = { D001: 'DEMO POST MAKATI', D002: 'DEMO POST TAGUIG', D003: 'DEMO POST PASIG' } as const;
type Branch = keyof typeof BRANCHES;
/** Posts whose DTR comes as Zen Hours; the others send the OIC/SIC DTR Summary. */
const ZEN_HOURS_POSTS: ReadonlySet<Branch> = new Set(['D003']);

type Shift = { timeIn: string; timeOut: string; rgHours: number };
type Part = Shift & { branch: Branch };
const DAY_12H: Shift = { timeIn: '06:00', timeOut: '18:00', rgHours: 8 };
const DAY_8H: Shift = { timeIn: '06:00', timeOut: '14:00', rgHours: 8 };
const NIGHT_12H: Shift = { timeIn: '18:00', timeOut: '06:00', rgHours: 8 };

/** Monday to Saturday at D001; Sundays are rest days. */
const sixDays =
  (shift: Shift) =>
  (day: Date): Part[] =>
    day.getUTCDay() === 0 ? [] : [{ branch: 'D001', ...shift }];

/**
 * An OIC covering both posts every day, as on the client's OIC/SIC DTR: some days split between
 * the posts (8 RG and 4 OT in all), and nights at D002 on the last two days of each cut-off.
 */
function oicShifts(day: Date): Part[] {
  const d = day.getUTCDate();
  if ([14, 15, 29, 30].includes(d)) return [{ branch: 'D002', ...NIGHT_12H }];
  if (d % 5 === 1) {
    return [
      { branch: 'D001', timeIn: '06:00', timeOut: '12:00', rgHours: 6 },
      { branch: 'D002', timeIn: '12:00', timeOut: '18:00', rgHours: 2 },
    ];
  }
  if (d % 5 === 0) {
    return [
      { branch: 'D001', timeIn: '06:00', timeOut: '10:00', rgHours: 4 },
      { branch: 'D002', timeIn: '10:00', timeOut: '18:00', rgHours: 4 },
    ];
  }
  return [{ branch: d % 2 ? 'D002' : 'D001', ...DAY_12H }];
}

interface Guard {
  employeeNo: string;
  lastName: string;
  firstName: string;
  position: string;
  hired: string;
  /** Assigned post; D001 unless given. */
  post?: Branch;
  /** The shifts worked on a day, from `worksFrom` on. */
  shifts: (day: Date) => Part[];
  worksFrom: string;
  /** Hours per category for the open cut-off, as a Zen Hours post reports them. */
  cutoffTotals?: Partial<Record<HourCategory, number>>;
  loans: Array<{
    agency: 'SSS' | 'PAGIBIG';
    type: string;
    status: 'ACTIVE' | 'ON_HOLD';
    amortization: string;
    deductOn: 'FIRST' | 'SECOND';
    grantedDate: string;
    startDate: string;
    endDate: string;
  }>;
}

const GUARDS: Guard[] = [
  {
    employeeNo: 'DEMO-001',
    lastName: 'Santos',
    firstName: 'Juan',
    position: 'SECURITY_GUARD',
    hired: '2025-03-01',
    shifts: sixDays(DAY_12H),
    worksFrom: '2026-09-01',
    // SSS loans come out of the 10th payroll (16th-end cut-off).
    loans: [{ agency: 'SSS', type: 'Salary loan', status: 'ACTIVE', amortization: '1000.00', deductOn: 'SECOND', grantedDate: '2026-07-20', startDate: '2026-08-16', endDate: '2028-08-15' }],
  },
  {
    employeeNo: 'DEMO-002',
    lastName: 'Reyes',
    firstName: 'Maria',
    position: 'LADY_GUARD',
    hired: '2025-06-16',
    shifts: sixDays(DAY_8H),
    worksFrom: '2026-09-01',
    loans: [
      // Pag-IBIG loans come out of the 25th payroll (1st-15th cut-off).
      { agency: 'PAGIBIG', type: 'Multi-purpose loan', status: 'ACTIVE', amortization: '500.00', deductOn: 'FIRST', grantedDate: '2026-08-05', startDate: '2026-09-01', endDate: '2028-08-31' },
      // On hold: kept on record, not deducted.
      { agency: 'SSS', type: 'Calamity loan', status: 'ON_HOLD', amortization: '750.00', deductOn: 'SECOND', grantedDate: '2026-02-10', startDate: '2026-03-16', endDate: '2028-03-15' },
    ],
  },
  {
    employeeNo: 'DEMO-003',
    lastName: 'Cruz',
    firstName: 'Pedro',
    position: 'SECURITY_GUARD',
    hired: '2024-11-01',
    shifts: sixDays(NIGHT_12H),
    worksFrom: '2026-09-01',
    loans: [
      { agency: 'SSS', type: 'Salary loan', status: 'ACTIVE', amortization: '1200.00', deductOn: 'SECOND', grantedDate: '2026-05-12', startDate: '2026-06-16', endDate: '2028-06-15' },
      { agency: 'PAGIBIG', type: 'Calamity loan', status: 'ACTIVE', amortization: '400.00', deductOn: 'FIRST', grantedDate: '2026-04-20', startDate: '2026-05-01', endDate: '2028-04-30' },
    ],
  },
  {
    // Hired mid-month: nothing in the 1st cut-off, so all of September's contributions come out of the 2nd.
    employeeNo: 'DEMO-004',
    lastName: 'Garcia',
    firstName: 'Ana',
    position: 'LADY_GUARD',
    hired: '2026-09-16',
    shifts: sixDays(DAY_12H),
    worksFrom: '2026-09-16',
    loans: [],
  },
  {
    employeeNo: 'DEMO-005',
    lastName: 'Villanueva',
    firstName: 'Ramon',
    position: 'OIC',
    hired: '2023-08-01',
    shifts: oicShifts,
    worksFrom: '2026-09-01',
    loans: [{ agency: 'SSS', type: 'Salary loan', status: 'ACTIVE', amortization: '800.00', deductOn: 'SECOND', grantedDate: '2026-06-02', startDate: '2026-07-16', endDate: '2028-07-15' }],
  },
  // D003 opened in October and reports Zen Hours. Oct 1-15 has 13 workdays (Sundays the 4th and 11th off).
  {
    employeeNo: 'DEMO-006',
    lastName: 'Mendoza',
    firstName: 'Carlo',
    position: 'SECURITY_GUARD',
    hired: '2026-09-28',
    post: 'D003',
    shifts: () => [],
    worksFrom: '2026-10-01',
    // 12-hour day shifts, and a relief duty on the rest day of the 11th.
    cutoffTotals: { RWD: 104, RWD_OT: 52, RD: 8, RD_OT: 4 },
    loans: [],
  },
  {
    employeeNo: 'DEMO-007',
    lastName: 'Bautista',
    firstName: 'Liza',
    position: 'LADY_GUARD',
    hired: '2026-09-28',
    post: 'D003',
    shifts: () => [],
    worksFrom: '2026-10-01',
    // 12-hour night shifts.
    cutoffTotals: { RWN: 104, RWN_OT: 52 },
    loans: [],
  },
  {
    employeeNo: 'DEMO-008',
    lastName: 'Navarro',
    firstName: 'Jose',
    position: 'SIC',
    hired: '2026-09-28',
    post: 'D003',
    shifts: () => [],
    worksFrom: '2026-10-01',
    // Shift-in-charge: 8 day shifts and 5 night shifts of 12 hours.
    cutoffTotals: { RWD: 64, RWD_OT: 32, RWN: 40, RWN_OT: 20 },
    loans: [],
  },
];

/**
 * Client-wide billing rates per hour: the guard's pay for an hour of the category at the NCR minimum
 * wage (premiums and night differential included), plus an agency fee of a tenth of that.
 */
function billingRates() {
  const dole = dolePayRules();
  const rules = dole.rows.rules;
  const hourly = hourlyRate(dec('695.00'));
  return HourCategory.options.map((category) => {
    const pay = categoryPay(category, dec(1), hourly, rules, dec(dole.rows.ndRate));
    const wage = pay.amount.plus(pay.nightDiff);
    return { category, wageRate: wage.toFixed(2), agencyFeeRate: wage.div(10).toFixed(2) };
  });
}

function* days(from: string, to: string) {
  for (let d = toDate(from)!; d <= toDate(to)!; d = new Date(d.getTime() + 86_400_000)) yield d;
}

async function create() {
  if (config.NODE_ENV === 'production') throw new Error('Test data is for development databases only.');
  if (await prisma.client.findUnique({ where: { code: CLIENT } })) {
    throw new Error(`Test data is already there (client ${CLIENT}). Remove it first with: npm run db:test-data -- --remove`);
  }
  const taken = await prisma.payrollPeriod.findMany({ where: { code: { in: PERIOD_CODES } }, select: { code: true } });
  if (taken.length) throw new Error(`Period ${taken.map((p) => p.code).join(', ')} already exists; the test data needs ${PERIOD_CODES.join(', ')} to itself.`);

  const admin = await prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' }, orderBy: { id: 'asc' } });
  const positions = new Map((await prisma.position.findMany()).map((p) => [p.code, p.id]));

  const summary = await prisma.$transaction(
    async (tx) => {
      const client = await tx.client.create({ data: { code: CLIENT, name: 'Demo Client (test data)', paymentTermsDays: 30 } });
      const posts = new Map<Branch, number>();
      for (const [buCode, name] of Object.entries(BRANCHES) as Array<[Branch, string]>) {
        const post = await tx.detachment.create({ data: { clientId: client.id, name, buCode, zenHours: ZEN_HOURS_POSTS.has(buCode) } });
        // The NCR minimum wage, which the client's payroll template uses.
        await tx.minimumWage.create({ data: { detachmentId: post.id, dailyRate: '695.00', wageOrder: 'NCR-26', effectiveFrom: toDate('2025-07-18')! } });
        posts.set(buCode, post.id);
      }
      await tx.clientBillingRate.createMany({
        data: billingRates().map((r) => ({ clientId: client.id, ...r, effectiveFrom: toDate('2025-07-18')! })),
      });

      const periods = [];
      for (const p of PERIODS) {
        periods.push(
          await tx.payrollPeriod.create({
            data: {
              code: p.code,
              half: p.half,
              startDate: toDate(p.startDate)!,
              endDate: toDate(p.endDate)!,
              payDate: toDate(p.payDate)!,
              ...(p.open ? { status: 'OPEN' } : { status: 'LOCKED', lockedAt: new Date(), lockedBy: admin.id }),
            },
          }),
        );
      }
      const locked = periods.filter((p) => p.status === 'LOCKED');
      const holidays = new Map<Branch, Awaited<ReturnType<typeof loadHolidays>>>();
      for (const [branch, id] of posts) holidays.set(branch, await loadHolidays(tx, id, PERIODS[0].startDate, PERIODS.at(-1)!.endDate));

      let entries = 0;
      let pending = 0;
      for (const [i, g] of GUARDS.entries()) {
        const home = posts.get(g.post ?? 'D001')!;
        const input = EmployeeInput.parse({
          employeeNo: g.employeeNo,
          lastName: g.lastName,
          firstName: g.firstName,
          // Made-up government numbers, so the remittance reports have something to show.
          sssNo: `99000000${String(i + 1).padStart(2, '0')}`,
          philhealthNo: `9900000000${String(i + 1).padStart(2, '0')}`,
          pagibigNo: `9900000000${String(i + 1).padStart(2, '0')}`,
          tin: `99900000${i + 1}`,
          dateHired: g.hired,
          positionId: positions.get(g.position),
          detachmentId: home,
          status: 'ACTIVE',
          payFrequency: 'SEMI_MONTHLY',
          rateType: 'AREA_MINIMUM',
        });
        const employee = await tx.employee.create({ data: employeeColumns(input) });
        await tx.employeeRate.create({ data: { employeeId: employee.id, rateType: 'AREA_MINIMUM', effectiveFrom: toDate(g.hired)! } });
        await tx.employeeAssignment.create({ data: { employeeId: employee.id, detachmentId: home, startDate: toDate(g.hired)! } });
        for (const loan of g.loans) {
          await tx.employeeLoan.create({
            data: { employeeId: employee.id, ...loan, grantedDate: toDate(loan.grantedDate)!, startDate: toDate(loan.startDate)!, endDate: toDate(loan.endDate) },
          });
        }

        // DTR, with hours worked out the same way as on upload: approved in the locked cut-offs,
        // pending review in the open one.
        for (const period of periods) {
          const review =
            period.status === 'LOCKED' ? { status: 'APPROVED' as const, approvedBy: admin.id, approvedAt: new Date() } : { status: 'PENDING' as const };
          const start = isoDate(period.startDate)!;
          for (const day of days(start < g.worksFrom ? g.worksFrom : start, isoDate(period.endDate)!)) for (const part of g.shifts(day)) {
            const workDate = isoDate(day)!;
            const shift = {
              workDate,
              timeIn: part.timeIn,
              timeOut: part.timeOut,
              scheduledIn: null,
              scheduledOut: null,
              isRestDay: false,
              regularMinutes: part.rgHours * 60,
            };
            const calc = entryHours(shift, holidays.get(part.branch)!);
            const entry = await tx.dtrEntry.create({
              data: {
                periodId: period.id,
                employeeId: employee.id,
                detachmentId: posts.get(part.branch)!,
                workDate: day,
                timeIn: shift.timeIn,
                timeOut: shift.timeOut,
                regularMinutes: shift.regularMinutes,
                dayType: calc.dayType,
                lateMinutes: calc.lateMinutes,
                undertimeMinutes: calc.undertimeMinutes,
                ...review,
                remarks: 'Test data',
              },
            });
            await tx.dtrEntryHours.createMany({
              data: Object.entries(calc.hours).map(([category, hours]) => ({ entryId: entry.id, category: category as HourCategory, hours: hours.toFixed(2) })),
            });
            entries++;
            if (review.status === 'PENDING') pending++;
          }

          // Cut-off totals, as a Zen Hours upload commits them: an entry per day type, dated the
          // cut-off's first day, without times.
          if (g.cutoffTotals && period.status === 'OPEN') {
            const raw: DtrRawRow = Object.fromEntries(Object.entries(g.cutoffTotals).map(([category, hours]) => [category, String(hours)]));
            for (const t of totalsByDayType(raw)) {
              const entry = await tx.dtrEntry.create({
                data: {
                  periodId: period.id,
                  employeeId: employee.id,
                  detachmentId: home,
                  workDate: period.startDate,
                  dayType: t.dayType,
                  ...review,
                  remarks: 'Test data',
                },
              });
              await tx.dtrEntryHours.createMany({
                data: Object.entries(t.hours).map(([category, hours]) => ({ entryId: entry.id, category: category as HourCategory, hours: hours.toFixed(2) })),
              });
              entries++;
              pending++;
            }
          }
        }
      }

      // The 1st cut-off first: the 2nd cut-off's contributions build on it. The open cut-off has no payroll yet.
      const runs = [];
      for (const period of locked) runs.push({ code: period.code, ...(await computePayrollRun(tx, period.id, admin.id)) });

      // A statement per post and locked cut-off, issued on the cut-off's last day: the 1st cut-off's
      // are past due, the 2nd cut-off's are not due yet.
      const { statementPrefix } = (await getSettings(tx)).billing;
      for (const period of locked) await generateStatements(tx, period.id);
      const drafts = await tx.billingStatement.findMany({ where: { clientId: client.id }, orderBy: [{ periodId: 'asc' }, { detachmentId: 'asc' }] });
      const statements = [];
      for (const st of drafts) {
        const statementNo = await nextStatementNo(tx, statementPrefix, st.statementDate.getUTCFullYear());
        await tx.billingStatement.update({ where: { id: st.id }, data: { status: 'ISSUED', statementNo, issuedAt: new Date() } });
        statements.push(`${statementNo} (${st.totalAmount.toFixed(2)}, due ${isoDate(st.dueDate)})`);
      }
      return { entries, pending, runs, statements };
    },
    { timeout: 180_000 },
  );

  const open = PERIODS.find((p) => p.open)!.code;
  console.log(
    `Created client ${CLIENT} (${Object.entries(BRANCHES).map(([code, name]) => `${code} ${name}${ZEN_HOURS_POSTS.has(code as Branch) ? ' [Zen Hours]' : ''}`).join(', ')}), ${GUARDS.length} guards (DEMO-001 to DEMO-00${GUARDS.length}), their loans and ${summary.entries} DTR entries (${summary.entries - summary.pending} approved in ${MONTH}, ${summary.pending} pending review in ${open}).`,
  );
  for (const r of summary.runs) {
    console.log(`Payroll ${r.code}: ${r.lines} employees, draft run #${r.runId}${r.warnings.length ? ` (${r.warnings.join(' ')})` : ''}`);
  }
  console.log(`Issued, unpaid: ${summary.statements.join(', ')}.`);
  console.log(`Both ${MONTH} periods are locked with a draft payroll. Open Payroll and pick ${MONTH}-A, then ${MONTH}-B.`);
  console.log(`${open} is open: review its DTR (OIC/SIC DTR Summary at D001 and D002, Zen Hours at D003), then lock it and compute the payroll.`);
}

/**
 * Removes everything the script created, and payments recorded for the DEMO client. Refuses if
 * anything else has been added to the DEMO data or its periods.
 */
async function remove() {
  const client = await prisma.client.findUnique({ where: { code: CLIENT }, include: { detachments: { select: { id: true } } } });
  if (!client) {
    console.log('No test data to remove.');
    return;
  }
  const employees = (await prisma.employee.findMany({ where: { employeeNo: { startsWith: 'DEMO-' } }, select: { id: true } })).map((e) => e.id);
  const periods = await prisma.payrollPeriod.findMany({ where: { code: { in: PERIOD_CODES } } });
  const periodIds = periods.map((p) => p.id);

  const foreign = await Promise.all([
    prisma.dtrEntry.count({ where: { periodId: { in: periodIds }, employeeId: { notIn: employees } } }),
    prisma.dtrImport.count({ where: { periodId: { in: periodIds } } }),
    prisma.expense.count({ where: { periodId: { in: periodIds } } }),
    prisma.payrollAdjustment.count({ where: { OR: [{ periodId: { in: periodIds } }, { sourcePeriodId: { in: periodIds } }] } }),
    prisma.attendanceFlag.count({ where: { periodId: { in: periodIds } } }),
    prisma.billingStatement.count({ where: { periodId: { in: periodIds }, clientId: { not: client.id } } }),
    prisma.payrollRun.count({ where: { periodId: { in: periodIds }, status: 'FINAL' } }),
    prisma.leaveRecord.count({ where: { employeeId: { in: employees } } }),
  ]);
  if (foreign.some((n) => n > 0)) {
    throw new Error(
      `${PERIOD_CODES.join(', ')} or the DEMO data now has other records (DTR uploads, expenses, adjustments, leave, other clients' statements or a final payroll). Remove those first.`,
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.payment.deleteMany({ where: { clientId: client.id } });
    await tx.billingStatement.deleteMany({ where: { clientId: client.id } });
    await tx.payrollRun.deleteMany({ where: { periodId: { in: periodIds } } });
    await tx.dtrEntry.deleteMany({ where: { employeeId: { in: employees } } });
    await tx.payrollPeriod.deleteMany({ where: { id: { in: periodIds } } });
    await tx.employee.deleteMany({ where: { id: { in: employees } } });
    await tx.clientBillingRate.deleteMany({ where: { clientId: client.id } });
    await tx.detachment.deleteMany({ where: { clientId: client.id } });
    await tx.client.delete({ where: { id: client.id } });
  });
  console.log(`Removed the test data: client ${CLIENT}, ${employees.length} guards and periods ${periods.map((p) => p.code).join(', ')}.`);
}

(process.argv.includes('--remove') ? remove() : create())
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
