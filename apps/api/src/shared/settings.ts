import { DEFAULT_LEAVE_CODES, STATUTORY_DEFAULTS, SettingsInput, type Settings } from '@payroll/shared';
import type { Prisma, PrismaClient } from '@prisma/client';

type Db = Prisma.TransactionClient | PrismaClient;

const DEFAULTS: Settings = {
  company: { name: 'SAMPLE COMPANY INC.', typeOfBusiness: 'SECURITY AGENCY', address: '', tin: '' },
  payroll: { hoursPerDay: 8, cutoffsPerYear: 24, firstCutoffEndDay: 15, vlCreditsPerYear: 5, slCreditsPerYear: 5, headOfficeDaysPerMonth: 26, officerEmployeeNos: ['1', '2', '10'] } as Settings['payroll'], // contractualPositionIds: looked up below
  billing: { vatRate: '0.12', statementPrefix: 'SOA', deductions: [] },
  bank: { bocCompanyCode: '', bocMotherAccount: '' },
  statutory: STATUTORY_DEFAULTS,
  signatories: [],
  shifts: [],
  // The loan types loans had before the list moved to Settings.
  loanTypes: [
    { agency: 'SSS', name: 'Salary loan' },
    { agency: 'SSS', name: 'Calamity loan' },
    { agency: 'SSS', name: 'Emergency loan' },
    { agency: 'PAGIBIG', name: 'Multi-purpose loan' },
    { agency: 'PAGIBIG', name: 'Calamity loan' },
  ],
  leaveCodes: DEFAULT_LEAVE_CODES,
  // Service incentive leave (250.00 a cut-off, less 50.00 a day absent) and the cash bond.
  allowances: [
    { name: 'Service incentive leave', kind: 'EARNING', amount: '250.00', basis: 'PER_CUTOFF_LESS_ABSENCES', taxable: true, appliesTo: 'ALL', ids: [], method: 'FIXED', percentOf: 'GROSS', beforeTax: false },
    { name: 'Cash bond', kind: 'DEDUCTION', amount: '50.00', basis: 'PER_CUTOFF', taxable: false, appliesTo: 'ALL', ids: [], method: 'FIXED', percentOf: 'GROSS', beforeTax: false },
  ],
};

/** System settings (one row per section), with defaults for anything not saved yet. */
export async function getSettings(db: Db): Promise<Settings> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: Object.keys(DEFAULTS) } } });
  const saved = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
  const merged = Object.fromEntries(
    (Object.keys(DEFAULTS) as Array<keyof Settings>).map((k) => {
      const d = DEFAULTS[k];
      const s = saved[k];
      return [k, Array.isArray(d) ? (s ?? d) : { ...d, ...(s as object | undefined) }];
    }),
  );
  // Contractual positions never saved: the Contractual position.
  const payroll = merged.payroll as Partial<Settings['payroll']>;
  if (payroll.contractualPositionIds === undefined) {
    payroll.contractualPositionIds = (await db.position.findMany({ where: { code: 'CONTRACTUAL' }, select: { id: true } })).map((p) => p.id);
  }
  return SettingsInput.parse(merged);
}

export async function saveSettings(db: Db, settings: Settings): Promise<void> {
  for (const [key, value] of Object.entries(settings)) {
    await db.systemSetting.upsert({
      where: { key },
      update: { value: value as Prisma.InputJsonValue },
      create: { key, value: value as Prisma.InputJsonValue },
    });
  }
}
