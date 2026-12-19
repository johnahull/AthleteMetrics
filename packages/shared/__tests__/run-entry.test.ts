import { describe, it, expect } from 'vitest';
import { gateDistances, runEntrySchema, RUN_DRILL_LABELS, RUN_DRILL_CODES } from '../run-entry';

const base = {
  runId: '3f8a1c9e-1b2d-4e3f-9a4b-5c6d7e8f9a0b',
  athleteId: 'a1',
  date: '2026-04-10',
  drillMetric: 'DASH_40YD',
  finalTime: 5.1,
};
const parse = (over: object) => runEntrySchema.safeParse({ ...base, ...over });

describe('runEntrySchema', () => {
  it('accepts a dash with ordered splits, in any entry order', () => {
    expect(parse({ splits: [{ distance: 20, time: 2.9 }, { distance: 10, time: 1.7 }] }).success).toBe(true);
  });

  it('accepts a fly without splits', () => {
    expect(parse({ drillMetric: 'FLY10_TIME_RI30', finalTime: 1.1 }).success).toBe(true);
  });

  it.each([
    ['split not faster than the final time', [{ distance: 30, time: 5.1 }]],
    ['split times not increasing', [{ distance: 10, time: 3 }, { distance: 20, time: 2.9 }]],
    ['the same gate twice', [{ distance: 10, time: 1.7 }, { distance: 10, time: 1.8 }]],
    ['a gate at the dash distance', [{ distance: 40, time: 5 }]],
  ])('refuses %s', (_name, splits) => {
    expect(parse({ splits }).success).toBe(false);
  });

  it('refuses splits on a fly, a 5 m gate and impossible dates', () => {
    expect(parse({ drillMetric: 'FLY10_TIME', splits: [{ distance: 5, time: 0.5 }] }).success).toBe(false);
    expect(parse({ drillMetric: 'DASH_40M', splits: [{ distance: 5, time: 1 }] }).success).toBe(false);
    expect(parse({ date: '2026-02-30' }).success).toBe(false);
  });

  it('labels every run type and offers only gates short of the dash', () => {
    for (const code of RUN_DRILL_CODES) expect(RUN_DRILL_LABELS[code]).toBeTruthy();
    expect(gateDistances('DASH_20YD')).toEqual([5, 10]);
    expect(gateDistances('FLY10M_TIME')).toEqual([]);
  });
});
