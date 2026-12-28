import { describe, expect, it } from 'vitest';
import { dec } from './money.js';
import { findSssBracket, pagibigMonthly, philhealthMonthly, semiMonthlyContributions, sssMonthly } from './contributions.js';
import { pagibig2024, philhealth2024, sss2025 } from './rates.js';
import { withholding2023 } from './rates.js';
import { withholdingTax } from './tax.js';

const sss = sss2025().rows;
const philhealth = philhealth2024().rows;
const pagibig = pagibig2024().rows;

/** The client's sheet applies PhilHealth at 2.5% total (1.25% employee). */
const clientPhilhealth = { ...philhealth, premiumRate: dec('0.025') };

describe('SSS 2025 schedule', () => {
  it('has 61 brackets from MSC 5,000 to 35,000', () => {
    expect(sss).toHaveLength(61);
    expect(sss[0]!.msc.toFixed(0)).toBe('5000');
    expect(sss.at(-1)!.msc.toFixed(0)).toBe('35000');
  });

  it('matches bracket edges', () => {
    expect(findSssBracket(sss, dec('5249.99')).msc.toFixed(0)).toBe('5000');
    expect(findSssBracket(sss, dec('5250')).msc.toFixed(0)).toBe('5500');
    expect(findSssBracket(sss, dec('34749.99')).msc.toFixed(0)).toBe('34500');
    expect(findSssBracket(sss, dec('100000')).msc.toFixed(0)).toBe('35000');
  });

  it('matches the template rows', () => {
    const r1 = sssMonthly(sss, dec('5000'));
    expect([r1.ee, r1.er, r1.ec].map((d) => d.toFixed(2))).toEqual(['250.00', '500.00', '10.00']);
    // MSC 15,000: EC rises to 30
    expect(sssMonthly(sss, dec('15000')).ec.toFixed(2)).toBe('30.00');
    // MSC 20,500: regular capped at 20,000 plus MPF 500
    const r32 = sssMonthly(sss, dec('20500'));
    expect([r32.ee, r32.er].map((d) => d.toFixed(2))).toEqual(['1025.00', '2050.00']);
  });
});

describe('PhilHealth and Pag-IBIG', () => {
  it('applies the floor and ceiling', () => {
    expect(philhealthMonthly(philhealth, dec('8000')).ee.toFixed(2)).toBe('250.00');
    expect(philhealthMonthly(philhealth, dec('20000')).ee.toFixed(2)).toBe('500.00');
    expect(philhealthMonthly(philhealth, dec('150000')).ee.toFixed(2)).toBe('2500.00');
  });

  it('caps Pag-IBIG at the max fund salary', () => {
    expect(pagibigMonthly(pagibig, dec('1500')).ee.toFixed(2)).toBe('15.00');
    expect(pagibigMonthly(pagibig, dec('18812.06')).ee.toFixed(2)).toBe('200.00');
    expect(pagibigMonthly(pagibig, dec('18812.06')).er.toFixed(2)).toBe('200.00');
  });
});

describe('semi-monthly split: 50% of the month per cut-off', () => {
  const tables = { sss, philhealth: clientPhilhealth, pagibig };
  const split = (b1: string, b2: string) => {
    const first = semiMonthlyContributions({ half: 'FIRST', firstHalfBasic: dec(b1), secondHalfBasic: dec(0) }, tables);
    const second = semiMonthlyContributions(
      {
        half: 'SECOND',
        firstHalfBasic: dec(b1),
        secondHalfBasic: dec(b2),
        firstHalfDeducted: {
          sss: first.sss.ee,
          philhealth: first.philhealth.ee,
          pagibig: first.pagibig.ee,
          sssEr: first.sss.er,
          sssEc: first.sss.ec,
          philhealthEr: first.philhealth.er,
          pagibigEr: first.pagibig.er,
        },
      },
      tables,
    );
    return { first, second };
  };
  const amounts = (c: ReturnType<typeof semiMonthlyContributions>) =>
    [c.sss.ee, c.sss.er, c.sss.ec, c.philhealth.ee, c.philhealth.er, c.pagibig.ee, c.pagibig.er].map((d) => d.toFixed(2));

  it('books exactly half of the month in each cut-off when both halves pay the same', () => {
    const { first, second } = split('9000.00', '9000.00');
    // Month 18,000: SSS MSC 18,000 (900 / 1,800 / EC 30), PhilHealth 2.5% (225 / 225), Pag-IBIG 200 / 200.
    expect(amounts(first)).toEqual(['450.00', '900.00', '15.00', '112.50', '112.50', '100.00', '100.00']);
    expect(amounts(second)).toEqual(amounts(first));
  });

  // [name, basic 1-15, basic 16-31] from the AUG 2026 head office payroll
  const cases: Array<[string, string, string]> = [
    ['CALFOFORO', '9770.79', '9041.28'],
    ['DEL ROSARIO', '10468.93', '7907.51'],
    ['ELLIS', '9736.28', '8377.65'],
    ['CAINGITAN', '9773.93', '6255.00'],
  ];

  it.each(cases)('%s: the 1st cut-off is half the projected month and the two add up to the month', (_name, b1, b2) => {
    const { first, second } = split(b1, b2);
    const projected = dec(b1).times(2);
    expect(first.sss.ee.toFixed(2)).toBe(sssMonthly(sss, projected).ee.div(2).toFixed(2));
    expect(first.sss.er.toFixed(2)).toBe(sssMonthly(sss, projected).er.div(2).toFixed(2));

    const month = dec(b1).plus(b2);
    const ss = sssMonthly(sss, month);
    const ph = philhealthMonthly(clientPhilhealth, month);
    const pi = pagibigMonthly(pagibig, month);
    const total = (a: ReturnType<typeof semiMonthlyContributions>, b: ReturnType<typeof semiMonthlyContributions>) =>
      amounts({
        sss: { ee: a.sss.ee.plus(b.sss.ee), er: a.sss.er.plus(b.sss.er), ec: a.sss.ec.plus(b.sss.ec), bracket: null },
        philhealth: { ee: a.philhealth.ee.plus(b.philhealth.ee), er: a.philhealth.er.plus(b.philhealth.er) },
        pagibig: { ee: a.pagibig.ee.plus(b.pagibig.ee), er: a.pagibig.er.plus(b.pagibig.er) },
      });
    expect(total(first, second)).toEqual([ss.ee, ss.er, ss.ec, ph.ee, ph.er, pi.ee, pi.er].map((d) => d.toFixed(2)));
  });

  it('books the whole month on the 2nd cut-off after a 1st cut-off without employer shares', () => {
    const first = semiMonthlyContributions({ half: 'FIRST', firstHalfBasic: dec('9000'), secondHalfBasic: dec(0) }, tables);
    const second = semiMonthlyContributions(
      { half: 'SECOND', firstHalfBasic: dec('9000'), secondHalfBasic: dec('9000'), firstHalfDeducted: { sss: first.sss.ee, philhealth: first.philhealth.ee, pagibig: first.pagibig.ee } },
      tables,
    );
    expect([second.sss.ee, second.sss.er, second.sss.ec].map((d) => d.toFixed(2))).toEqual(['450.00', '1800.00', '30.00']);
  });
});

describe('withholding tax (semi-monthly, TRAIN 2023)', () => {
  const brackets = withholding2023().rows.SEMI_MONTHLY;

  it('is zero at or below 10,417 and for minimum wage earners', () => {
    expect(withholdingTax(brackets, dec('10417'), false).tax.toFixed(2)).toBe('0.00');
    expect(withholdingTax(brackets, dec('50000'), true).tax.toFixed(2)).toBe('0.00');
  });

  it('applies the graduated rates at bracket edges', () => {
    expect(withholdingTax(brackets, dec('16667'), false).tax.toFixed(2)).toBe('937.50');
    expect(withholdingTax(brackets, dec('20000'), false).tax.toFixed(2)).toBe('1604.10');
    expect(withholdingTax(brackets, dec('33333'), false).tax.toFixed(2)).toBe('4270.70');
  });
});
