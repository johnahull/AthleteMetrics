/**
 * CSV measurement row validation (units, values, required fields)
 */
import { describe, it, expect } from 'vitest';
import { validateMeasurementCSV } from '../csv';

const row = {
  firstName: 'John',
  lastName: 'Doe',
  birthYear: '2008',
  age: '16',
  date: '2024-01-15',
  metric: 'TOP_SPEED',
  value: '18.5',
  units: 'mph',
};

describe('validateMeasurementCSV', () => {
  it.each(['s', 'in', 'mph', ''])('accepts units "%s"', (units) => {
    expect(validateMeasurementCSV({ ...row, units })).toEqual({ valid: true, errors: [] });
  });

  it('rejects other units', () => {
    const result = validateMeasurementCSV({ ...row, units: 'kmh' });
    expect(result.errors).toEqual([expect.stringContaining('Units must be')]);
  });

  it.each(['0', '-1'])('rejects value %s', (value) => {
    expect(validateMeasurementCSV({ ...row, value }).errors).toContain('Value must be positive');
  });

  it('requires names, birth year, value and metric', () => {
    expect(validateMeasurementCSV({}).errors).toEqual(
      expect.arrayContaining([
        'First name is required',
        'Last name is required',
        'Valid birth year is required',
        'Valid numeric value is required',
        expect.stringMatching(/metric/i),
      ]),
    );
  });
});
