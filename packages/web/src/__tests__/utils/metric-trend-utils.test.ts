/**
 * Tests for metric trend calculation utilities
 */

import { describe, it, expect } from 'vitest';
import {
  calculateMetricTrend,
  getSparklineData,
  getBestValue,
} from '@/utils/metric-trend-utils';
import { isLowerBetter as isLowerIsBetter } from '@/constants/metrics';

describe('metric-trend-utils', () => {
  describe('isLowerIsBetter', () => {
    it('should identify time-based metrics as lower is better', () => {
      expect(isLowerIsBetter('FLY10_TIME')).toBe(true);
      expect(isLowerIsBetter('DASH_40YD')).toBe(true);
      expect(isLowerIsBetter('AGILITY_505_M')).toBe(true);
      expect(isLowerIsBetter('AGILITY_505_YD')).toBe(true);
      expect(isLowerIsBetter('T_TEST')).toBe(true);
    });

    it('should identify distance/height metrics as higher is better', () => {
      expect(isLowerIsBetter('VERTICAL_JUMP')).toBe(false);
      expect(isLowerIsBetter('TOP_SPEED')).toBe(false);
      expect(isLowerIsBetter('RSI')).toBe(false);
    });
  });

  describe('calculateMetricTrend', () => {
    describe('Time-based metrics (lower is better): latest test day vs previous test day', () => {
      it('is better when the latest time is faster by more than the noise band', () => {
        const measurements = [
          { value: 1.30, date: '2026-11-27' },
          { value: 1.35, date: '2026-11-20' },
          { value: 1.20, date: '2026-01-01' }, // older history does not matter
        ];

        const trend = calculateMetricTrend(measurements, 'FLY10_TIME', undefined, { units: 's' });

        expect(trend?.trend).toBe('better');
        expect(trend?.change).toBeCloseTo(-0.05);
        expect(trend?.badgeText).toBe('Better than last test');
        expect(trend?.comparisonText).toBe('0.05 s faster than your last test (Nov 20)');
        expect(trend?.note).toBeNull();
      });

      it('is lower when the latest time is slower by more than the noise band', () => {
        const measurements = [
          { value: 1.40, date: '2026-11-27' },
          { value: 1.35, date: '2026-11-20' },
        ];

        const trend = calculateMetricTrend(measurements, 'FLY10_TIME', undefined, { units: 's' });

        expect(trend?.trend).toBe('lower');
        expect(trend?.badgeText).toBe('Lower than last test');
        expect(trend?.comparisonText).toBe('0.05 s slower than your last test (Nov 20)');
        expect(trend?.note).toBe('One test is one snapshot: tired, sore or a new surface can change it.');
      });

      it('is about the same inside the noise band', () => {
        const measurements = [
          { value: 1.34, date: '2026-11-27' },
          { value: 1.35, date: '2026-11-20' },
        ];

        const trend = calculateMetricTrend(measurements, 'FLY10_TIME', undefined, { units: 's' });

        expect(trend?.trend).toBe('same');
        expect(trend?.badgeText).toBe('About the same');
        expect(trend?.comparisonText).toBe('About the same as your last test (Nov 20)');
      });
    });

    describe('Distance/height metrics (higher is better)', () => {
      it('is better when the jump is higher by more than the band', () => {
        const trend = calculateMetricTrend(
          [{ value: 31.5, date: '2026-11-27' }, { value: 30, date: '2026-11-20' }],
          'VERTICAL_JUMP',
          undefined,
          { units: 'in' },
        );
        expect(trend?.trend).toBe('better');
        expect(trend?.comparisonText).toBe('1.5 in higher than your last test (Nov 20)');
      });

      it('is lower when the jump drops by more than the band', () => {
        const trend = calculateMetricTrend(
          [{ value: 28, date: '2026-11-27' }, { value: 30, date: '2026-11-20' }],
          'VERTICAL_JUMP',
          undefined,
          { units: 'in' },
        );
        expect(trend?.trend).toBe('lower');
        expect(trend?.comparisonText).toBe('2 in lower than your last test (Nov 20)');
      });
    });

    describe('Wording', () => {
      const lower = [{ value: 28, date: '2026-11-27' }, { value: 30, date: '2026-11-20' }];

      it('adds the growth-spurt sentence only for a youth athlete with a lower result', () => {
        expect(calculateMetricTrend(lower, 'VERTICAL_JUMP', undefined, { units: 'in', isYouth: true })?.note).toBe(
          'One test is one snapshot: tired, sore or a new surface can change it. Growth spurts can slow you down for a while. This is normal.',
        );
        expect(calculateMetricTrend(lower, 'VERTICAL_JUMP', undefined, { units: 'in', isYouth: false })?.note).not.toMatch(/Growth/);
        const better = [{ value: 32, date: '2026-11-27' }, { value: 30, date: '2026-11-20' }];
        expect(calculateMetricTrend(better, 'VERTICAL_JUMP', undefined, { units: 'in', isYouth: true })?.note).toBeNull();
      });

      it('has no double space when units are omitted', () => {
        const trend = calculateMetricTrend(lower, 'VERTICAL_JUMP');
        expect(trend?.comparisonText).not.toMatch(/\s{2}/);
      });

      it('never says declining or worse', () => {
        const trend = calculateMetricTrend(lower, 'VERTICAL_JUMP', undefined, { units: 'in' });
        const text = `${trend?.badgeText} ${trend?.comparisonText} ${trend?.note}`;
        expect(text).not.toMatch(/declin|worse/i);
      });
    });

    describe('Edge cases', () => {
      it('should return null for empty measurements', () => {
        const trend = calculateMetricTrend([], 'FLY10_TIME');
        expect(trend).toBeNull();
      });

      it('should return null for single measurement', () => {
        const measurements = [{ value: 1.50, date: '2024-01-15' }];
        const trend = calculateMetricTrend(measurements, 'FLY10_TIME');
        expect(trend).toBeNull();
      });

      it('returns null when every result is from the same day', () => {
        const trend = calculateMetricTrend(
          [{ value: 1.4, date: '2024-01-15' }, { value: 1.5, date: '2024-01-15' }],
          'FLY10_TIME',
        );
        expect(trend).toBeNull();
      });

      it('compares the best result of each day', () => {
        const trend = calculateMetricTrend(
          [
            { value: 1.60, date: '2024-01-15' },
            { value: 1.40, date: '2024-01-15' },
            { value: 1.50, date: '2024-01-10' },
          ],
          'FLY10_TIME',
        );
        expect(trend?.trend).toBe('better');
      });

      it('should handle string values', () => {
        const measurements = [
          { value: '1.40', date: '2024-01-15' },
          { value: '1.50', date: '2024-01-10' },
        ];

        const trend = calculateMetricTrend(measurements, 'FLY10_TIME');

        expect(trend).not.toBeNull();
        expect(trend?.trend).toBe('better');
      });
    });
  });

  describe('getSparklineData', () => {
    it('should return last N measurements sorted by date (oldest to newest)', () => {
      const measurements = [
        { value: 1.40, date: '2024-01-15' },
        { value: 1.45, date: '2024-01-10' },
        { value: 1.50, date: '2024-01-05' },
        { value: 1.55, date: '2024-01-01' },
      ];

      const sparklineData = getSparklineData(measurements, 4);

      // Should be sorted oldest to newest for charting
      expect(sparklineData).toEqual([1.55, 1.50, 1.45, 1.40]);
    });

    it('should limit to specified count', () => {
      const measurements = [
        { value: 1.40, date: '2024-01-15' },
        { value: 1.45, date: '2024-01-10' },
        { value: 1.50, date: '2024-01-05' },
        { value: 1.55, date: '2024-01-01' },
        { value: 1.60, date: '2023-12-28' },
      ];

      const sparklineData = getSparklineData(measurements, 3);

      // Should return last 3 measurements
      expect(sparklineData).toHaveLength(3);
      expect(sparklineData).toEqual([1.50, 1.45, 1.40]);
    });

    it('should default to 10 measurements', () => {
      const measurements = Array.from({ length: 15 }, (_, i) => ({
        value: 1.4 + i * 0.01,
        date: `2024-01-${String(i + 1).padStart(2, '0')}`,
      }));

      const sparklineData = getSparklineData(measurements);

      expect(sparklineData).toHaveLength(10);
    });

    it('should handle fewer measurements than requested', () => {
      const measurements = [
        { value: 1.40, date: '2024-01-15' },
        { value: 1.45, date: '2024-01-10' },
      ];

      const sparklineData = getSparklineData(measurements, 10);

      expect(sparklineData).toHaveLength(2);
    });
  });

  describe('getBestValue', () => {
    it('should return minimum for time-based metrics', () => {
      const measurements = [
        { value: 1.50, date: '2024-01-15' },
        { value: 1.40, date: '2024-01-10' },
        { value: 1.45, date: '2024-01-05' },
      ];

      const best = getBestValue(measurements, 'FLY10_TIME');

      expect(best).toBe(1.40);
    });

    it('should return maximum for distance/height metrics', () => {
      const measurements = [
        { value: 32.0, date: '2024-01-15' },
        { value: 35.0, date: '2024-01-10' },
        { value: 33.5, date: '2024-01-05' },
      ];

      const best = getBestValue(measurements, 'VERTICAL_JUMP');

      expect(best).toBe(35.0);
    });

    it('should return null for empty measurements', () => {
      const best = getBestValue([], 'FLY10_TIME');

      expect(best).toBeNull();
    });

    it('should handle string values', () => {
      const measurements = [
        { value: '1.50', date: '2024-01-15' },
        { value: '1.40', date: '2024-01-10' },
      ];

      const best = getBestValue(measurements, 'FLY10_TIME');

      expect(best).toBe(1.40);
    });
  });

  describe('metric type from the metric list', () => {
    // MILE_RUN is not in the hard-coded lower-is-better list
    const runs = [
      { value: 360, date: '2024-03-01' },
      { value: 362, date: '2024-02-15' },
      { value: 420, date: '2024-02-01' },
      { value: 425, date: '2024-01-01' },
    ];

    it('calculateMetricTrend treats a faster time as better when the type says lower is better', () => {
      const lastTwo = [{ value: 360, date: '2024-03-01' }, { value: 420, date: '2024-02-01' }];
      expect(calculateMetricTrend(lastTwo, 'MILE_RUN', 'lower_is_better')?.trend).toBe('better');
    });

    it('getBestValue takes the lowest value when the type says lower is better', () => {
      expect(getBestValue(runs, 'MILE_RUN', 'lower_is_better')).toBe(360);
    });
  });
});
