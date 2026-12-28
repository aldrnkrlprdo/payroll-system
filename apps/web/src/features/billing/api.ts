import type { AgingBucket, BillingDeduction, StatementAddOn, CollectionStatus, HourCategory, PeriodStatus, StatementStatus } from '@payroll/shared';

export interface Statement {
  id: number;
  statementNo: string | null;
  status: StatementStatus;
  client: { id: number; code: string; name: string; paymentTermsDays: number };
  detachment: { id: number; name: string; buCode: string | null } | null;
  period: { id: number; code: string; startDate: string; endDate: string; status: PeriodStatus };
  statementDate: string;
  dueDate: string;
  wagesTotal: string;
  agencyFeeTotal: string;
  vatRate: string;
  vatAmount: string;
  adjustments: string;
  /** The Settings deductions as taken off this statement. */
  deductions: Array<BillingDeduction & { amount: string }>;
  deductionsTotal: string;
  /** The client's add-on rates as applied to this statement. */
  addOns: StatementAddOn[];
  totalAmount: string;
  paid: string;
  balance: string;
  issuedAt: string | null;
}

export interface StatementLine {
  id: number;
  category: HourCategory;
  rendered: string;
  confirmed: string;
  wageRate: string;
  agencyFeeRate: string;
  wages: string;
  agencyFee: string;
  /** What the guard was paid per hour of this category (incl. night differential); null before payroll is computed. */
  payrollRate: string | null;
}

export interface StatementDetail extends Statement {
  guards: Array<{ employeeId: number; employeeNo: string | null; name: string; position: string; lines: StatementLine[] }>;
}

export interface Receivable extends Statement {
  daysPastDue: number;
  bucket: AgingBucket | null;
  collectionStatus: CollectionStatus;
}

export const STATEMENT_STATUS_COLORS: Record<StatementStatus, string> = { DRAFT: 'yellow', ISSUED: 'blue', VOID: 'gray' };
