import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { dolePayRules, pagibig2024, philhealth2024, sss2025, withholding2023 } from '@payroll/payroll-engine';

// Idempotent: safe to run on every deploy. Existing rows are never changed;
// rate changes are made in the app as new effective-dated rows.
const prisma = new PrismaClient();

const date = (iso: string) => new Date(`${iso}T00:00:00Z`);

async function seedPositions() {
  const positions = [
    ['SECURITY_GUARD', 'Security Guard'],
    ['LADY_GUARD', 'Lady Guard'],
    ['OIC', 'Officer-in-Charge'],
    ['SIC', 'Shift-in-Charge'],
    ['CCTV_OPERATOR', 'CCTV Operator'],
    ['BODY_GUARD', 'Body Guard'],
    // Office staff designations, from the client's employee masterfile.
    ['ADMIN_MANAGER', 'Admin Manager'],
    ['DEPUTY_PSS_TRAINER', 'Deputy PSS/Trainer'],
    ['COMP_BEN_ASSOCIATE', 'Compensation & Benefits Associate'],
    ['TIMEKEEPING_ADMIN_ASSOCIATE', 'Timekeeping/Admin Associate'],
    ['HR_ADMIN_SENIOR_ASSOCIATE', 'HR & Admin Senior Associate'],
    ['OPERATIONS_HEAD', 'Operations Head'],
    ['LIAISON', 'Liaison'],
    ['OPERATIONS_MANAGER', 'Operations Manager'],
    ['PAYROLL_MASTER_FINANCE_OFFICER', 'Payroll Master & Finance Officer'],
    ['PROVINCIAL_SECURITY_SUPERVISOR', 'Provincial Security Supervisor'],
    ['PAYROLL_BILLING_COLLECTION_ASSOCIATE', 'Payroll/Billing & Collection Associate'],
    ['COO', 'COO'],
    ['VP_ACCOUNTING_FINANCE', 'VP, Accounting & Finance'],
    ['FINANCE_CONSULTANT', 'Finance Consultant'],
    ['CONSULTANT_ACCOUNTING', 'Consultant, Accounting'],
    ['CONSULTANT_LEGAL', 'Consultant, Legal'],
    ['CONSULTANT_HR', 'Consultant, Human Resources'],
  ] as const;
  for (const [code, name] of positions) {
    await prisma.position.upsert({ where: { code }, update: {}, create: { code, name } });
  }
  // Contractual until Settings → Payroll says otherwise: no deductions but those ticked on the employee.
  await prisma.position.upsert({ where: { code: 'CONTRACTUAL' }, update: {}, create: { code: 'CONTRACTUAL', name: 'Contractual' } });
}

async function seedGovernmentTables() {
  const sss = sss2025();
  if (!(await prisma.sssBracket.count({ where: { effectiveFrom: date(sss.effectiveFrom) } }))) {
    await prisma.sssBracket.createMany({
      data: sss.rows.map((r) => ({
        effectiveFrom: date(sss.effectiveFrom),
        rangeFrom: r.rangeFrom.toFixed(2),
        rangeTo: r.rangeTo?.toFixed(2) ?? null,
        msc: r.msc.toFixed(2),
        eeRegular: r.eeRegular.toFixed(2),
        erRegular: r.erRegular.toFixed(2),
        ec: r.ec.toFixed(2),
        eeMpf: r.eeMpf.toFixed(2),
        erMpf: r.erMpf.toFixed(2),
      })),
    });
  }

  const ph = philhealth2024();
  if (!(await prisma.philhealthRate.count({ where: { effectiveFrom: date(ph.effectiveFrom) } }))) {
    await prisma.philhealthRate.create({
      data: {
        effectiveFrom: date(ph.effectiveFrom),
        premiumRate: ph.rows.premiumRate.toFixed(4),
        eeShare: ph.rows.eeShare.toFixed(4),
        floor: ph.rows.floor.toFixed(2),
        ceiling: ph.rows.ceiling.toFixed(2),
      },
    });
  }

  const pi = pagibig2024();
  if (!(await prisma.pagibigRate.count({ where: { effectiveFrom: date(pi.effectiveFrom) } }))) {
    await prisma.pagibigRate.create({
      data: {
        effectiveFrom: date(pi.effectiveFrom),
        lowThreshold: pi.rows.lowThreshold.toFixed(2),
        eeRateLow: pi.rows.eeRateLow.toFixed(4),
        eeRateHigh: pi.rows.eeRateHigh.toFixed(4),
        erRate: pi.rows.erRate.toFixed(4),
        maxFundSalary: pi.rows.maxFundSalary.toFixed(2),
      },
    });
  }

  const tax = withholding2023();
  if (!(await prisma.taxBracket.count({ where: { effectiveFrom: date(tax.effectiveFrom) } }))) {
    await prisma.taxBracket.createMany({
      data: Object.entries(tax.rows).flatMap(([frequency, brackets]) =>
        brackets.map((b) => ({
          effectiveFrom: date(tax.effectiveFrom),
          frequency: frequency as keyof typeof tax.rows,
          rangeFrom: b.rangeFrom.toFixed(2),
          baseTax: b.baseTax.toFixed(2),
          rate: b.rate.toFixed(4),
        })),
      ),
    });
  }

  const dole = dolePayRules();
  if (!(await prisma.payRule.count({ where: { effectiveFrom: date(dole.effectiveFrom) } }))) {
    await prisma.payRule.createMany({
      data: dole.rows.rules.map((r) => ({
        effectiveFrom: date(dole.effectiveFrom),
        dayType: r.dayType,
        dayMultiplier: r.dayMultiplier.toFixed(4),
        otMultiplier: r.otMultiplier.toFixed(4),
        ndRate: dole.rows.ndRate,
      })),
    });
  }
}

async function seedSettings() {
  const settings: Record<string, unknown> = {
    company: { name: 'SAMPLE COMPANY INC.', typeOfBusiness: 'SECURITY AGENCY' },
    payroll: { hoursPerDay: 8, cutoffsPerYear: 24, firstCutoffEndDay: 15 },
    billing: { vatRate: '0.12' },
    // Printed on payroll registers. Replace these placeholders in Settings.
    signatories: [
      { name: 'PREPARED BY', position: 'PAYROLL OFFICER' },
      { name: 'CHECKED BY', position: 'FINANCE MANAGER' },
      { name: 'APPROVED BY', position: 'GENERAL MANAGER' },
    ],
  };
  for (const [key, value] of Object.entries(settings)) {
    await prisma.systemSetting.upsert({ where: { key }, update: {}, create: { key, value: value as object } });
  }
}

async function seedAdmin() {
  if (await prisma.user.count({ where: { role: 'ADMIN' } })) return;
  const password = process.env.SEED_ADMIN_PASSWORD || randomBytes(12).toString('base64url');
  await prisma.user.create({
    data: {
      username: 'admin',
      fullName: 'System Administrator',
      role: 'ADMIN',
      passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
    },
  });
  if (!process.env.SEED_ADMIN_PASSWORD) {
    console.log(`\nCreated user "admin" with password: ${password}\nChange it after the first login.\n`);
  }
}

async function main() {
  await seedPositions();
  await seedGovernmentTables();
  await seedSettings();
  await seedAdmin();
  console.log('Seed complete.');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
