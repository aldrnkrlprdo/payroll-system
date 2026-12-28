import { describe, expect, it } from 'vitest';
import { idDigits, idKey, matchName, nameKey, scoreName, type NamedEmployee } from './dtr.names.js';

const person = (id: string, lastName: string, firstName: string, middleName: string | null = null) => ({ id, lastName, firstName, middleName });
const ALWAD = person('alwad', 'Alwad', 'Ronald', 'Mendoza');
const PASCUA = person('pascua', 'Pascua', 'Joel');
const DELA_CRUZ = person('delacruz', 'Dela Cruz', 'Juan Carlos', 'Perez');
const CRUZ = person('cruz', 'Cruz', 'Juan');
const VILLAVICENCIO = person('villavicencio', 'Villavicencio', 'Edgar');
const SANTOS_B = person('santos-b', 'Santos', 'Ana', 'Bautista');
const SANTOS_A = person('santos-a', 'Santos', 'Ana', 'Aquino');
const PENA = person('pena', 'Peña', 'Maria');
const SO = person('so', 'So', 'John');
const everyone = [ALWAD, PASCUA, DELA_CRUZ, CRUZ, VILLAVICENCIO, SANTOS_B, SANTOS_A, PENA, SO];

const none = () => 0;
const who = (name: string, prefer: (e: (typeof everyone)[number]) => number = none) => {
  const m = matchName(name, everyone, prefer);
  return 'employee' in m ? m.employee.id : m.candidates.map((c) => c.id);
};
const tier = (name: string, e: NamedEmployee) => scoreName(name, e)?.tier ?? 0;

describe('matchName', () => {
  it('finds a guard whatever the order, punctuation, initials and tags', () => {
    for (const name of [
      'ALWAD, RONALD M.',
      'Ronald M. Alwad',
      'ALWAD RONALD',
      'RONALD ALWAD',
      'ALWAD, R.',
      'R. ALWAD',
      'ALWAD, R.M.',
      'ALWAD RM',
      'SG ALWAD, RONALD (RELIEVER)',
      'alwad,ronald mendoza',
    ]) {
      expect(who(name), name).toBe('alwad');
    }
  });

  it('reads last names of several words written together or apart', () => {
    expect(who('DELACRUZ JUAN')).toBe('delacruz');
    expect(who('De la Cruz, Juan Carlos P.')).toBe('delacruz');
    expect(who('CRUZ, JUAN')).toBe('cruz');
  });

  it('reads names cut short at the end', () => {
    expect(who('PASCUA JO')).toBe('pascua');
    expect(tier('PASCUA JO', PASCUA)).toBe(2);
    expect(who('VILLAVICE')).toBe('villavicencio');
    expect(scoreName('VILLAVICE', VILLAVICENCIO)).toMatchObject({ tier: 1, partial: 'the last name is cut short' });
    expect(who('VILLAVICENCIO ED')).toBe('villavicencio');
  });

  it('takes a misspelled last name only with the first name in full', () => {
    expect(who('PASQUA, JOEL')).toBe('pascua');
    expect(scoreName('PASQUA, JOEL', PASCUA)).toMatchObject({ tier: 1, partial: 'the last name is spelled differently' });
    expect(who('PASQUA, J')).toEqual([]);
  });

  it('ignores accents and keeps short surnames', () => {
    expect(who('PENA, MARIA')).toBe('pena');
    expect(who('PEÑA MARIA')).toBe('pena');
    expect(who('SO, JOHN')).toBe('so');
  });

  it("doesn't take a name with another first name or initial", () => {
    expect(who('ALWAD, MARIO')).toEqual([]);
    expect(who('SANTOS E')).toEqual([]);
    expect(who('CRUZ, PEDRO')).toEqual([]);
  });

  it('tells apart guards of the same name by the middle initial, else by preference', () => {
    expect(who('SANTOS, ANA B.')).toBe('santos-b');
    expect(who('SANTOS, ANA A')).toBe('santos-a');
    expect(who('SANTOS, ANA')).toEqual(['santos-b', 'santos-a']);
    expect(who('SANTOS, ANA', (e) => (e.id === 'santos-a' ? 1 : 0))).toBe('santos-a');
  });

  it('takes a last name alone as partial', () => {
    expect(who('ALWAD')).toBe('alwad');
    expect(scoreName('ALWAD', ALWAD)).toMatchObject({ tier: 1, partial: 'there is no first name' });
    expect(who('SANTOS')).toEqual(['santos-b', 'santos-a']);
  });

  it('ranks a full name above an initial', () => {
    expect(tier('ALWAD, RONALD', ALWAD)).toBe(3);
    expect(tier('ALWAD, R', ALWAD)).toBe(2);
  });
});

describe('keys', () => {
  it('normalizes names and IDs as remembered and compared', () => {
    expect(nameKey('  Dela Cruz,  Juan P. ')).toBe('DELA CRUZ JUAN P');
    expect(idKey('a429-001')).toBe('A429001');
    expect(idDigits('EX-00123')).toBe('123');
    expect(idDigits('0')).toBe('0');
  });
});
