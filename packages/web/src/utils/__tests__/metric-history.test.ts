import { describe, it, expect } from 'vitest';
import {
  athleteNote, fullDay, sortAttempts, isCalculatedRow, otherMetricsThatDay, chartRange, changeLine,
} from '../metric-history';

const run = (value: string, extra: Record<string, unknown> = {}) => ({ value, date: '2026-10-12', metric: 'FLY10_TIME', ...extra });

describe('athleteNote', () => {
  it('hides importer notes and keeps typed ones', () => {
    expect(athleteNote('Imported from session.csv')).toBeNull();
    expect(athleteNote('Split from DASH_30YD — imported from session.csv')).toBeNull();
    expect(athleteNote(null)).toBeNull();
    expect(athleteNote('OCR Import - Raw: 1.05 (Confidence: 91%)')).toBeNull();
    expect(athleteNote('Felt fast')).toBe('Felt fast');
  });
});

describe('fullDay', () => {
  it('keeps the calendar day west of UTC', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(fullDay('2026-10-12')).toBe('Oct 12, 2026');
      expect(fullDay('2026-10-12T00:00:00.000Z')).toBe('Oct 12, 2026');
    } finally {
      process.env.TZ = zone;
    }
  });
});

describe('sortAttempts', () => {
  it('orders by device time, then run index, then save time, then id', () => {
    const rows = [
      run('4', { id: 'b', createdAt: '2026-10-12T10:00:00Z' }),
      run('3', { id: 'a', createdAt: '2026-10-12T10:00:00Z' }),
      run('2', { calculationMetadata: { runAt: '2026-10-12T09:00:00', runIndex: 1 } }),
      run('1', { calculationMetadata: { runAt: '2026-10-12T09:00:00', runIndex: 0 } }),
    ];
    // Rows without a device time (typed in) come first, by save time then id
    expect(sortAttempts(rows).map((r) => r.value)).toEqual(['3', '4', '1', '2']);
  });
});

describe('isCalculatedRow', () => {
  it('marks derived flies and calculated values, not paired inputs or splits', () => {
    expect(isCalculatedRow(run('1', { calculationMetadata: { derivedFrom: 'DASH_30YD' } }))).toBe(true);
    expect(isCalculatedRow(run('1', { isCalculated: true }))).toBe(true);
    expect(isCalculatedRow(run('300', { isCalculated: true, calculationMetadata: { sourceValues: { load: 225, reps: 5 } } }))).toBe(false);
    expect(isCalculatedRow(run('1', { calculationMetadata: { formula: 'direct_import_split' } }))).toBe(false);
  });
});

describe('otherMetricsThatDay', () => {
  const types = { FLY10_TIME: 'lower_is_better', AGILITY_505_M_L: 'lower_is_better', AGILITY_505_M_R: 'lower_is_better', VERTICAL_JUMP: 'higher_is_better', BODY_WEIGHT: 'tracking', WEIGHT_LBS: 'higher_is_better' } as const;
  const row = (metric: string, value: string, date = '2026-10-12') => ({ metric, value, date });

  it('gives one best value per metric, left next to right, without body, asymmetry or score metrics', () => {
    const rows = [
      row('FLY10_TIME', '1.05'),
      row('AGILITY_505_M_R', '2.60'), row('VERTICAL_JUMP', '24'), row('VERTICAL_JUMP', '25'),
      row('AGILITY_505_M_L', '2.70'), row('AGILITY_505_M_LSI', '96'), row('JUMP_CMJ_SL_ASYM', '8'),
      row('AGILITY_COD_DEFICIT_M', '0.4'), row('MQI_TOTAL', '12'), row('BODY_WEIGHT', '139'), row('WEIGHT_LBS', '139'),
      row('VERTICAL_JUMP', '30', '2026-10-13'),
    ];
    const out = otherMetricsThatDay(rows, 'FLY10_TIME', '2026-10-12', types, {});
    expect(out.map((r) => [r.metric, r.value])).toEqual([
      ['AGILITY_505_M_L', '2.70'], ['AGILITY_505_M_R', '2.60'], ['VERTICAL_JUMP', '25'],
    ]);
  });
});

describe('chartRange', () => {
  it('never zooms tighter than five noise bands', () => {
    const { min, max } = chartRange([1.05, 1.06], 'FLY10_TIME', 's');
    expect(max - min).toBeGreaterThanOrEqual(0.15 - 1e-9);
  });
});

describe('changeLine', () => {
  const base = { previousDate: '2026-11-14', metric: 'FLY10_TIME', metricType: 'lower_is_better' as const, units: 's' };
  it('says about the same inside the noise band', () => {
    expect(changeLine({ ...base, value: 1.07, previous: 1.05 })).toEqual({ text: 'About the same as Nov 14, 2026', lower: false });
  });
  it('words a faster and a slower result', () => {
    expect(changeLine({ ...base, value: 1.0, previous: 1.05 })).toEqual({ text: '0.05 s faster than Nov 14, 2026', lower: false });
    expect(changeLine({ ...base, value: 1.1, previous: 1.05 })).toEqual({ text: '0.05 s slower than Nov 14, 2026', lower: true });
  });
});
