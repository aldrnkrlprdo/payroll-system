import type { AllowanceBasis, AllowanceKind, ContractualDeduction, CutoffHalf, EmployeeAllowanceMode, EmployeeGroup, EmploymentStatus, GovAgency, LoanStatus, MaritalStatus, PayFrequency, RateType } from '@payroll/shared';

export interface EmployeeRow {
  id: number;
  employeeNo: string | null;
  fullName: string;
  position: string;
  status: EmploymentStatus;
  detachment: string | null;
  client: string | null;
  dateHired: string | null;
  licenseExpiry: string | null;
}

export interface EmployeeList {
  total: number;
  page: number;
  pageSize: number;
  rows: EmployeeRow[];
}

export interface Employee {
  id: number;
  employeeNo: string | null;
  lastName: string;
  firstName: string;
  middleName: string | null;
  suffix: string | null;
  fullName: string;
  taxStatus: string | null;
  maritalStatus: MaritalStatus | null;
  /** In the Contractual position, the deductions taken; none else is. */
  contractualDeductions: ContractualDeduction[];
  dateOfBirth: string | null;
  bankAccount: string | null;
  tin: string | null;
  sssNo: string | null;
  philhealthNo: string | null;
  pagibigNo: string | null;
  sensitiveMasked: boolean;
  licenseNo: string | null;
  licenseExpiry: string | null;
  dateHired: string | null;
  position: { id: number; code: string; name: string };
  status: EmploymentStatus;
  statusEffectiveDate: string | null;
  payFrequency: PayFrequency;
  group: EmployeeGroup;
  /** Head office staff's own VL and SL credits a year; null takes the number in Settings. */
  vlCredits: string | null;
  slCredits: string | null;
  detachment: {
    id: number;
    name: string;
    since: string | null;
    client: { code: string; name: string };
  } | null;
  rate: { rateType: RateType; dailyRate: string | null; monthlyRate: string | null; since: string | null } | null;
}

export interface Loan {
  id: number;
  agency: GovAgency;
  type: string;
  status: LoanStatus;
  grantedDate: string | null;
  amortization: string;
  deductOn: CutoffHalf;
  principal: string | null;
  startDate: string;
  endDate: string | null;
  notes: string | null;
}

export interface EmployeeAllowance {
  id: number;
  mode: EmployeeAllowanceMode;
  name: string;
  kind: AllowanceKind;
  amount: string | null;
  basis: AllowanceBasis | null;
  taxable: boolean;
  startDate: string;
  endDate: string | null;
  notes: string | null;
}

export interface EmployeeHistory {
  rates: Array<{ rateType: RateType; dailyRate: string | null; monthlyRate: string | null; effectiveFrom: string; effectiveTo: string | null }>;
  assignments: Array<{ detachment: string; client: string; startDate: string; endDate: string | null }>;
}
