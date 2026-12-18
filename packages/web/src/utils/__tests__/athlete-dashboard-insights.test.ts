// Dates are calendar days: every case here must hold west of UTC, where new Date('YYYY-MM-DD') is the previous day.
process.env.TZ = 'America/Chicago';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  calculateMonthlyMeasurementCount,
  calculatePersonalRecords,
  generateActivityTimeline,
  compareToPrevious,
  getLastMeasurementDate,
  filterBestPerDate,
  noiseBand,
  orderMetricsByRecency,
  metricsNewestFirst,
  summarizeLastSession,
  summarizeFourWeeks,
} from '../athlete-dashboard-utils';
import { getSparklineData } from '../metric-trend-utils';

function m(metric: string, value: number, date: string, units = 's') {
  return { id: `${metric}-${date}-${value}`, metric, value, units, date, age: 16 };
}

describe('timezone setup', () => {
  it('runs west of UTC', () => {
    expect(new Date('2026-12-01').getDate()).toBe(30);
  });
});

describe('calculateMonthlyMeasurementCount', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 3, 10, 0, 0)); // Dec 3 2026, local
  });
  afterEach(() => vi.useRealTimers());

  it('counts a test on the first of the month (not shifted into the previous month)', () => {
    const count = calculateMonthlyMeasurementCount([
      m('FLY10_TIME', 1.4, '2026-12-01'),
      m('FLY10_TIME', 1.5, '2026-11-30'),
    ]);
    expect(count).toBe(1);
  });

  it('does not count a test from the first of next month', () => {
    expect(calculateMonthlyMeasurementCount([m('FLY10_TIME', 1.4, '2027-01-01')])).toBe(0);
  });
});

describe('noiseBand', () => {
  it('has a positive floor when the reference is 0', () => {
    expect(noiseBand('UNKNOWN_METRIC', 0)).toBeGreaterThan(0);
    expect(compareToPrevious(0, 0, 'UNKNOWN_METRIC').status).toBe('same');
    expect(compareToPrevious(5e-7, 0, 'UNKNOWN_METRIC').status).toBe('same');
  });

  it('uses the per-test band in the test units', () => {
    expect(noiseBand('RSI', 2)).toBe(0.15);
    expect(noiseBand('VERTICAL_JUMP', 30)).toBe(1.0);
    expect(noiseBand('JUMP_CMJ_HOH', 30)).toBe(1.0);
    expect(noiseBand('AGILITY_5105', 4.8)).toBe(0.1);
    expect(noiseBand('AGILITY_505_M', 2.4)).toBe(0.08);
    expect(noiseBand('AGILITY_505_YD_L', 2.2)).toBe(0.08);
    expect(noiseBand('DASH_40YD', 5)).toBe(0.05);
    expect(noiseBand('FLY10_TIME', 1.2)).toBe(0.03);
    expect(noiseBand('FLY10M_TIME', 1.3)).toBe(0.03);
    expect(noiseBand('TOP_SPEED', 18)).toBe(0.4);
  });

  it('converts inch bands for a jump recorded in cm', () => {
    expect(noiseBand('VERTICAL_JUMP', 76, 'cm')).toBeCloseTo(2.54);
  });

  it('uses 1% of the reference value for unknown metrics', () => {
    expect(noiseBand('CUSTOM_DEADLIFT', 200)).toBeCloseTo(2);
  });
});

describe('compareToPrevious', () => {
  it('a faster sprint beyond the band is better, with a signed change', () => {
    const r = compareToPrevious(1.30, 1.35, 'FLY10_TIME');
    expect(r.status).toBe('better');
    expect(r.change).toBeCloseTo(-0.05);
  });

  it('a change inside the band is the same', () => {
    expect(compareToPrevious(1.33, 1.35, 'FLY10_TIME').status).toBe('same');
    expect(compareToPrevious(30.5, 30, 'VERTICAL_JUMP').status).toBe('same');
  });

  it('a slower sprint beyond the band is lower', () => {
    expect(compareToPrevious(1.40, 1.35, 'FLY10_TIME').status).toBe('lower');
  });

  it('a higher jump beyond the band is better', () => {
    expect(compareToPrevious(31.5, 30, 'VERTICAL_JUMP').status).toBe('better');
  });

  it('uses the metric type from the metric list for direction', () => {
    expect(compareToPrevious(360, 400, 'MILE_RUN', 'lower_is_better').status).toBe('better');
  });
});

describe('filterBestPerDate', () => {
  it('keeps the best value per calendar day', () => {
    const best = filterBestPerDate(
      [m('FLY10_TIME', 1.5, '2026-11-20'), m('FLY10_TIME', 1.4, '2026-11-20'), m('FLY10_TIME', 1.6, '2026-11-27')],
      true,
    );
    expect(best.map((b) => b.value).sort()).toEqual([1.4, 1.6]);
  });
});

describe('orderMetricsByRecency', () => {
  it('orders by the newest test day and puts metrics untested for 180 days in older', () => {
    const result = orderMetricsByRecency(
      [
        m('VERTICAL_JUMP', 30, '2026-11-20'),
        m('FLY10_TIME', 1.4, '2026-12-01'),
        m('FLY10_TIME', 1.5, '2025-01-01'),
        m('RSI', 2, '2026-01-10'),
        m('AGILITY_5105', 4.8, '2026-06-07'), // 179 days before Dec 3
      ],
      180,
      '2026-12-03',
    );
    expect(result.recent).toEqual(['FLY10_TIME', 'VERTICAL_JUMP', 'AGILITY_5105']);
    expect(result.older).toEqual(['RSI']);
  });

  it('returns empty lists for no measurements', () => {
    expect(orderMetricsByRecency([], 180, '2026-12-03')).toEqual({ recent: [], older: [] });
  });
});

describe('summarizeLastSession', () => {
  it('returns null for no measurements', () => {
    expect(summarizeLastSession([])).toBeNull();
  });

  it('summarizes the newest test day against each metric\'s previous test day', () => {
    const summary = summarizeLastSession([
      m('FLY10_TIME', 1.35, '2026-11-13'),
      m('FLY10_TIME', 1.34, '2026-11-20'),
      m('FLY10_TIME', 1.40, '2026-11-20'),
      m('VERTICAL_JUMP', 28, '2026-10-01', 'in'),
      m('VERTICAL_JUMP', 30, '2026-11-13', 'in'),
      m('VERTICAL_JUMP', 31.5, '2026-11-20', 'in'),
      m('RSI', 2.1, '2026-11-20', 'ratio'),
      m('DASH_40YD', 5.0, '2026-11-13'),
    ]);
    expect(summary?.date).toBe('2026-11-20');
    const byMetric = Object.fromEntries(summary!.metrics.map((x) => [x.metric, x]));
    expect(Object.keys(byMetric).sort()).toEqual(['FLY10_TIME', 'RSI', 'VERTICAL_JUMP']);
    // 1.34 beats the earlier best (1.35) by less than the 0.03 s band: not a PR
    expect(byMetric.FLY10_TIME).toMatchObject({ value: 1.34, status: 'same', previousDate: '2026-11-13', isPR: false });
    expect(byMetric.VERTICAL_JUMP).toMatchObject({ value: 31.5, status: 'better', isPR: true });
    expect(byMetric.VERTICAL_JUMP.prChange).toBeCloseTo(1.5);
    expect(byMetric.VERTICAL_JUMP.change).toBeCloseTo(1.5);
    expect(byMetric.RSI).toMatchObject({ status: null, change: null, previousDate: null, isPR: false });
  });

  it('is not a PR when the gain over the earlier best is inside the band (1.50, 1.49, 1.48)', () => {
    const summary = summarizeLastSession([
      m('FLY10_TIME', 1.50, '2026-11-06'),
      m('FLY10_TIME', 1.49, '2026-11-13'),
      m('FLY10_TIME', 1.48, '2026-11-20'),
    ]);
    expect(summary?.metrics[0]).toMatchObject({ status: 'same', isPR: false, prChange: null });
  });

  it('measures a PR against the earlier best, not the previous day (1.40, 1.60, 1.38 is not a PR)', () => {
    const summary = summarizeLastSession([
      m('FLY10_TIME', 1.40, '2026-11-06'),
      m('FLY10_TIME', 1.60, '2026-11-13'),
      m('FLY10_TIME', 1.38, '2026-11-20'),
    ]);
    expect(summary?.metrics[0]).toMatchObject({ status: 'better', isPR: false });
  });

  it('gives the PR amount as the gain over the earlier best', () => {
    const summary = summarizeLastSession([
      m('FLY10_TIME', 1.40, '2026-11-06'),
      m('FLY10_TIME', 1.60, '2026-11-13'),
      m('FLY10_TIME', 1.35, '2026-11-20'),
    ]);
    expect(summary?.metrics[0].isPR).toBe(true);
    expect(summary?.metrics[0].prChange).toBeCloseTo(-0.05);
    expect(summary?.metrics[0].change).toBeCloseTo(-0.25);
  });

  it('ignores rows dated after today', () => {
    const summary = summarizeLastSession(
      [m('FLY10_TIME', 1.40, '2026-11-20'), m('FLY10_TIME', 1.30, '2026-12-10')],
      undefined,
      '2026-12-03',
    );
    expect(summary?.date).toBe('2026-11-20');
  });

  it('gives tracking metrics no status and no PR', () => {
    const summary = summarizeLastSession(
      [m('WEIGHT', 150, '2026-11-13', 'lb'), m('WEIGHT', 155, '2026-11-20', 'lb')],
      { WEIGHT: 'tracking' },
    );
    expect(summary?.metrics[0]).toMatchObject({ status: null, isPR: false });
  });
});

describe('many rows for one metric', () => {
  it('summarizes 5000 rows quickly with unchanged results', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => {
      const day = new Date(Date.UTC(2026, 10, 1 + (i % 20))).toISOString().slice(0, 10);
      return m('FLY10_TIME', 1.5 - (i % 20) * 0.01, day);
    });
    const start = performance.now();
    const summary = summarizeLastSession(rows, undefined, '2026-12-03');
    expect(performance.now() - start).toBeLessThan(1000);
    expect(summary?.date).toBe('2026-11-20');
    expect(summary?.metrics).toHaveLength(1);
  });
});

describe('summarizeFourWeeks', () => {
  const today = '2026-12-03';

  it('is not a PR when the gain over the earlier best is inside the band', () => {
    const summary = summarizeFourWeeks(
      [m('FLY10_TIME', 1.40, '2026-10-01'), m('FLY10_TIME', 1.38, '2026-11-20')],
      undefined,
      today,
    );
    expect(summary!.prCount).toBe(0);
  });

  it('ignores future-dated rows: they change no best, no previous best and no PR', () => {
    const past = [m('FLY10_TIME', 1.40, '2026-10-01'), m('FLY10_TIME', 1.30, '2026-11-20')];
    const withFuture = [...past, m('FLY10_TIME', 1.00, '2026-12-20')];
    expect(summarizeFourWeeks(withFuture, undefined, today)).toEqual(summarizeFourWeeks(past, undefined, today));
    expect(summarizeFourWeeks([m('FLY10_TIME', 1.4, '2026-12-20')], undefined, today)).toBeNull();
  });

  it('returns null when nothing was tested in the last 28 days', () => {
    expect(summarizeFourWeeks([m('FLY10_TIME', 1.4, '2026-11-01')], undefined, today)).toBeNull();
  });

  it('compares the best of the last 28 days with the best of the 28 before', () => {
    const summary = summarizeFourWeeks(
      [
        // last 28 days: Nov 6 .. Dec 3
        m('FLY10_TIME', 1.30, '2026-11-06'),
        m('FLY10_TIME', 1.32, '2026-11-27'),
        m('VERTICAL_JUMP', 29.8, '2026-11-20', 'in'),
        m('AGILITY_5105', 5.0, '2026-12-03'),
        m('RSI', 2.0, '2026-11-20', 'ratio'),
        // previous 28 days: Oct 9 .. Nov 5
        m('FLY10_TIME', 1.40, '2026-11-05'),
        m('VERTICAL_JUMP', 30.0, '2026-10-09', 'in'),
        m('AGILITY_5105', 4.7, '2026-10-20'),
        // older
        m('FLY10_TIME', 1.35, '2026-09-01'),
      ],
      undefined,
      today,
    );
    expect(summary).not.toBeNull();
    expect(summary!.testDays).toBe(4); // Nov 6, Nov 20, Nov 27, Dec 3
    expect(summary!.improved).toBe(1);
    expect(summary!.same).toBe(1);
    expect(summary!.lower).toBe(1);
    expect(summary!.prCount).toBe(1); // FLY10 1.30 beats the earlier best 1.35 by more than 0.03
    expect(summary!.biggestGain?.metric).toBe('FLY10_TIME');
    expect(summary!.biggestGain?.change).toBeCloseTo(-0.1);
    const rsi = summary!.metrics.find((x) => x.metric === 'RSI');
    expect(rsi).toMatchObject({ previousBest: null, status: null });
  });
});

describe('getLastMeasurementDate (calendar day)', () => {
  it('returns the newest calendar day as YYYY-MM-DD', () => {
    expect(getLastMeasurementDate([m('FLY10_TIME', 1.4, '2026-11-20'), m('FLY10_TIME', 1.4, '2026-12-01')])).toBe('2026-12-01');
    expect(getLastMeasurementDate([])).toBeNull();
  });
});

describe('calculatePersonalRecords isRecent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 8, 20, 0, 0)); // Dec 8 2026, 8pm local
  });
  afterEach(() => vi.useRealTimers());

  it('counts a PR from 7 calendar days ago as recent west of UTC', () => {
    const [pr] = calculatePersonalRecords([m('FLY10_TIME', 1.50, '2026-10-01'), m('FLY10_TIME', 1.40, '2026-12-01')]);
    expect(pr.isRecent).toBe(true);
  });

  it('does not call a first-ever test a PR (nothing to beat), but keeps its value', () => {
    const [pr] = calculatePersonalRecords([m('FLY10_TIME', 1.40, '2026-12-07')]);
    expect(pr.value).toBe(1.4);
    expect(pr.isRecent).toBe(false);
  });

  it('does not call a recent best a new PR when it beats the earlier best by less than the band', () => {
    const [pr] = calculatePersonalRecords([m('FLY10_TIME', 1.40, '2026-10-01'), m('FLY10_TIME', 1.38, '2026-12-07')]);
    expect(pr.value).toBe(1.38);
    expect(pr.isRecent).toBe(false);
  });
});

describe('calendar-day ordering west of UTC', () => {
  it('generateActivityTimeline orders newest day first', () => {
    const rows = generateActivityTimeline([
      m('FLY10_TIME', 1.5, '2026-11-30'),
      m('FLY10_TIME', 1.4, '2026-12-01'),
      m('VERTICAL_JUMP', 30, '2026-11-29', 'in'),
    ]);
    expect(rows.map((r) => r.date)).toEqual(['2026-12-01', '2026-11-30', '2026-11-29']);
  });

  it('getSparklineData orders oldest day first', () => {
    expect(getSparklineData([
      m('FLY10_TIME', 3, '2026-12-01'),
      m('FLY10_TIME', 1, '2026-11-29'),
      m('FLY10_TIME', 2, '2026-11-30'),
    ])).toEqual([1, 2, 3]);
  });
});

describe('metricsNewestFirst', () => {
  it('lists every metric newest test day first, stale ones last', () => {
    const rows = [
      { metric: 'DASH_40YD', date: '2020-01-01' },
      { metric: 'FLY10_TIME', date: '2026-12-13' },
      { metric: 'VERTICAL_JUMP', date: '2026-12-01' },
    ];
    expect(metricsNewestFirst(rows, '2026-12-13')).toEqual(['FLY10_TIME', 'VERTICAL_JUMP', 'DASH_40YD']);
  });
});

describe('orderMetricsByRecency same-day ties', () => {
  it('puts the metric saved last first when several were tested the same day', () => {
    const rows = [
      { metric: 'DASH_40YD', date: '2026-12-13', createdAt: '2026-12-13T15:00:00Z' },
      { metric: 'FLY10_TIME', date: '2026-12-13', createdAt: '2026-12-13T16:30:00Z' },
      { metric: 'AGILITY_5105', date: '2026-12-13', createdAt: '2026-12-13T14:00:00Z' },
    ];
    expect(orderMetricsByRecency(rows, 180, '2026-12-13').recent).toEqual(['FLY10_TIME', 'DASH_40YD', 'AGILITY_5105']);
  });
});

describe('orderMetricsByRecency tiebreak uses the newest day only', () => {
  it('ignores when an older row of the metric was saved', () => {
    const rows = [
      // DASH was tested a week earlier but its old row was entered late: it must not win today's tie
      { metric: 'DASH_40YD', date: '2026-12-13', createdAt: '2026-12-13T14:00:00Z' },
      { metric: 'DASH_40YD', date: '2026-12-06', createdAt: '2026-12-13T18:00:00Z' },
      { metric: 'FLY10_TIME', date: '2026-12-13', createdAt: '2026-12-13T16:00:00Z' },
    ];
    expect(orderMetricsByRecency(rows, 180, '2026-12-13').recent).toEqual(['FLY10_TIME', 'DASH_40YD']);
  });

  it('does not throw on an unreadable createdAt', () => {
    const rows = [{ metric: 'FLY10_TIME', date: '2026-12-13', createdAt: 'not a date' }];
    expect(orderMetricsByRecency(rows, 180, '2026-12-13').recent).toEqual(['FLY10_TIME']);
  });
});
