import { describe, expect, it } from 'vitest';
import { dec, roundMoney, sumMoney, toMoneyString } from './money.js';

describe('money', () => {
  it('avoids float error', () => {
    expect(dec('0.1').plus('0.2').toString()).toBe('0.3');
  });

  it('rounds half-up to centavos', () => {
    expect(toMoneyString('1.005')).toBe('1.01');
    expect(toMoneyString('1.004')).toBe('1.00');
    expect(toMoneyString('-1.005')).toBe('-1.01');
  });

  it('sums exactly', () => {
    expect(sumMoney(['0.10', '0.20', '0.30']).toFixed(2)).toBe('0.60');
  });

  it('rounds hourly pay products', () => {
    // 8 hours × ₱76.875/hr = 615.00
    expect(roundMoney(dec('76.875').times(8)).toFixed(2)).toBe('615.00');
  });
});
