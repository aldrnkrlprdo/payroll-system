import Decimal from 'decimal.js';

/**
 * Money is never a float. All peso amounts and hours flow through Decimal,
 * and every rounding decision goes through the helpers below.
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export type DecimalInput = Dec | string | number;

export function dec(value: DecimalInput): Dec {
  return new D(value);
}

/** Round to centavos, half-up. Matches NUMERIC(12,2) storage. */
export function roundMoney(value: DecimalInput): Dec {
  return dec(value).toDecimalPlaces(2, D.ROUND_HALF_UP);
}

/** Round hours to 2 decimals, half-up. Matches NUMERIC(6,2) storage. */
export function roundHours(value: DecimalInput): Dec {
  return dec(value).toDecimalPlaces(2, D.ROUND_HALF_UP);
}

/** Fixed 2-decimal string, suitable for writing to a NUMERIC column. */
export function toMoneyString(value: DecimalInput): string {
  return roundMoney(value).toFixed(2);
}

export function sumMoney(values: readonly DecimalInput[]): Dec {
  return values.reduce<Dec>((acc, v) => acc.plus(v), dec(0));
}
