import { describe, it, expect } from 'vitest';
import { calculateStatistics } from '@shared/analytics-utils';
import { calculateBoxPlotStatistics } from '../utils/boxPlotStatistics';

describe('calculateBoxPlotStatistics', () => {
  it.each([[[10, 20]], [[10, 20, 40, 50]], [[1, 2, 3, 4, 5, 6]]])(
    'gives the same quartiles as the statistics cards for %j',
    (values) => {
      const box = calculateBoxPlotStatistics(values);
      const stats = calculateStatistics(values);
      expect([box.q1, box.median, box.q3]).toEqual([stats.percentiles.p25, stats.median, stats.percentiles.p75]);
    },
  );
});
