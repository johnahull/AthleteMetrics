import { describe, it, expect } from 'vitest';
import { benchmarkAgeOn, benchmarkApplies, meetsTarget } from '../benchmark-utils';

const athlete = { gender: 'Female', age: 16, positions: ['cb '], sports: ['Football'] };

describe('benchmarkApplies', () => {
  it('null fields apply to everyone', () => {
    expect(benchmarkApplies({ gender: null, ageMin: null, ageMax: null, position: null }, { gender: null, age: null })).toBe(true);
  });

  it('matches gender case-insensitively and drops sex-specific rows for unknown sex', () => {
    expect(benchmarkApplies({ gender: 'female' }, athlete)).toBe(true);
    expect(benchmarkApplies({ gender: 'Male' }, athlete)).toBe(false);
    expect(benchmarkApplies({ gender: 'Male' }, { gender: null, age: 16 })).toBe(false);
  });

  it('has inclusive age bounds, 0 included, and skips the check for an unknown age', () => {
    expect(benchmarkApplies({ ageMin: 16, ageMax: 16 }, athlete)).toBe(true);
    expect(benchmarkApplies({ ageMin: 17 }, athlete)).toBe(false);
    expect(benchmarkApplies({ ageMax: 0 }, athlete)).toBe(false);
    expect(benchmarkApplies({ ageMin: 17 }, { gender: null, age: null })).toBe(true);
  });

  it('matches any position, trimmed, with football aliases; unknown positions drop position rows', () => {
    expect(benchmarkApplies({ position: 'DB', sport: 'Football' }, athlete)).toBe(true);
    expect(benchmarkApplies({ position: 'DB', sport: 'Soccer' }, athlete)).toBe(false);
    expect(benchmarkApplies({ position: 'WR' }, { ...athlete, positions: ['QB', 'WR'] })).toBe(true);
    expect(benchmarkApplies({ position: 'WR' }, { ...athlete, positions: null })).toBe(false);
  });

  it('derives an age, or null for a missing, malformed or future birth date', () => {
    expect(benchmarkAgeOn(null)).toBeNull();
    expect(benchmarkAgeOn('nope')).toBeNull();
    expect(benchmarkAgeOn('2999-01-01')).toBeNull();
    expect(benchmarkAgeOn('2000-01-01')).toBeGreaterThan(20);
  });
});

describe('meetsTarget', () => {
  it('eq is met within less than 0.01', () => {
    expect(meetsTarget(1.005, 1, 'eq')).toBe(true);
    expect(meetsTarget(1.01, 1, 'eq')).toBe(false);
    // exactly 0.01 apart, although the float difference is 0.0099999...
    expect(meetsTarget(0.3, 0.29, 'eq')).toBe(false);
  });

  it('lte and gte include the target; other operators throw', () => {
    expect(meetsTarget(1, 1, 'lte')).toBe(true);
    expect(meetsTarget(0.9, 1, 'gte')).toBe(false);
    expect(() => meetsTarget(1, 1, 'range' as never)).toThrow('Invalid comparison operator');
  });
});

describe('benchmarkApplies requireAge', () => {
  const athlete = { gender: null, age: null };
  it('drops an age-bounded benchmark for an unknown age only when asked', () => {
    expect(benchmarkApplies({ ageMax: 14 }, athlete)).toBe(true);
    expect(benchmarkApplies({ ageMax: 14 }, athlete, { requireAge: true })).toBe(false);
    expect(benchmarkApplies({}, athlete, { requireAge: true })).toBe(true);
  });
});
