import { describe, it, expect } from 'vitest';
import {
  dashTopMph,
  filterSessionsByRange,
  formatMph,
  groupFlyDrills,
  segmentMph,
  summarizeFlyDrills,
  type FlyRunMeasurement,
} from '../fly-runs';
import { fly10ToMph } from '../fly10-conversion';

function f(o: {
  metric: string;
  value: number | string;
  date?: string;
  runId?: string;
  source?: FlyRunMeasurement['source'];
  verified?: boolean;
}): FlyRunMeasurement {
  return {
    metric: o.metric,
    value: String(o.value),
    date: o.date ?? '2026-12-02',
    isVerified: o.verified ?? true,
    organizationId: 'org-1',
    importBatchId: o.source && o.source !== 'device' ? null : 'batch-1',
    runId: o.runId ?? null,
    source: o.source ?? 'device',
  };
}

/** Mockup D2: Dec 2 (a 10 yd run-in zone and two 30 yd flies) and Nov 18 (two 5 yd run-in zones) */
const dec2 = [
  f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'z1' }),
  f({ metric: 'FLY10_TIME', value: 1.02, runId: 'z1' }),
  f({ metric: 'FLY10_TIME_RI30', value: 0.99, runId: 'f1' }),
  f({ metric: 'FLY10_TIME_RI30', value: 1.01, runId: 'f2' }),
];
const nov18 = [
  f({ metric: 'FLY10_TIME_RI5', value: 1.14, date: '2026-11-18', runId: 'z2' }),
  f({ metric: 'FLY10_TIME_RI15', value: 1.05, date: '2026-11-18', runId: 'z2' }),
  f({ metric: 'FLY10_TIME_RI5', value: 1.13, date: '2026-11-18', runId: 'z3' }),
  f({ metric: 'FLY10_TIME_RI15', value: 1.06, date: '2026-11-18', runId: 'z3' }),
];

describe('segmentMph', () => {
  it('converts yards: 10 yd in 1 s is 20.4545 mph, same as fly10ToMph', () => {
    expect(segmentMph(10, 1, 'YD')).toBeCloseTo(20.4545, 4);
    expect(segmentMph(10, 1.07, 'YD')).toBeCloseTo(fly10ToMph(1.07), 10);
    expect(segmentMph(20, 2, 'YD')).toBeCloseTo(20.4545, 4);
  });

  it('converts meters: m/s x 2.23694', () => {
    expect(segmentMph(10, 1, 'M')).toBeCloseTo(22.3694, 4);
    // 10 m in 1.2 s = 8.3333 m/s x 2.23694
    expect(segmentMph(10, 1.2, 'M')).toBeCloseTo(18.6412, 4);
  });

  it('returns null for zero, negative or non-finite input', () => {
    expect(segmentMph(10, 0, 'YD')).toBeNull();
    expect(segmentMph(10, -1, 'YD')).toBeNull();
    expect(segmentMph(10, NaN, 'YD')).toBeNull();
    expect(segmentMph(0, 1, 'YD')).toBeNull();
  });

  it('is formatted to 1 decimal, a dash for null', () => {
    expect(formatMph(20.6612)).toBe('20.7');
    expect(formatMph(null)).toBe('–');
  });
});

describe('dashTopMph', () => {
  it('takes the fastest 10-wide segment, never the 0-10 one even when it is the fastest', () => {
    const top = dashTopMph(
      [
        { from: 0, to: 10, time: 0.5 },
        { from: 10, to: 20, time: 1.2, runInYd: 10 },
        { from: 20, to: 30, time: 1.1, runInYd: 20 },
      ],
      'YD',
    );
    expect(top).toBeCloseTo(segmentMph(10, 1.1, 'YD')!, 10);
  });

  it('ignores segments that are not 10 wide (the column is Top 10 yd mph)', () => {
    // 20-40 at 10 yd/s would beat 10-20 at ~9.1 yd/s
    const top = dashTopMph([{ from: 10, to: 20, time: 1.1, runInYd: 10 }, { from: 20, to: 40, time: 2.0 }], 'YD');
    expect(top).toBeCloseTo(segmentMph(10, 1.1, 'YD')!, 10);
    expect(dashTopMph([{ from: 5, to: 10, time: 0.4 }], 'YD')).toBeNull();
    expect(dashTopMph([{ from: 10, to: 40, time: 3.5 }], 'M')).toBeNull();
  });

  it('is null when a run has only a 0-10 segment', () => {
    expect(dashTopMph([{ from: 0, to: 10, time: 1.8 }], 'YD')).toBeNull();
    expect(dashTopMph([], 'YD')).toBeNull();
  });

  it('uses meters for a meters run', () => {
    expect(dashTopMph([{ from: 10, to: 20, time: 1 }], 'M')).toBeCloseTo(22.3694, 4);
    expect(dashTopMph([{ from: 10, to: 20, time: 1.2 }], 'M')).toBeCloseTo(18.6412, 4);
  });
});

describe('groupFlyDrills', () => {
  it('groups the mockup sessions newest first, legs of one run id into one rep', () => {
    const sessions = groupFlyDrills([...nov18, ...dec2], 'YD');
    expect(sessions.map(s => s.date)).toEqual(['2026-12-02', '2026-11-18']);

    const [d, n] = sessions;
    expect(d.source).toBe('device');
    expect(d.repCount).toBe(3);
    expect(d.single).toBe(false);
    expect(d.reps.map(r => r.kind)).toEqual(['zone20', 'fly10', 'fly10']);
    expect(d.reps.map(r => r.startsAt)).toEqual([10, 30, 30]);

    const zone = d.reps[0];
    expect(zone.legs.map(l => [l.runInYd, l.from, l.to, l.time])).toEqual([
      [10, 10, 20, 1.1],
      [20, 20, 30, 1.02],
    ]);
    expect(zone.columns['10-20']?.time).toBe(1.1);
    expect(zone.columns['20-30']?.time).toBe(1.02);
    expect(zone.columns['30-40']).toBeUndefined();
    expect(zone.other).toEqual([]);
    expect(zone.topMph).toBeCloseTo(fly10ToMph(1.02), 10);
    expect(d.reps[1].columns['30-40']?.time).toBe(0.99);

    expect(d.bestTopMph).toBeCloseTo(fly10ToMph(0.99), 10);
    expect(d.lowestTopMph).toBeCloseTo(fly10ToMph(1.02), 10);
    expect(d.lowestPctOfBest).toBe(97);

    expect(n.repCount).toBe(2);
    expect(n.reps.every(r => r.kind === 'zone20' && r.startsAt === 5)).toBe(true);
    expect(n.reps[0].other.map(l => [l.from, l.to, l.time])).toEqual([
      [5, 15, 1.14],
      [15, 25, 1.05],
    ]);
    expect(n.reps[0].legs.every(l => l.column === 'other')).toBe(true);
    expect(n.reps[0].columns).toEqual({});
    expect(n.lowestPctOfBest).toBe(99);
  });

  it('keeps a zone missing a leg as a one-leg rep', () => {
    const [s] = groupFlyDrills([f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'z1' })], 'YD');
    expect(s.reps).toHaveLength(1);
    expect(s.reps[0].kind).toBe('fly10');
    expect(s.reps[0].legs).toHaveLength(1);
    expect(s.single).toBe(true);
    expect(s.lowestPctOfBest).toBe(100);
  });

  it('makes each device row without a run id its own rep', () => {
    const [s] = groupFlyDrills(
      [f({ metric: 'FLY10_TIME_RI10', value: 1.1 }), f({ metric: 'FLY10_TIME_RI10', value: 1.12 })],
      'YD',
    );
    expect(s.repCount).toBe(2);
  });

  it('never merges manual or photo flies into a device session or with each other', () => {
    const sessions = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'z1' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.2, source: 'manual' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.3, source: 'manual' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.4, source: 'photo' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'f1' }),
      ],
      'YD',
    );
    expect(sessions.map(s => [s.source, s.repCount])).toEqual([
      ['device', 2],
      ['manual', 1],
      ['manual', 1],
      ['photo', 1],
    ]);
    expect(sessions.slice(1).every(s => s.single)).toBe(true);
  });

  it('ignores unverified rows, bad values and non-fly metrics', () => {
    const sessions = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI10', value: 1.1, verified: false }),
        f({ metric: 'FLY10_TIME_RI10', value: 'abc' }),
        f({ metric: 'FLY10_TIME_RI10', value: 0 }),
        f({ metric: 'DASH_40YD', value: 5.1 }),
      ],
      'YD',
    );
    expect(sessions).toEqual([]);
  });

  it('reads legacy FLY10_TIME as a 20 yd run-in', () => {
    const [s] = groupFlyDrills([f({ metric: 'FLY10_TIME', value: 1.0 })], 'YD');
    expect(s.reps[0].startsAt).toBe(20);
    expect(s.reps[0].columns['20-30']?.time).toBe(1.0);
  });

  it('separates yards from meters', () => {
    const rows = [f({ metric: 'FLY10_TIME_RI10', value: 1.1 }), f({ metric: 'FLY10M_TIME', value: 1.05 })];
    const yd = groupFlyDrills(rows, 'YD');
    expect(yd.flatMap(s => s.reps.flatMap(r => r.legs.map(l => l.time)))).toEqual([1.1]);

    const m = groupFlyDrills(rows, 'M');
    expect(m).toHaveLength(1);
    const leg = m[0].reps[0].legs[0];
    expect(leg).toMatchObject({ runInYd: null, from: null, to: null, column: null, time: 1.05 });
    expect(leg.mph).toBeCloseTo(segmentMph(10, 1.05, 'M')!, 10);
    expect(m[0].reps[0].startsAt).toBeNull();
    expect(m[0].reps[0].other).toEqual([]);
  });

  it('returns nothing for empty input', () => {
    expect(groupFlyDrills([], 'YD')).toEqual([]);
  });

  it('keeps the fastest leg of a re-imported duplicate under one run id, and it is not a zone', () => {
    const [s] = groupFlyDrills(
      [f({ metric: 'FLY10_TIME_RI30', value: 1.02, runId: 'r1' }), f({ metric: 'FLY10_TIME_RI30', value: 0.99, runId: 'r1' })],
      'YD',
    );
    expect(s.repCount).toBe(1);
    expect(s.reps[0].kind).toBe('fly10');
    expect(s.reps[0].legs.map(l => l.time)).toEqual([0.99]);
  });

  it('keeps a zone when a duplicate leg sits beside the other leg', () => {
    const [s] = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI10', value: 1.12, runId: 'z1' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'z1' }),
        f({ metric: 'FLY10_TIME', value: 1.02, runId: 'z1' }),
      ],
      'YD',
    );
    expect(s.reps[0].kind).toBe('zone20');
    expect(s.reps[0].legs.map(l => [l.runInYd, l.time])).toEqual([
      [10, 1.1],
      [20, 1.02],
    ]);
  });

  it('is not a zone when two legs under one run id are not 10 yd apart', () => {
    const [s] = groupFlyDrills(
      [f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'r1' }), f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'r1' })],
      'YD',
    );
    expect(s.reps[0].kind).toBe('fly10');
  });

  it('floors the lowest rep as % of best: 100 only when equal', () => {
    const pct = (a: number, b: number) =>
      groupFlyDrills([f({ metric: 'FLY10_TIME', value: a, runId: 'a' }), f({ metric: 'FLY10_TIME', value: b, runId: 'b' })], 'YD')[0]
        .lowestPctOfBest;
    expect(pct(1.0, 1.004)).toBe(99);
    expect(pct(1.0, 1.0)).toBe(100);
  });

  it('splits one run id seen on two dates into two sessions of one-leg reps', () => {
    const sessions = groupFlyDrills(
      [f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'r1', date: '2026-12-01' }), f({ metric: 'FLY10_TIME', value: 1.02, runId: 'r1' })],
      'YD',
    );
    expect(sessions.map(s => [s.date, s.repCount, s.reps[0].legs.length])).toEqual([
      ['2026-12-02', 1, 1],
      ['2026-12-01', 1, 1],
    ]);
  });

  it('mixes run id reps and reps without a run id in one device session', () => {
    const [s] = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'z1' }),
        f({ metric: 'FLY10_TIME_RI30', value: 0.99 }),
        f({ metric: 'FLY10_TIME', value: 1.02, runId: 'z1' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.01 }),
      ],
      'YD',
    );
    expect(s.repCount).toBe(3);
    // row order within a date is server order, not run order: compare the set of reps
    const reps = s.reps.map(r => `${r.kind}:${r.legs.map(l => `${l.runInYd}@${l.time}`).join(',')}`).sort();
    expect(reps).toEqual(['fly10:30@0.99', 'fly10:30@1.01', 'zone20:10@1.1,20@1.02']);
  });
});

describe('summarizeFlyDrills', () => {
  it('gives the best per run-in over every source, with PR date and trend since the first run', () => {
    const rows = [
      ...dec2,
      ...nov18,
      f({ metric: 'FLY10_TIME_RI10', value: 1.15, date: '2026-10-09', source: 'manual' }),
      f({ metric: 'FLY10_TIME_RI30', value: 0.99, date: '2026-11-04', source: 'photo' }),
    ];
    const s = summarizeFlyDrills(rows, 'YD')!;
    expect(s.tiles.map(t => t.runInYd)).toEqual([5, 10, 15, 20, 30]);

    const ri10 = s.tiles.find(t => t.runInYd === 10)!;
    expect(ri10).toMatchObject({ bestTime: 1.1, prDate: '2026-12-02', runCount: 2 });
    expect(ri10.bestMph).toBeCloseTo(fly10ToMph(1.1), 10);
    expect(ri10.trendMph).toBeCloseTo(fly10ToMph(1.1) - fly10ToMph(1.15), 10);

    // tie on 0.99: the earliest date (the photo fly) is the PR, and that is the oldest date, so no trend
    const ri30 = s.tiles.find(t => t.runInYd === 30)!;
    expect(ri30).toMatchObject({ bestTime: 0.99, prDate: '2026-11-04', runCount: 3, trendMph: null });

    const ri20 = s.tiles.find(t => t.runInYd === 20)!;
    expect(ri20.trendMph).toBeNull();

    expect(s.headline.bestTopMph).toBeCloseTo(fly10ToMph(0.99), 10);
    expect(s.headline.repCount).toBe(7);
  });

  it('has no trend when every run is on one date, whatever the row order', () => {
    const s = summarizeFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI30', value: 1.05 }),
        f({ metric: 'FLY10_TIME_RI30', value: 0.99 }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.02 }),
      ],
      'YD',
    )!;
    expect(s.tiles[0]).toMatchObject({ bestTime: 0.99, trendMph: null, runCount: 3 });
  });

  it('measures the trend against the fastest run on the oldest date', () => {
    const s = summarizeFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI30', value: 1.08, date: '2026-10-01' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.03, date: '2026-10-01' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.06, date: '2026-10-01' }),
        f({ metric: 'FLY10_TIME_RI30', value: 0.99, date: '2026-11-01' }),
      ],
      'YD',
    )!;
    expect(s.tiles[0].trendMph).toBeCloseTo(fly10ToMph(0.99) - fly10ToMph(1.03), 10);
  });

  it('gives one 10 m tile without a run-in for meters', () => {
    const s = summarizeFlyDrills(
      [
        f({ metric: 'FLY10M_TIME', value: 1.1, date: '2026-10-01' }),
        f({ metric: 'FLY10M_TIME', value: 1.0, date: '2026-11-01' }),
        f({ metric: 'FLY10_TIME_RI10', value: 0.9 }),
      ],
      'M',
    )!;
    expect(s.tiles).toHaveLength(1);
    expect(s.tiles[0]).toMatchObject({ runInYd: null, bestTime: 1.0, prDate: '2026-11-01', runCount: 2 });
    // 22.3694 mph (1.0 s) minus 20.3358 mph (1.1 s)
    expect(s.tiles[0].bestMph).toBeCloseTo(22.3694, 4);
    expect(s.tiles[0].trendMph).toBeCloseTo(2.0336, 4);
    expect(s.headline.repCount).toBe(2);
  });

  it('counts a duplicate leg of one run id once, each run id separately', () => {
    const dup = summarizeFlyDrills(
      [f({ metric: 'FLY10_TIME_RI30', value: 1.02, runId: 'r1' }), f({ metric: 'FLY10_TIME_RI30', value: 0.99, runId: 'r1' })],
      'YD',
    )!;
    expect(dup.tiles[0]).toMatchObject({ runCount: 1, bestTime: 0.99 });

    const two = summarizeFlyDrills(
      [f({ metric: 'FLY10_TIME_RI30', value: 1.02, runId: 'r1' }), f({ metric: 'FLY10_TIME_RI30', value: 0.99, runId: 'r2' })],
      'YD',
    )!;
    expect(two.tiles[0].runCount).toBe(2);
  });

  it('is null when there are no fly drills in that unit', () => {
    expect(summarizeFlyDrills([], 'YD')).toBeNull();
    expect(summarizeFlyDrills([f({ metric: 'FLY10M_TIME', value: 1 })], 'YD')).toBeNull();
    expect(summarizeFlyDrills([f({ metric: 'FLY10_TIME', value: 1, verified: false })], 'YD')).toBeNull();
  });
});

describe('filterSessionsByRange', () => {
  const sessions = groupFlyDrills(
    [
      f({ metric: 'FLY10_TIME', value: 1, date: '2026-10-21' }),
      f({ metric: 'FLY10_TIME', value: 1, date: '2026-04-21' }),
      f({ metric: 'FLY10_TIME', value: 1, date: '2026-04-20' }),
      f({ metric: 'FLY10_TIME', value: 1, date: '2025-10-20' }),
    ],
    'YD',
  );
  const dates = (r: '6m' | '12m' | 'all') => filterSessionsByRange(sessions, r, '2026-10-21').map(s => s.date);

  it('keeps sessions on or after the same day 6 or 12 months back, everything for all', () => {
    expect(dates('6m')).toEqual(['2026-10-21', '2026-04-21']);
    expect(dates('12m')).toEqual(['2026-10-21', '2026-04-21', '2026-04-20']);
    expect(dates('all')).toHaveLength(4);
  });

  it('clamps the day at month end', () => {
    const s = groupFlyDrills(
      [f({ metric: 'FLY10_TIME', value: 1, date: '2026-02-28' }), f({ metric: 'FLY10_TIME', value: 1, date: '2026-02-27' })],
      'YD',
    );
    expect(filterSessionsByRange(s, '6m', '2026-08-31').map(x => x.date)).toEqual(['2026-02-28']);
  });
});
