// packages/web/src/components/charts/trend-utils.test.ts
import { describe, it, expect } from 'vitest';
import {
  directionCue,
  formatDelta,
  currentTierName,
  overlayToAnnotations,
  buildTrendChartData,
  personalBestIndex,
  formatChange,
  radarDataFromPercentiles,
} from '../trend-utils';
import type { BenchmarkOverlay, MetricTrend } from '@shared/report-trends-types';

describe('trend-utils', () => {
  it('cues downward improvement for lower-is-better, upward for higher-is-better', () => {
    expect(directionCue('lower')).toEqual({ betterText: 'Lower is better', arrow: '↓', word: 'downward' });
    expect(directionCue('higher')).toEqual({ betterText: 'Higher is better', arrow: '↑', word: 'upward' });
  });

  it('labels improvement-signed positive delta as improvement (no misleading arrow)', () => {
    expect(formatDelta({ from: 18, to: 25.5, pct: 41.7 })).toBe('+42% improvement');
  });

  it('labels a negative (worse) delta as decline', () => {
    expect(formatDelta({ from: 25, to: 20, pct: -20 })).toBe('20% decline');
  });

  it('labels a zero delta as no change', () => {
    expect(formatDelta({ from: 20, to: 20, pct: 0 })).toBe('No change');
  });

  it('draws banded single-cutoff tiers (HS boys 40yd) as separate boxes and names the tier', () => {
    // deriveOverlay order (best first) of the bands evaluateTierBenchmark emits for lte cutoffs
    const dash40: BenchmarkOverlay = {
      kind: 'tiers',
      tiers: [
        { name: 'Elite', min: null, max: 4.6, color: 'gray' },
        { name: 'Excellent', min: 4.6, max: 4.8, color: 'gray' },
        { name: 'Average', min: 4.8, max: 5.2, color: 'gray' },
        { name: 'Below Average', min: 5.2, max: null, color: 'gray' },
      ],
    };
    expect(currentTierName(dash40, 5.32)).toBe('Below Average');
    expect(currentTierName(dash40, 4.5)).toBe('Elite');
    const ann = overlayToAnnotations(dash40) as Record<string, { yMin?: number; yMax?: number }>;
    expect([ann['tier-0'].yMin, ann['tier-0'].yMax]).toEqual([undefined, 4.6]);
    expect([ann['tier-3'].yMin, ann['tier-3'].yMax]).toEqual([5.2, undefined]);
  });

  it('finds the tier a value falls into', () => {
    const overlay: BenchmarkOverlay = {
      kind: 'tiers',
      tiers: [
        { name: 'JV', min: 20, max: 24, color: '#a' },
        { name: 'Varsity', min: 24, max: 28, color: '#b' },
      ],
    };
    expect(currentTierName(overlay, 25.5)).toBe('Varsity');
    expect(currentTierName(overlay, 21)).toBe('JV');
    expect(currentTierName(overlay, 30)).toBe('Varsity'); // above top -> best tier
    expect(currentTierName({ kind: 'none' }, 10)).toBeNull();
  });

  describe('overlayToAnnotations', () => {
    it('builds keyed box annotations for a tiers overlay', () => {
      const overlay: BenchmarkOverlay = {
        kind: 'tiers',
        tiers: [
          { name: 'JV', min: 20, max: 24, color: '#aabbcc' },
          { name: 'Elite', min: null, max: null, color: '#ddeeff' },
        ],
      };

      const annotations = overlayToAnnotations(overlay);

      expect(Object.keys(annotations)).toEqual(['tier-0', 'tier-1']);

      const tier0 = annotations['tier-0'] as { type: string; yMin?: number; yMax?: number };
      expect(tier0.type).toBe('box');
      expect(tier0.yMin).toBe(20);
      expect(tier0.yMax).toBe(24);

      // null min/max map to undefined (open-ended band)
      const tier1 = annotations['tier-1'] as { type: string; yMin?: number; yMax?: number };
      expect(tier1.type).toBe('box');
      expect(tier1.yMin).toBeUndefined();
      expect(tier1.yMax).toBeUndefined();
    });

    it('builds keyed line annotations for a thresholds overlay', () => {
      const overlay: BenchmarkOverlay = {
        kind: 'thresholds',
        lines: [{ name: 'Target', value: 26, color: '#112233' }],
      };

      const annotations = overlayToAnnotations(overlay);

      expect(Object.keys(annotations)).toEqual(['line-0']);

      const line0 = annotations['line-0'] as {
        type: string;
        yMin?: number;
        yMax?: number;
        borderDash?: number[];
      };
      expect(line0.type).toBe('line');
      expect(line0.yMin).toBe(26);
      expect(line0.yMax).toBe(26);
      expect(line0.borderDash).toBeDefined();
    });

    it('returns an empty map for a none overlay', () => {
      expect(overlayToAnnotations({ kind: 'none' })).toEqual({});
    });
  });

  describe('buildTrendChartData', () => {
    it('maps a metric trend into time-scaled {x, y} points (no category labels)', () => {
      const trend: MetricTrend = {
        series: [
          { date: '2024-01-15', value: 24 },
          { date: '2024-03-15', value: 27.5 },
        ],
        direction: 'higher',
        delta: { from: 24, to: 27.5, pct: 14.6 },
        benchmark: { kind: 'none' },
      };

      const chartData = buildTrendChartData(trend, 'Vertical Jump');

      // Time axis: points carry their own date so spacing reflects real
      // elapsed time; a labels array would force equal category spacing.
      expect(chartData).not.toHaveProperty('labels');
      expect(chartData.datasets[0].data).toEqual([
        { x: '2024-01-15', y: 24 },
        { x: '2024-03-15', y: 27.5 },
      ]);
      expect(chartData.datasets[0].label).toBe('Vertical Jump');
    });
  });
});

describe('personalBestIndex', () => {
  it('returns the max index for higher-is-better', () => {
    expect(personalBestIndex([{date:'a',value:18},{date:'b',value:25},{date:'c',value:22}], 'higher')).toBe(1);
  });
  it('returns the min index for lower-is-better', () => {
    expect(personalBestIndex([{date:'a',value:1.4},{date:'b',value:1.22},{date:'c',value:1.3}], 'lower')).toBe(1);
  });
  it('returns -1 for empty series', () => {
    expect(personalBestIndex([], 'higher')).toBe(-1);
  });
});

describe('radarDataFromPercentiles', () => {
  it('builds one MultiMetricData with precomputed percentileRanks', () => {
    const md = radarDataFromPercentiles('u1', 'Jordan', { VJ: 80, DASH: 65 }, { VJ: 25.5, DASH: 4.9 });
    expect(md.athleteId).toBe('u1');
    expect(md.athleteName).toBe('Jordan');
    expect(md.percentileRanks).toEqual({ VJ: 80, DASH: 65 });
    expect(md.metrics).toEqual({ VJ: 25.5, DASH: 4.9 });
  });

  it('plots only metrics that have a percentile and are not unranked (issue #805)', () => {
    const md = radarDataFromPercentiles(
      'u1',
      'Jordan',
      { VJ: 80, DASH: 65, BODY_WEIGHT: 50 },
      { VJ: 25.5, DASH: 4.9, BODY_WEIGHT: 180, MQI_TOTAL: 14 },
      ['BODY_WEIGHT'],
    );
    expect(md.metrics).toEqual({ VJ: 25.5, DASH: 4.9 });
    expect(md.percentileRanks).toEqual({ VJ: 80, DASH: 65 });
  });
});


describe("tracking metrics (direction 'none')", () => {
  it('has no direction cue', () => {
    expect(directionCue('none')).toBeNull();
  });

  it('has no personal best', () => {
    expect(personalBestIndex([{ date: 'a', value: 96 }, { date: 'b', value: 101 }], 'none')).toBe(-1);
  });

  it('formatChange shows a neutral signed value change with the unit', () => {
    expect(formatChange({ from: 57.7, to: 58.6 }, 'in')).toBe('+0.9 in');
    expect(formatChange({ from: 101, to: 96 }, 'lb')).toBe('-5 lb');
    expect(formatChange({ from: 96, to: 96 }, 'lb')).toBe('No change');
    expect(formatChange({ from: 10, to: 12.25 })).toBe('+2.25');
    expect(formatChange({ from: 1.2, to: 1.197 }, 's')).toBe('-0.003 s');
    // Team averages stay at two decimals
    expect(formatChange({ from: 1.2, to: 1.2345 }, 's', undefined, true)).toBe('+0.03 s');
    // a duration-format tracking metric shows the change as mm:ss too, not raw seconds
    expect(formatChange({ from: 60, to: 72 }, 's', { unit: 's', displayFormat: 'duration', decimalPrecision: 0 })).toBe('+0:12');
    expect(formatChange({ from: 72, to: 60 }, 's', { unit: 's', displayFormat: 'duration', decimalPrecision: 0 })).toBe('-0:12');
  });
});
