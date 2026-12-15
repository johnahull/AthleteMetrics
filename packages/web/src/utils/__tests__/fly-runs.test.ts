import { describe, it, expect } from 'vitest';
import {
  bestFlyColumnKeys,
  bestTopMph,
  dashTopMph,
  filterSessionsByRange,
  formatMph,
  groupFlyDrills,
  hasFlyRunInTiles,
  segmentMph,
  summarizeFlyDrills,
  type FlyRunMeasurement,
} from '../fly-runs';
import { fly10ToMph } from '../fly10-conversion';
import type { SprintRun } from '../sprint-runs';

function f(o: {
  metric: string;
  value: number | string;
  date?: string;
  runId?: string;
  split?: boolean;
  source?: FlyRunMeasurement['source'];
  verified?: boolean;
  org?: string | null;
}): FlyRunMeasurement {
  return {
    metric: o.metric,
    value: String(o.value),
    date: o.date ?? '2026-12-02',
    isVerified: o.verified ?? true,
    organizationId: o.org === undefined ? 'org-1' : o.org,
    importBatchId: o.source && o.source !== 'device' ? null : 'batch-1',
    runId: o.runId ?? null,
    isSplit: o.split ?? false,
    source: o.source ?? 'device',
  };
}

/** A DashR Flying 20 as the importer stores it: FLY20_TIME drill + its 20-30 and 30-40 split legs, one run id */
function fly20(runId: string, drill: number, leg20: number, leg30: number, date = '2026-12-02') {
  return [
    f({ metric: 'FLY20_TIME', value: drill, runId, date }),
    f({ metric: 'FLY10_TIME', value: leg20, runId, date, split: true }),
    f({ metric: 'FLY10_TIME_RI30', value: leg30, runId, date, split: true }),
  ];
}

/** Dec 2: a Flying 20 and two single 30 yd run-in flies. Nov 18: single flies from 5 and 15 */
const dec2 = [
  ...fly20('a', 2.03, 1.03, 1.0),
  f({ metric: 'FLY10_TIME_RI30', value: 0.99, runId: 'b' }),
  f({ metric: 'FLY10_TIME_RI30', value: 1.01, runId: 'c' }),
];
const nov18 = [
  f({ metric: 'FLY10_TIME_RI5', value: 1.14, date: '2026-11-18', runId: 'd' }),
  f({ metric: 'FLY10_TIME_RI15', value: 1.05, date: '2026-11-18', runId: 'e' }),
];

const repSet = (reps: { kind: string; legs: { runInYd: number | null; time: number }[]; drill: { time: number } | null }[]) =>
  reps.map(r => `${r.kind}:${r.drill?.time ?? '-'}:${r.legs.map(l => `${l.runInYd}@${l.time}`).join(',')}`).sort();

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

describe('hasFlyRunInTiles', () => {
  it('is false without rows or when no row gives a fly result', () => {
    expect(hasFlyRunInTiles(undefined)).toBe(false);
    expect(hasFlyRunInTiles([])).toBe(false);
    expect(
      hasFlyRunInTiles([
        f({ metric: 'FLY10_TIME_RI10', value: 'NaN', source: 'manual' }),
        f({ metric: 'FLY10_TIME_RI10', value: 0, source: 'manual' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.2, source: 'manual', verified: false }),
      ]),
    ).toBe(false);
  });

  it('is false when the only flies give no yard run-in tile (10 m fly, Flying 20 drill without legs)', () => {
    expect(hasFlyRunInTiles([f({ metric: 'FLY10M_TIME', value: 1.1, source: 'manual' })])).toBe(false);
    expect(hasFlyRunInTiles([f({ metric: 'FLY20_TIME', value: 2.0, runId: 'z' })])).toBe(false);
  });

  it('is true for a yard fly with a run-in and for a Flying 20 with its legs', () => {
    expect(hasFlyRunInTiles([f({ metric: 'FLY10_TIME_RI10', value: 1.2, source: 'manual' })])).toBe(true);
    expect(hasFlyRunInTiles(fly20('a', 2.03, 1.03, 1.0))).toBe(true);
  });
});

describe('dashTopMph', () => {
  it('takes the fastest 10-wide segment after the start, never 0-10 or a wider span', () => {
    const top = dashTopMph(
      [
        { from: 0, to: 10, time: 0.5 },
        { from: 10, to: 20, time: 1.1, runInYd: 10 },
        { from: 20, to: 40, time: 1.9 },
      ],
      'YD',
    );
    expect(top).toBeCloseTo(fly10ToMph(1.1), 10);
  });

  it('is null when a run has no 10-wide segment after 0-10', () => {
    expect(dashTopMph([{ from: 0, to: 10, time: 1.8 }], 'YD')).toBeNull();
    expect(dashTopMph([{ from: 0, to: 10, time: 1.8 }, { from: 10, to: 30, time: 2.2 }], 'YD')).toBeNull();
    expect(dashTopMph([], 'YD')).toBeNull();
  });

  it('uses meters for a meters run', () => {
    expect(dashTopMph([{ from: 10, to: 20, time: 1 }], 'M')).toBeCloseTo(22.3694, 4);
    expect(dashTopMph([{ from: 10, to: 20, time: 1.2 }], 'M')).toBeCloseTo(18.6412, 4);
  });
});

describe('groupFlyDrills', () => {
  it('groups sessions newest first; a Flying 20 is one rep with its drill and two legs', () => {
    const sessions = groupFlyDrills([...nov18, ...dec2], 'YD');
    expect(sessions.map(s => s.date)).toEqual(['2026-12-02', '2026-11-18']);

    const [d, n] = sessions;
    expect(d.source).toBe('device');
    expect(d.repCount).toBe(3);
    expect(d.single).toBe(false);
    expect(d.reps.map(r => r.kind)).toEqual(['fly20', 'fly10', 'fly10']);

    const run = d.reps[0];
    expect(run.drill!.time).toBe(2.03);
    expect(run.drill!.mph).toBeCloseTo(segmentMph(20, 2.03, 'YD')!, 10);
    expect(run.legs.map(l => [l.runInYd, l.from, l.to, l.time, l.column])).toEqual([
      [20, 20, 30, 1.03, '20-30'],
      [30, 30, 40, 1.0, '30-40'],
    ]);
    expect(run.columns['20-30']?.time).toBe(1.03);
    expect(run.columns['30-40']?.time).toBe(1.0);
    expect(run.columns['10-20']).toBeUndefined();
    expect(run.other).toEqual([]);
    // Top mph is the fastest 10 yd leg, never the 20 yd drill
    expect(run.topMph).toBeCloseTo(fly10ToMph(1.0), 10);
    expect(d.reps[1].drill).toBeNull();
    expect(d.reps[1].columns['30-40']?.time).toBe(0.99);

    expect(d.bestTopMph).toBeCloseTo(fly10ToMph(0.99), 10);
    expect(d.lowestTopMph).toBeCloseTo(fly10ToMph(1.01), 10);
    expect(d.lowestPctOfBest).toBe(98);

    expect(n.repCount).toBe(2);
    expect(n.reps.every(r => r.kind === 'fly10')).toBe(true);
    expect(n.reps.map(r => r.other.map(l => [l.from, l.to, l.time]))).toEqual([[[5, 15, 1.14]], [[15, 25, 1.05]]]);
    expect(n.reps.every(r => Object.keys(r.columns).length === 0)).toBe(true);
    expect(n.lowestPctOfBest).toBe(92);
  });

  it('keeps a Flying 20 drill whose legs the cap cut: no legs, no Top mph', () => {
    const [s] = groupFlyDrills(
      [f({ metric: 'FLY20_TIME', value: 2.1, runId: 'a' }), f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'b' })],
      'YD',
    );
    const drillOnly = s.reps.find(r => r.kind === 'fly20')!;
    expect(drillOnly.legs).toEqual([]);
    expect(drillOnly.drill!.time).toBe(2.1);
    expect(drillOnly.topMph).toBeNull();
    // a rep without Top mph is left out of best / lowest
    expect(s.repCount).toBe(2);
    expect(s.bestTopMph).toBeCloseTo(fly10ToMph(1.1), 10);
    expect(s.lowestTopMph).toBeCloseTo(fly10ToMph(1.1), 10);
    expect(s.lowestPctOfBest).toBe(100);
  });

  it('gives a session of only drill-only reps no Top mph summary', () => {
    const [s] = groupFlyDrills([f({ metric: 'FLY20_TIME', value: 2.1, runId: 'a' })], 'YD');
    expect(s).toMatchObject({ repCount: 1, single: true, bestTopMph: null, lowestTopMph: null, lowestPctOfBest: null });
  });

  it('keeps split legs whose drill the cap cut as a Flying 20 rep without a drill time', () => {
    const [s] = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME', value: 1.03, runId: 'a', split: true }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'a', split: true }),
      ],
      'YD',
    );
    expect(s.repCount).toBe(1);
    expect(s.reps[0]).toMatchObject({ kind: 'fly20', drill: null });
    expect(s.reps[0].legs.map(l => l.time)).toEqual([1.03, 1.0]);
    expect(s.reps[0].topMph).toBeCloseTo(fly10ToMph(1.0), 10);
  });

  it('shows a legacy two-leg pair (separate run ids, no drill) as two single flies', () => {
    const [s] = groupFlyDrills(
      [f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'x' }), f({ metric: 'FLY10_TIME', value: 1.02, runId: 'y' })],
      'YD',
    );
    expect(repSet(s.reps)).toEqual(['fly10:-:10@1.1', 'fly10:-:20@1.02']);
  });

  it('keeps device flies of different organizations on one date in separate sessions', () => {
    const sessions = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'a', org: 'org-a' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.01, runId: 'b', org: 'org-b' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.02, runId: 'c', org: 'org-a' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.03, runId: 'd', org: null }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.04, runId: 'e', org: null }),
      ],
      'YD',
    );
    expect(sessions.map(s => [s.date, s.repCount, s.reps.map(r => r.legs[0].time).sort()]).sort()).toEqual([
      ['2026-12-02', 1, [1.01]],
      ['2026-12-02', 2, [1.0, 1.02]],
      ['2026-12-02', 2, [1.03, 1.04]],
    ]);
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
        f({ metric: 'FLY10_TIME_RI10', value: 1.1, runId: 'a' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.2, source: 'manual' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.3, source: 'manual' }),
        f({ metric: 'FLY10_TIME_RI10', value: 1.4, source: 'photo' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'b' }),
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
        f({ metric: 'FLY20_TIME', value: 2.0, verified: false }),
        f({ metric: 'FLY10_TIME_RI10', value: 'abc' }),
        f({ metric: 'FLY20_TIME', value: 0 }),
        f({ metric: 'DASH_40YD', value: 5.1 }),
      ],
      'YD',
    );
    expect(sessions).toEqual([]);
  });

  it('reads legacy FLY10_TIME as a single 20 yd run-in fly', () => {
    const [s] = groupFlyDrills([f({ metric: 'FLY10_TIME', value: 1.0 })], 'YD');
    expect(s.reps[0].kind).toBe('fly10');
    expect(s.reps[0].legs[0].runInYd).toBe(20);
    expect(s.reps[0].columns['20-30']?.time).toBe(1.0);
  });

  it('puts a 10 yd run-in fly in the 10-20 column', () => {
    const [s] = groupFlyDrills([f({ metric: 'FLY10_TIME_RI10', value: 1.1 })], 'YD');
    expect(s.reps[0].columns['10-20']?.time).toBe(1.1);
  });

  it('separates yards from meters; the yards Flying 20 is not in the meters view', () => {
    const rows = [f({ metric: 'FLY10_TIME_RI10', value: 1.1 }), f({ metric: 'FLY10M_TIME', value: 1.05 }), ...fly20('a', 2, 1, 1)];
    const yd = groupFlyDrills(rows, 'YD');
    expect(yd.flatMap(s => s.reps).length).toBe(2);
    expect(yd.flatMap(s => s.reps.flatMap(r => r.legs.map(l => l.time)))).not.toContain(1.05);

    const m = groupFlyDrills(rows, 'M');
    expect(m).toHaveLength(1);
    expect(m[0].reps).toHaveLength(1);
    const leg = m[0].reps[0].legs[0];
    expect(leg).toMatchObject({ runInYd: null, from: null, to: null, column: null, time: 1.05 });
    expect(leg.mph).toBeCloseTo(segmentMph(10, 1.05, 'M')!, 10);
    expect(m[0].reps[0]).toMatchObject({ kind: 'fly10', drill: null, other: [] });
  });

  it('returns nothing for empty input', () => {
    expect(groupFlyDrills([], 'YD')).toEqual([]);
  });

  it('keeps the fastest leg and the fastest drill of a re-imported duplicate separately (they may mix imports)', () => {
    const [s] = groupFlyDrills([...fly20('a', 2.05, 1.03, 1.02), ...fly20('a', 2.01, 1.04, 0.99)], 'YD');
    expect(s.repCount).toBe(1);
    expect(s.reps[0].drill!.time).toBe(2.01);
    expect(s.reps[0].legs.map(l => [l.runInYd, l.time])).toEqual([
      [20, 1.03],
      [30, 0.99],
    ]);
  });

  it('floors the lowest rep as % of best: 100 only when equal', () => {
    const pct = (a: number, b: number) =>
      groupFlyDrills([f({ metric: 'FLY10_TIME', value: a, runId: 'a' }), f({ metric: 'FLY10_TIME', value: b, runId: 'b' })], 'YD')[0]
        .lowestPctOfBest;
    expect(pct(1.0, 1.004)).toBe(99);
    // whole percentages must survive float error (0.96 / 1.0 is 95.999... in floating point)
    expect(pct(0.96, 1.0)).toBe(96);
    expect(pct(0.99, 1.1)).toBe(90);
    expect(pct(1.02, 1.36)).toBe(75);
    expect(pct(1.0, 1.0)).toBe(100);
  });

  it('splits one run id seen on two dates into two sessions', () => {
    const sessions = groupFlyDrills(
      [
        f({ metric: 'FLY10_TIME', value: 1.03, runId: 'a', split: true, date: '2026-12-01' }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'a', split: true }),
      ],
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
        f({ metric: 'FLY20_TIME', value: 2.03, runId: 'a' }),
        f({ metric: 'FLY10_TIME_RI30', value: 0.99 }),
        f({ metric: 'FLY10_TIME', value: 1.03, runId: 'a', split: true }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.01 }),
        f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'a', split: true }),
      ],
      'YD',
    );
    expect(s.repCount).toBe(3);
    // row order within a date is server order, not run order: compare the set of reps
    expect(repSet(s.reps)).toEqual(['fly10:-:30@0.99', 'fly10:-:30@1.01', 'fly20:2.03:20@1.03,30@1']);
  });
});

describe('summarizeFlyDrills', () => {
  it('gives the best per run-in over every source (split legs count) and a 20 yd fly tile', () => {
    const rows = [
      ...dec2,
      ...nov18,
      ...fly20('z', 2.1, 1.06, 1.04, '2026-10-01'),
      f({ metric: 'FLY10_TIME_RI10', value: 1.15, date: '2026-10-09', source: 'manual' }),
      f({ metric: 'FLY10_TIME_RI30', value: 0.99, date: '2026-11-04', source: 'photo' }),
    ];
    const s = summarizeFlyDrills(rows, 'YD')!;
    expect(s.tiles.map(t => [t.kind, t.runInYd])).toEqual([
      ['runIn', 5],
      ['runIn', 10],
      ['runIn', 15],
      ['runIn', 20],
      ['runIn', 30],
      ['fly20', null],
    ]);

    const ri10 = s.tiles.find(t => t.runInYd === 10)!;
    expect(ri10).toMatchObject({ bestTime: 1.15, prDate: '2026-10-09', runCount: 1, trendMph: null });

    // split legs of both Flying 20 runs count toward the 20 yd run-in tile
    const ri20 = s.tiles.find(t => t.runInYd === 20)!;
    expect(ri20).toMatchObject({ bestTime: 1.03, prDate: '2026-12-02', runCount: 2 });
    expect(ri20.trendMph).toBeCloseTo(fly10ToMph(1.03) - fly10ToMph(1.06), 10);

    // 30 yd: two Flying 20 legs, two device singles, one photo; tie on 0.99 -> earliest date is the PR
    const ri30 = s.tiles.find(t => t.runInYd === 30)!;
    expect(ri30).toMatchObject({ bestTime: 0.99, prDate: '2026-11-04', runCount: 5 });
    expect(ri30.trendMph).toBeCloseTo(fly10ToMph(0.99) - fly10ToMph(1.04), 10);

    const f20 = s.tiles.find(t => t.kind === 'fly20')!;
    expect(f20).toMatchObject({ bestTime: 2.03, prDate: '2026-12-02', runCount: 2 });
    expect(f20.bestMph).toBeCloseTo(segmentMph(20, 2.03, 'YD')!, 10);
    expect(f20.trendMph).toBeCloseTo(segmentMph(20, 2.03, 'YD')! - segmentMph(20, 2.1, 'YD')!, 10);

    expect(s.headline.bestTopMph).toBeCloseTo(fly10ToMph(0.99), 10);
    expect(s.headline.repCount).toBe(8);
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
        ...fly20('a', 1.8, 0.9, 0.9),
      ],
      'M',
    )!;
    expect(s.tiles).toHaveLength(1);
    expect(s.tiles[0]).toMatchObject({ kind: 'fly10m', runInYd: null, bestTime: 1.0, prDate: '2026-11-01', runCount: 2 });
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

  it('still shows a drill-only athlete: a 20 yd fly tile, no Top mph', () => {
    const s = summarizeFlyDrills([f({ metric: 'FLY20_TIME', value: 2.1, runId: 'a' })], 'YD')!;
    expect(s.tiles.map(t => t.kind)).toEqual(['fly20']);
    expect(s.headline).toEqual({ bestTopMph: null, repCount: 1 });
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

describe('bestTopMph', () => {
  const run = (key: string, date: string, intervals: { from: number; to: number; time: number }[], over: Partial<SprintRun> = {}): SprintRun => ({
    key, date, unit: 'YD', finalDistance: 40, hasFinal: true, gates: [], intervals, pooled: false, ...over,
  });

  it('is the fastest Top 10 mph of the runs, with its date', () => {
    const top = bestTopMph([
      run('b', '2026-03-01', [{ from: 10, to: 20, time: 1.2 }]),
      run('a', '2026-01-01', [{ from: 0, to: 10, time: 0.9 }, { from: 20, to: 30, time: 1.1 }]),
    ]);
    expect(top).toEqual({ mph: expect.closeTo(fly10ToMph(1.1), 10), date: '2026-01-01' });
  });

  it('keeps the older run on a tie, whatever the input order', () => {
    const same = [{ from: 10, to: 20, time: 1.1 }];
    expect(bestTopMph([run('b', '2026-03-01', same), run('a', '2026-01-01', same)])?.date).toBe('2026-01-01');
    expect(bestTopMph([run('a', '2026-01-01', same), run('b', '2026-03-01', same)])?.date).toBe('2026-01-01');
  });

  it('is stable on a tie on the same date', () => {
    const same = [{ from: 10, to: 20, time: 1.1 }];
    const top = bestTopMph([run('a', '2026-01-01', same), run('b', '2026-01-01', same)]);
    expect(top).toEqual({ mph: expect.closeTo(fly10ToMph(1.1), 10), date: '2026-01-01' });
  });

  it('is null when no run has a 10-wide segment after the start', () => {
    expect(bestTopMph([run('a', '2026-01-01', [{ from: 0, to: 10, time: 1.8 }])])).toBeNull();
    expect(bestTopMph([])).toBeNull();
  });

  it('uses meters for meters runs', () => {
    expect(bestTopMph([run('a', '2026-01-01', [{ from: 10, to: 20, time: 1 }], { unit: 'M' })])?.mph).toBeCloseTo(22.3694, 4);
  });
});

describe('bestFlyColumnKeys', () => {
  const sessionsOf = (rows: FlyRunMeasurement[], unit: 'YD' | 'M' = 'YD') => groupFlyDrills(rows, unit);
  const cellKey = (sessions: ReturnType<typeof sessionsOf>, runId: string, column: string) => {
    for (const s of sessions) for (const r of s.reps) if (r.runId === runId) return `${s.key}/${r.key}|${column}`;
    throw new Error(`no rep ${runId}`);
  };
  const manualKey = (sessions: ReturnType<typeof sessionsOf>, column: string) => {
    const s = sessions.find(x => x.source === 'manual')!;
    return `${s.key}/${s.reps[0].key}|${column}`;
  };

  const timeKeys = (sessions: ReturnType<typeof sessionsOf>) =>
    new Set([...bestFlyColumnKeys(sessions)].filter(k => !k.endsWith('|mph')));

  // 20-30: a 1.03, z 1.05   30-40: a 1.00, b 0.99, c 1.01, z 1.02
  const base = [...dec2, ...fly20('z', 2.1, 1.05, 1.02, '2026-11-01')];

  it('marks the fastest leg in each segment column; a Flying 20 split and a single fly share a column', () => {
    const sessions = sessionsOf(base);
    expect(timeKeys(sessions)).toEqual(new Set([cellKey(sessions, 'a', '20-30'), cellKey(sessions, 'b', '30-40')]));
  });

  it('marks every tied leg', () => {
    const rows = [
      f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'p' }),
      f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'q', date: '2026-11-01' }),
    ];
    const sessions = sessionsOf(rows);
    expect(timeKeys(sessions)).toEqual(new Set([cellKey(sessions, 'p', '30-40'), cellKey(sessions, 'q', '30-40')]));
  });

  it('marks a lone leg and ignores Other run-in legs', () => {
    const rows = [
      f({ metric: 'FLY10_TIME_RI30', value: 1.0, runId: 'p' }),
      f({ metric: 'FLY10_TIME_RI5', value: 1.1, runId: 'q' }),
      f({ metric: 'FLY10_TIME_RI5', value: 1.2, runId: 'r', date: '2026-11-01' }),
    ];
    const sessions = sessionsOf(rows);
    expect(timeKeys(sessions)).toEqual(new Set([cellKey(sessions, 'p', '30-40')]));
  });

  it('counts typed-in (manual) flies: they are laser-timed, so they can hold the best and fill a column', () => {
    // Only manual flies in the column (laser-timed, hand-entered): still starred
    const manualOnly = sessionsOf([
      f({ metric: 'FLY10_TIME', value: 1.15, source: 'manual', date: '2026-11-01' }),
      f({ metric: 'FLY10_TIME', value: 1.13, source: 'manual', date: '2026-12-19' }),
    ]);
    expect(timeKeys(manualOnly).size).toBe(1);

    const sessions = sessionsOf([...base, f({ metric: 'FLY10_TIME_RI30', value: 0.8, source: 'manual', date: '2026-12-05' })]);
    const keys = bestFlyColumnKeys(sessions);
    expect(keys.has(manualKey(sessions, '30-40'))).toBe(true);
    expect(keys.has(cellKey(sessions, 'b', '30-40'))).toBe(false);
  });

  it('counts a photo fly, which is a picture of the device screen', () => {
    const sessions = sessionsOf([...base, f({ metric: 'FLY10_TIME_RI30', value: 0.95, source: 'photo', date: '2026-12-05' })]);
    const photo = sessions.find(s => s.source === 'photo')!;
    expect(bestFlyColumnKeys(sessions).has(`${photo.key}/${photo.reps[0].key}|30-40`)).toBe(true);
  });

  it('marks the best Top mph in yards and meters', () => {
    const rows = [f({ metric: 'FLY10M_TIME', value: 1.0, runId: 'p' }), f({ metric: 'FLY10M_TIME', value: 0.9, runId: 'q', date: '2026-11-01' })];
    const sessions = sessionsOf(rows, 'M');
    expect(bestFlyColumnKeys(sessions)).toEqual(new Set([cellKey(sessions, 'q', 'mph')]));
    const yards = sessionsOf(base);
    expect([...bestFlyColumnKeys(yards)].filter(k => k.endsWith('|mph'))).toEqual([cellKey(yards, 'b', 'mph')]);
  });
});
