import type { DayType } from '@payroll/shared';
import type { Dec } from './money.js';

// Rate tables as the engine receives them. The API loads the rows in force on the
// period's pay date (effective-dated) and maps them to these shapes.

export interface SssBracket {
  id?: number;
  rangeFrom: Dec;
  /** Inclusive upper bound; null for the top bracket. */
  rangeTo: Dec | null;
  msc: Dec;
  eeRegular: Dec;
  erRegular: Dec;
  ec: Dec;
  eeMpf: Dec;
  erMpf: Dec;
}

export interface PhilhealthRate {
  /** Total premium rate, e.g. 0.05. */
  premiumRate: Dec;
  /** Employee's portion of the premium, e.g. 0.5. */
  eeShare: Dec;
  floor: Dec;
  ceiling: Dec;
}

export interface PagibigRate {
  /** Monthly compensation at or below this uses the low employee rate. */
  lowThreshold: Dec;
  eeRateLow: Dec;
  eeRateHigh: Dec;
  erRate: Dec;
  maxFundSalary: Dec;
}

export interface TaxBracket {
  id?: number;
  /** Lower bound of the bracket. Tax = baseTax + rate × (taxable − rangeFrom). */
  rangeFrom: Dec;
  baseTax: Dec;
  rate: Dec;
}

export interface PayRule {
  dayType: DayType;
  /** Multiplier of the hourly rate for the first 8 hours, e.g. 2.00 for a regular holiday. */
  dayMultiplier: Dec;
  /** Extra multiplier on top of the day rate for overtime, e.g. 1.25 regular, 1.30 otherwise. */
  otMultiplier: Dec;
}

export interface RateTables {
  sss: readonly SssBracket[];
  philhealth: PhilhealthRate;
  pagibig: PagibigRate;
  /** Withholding brackets for the employee's pay frequency. */
  tax: readonly TaxBracket[];
  payRules: readonly PayRule[];
  /** Night differential rate, e.g. 0.10. */
  ndRate: Dec;
}
