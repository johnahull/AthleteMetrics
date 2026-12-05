import { describe, it, expect } from 'vitest';
import {
  resultBand,
  trendBand,
  autoResultNote,
  resultNoteStrings,
  UNDER_16_LINE,
} from '../result-note';
import type { AgeGroupMatch } from '../eval-report/tier-match';
import type { RetestTrend } from '../eval-report/retest';

const FLY = 'FLY10_TIME';
const FIVE_OH_FIVE = 'AGILITY_505_M';
const VJ = 'VERTICAL_JUMP';

// Lower-is-better average of 1.50: value 1.52 is 0.02 behind, 1.60 is 0.10 behind, 1.40 is 0.10 ahead
const average = (value: number, averageValue = 1.5, operator: 'lte' | 'gte' = 'lte'): AgeGroupMatch => {
  const distancePct = (((operator === 'lte' ? averageValue - value : value - averageValue)) / Math.abs(averageValue)) * 100;
  return { kind: 'average', name: null, averageValue, operator, status: distancePct >= 0 ? 'at_or_better' : 'below', distancePct };
};

const tiers = (tierOrder: number, count: number): AgeGroupMatch => ({
  kind: 'tiers',
  comparison: {
    benchmarkName: 'set',
    benchmarkValue: 1,
    athleteValue: 1,
    meetsOrExceeds: true,
    percentageDiff: 0,
    comparisonOperator: 'range',
    tierOrder,
    allTiers: Array.from({ length: count }, (_, i) => ({
      tierName: `t${i + 1}`, tierColor: '#000', tierOrder: i + 1, minValue: null, maxValue: null,
    })),
  },
});

describe('resultBand', () => {
  it('is Near when an average comparison is within one typical error', () => {
    expect(resultBand(FLY, average(1.52))).toBe('near');
    expect(resultBand(FLY, average(1.46))).toBe('near');
  });

  it('is Ahead or Behind beyond one typical error', () => {
    expect(resultBand(FLY, average(1.4))).toBe('ahead');
    expect(resultBand(FLY, average(1.6))).toBe('behind');
  });

  it('works for a higher-is-better average', () => {
    expect(resultBand(VJ, average(20, 18, 'gte'))).toBe('ahead');
    expect(resultBand(VJ, average(18.5, 18, 'gte'))).toBe('near');
    expect(resultBand(VJ, average(15, 18, 'gte'))).toBe('behind');
  });

  it('has no band for an average comparison on a code without a typical error', () => {
    expect(resultBand('DASH_40YD', average(5.2, 5.0))).toBeNull();
  });

  it('maps a multi-tier set by position: top is Ahead, middle is Near, bottom is Behind', () => {
    expect(resultBand(FLY, tiers(1, 3))).toBe('ahead');
    expect(resultBand(FLY, tiers(2, 3))).toBe('near');
    expect(resultBand(FLY, tiers(3, 3))).toBe('behind');
  });

  it('has no band for a one-tier set or no comparison', () => {
    expect(resultBand(FLY, tiers(1, 1))).toBeNull();
    expect(resultBand(FLY, null)).toBeNull();
  });

  it.each(['HEIGHT_IN', 'WEIGHT_LBS', 'PEAK_POWER_W', 'AGILITY_505_M_LSI', 'JUMP_CMJ_SL_ASYM', 'AGILITY_COD_DEFICIT_M_INTERP', 'MQI_TOTAL'])(
    'never gives %s a band',
    (code) => {
      expect(resultBand(code, tiers(1, 3))).toBeNull();
    },
  );
});

describe('trendBand', () => {
  const t = (change: number, direction: RetestTrend['direction']): RetestTrend => ({ change, direction });

  it('reports a change larger than one typical error', () => {
    expect(trendBand(FLY, t(-0.1, 'improved'), 60)).toBe('improved');
    expect(trendBand(FLY, t(0.1, 'declined'), 60)).toBe('declined');
  });

  it('calls a change within one typical error About the same', () => {
    expect(trendBand(FLY, t(-0.02, 'improved'), 60)).toBe('about_the_same');
  });

  it('shows nothing when the tests are under 28 days apart or the gap is unknown', () => {
    expect(trendBand(FLY, t(-0.1, 'improved'), 27)).toBeNull();
    expect(trendBand(FLY, t(-0.1, 'improved'), null)).toBeNull();
  });

  it('shows nothing without a trend or a typical error for the code', () => {
    expect(trendBand(FLY, null, 60)).toBeNull();
    expect(trendBand('DASH_40YD', t(-0.1, 'improved'), 60)).toBeNull();
  });
});

describe('autoResultNote', () => {
  it('writes a status sentence for a metric with a template', () => {
    expect(autoResultNote({ code: FLY, band: 'ahead' })).toMatch(/top speed/i);
    expect(autoResultNote({ code: FIVE_OH_FIVE, band: 'behind' })).toMatch(/stopping and turning/i);
    expect(autoResultNote({ code: VJ, band: 'near' })).toMatch(/jump height/i);
  });

  it('gives no chip to a metric that has no note template yet (RSI), so a chip never shows without its sentence', () => {
    const match = { kind: 'average', averageValue: 2.0, distancePct: 20, status: 'at_or_better' } as never;
    expect(resultBand('RSI_105', match)).toBeNull();
  });

  it('has no note without a band or without a template for the code', () => {
    expect(autoResultNote({ code: FLY, band: null })).toBeNull();
    expect(autoResultNote({ code: 'RSI_105', band: 'ahead' })).toBeNull();
  });

  it('never puts the growth-timing line inside a note: each renderer shows it once per report', () => {
    expect(autoResultNote({ code: FLY, band: 'near' })).not.toContain(UNDER_16_LINE);
  });

  it('keeps every template free of numbers, tier names and forbidden wording', () => {
    const banned = /\d|\btiers?\b|\bpercentiles?\b|\bweak\b|\bpoor\b|\bfail\w*|\bdeficit\b|\bpotential\b|\binjur\w*|\bpredict\w*/i;
    for (const s of resultNoteStrings()) expect(s, s).not.toMatch(banned);
  });
});
