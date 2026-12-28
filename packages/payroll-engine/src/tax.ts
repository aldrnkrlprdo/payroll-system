import { dec, roundMoney, type Dec } from './money.js';
import type { TaxBracket } from './tables.js';

export interface WithholdingResult {
  tax: Dec;
  bracket: TaxBracket | null;
}

/**
 * Withholding tax on compensation for one pay period (TRAIN-law graduated table for the
 * employee's pay frequency). Minimum wage earners are exempt.
 */
export function withholdingTax(brackets: readonly TaxBracket[], taxable: Dec, minimumWageEarner: boolean): WithholdingResult {
  if (minimumWageEarner || taxable.lte(0)) return { tax: dec(0), bracket: null };
  let bracket: TaxBracket | null = null;
  for (const b of brackets) {
    if (taxable.gte(b.rangeFrom) && (bracket === null || b.rangeFrom.gt(bracket.rangeFrom))) bracket = b;
  }
  if (!bracket) return { tax: dec(0), bracket: null };
  const tax = bracket.baseTax.plus(taxable.minus(bracket.rangeFrom).times(bracket.rate));
  return { tax: roundMoney(tax), bracket };
}
