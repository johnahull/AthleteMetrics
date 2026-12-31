import { describe, expect, it } from 'vitest';
import type { ComparisonAthlete, ComparisonRow } from '@shared/run-comparison';
import { dashDistances, racePoints, median, quadrant, gapAt, flyBoardRows, flyRunIns, comparableRuns, compareWarnings, defaultRuns, markColumn, sharedSegments, segmentTime } from '../run-comparison';

const row = (metric: string, value: string, date: string, runId: string | null, extra: Partial<ComparisonRow> = {}): ComparisonRow => ({
  metric, value, date, isVerified: true, organizationId: 'o', importBatchId: null, notes: null,
  calculationMetadata: runId ? { runId, ...(metric === 'DASH_40YD' ? {} : { formula: 'direct_import_split', parentMetric: 'DASH_40YD' }) } : null,
  source: 'device', runIndex: null, runAt: null, age: 15, ...extra,
});
const run = (runId: string, date: string, gates: Record<number, string>, extra: Partial<ComparisonRow> = {}) =>
  Object.entries(gates).map(([d, v]) => row(`DASH_${d}YD`, v, date, runId, extra));
const athlete = (id: string, rows: ComparisonRow[]): ComparisonAthlete => ({ id, name: id, gender: null, rows });

describe('comparableRuns', () => {
  it('keeps two athletes of one legacy import batch apart, with unique ids', () => {
    const legacy = (value: string) => [row('DASH_40YD', value, '2026-11-01', null, { importBatchId: 'b' })];
    const [a] = comparableRuns(athlete('a', legacy('5.000')), 'YD');
    const [b] = comparableRuns(athlete('b', legacy('5.100')), 'YD');
    expect(a.id).not.toBe(b.id);
    expect([a.gates[0].time, b.gates[0].time]).toEqual([5, 5.1]);
  });

  it('leaves out typed rows with no run, and the other unit', () => {
    const rows = [row('DASH_40YD', '5.000', '2026-11-01', null), ...run('r', '2026-11-02', { 40: '5.1' })];
    expect(comparableRuns(athlete('a', rows), 'YD')).toHaveLength(1);
    expect(comparableRuns(athlete('a', rows), 'M')).toHaveLength(0);
  });
});

describe('defaultRuns', () => {
  const runsOf = (id: string, ...rows: ComparisonRow[][]) => comparableRuns(athlete(id, rows.flat()), 'YD');

  it('takes the best on the latest shared date, not an older personal best', () => {
    const a = runsOf('a', run('a1', '2026-10-01', { 40: '4.8' }), run('a2', '2026-12-01', { 40: '5.0' }));
    const b = runsOf('b', run('b1', '2026-12-01', { 40: '5.2' }));
    expect(defaultRuns([a, b], '2026-12-31', 365).get('a')!.date).toBe('2026-12-01');
  });

  it('takes each best in range with no shared date, and prefers a timed run over a typed one', () => {
    const a = runsOf('a', run('a1', '2026-12-01', { 40: '5.0' }), run('a2', '2026-12-02', { 40: '4.5' }, { source: 'manual' }));
    const b = runsOf('b', run('b1', '2026-06-01', { 40: '5.2' }));
    const picked = defaultRuns([a, b], '2026-12-31', 90);
    expect(picked.get('a')!.date).toBe('2026-12-01');
    expect(picked.has('b')).toBe(false);
    expect(defaultRuns([a, b], '2026-12-31', 365).get('b')!.date).toBe('2026-06-01');
  });
});

describe('markColumn', () => {
  it('marks a clear winner, calls near times too close, and marks nothing alone or over 5', () => {
    expect(markColumn([1.7, 1.8, undefined], 10)).toEqual(['fastest', null, null]);
    expect(markColumn([1.7, 1.75, 1.8], 10)).toEqual(['close', 'close', null]);
    expect(markColumn([1.7, undefined], 10)).toEqual([null, null]);
    expect(markColumn([1.0, 1.2], 5)).toEqual([null, null]);
  });
});

describe('segments', () => {
  it('spans only the gates every run has', () => {
    const [a] = comparableRuns(athlete('a', run('a', '2026-12-01', { 10: '1.8', 20: '3.0', 40: '5.0' })), 'YD');
    const [b] = comparableRuns(athlete('b', run('b', '2026-12-01', { 20: '3.1', 40: '5.2' })), 'YD');
    const segments = sharedSegments([a, b]);
    expect(segments).toEqual([{ from: 0, to: 20 }, { from: 20, to: 40 }]);
    expect(segments.map(s => segmentTime(a, s))).toEqual([3, 2]);
  });
});

describe('compareWarnings', () => {
  it('always warns about the start, and flags date, age and sex differences', () => {
    const [a] = comparableRuns(athlete('a', run('a', '2026-12-01', { 40: '5.0' })), 'YD');
    const [b] = comparableRuns(athlete('b', run('b', '2026-11-01', { 40: '5.2' }, { age: 19 })), 'YD');
    const text = compareWarnings([a, b], ['Female', 'Male']).join(' ');
    expect(text).toMatch(/Start stance.*different sessions.*2 years.*both sexes/);
  });
});

describe('flyBoardRows', () => {
  const fly = (value: string, runId: string | null, extra: Partial<ComparisonRow> = {}) => row('FLY10_TIME', value, '2026-12-01', runId, extra);

  it('groups typed flies of one day, keeps run-ins apart and needs 3 reps for a spread', () => {
    const a = athlete('a', [
      fly('1.000', null, { source: 'manual' }), fly('1.050', null, { source: 'manual' }),
      row('FLY10_TIME_RI10', '1.200', '2026-12-01', null),
    ]);
    const [only] = flyBoardRows([a], 'YD', 20);
    expect(only).toMatchObject({ reps: [1, 1.05], spread: null, ordered: false, typed: true });
    expect(flyRunIns([a], 'YD')).toEqual([20, 10]);
    expect(flyRunIns([a], 'M')).toEqual([]);
  });

  it('orders reps by time of day when every rep has one, and ranks athletes by best', () => {
    const a = athlete('a', [fly('1.100', 'r1', { runAt: '2026-12-01T10:00:00' }), fly('1.000', 'r2', { runAt: '2026-12-01T10:05:00' }), fly('1.050', 'r3', { runAt: '2026-12-01T10:02:00' })]);
    const b = athlete('b', [fly('0.990', 'r4')]);
    const rows = flyBoardRows([a, b], 'YD', 20);
    expect(rows.map(r => r.id)).toEqual(['b', 'a']);
    expect(rows[1]).toMatchObject({ reps: [1.1, 1.05, 1.0], ordered: true });
    expect(rows[1].spread).toBeCloseTo(10);
  });
});

describe('gapAt', () => {
  it('is positive when ahead, and can start at a later gate', () => {
    const [a] = comparableRuns(athlete('a', run('a', '2026-12-01', { 10: '1.7', 40: '5.1' })), 'YD');
    const [ref] = comparableRuns(athlete('r', run('r', '2026-12-01', { 10: '1.8', 40: '5.0' })), 'YD');
    expect(gapAt(a, ref, 10)).toBeCloseTo(0.1);
    expect(gapAt(a, ref, 40)).toBeCloseTo(-0.1);
    expect(gapAt(a, ref, 40, 10)).toBeCloseTo(-0.2);
    expect(gapAt(a, ref, 20)).toBeUndefined();
  });
});

describe('scatter medians', () => {
  it('takes the middle and makes no call inside the timing error', () => {
    expect(median([1, 3, 2])).toBe(2);
    expect(median([1, 2])).toBe(1.5);
    expect(quadrant(1.7, 1.2, 1.8, 1.1)).toBe('Faster start, lower top speed');
    expect(quadrant(1.77, 1.2, 1.8, 1.1)).toBeNull();
  });
});

describe('racePoints', () => {
  it('places gates by distance, from the chosen start', () => {
    const [a] = comparableRuns(athlete('a', run('a', '2026-12-01', { 10: '1.8', 20: '3.0', 40: '5.0' })), 'YD');
    expect(racePoints(a).map(p => [p.time, p.percent])).toEqual([[0, 0], [1.8, 25], [3, 50], [5, 100]]);
    expect(racePoints(a, 10).map(p => p.time)).toEqual([0, 1.2, 3.2]);
  });
});

describe('run source without a run id', () => {
  it('comes from the run\'s own batch, not from a device run of the same day', () => {
    const rows = [
      row('DASH_40YD', '5.000', '2026-12-01', null, { importBatchId: 'typed', source: 'manual' }),
      row('DASH_40YD', '5.100', '2026-12-01', null, { importBatchId: 'timed' }),
    ];
    expect(comparableRuns(athlete('a', rows), 'YD').map(r => [r.gates[0].time, r.source]).sort()).toEqual([[5, 'manual'], [5.1, 'device']]);
  });
});

describe('dashDistances', () => {
  it('puts the distance most athletes ran recently before the one run most often', () => {
    const a = comparableRuns(athlete('a', [...run('a1', '2026-12-01', { 40: '5.0' }), ...run('a2', '2026-12-02', { 40: '5.0' }), row('DASH_30YD', '4.0', '2026-12-03', null, { calculationMetadata: { runId: 'a3' } })]), 'YD');
    const b = comparableRuns(athlete('b', [row('DASH_30YD', '4.1', '2026-12-01', null, { calculationMetadata: { runId: 'b1' } })]), 'YD');
    expect(dashDistances([...a, ...b], '2026-10-01')).toEqual([30, 40]);
  });
});
