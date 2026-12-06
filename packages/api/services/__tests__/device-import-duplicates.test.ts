import { describe, it, expect } from 'vitest';
import { groupEarlierRuns, decideDuplicate, YARD_FLY10, type DuplicateDrill } from '../device-import-duplicates';
import { FLY10_YD_BY_START } from '../parsers/dashr-csv-parser';

const A = 'ath-1';
const D = '2026-10-20';
const T9 = '2026-10-20T09:00:00';
const T14 = '2026-10-20T14:00:00';

let nextId = 0;
const row = (metric: string, value: number, meta: Record<string, unknown> | null = null, notes: string | null = null) => ({
  id: `r${++nextId}`, userId: A, date: D, metric, value: String(value), calculationMetadata: meta, notes,
});
const drillRow = (metric: string, value: number, runAt?: string) => row(metric, value, runAt ? { runAt } : null);
// A derived row as the commit stores it: derivedFrom, no runAt
const derivedRow = (metric: string, value: number, source = 'DASH_40YD splits') => row(metric, value, { derivedFrom: source });
const splitRow = (parent: string, metric: string, value: number, runAt?: string) =>
  row(metric, value, { parentMetric: parent, ...(runAt ? { runAt } : {}) });

const lowerIsBetter = () => false;
const higherIsBetter = () => true;

const decide = (
  rows: ReturnType<typeof row>[],
  drill: DuplicateDrill,
  strategy: 'skip' | 'replace',
  state = { earlierByRun: groupEarlierRuns(rows), consumedKeys: new Set<string>() },
  higher = lowerIsBetter,
) => ({ decision: decideDuplicate({ ...state, athleteId: A, date: D, drill, strategy, higherIsBetter: higher }), state });

describe('groupEarlierRuns', () => {
  it('keys drill rows by their metric and runAt, split rows by their parent drill', () => {
    const rows = [drillRow('DASH_30YD', 4.5, T9), splitRow('DASH_30YD', 'DASH_10YD', 1.8, T9)];
    const runs = groupEarlierRuns(rows);
    expect([...runs.keys()]).toEqual([`${A}|${D}|DASH_30YD|${T9}`]);
    expect(runs.get(`${A}|${D}|DASH_30YD|${T9}`)).toEqual({ ids: [rows[0].id, rows[1].id], drillValues: [4.5] });
  });

  it('falls back to the "Split from X" notes and puts rows without runAt in the legacy bucket', () => {
    const runs = groupEarlierRuns([
      drillRow('DASH_30YD', 4.4),
      row('DASH_10YD', 1.9, null, 'Split from DASH_30YD — imported from old.csv'),
    ]);
    const legacy = runs.get(`${A}|${D}|DASH_30YD|`)!;
    expect(legacy.ids).toHaveLength(2);
    expect(legacy.drillValues).toEqual([4.4]);
  });
});

describe('decideDuplicate: a run', () => {
  const run9: DuplicateDrill = { metric: 'DASH_30YD', value: 4.5, runAt: T9, splits: [{}] };
  const earlier9 = () => [drillRow('DASH_30YD', 4.5, T9), splitRow('DASH_30YD', 'DASH_10YD', 1.8, T9)];

  it('with no earlier row is inserted', () => {
    expect(decide([], run9, 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('skip: an earlier row of the same run time skips the drill row and every split', () => {
    expect(decide(earlier9(), run9, 'skip').decision).toEqual({ kind: 'skip', skipped: 2 });
  });

  it('replace: deletes exactly the rows of the same run time and consumes the key', () => {
    const rows = [...earlier9(), drillRow('DASH_30YD', 4.4, T14)];
    const { decision, state } = decide(rows, run9, 'replace');
    expect(decision).toEqual({ kind: 'insert', deleteIds: [rows[0].id, rows[1].id] });
    expect(state.earlierByRun.has(`${A}|${D}|DASH_30YD|${T14}`)).toBe(true);
    expect(state.consumedKeys.has(`${A}|${D}|DASH_30YD|${T9}`)).toBe(true);
  });

  it('replace: a second run with a consumed key is inserted without deleting', () => {
    const { state } = decide(earlier9(), run9, 'replace');
    expect(decide([], { ...run9, value: 4.6 }, 'replace', state).decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('a different run time does not match a timestamped run of the same drill', () => {
    expect(decide(earlier9(), { ...run9, runAt: T14 }, 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('another drill on the same date does not match', () => {
    expect(decide(earlier9(), { ...run9, metric: 'DASH_20YD' }, 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });
});

describe('decideDuplicate: a yard fly whose code changed (Start Distance corrected)', () => {
  // A 20 yd fly zone imported with Start 20 (FLY10_TIME + RI30), then re-imported with Start 10 (RI10 + FLY10_TIME)
  const earlier = () => [drillRow('FLY10_TIME', 1.12, T9), drillRow('FLY10_TIME_RI30', 1.08, T9)];
  const leg1: DuplicateDrill = { metric: 'FLY10_TIME_RI10', value: 1.12, runAt: T9 };
  const leg2: DuplicateDrill = { metric: 'FLY10_TIME', value: 1.08, runAt: T9 };

  it('replace: the first leg deletes every earlier yard fly row of the run time, the second is inserted', () => {
    const rows = earlier();
    const first = decide(rows, leg1, 'replace');
    expect(first.decision).toEqual({ kind: 'insert', deleteIds: [rows[0].id, rows[1].id] });
    expect(decide([], leg2, 'replace', first.state).decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('skip: both legs are skipped as the same run', () => {
    const first = decide(earlier(), leg1, 'skip');
    expect(first.decision).toEqual({ kind: 'skip', skipped: 1 });
    expect(decide([], leg2, 'skip', first.state).decision).toEqual({ kind: 'skip', skipped: 1 });
  });

  it('does not match a yard fly of another run time, a meter fly or a dash of the same run time', () => {
    const rows = [drillRow('FLY10_TIME', 1.12, T14), drillRow('FLY10M_TIME', 1.2, T9), drillRow('DASH_20YD', 2.9, T9)];
    expect(decide(rows, leg1, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });
});

describe('decideDuplicate: a Flying 20 run (FLY20_TIME + FLY10_TIME / FLY10_TIME_RI30 splits)', () => {
  const run: DuplicateDrill = { metric: 'FLY20_TIME', value: 2.2, runAt: T9, splits: [{}, {}] };
  // #831 stored the same run as two FLY10 drill rows
  const oldPair = () => [drillRow('FLY10_TIME', 1.12, T9), drillRow('FLY10_TIME_RI30', 1.08, T9)];
  const fly20Run = (runAt = T9) => [
    drillRow('FLY20_TIME', 2.2, runAt),
    splitRow('FLY20_TIME', 'FLY10_TIME', 1.12, runAt),
    splitRow('FLY20_TIME', 'FLY10_TIME_RI30', 1.08, runAt),
  ];

  it('replace: deletes the old #831 FLY10_TIME + RI30 rows of the same run time', () => {
    const rows = oldPair();
    expect(decide(rows, run, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [rows[0].id, rows[1].id] });
  });

  it('replace: deletes an earlier FLY20_TIME run and its splits', () => {
    const rows = fly20Run();
    expect(decide(rows, run, 'replace').decision).toEqual({ kind: 'insert', deleteIds: rows.map((r) => r.id) });
  });

  it('skip: skips the run, the drill row and both splits', () => {
    expect(decide(oldPair(), run, 'skip').decision).toEqual({ kind: 'skip', skipped: 3 });
    expect(decide(fly20Run(), run, 'skip').decision).toEqual({ kind: 'skip', skipped: 3 });
  });

  it('another run time matches nothing', () => {
    expect(decide([...oldPair(), ...fly20Run()], { ...run, runAt: T14 }, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });
});

describe('decideDuplicate: a Flying 20 run over #831 rows stored without a runAt', () => {
  // #831 committed a file as it was parsed: per row a FLY10_TIME drill row and, for a Flying 20, the
  // FLY10_TIME_RI30 drill row right after it; each drill row its own runId, runIndex counted per code in file
  // order, calculatedAt the time of its insert, no runAt (unpadded DashR date)
  type FileRow = ['fly10', number] | ['fly20', number, number];
  let clock = Date.parse('2026-12-03T20:00:00.000Z');
  const file831 = (rows: FileRow[], batch = 'b831', tick = 5) => {
    const counts: Record<string, number> = {};
    const out: ReturnType<typeof row>[] = [];
    const insert = (metric: string, value: number) => {
      const runIndex = counts[metric] = (counts[metric] ?? -1) + 1;
      clock += tick;
      out.push({
        ...row(metric, value, { formula: 'direct_import', runId: `run-${++nextId}`, runIndex, calculatedAt: new Date(clock).toISOString() }),
        importBatchId: batch,
      });
    };
    for (const r of rows) {
      insert('FLY10_TIME', r[1]);
      if (r[0] === 'fly20') insert('FLY10_TIME_RI30', parseFloat((r[2] - r[1]).toFixed(3)));
    }
    return out;
  };
  const run = (final: number, split: number, runAt = T9): DuplicateDrill => ({
    metric: 'FLY20_TIME', value: final, runAt,
    splits: [{ metric: 'FLY10_TIME', value: split }, { metric: 'FLY10_TIME_RI30', value: parseFloat((final - split).toFixed(3)) }],
  });
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  const events5 = () => file831([['fly20', 1.12, 2.2], ['fly20', 1.12, 2.22], ['fly20', 1.17, 2.27]]);

  it('replace: deletes the old pair whose values equal the run\'s splits', () => {
    const rows = file831([['fly20', 1.12, 2.2]]);
    expect(decide(rows, run(2.2, 1.12), 'replace').decision).toEqual({ kind: 'insert', deleteIds: ids(rows) });
  });

  it('skip: skips the run (drill + 2 splits)', () => {
    expect(decide(file831([['fly20', 1.12, 2.2]]), run(2.2, 1.12), 'skip').decision).toEqual({ kind: 'skip', skipped: 3 });
  });

  it('old rows with other values are another session: inserted, nothing deleted', () => {
    for (const strategy of ['skip', 'replace'] as const) {
      expect(decide(file831([['fly20', 1.3, 2.5]]), run(2.2, 1.12), strategy).decision).toEqual({ kind: 'insert', deleteIds: [] });
    }
  });

  it('Events (5).csv re-imported with replace: each run deletes its own old pair', () => {
    const rows = events5();
    const state = { earlierByRun: groupEarlierRuns(rows), consumedKeys: new Set<string>() };
    [run(2.2, 1.12), run(2.22, 1.12, T14), run(2.27, 1.17, T14)].forEach((r, i) => {
      expect(decide([], r, 'replace', state).decision).toEqual({ kind: 'insert', deleteIds: ids(rows.slice(2 * i, 2 * i + 2)) });
    });
  });

  it('Events (5).csv re-imported with skip: all 3 runs are skipped', () => {
    const state = { earlierByRun: groupEarlierRuns(events5()), consumedKeys: new Set<string>() };
    for (const r of [run(2.2, 1.12), run(2.22, 1.12, T14), run(2.27, 1.17, T14)]) {
      expect(decide([], r, 'skip', state).decision).toEqual({ kind: 'skip', skipped: 3 });
    }
  });

  it('both legs must match one old run: an RI30 leg alone (1.1 repeats) or legs of two runs do not', () => {
    const mixed = file831([['fly20', 1.12, 2.2], ['fly20', 1.17, 2.27]]); // 1.12 and 1.10 exist, never in one run
    for (const strategy of ['skip', 'replace'] as const) {
      expect(decide(events5(), run(2.25, 1.15), strategy).decision).toEqual({ kind: 'insert', deleteIds: [] });
      expect(decide(mixed, run(2.22, 1.12), strategy).decision).toEqual({ kind: 'insert', deleteIds: [] });
    }
  });

  it('a standalone Flying 10 first in the file (leg indices shifted) is never paired; the real pair is', () => {
    const rows = file831([['fly10', 1.12], ['fly20', 1.12, 2.2]]); // S (FLY10 #0), A (FLY10 #1, RI30 #0)
    expect(decide(rows, run(2.2, 1.12), 'replace').decision).toEqual({ kind: 'insert', deleteIds: ids(rows.slice(1)) });
  });

  it('S/A/B: re-importing A deletes only A\'s two rows, never the standalone Flying 10', () => {
    // S = FLY10 1.12 (#0); A = 1.12 / 1.08 (FLY10 #1, RI30 #0); B = 1.15 / 1.08 (FLY10 #2, RI30 #1)
    const rows = file831([['fly10', 1.12], ['fly20', 1.12, 2.2], ['fly20', 1.15, 2.23]]);
    expect(decide(rows, run(2.2, 1.12), 'replace').decision).toEqual({ kind: 'insert', deleteIds: ids(rows.slice(1, 3)) });
    expect(decide(rows, run(2.23, 1.15), 'replace').decision).toEqual({ kind: 'insert', deleteIds: ids(rows.slice(3, 5)) });
  });

  it('never pairs legs across import batches', () => {
    const rows = [...file831([['fly10', 1.12]], 'b1'), ...file831([['fly10', 1.08]], 'b2')]
      .map((r, i) => (i === 1 ? { ...r, metric: 'FLY10_TIME_RI30' } : r));
    expect(decide(rows, run(2.2, 1.12), 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('legs whose insert times tie with another row are not paired (order unknown)', () => {
    const rows = file831([['fly10', 1.12], ['fly20', 1.12, 2.2]], 'b831', 0);
    for (const strategy of ['skip', 'replace'] as const) {
      expect(decide(rows, run(2.2, 1.12), strategy).decision).toEqual({ kind: 'insert', deleteIds: [] });
    }
  });

  it('a derived FLY10_TIME never deletes them', () => {
    const rows = file831([['fly20', 1.2, 2.3]]);
    const drill: DuplicateDrill = { metric: 'FLY10_TIME', value: 1.1, derivedFrom: 'DASH_40YD splits' };
    expect(decide(rows, drill, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
    expect(decide(rows, { ...drill, value: 1.3 }, 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('a derived FLY20_TIME never deletes them', () => {
    const drill: DuplicateDrill = { metric: 'FLY20_TIME', value: 2.2, derivedFrom: 'DASH_40YD splits' };
    expect(decide(file831([['fly20', 1.12, 2.2]]), drill, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('a row with a runIndex but no runId stays in the legacy bucket (never shares a run bucket across files)', () => {
    const a = row('DASH_30YD', 4.4, { runIndex: 0 });
    const b = row('DASH_30YD', 4.6, { runIndex: 0 });
    expect(groupEarlierRuns([a, b]).get(`${A}|${D}|DASH_30YD|`)?.ids).toEqual([a.id, b.id]);
    expect([...groupEarlierRuns([a, b]).keys()]).toEqual([`${A}|${D}|DASH_30YD|`]);
  });
});

describe('decideDuplicate: legacy rows (no runAt)', () => {
  const legacy = () => [drillRow('DASH_30YD', 4.4), row('DASH_10YD', 1.9, null, 'Split from DASH_30YD — x')];

  it('match a new run with the same value (rounded to 3 decimals): skip skips it', () => {
    expect(decide(legacy(), { metric: 'DASH_30YD', value: 4.4004, runAt: T9 }, 'skip').decision).toEqual({ kind: 'skip', skipped: 1 });
  });

  it('with the same value: replace deletes the whole legacy group once', () => {
    const rows = legacy();
    const { decision, state } = decide(rows, { metric: 'DASH_30YD', value: 4.4, runAt: T9 }, 'replace');
    expect(decision).toEqual({ kind: 'insert', deleteIds: rows.map((r) => r.id) });
    expect(decide([], { metric: 'DASH_30YD', value: 4.4, runAt: T14 }, 'replace', state).decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('runs written since every run is kept but without a runAt (unpadded date): only the run with the value matches', () => {
    const run0 = [row('DASH_30YD', 4.4, { runId: 'a', runIndex: 0 }), row('DASH_10YD', 1.9, { runId: 'a', runIndex: 0, parentMetric: 'DASH_30YD' })];
    const run1 = [row('DASH_30YD', 4.6, { runId: 'b', runIndex: 1 })];
    const rows = [...run0, ...run1];
    expect(decide(rows, { metric: 'DASH_30YD', value: 4.4, runAt: T9 }, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [run0[0].id, run0[1].id] });
    expect(decide(rows, { metric: 'DASH_30YD', value: 4.6, runAt: T9 }, 'skip').decision).toEqual({ kind: 'skip', skipped: 1 });
    expect(decide(rows, { metric: 'DASH_30YD', value: 4.9, runAt: T9 }, 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('with a different value are another session: the run is inserted under skip and replace', () => {
    for (const strategy of ['skip', 'replace'] as const) {
      expect(decide(legacy(), { metric: 'DASH_30YD', value: 4.9, runAt: T9 }, strategy).decision).toEqual({ kind: 'insert', deleteIds: [] });
    }
  });

  it('are not used when the run time has its own earlier rows', () => {
    const rows = [...legacy(), drillRow('DASH_30YD', 4.5, T9)];
    const { decision } = decide(rows, { metric: 'DASH_30YD', value: 4.4, runAt: T9 }, 'replace');
    expect(decision).toEqual({ kind: 'insert', deleteIds: [rows[2].id] });
  });

  it('a run without runAt uses only the legacy value rule, never timestamped runs', () => {
    const timestamped = [drillRow('DASH_30YD', 4.5, T9)];
    expect(decide(timestamped, { metric: 'DASH_30YD', value: 4.5 }, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
    expect(decide([drillRow('DASH_30YD', 4.5)], { metric: 'DASH_30YD', value: 4.5 }, 'skip').decision).toEqual({ kind: 'skip', skipped: 1 });
  });
});

describe('decideDuplicate: one value per day (derived fly, RSI)', () => {
  const fly = (value: number): DuplicateDrill => ({ metric: 'FLY10_TIME_RI10', value, derivedFrom: 'DASH_30YD splits' });
  // Two earlier derived rows of the day (e.g. two imports)
  const flies = () => [derivedRow('FLY10_TIME_RI10', 1.3), derivedRow('FLY10_TIME_RI10', 1.25, 'DASH_20YD splits')];

  it('skip: a value better than every earlier one is inserted, nothing deleted', () => {
    expect(decide(flies(), fly(1.2), 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('skip: a value not better than every earlier one (or equal) is skipped', () => {
    expect(decide(flies(), fly(1.28), 'skip').decision).toEqual({ kind: 'skip', skipped: 1 });
    expect(decide(flies(), fly(1.25), 'skip').decision).toEqual({ kind: 'skip', skipped: 1 });
  });

  it('replace: an earlier strictly better value is kept', () => {
    expect(decide(flies(), fly(1.28), 'replace').decision).toEqual({ kind: 'skip', skipped: 1 });
  });

  it('replace: an equal or better value replaces every earlier derived row of the code', () => {
    const rows = flies();
    const { decision, state } = decide(rows, fly(1.25), 'replace');
    expect(decision).toEqual({ kind: 'insert', deleteIds: rows.map((r) => r.id) });
    expect(state.earlierByRun.size).toBe(0);
  });

  it('does not match another code whose name starts with the same letters', () => {
    expect(decide([derivedRow('FLY10_TIME_RI10', 1.0)], { ...fly(1.5), metric: 'FLY10_TIME' }, 'skip').decision)
      .toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('RSI follows the rule with the metric direction (higher is better)', () => {
    const rsi = (value: number): DuplicateDrill => ({ metric: 'RSI', value });
    const rows = [drillRow('RSI', 2.0)];
    expect(decide(rows, rsi(2.5), 'skip', undefined, higherIsBetter).decision).toEqual({ kind: 'insert', deleteIds: [] });
    expect(decide(rows, rsi(1.5), 'skip', undefined, higherIsBetter).decision).toEqual({ kind: 'skip', skipped: 1 });
    expect(decide(rows, rsi(1.5), 'replace', undefined, higherIsBetter).decision).toEqual({ kind: 'skip', skipped: 1 });
  });

  it('a derived replace never deletes direct runs or their splits, and is not compared with them', () => {
    const direct = [
      drillRow('FLY20_TIME', 2.1, T9),
      splitRow('FLY20_TIME', 'FLY10_TIME', 1.05, T9),
      splitRow('FLY20_TIME', 'FLY10_TIME_RI30', 1.05, T9),
      drillRow('FLY20_TIME', 2.3, T14),
    ];
    const derived = derivedRow('FLY20_TIME', 2.4);
    const drill: DuplicateDrill = { metric: 'FLY20_TIME', value: 2.35, derivedFrom: 'DASH_40YD splits' };
    // Beats the earlier derived row only: that row alone is replaced, though both direct runs are faster or slower
    expect(decide([...direct, derived], drill, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [derived.id] });
    // No earlier derived row: inserted, nothing deleted
    expect(decide(direct, drill, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [] });
    expect(decide(direct, drill, 'skip').decision).toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('a derived value still counts legacy rows (no runAt, imported before derivedFrom was stored)', () => {
    const legacy = drillRow('FLY20_TIME', 2.0);
    const drill: DuplicateDrill = { metric: 'FLY20_TIME', value: 2.2, derivedFrom: 'DASH_40YD splits' };
    expect(decide([legacy], drill, 'replace').decision).toEqual({ kind: 'skip', skipped: 1 });
    expect(decide([legacy], { ...drill, value: 1.9 }, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [legacy.id] });
  });

  it('a direct run without a runAt never matches a derived row by value', () => {
    expect(decide([derivedRow('FLY20_TIME', 2.2)], { metric: 'FLY20_TIME', value: 2.2 }, 'skip').decision)
      .toEqual({ kind: 'insert', deleteIds: [] });
  });

  it('a derived replace replaces a legacy derived row next to a direct no-runAt run of the code, never the run', () => {
    const legacyDerived = drillRow('FLY10_TIME', 1.3);
    const direct = row('FLY10_TIME', 1.0, { formula: 'direct_import', runId: 'r-direct', runIndex: 0 });
    const drill: DuplicateDrill = { metric: 'FLY10_TIME', value: 1.25, derivedFrom: 'DASH_40YD splits' };
    expect(decide([legacyDerived, direct], drill, 'replace').decision).toEqual({ kind: 'insert', deleteIds: [legacyDerived.id] });
  });

  it('a slower derived replace keeps the faster earlier derived row', () => {
    const rows = [derivedRow('FLY20_TIME', 2.0), drillRow('FLY20_TIME', 2.5, T9)];
    expect(decide(rows, { metric: 'FLY20_TIME', value: 2.2, derivedFrom: 'DASH_40YD splits' }, 'replace').decision)
      .toEqual({ kind: 'skip', skipped: 1 });
  });

  describe('derived TOP_SPEED_MPH (higher is better)', () => {
    const speed = (value: number): DuplicateDrill => ({ metric: 'TOP_SPEED_MPH', value, derivedFrom: 'DASH_60YD splits' });
    const isSpeed = (code: string) => code === 'TOP_SPEED_MPH';

    it('a derived replace never deletes a direct TOP_SPEED_MPH (with a runAt, or a kept run without one)', () => {
      // A direct run as the commit writes it: runId and runIndex, here without a runAt
      const direct = [
        drillRow('TOP_SPEED_MPH', 21.0, T9),
        row('TOP_SPEED_MPH', 17.0, { formula: 'direct_import', runId: 'r-speed', runIndex: 0 }),
      ];
      const derived = derivedRow('TOP_SPEED_MPH', 18.0, 'DASH_40YD splits');
      expect(decide([...direct, derived], speed(19.0), 'replace', undefined, isSpeed).decision)
        .toEqual({ kind: 'insert', deleteIds: [derived.id] });
      expect(decide(direct, speed(19.0), 'replace', undefined, isSpeed).decision).toEqual({ kind: 'insert', deleteIds: [] });
      // A legacy row (no runAt, no runId: imported before derived and direct were told apart) is still replaced
      const legacy = drillRow('TOP_SPEED_MPH', 16.0);
      expect(decide([...direct, legacy], speed(19.0), 'replace', undefined, isSpeed).decision)
        .toEqual({ kind: 'insert', deleteIds: [legacy.id] });
    });

    it('a slower derived replace keeps the faster earlier row; a faster one replaces it', () => {
      const rows = [derivedRow('TOP_SPEED_MPH', 20.0, 'DASH_40YD splits')];
      expect(decide(rows, speed(19.0), 'replace', undefined, isSpeed).decision).toEqual({ kind: 'skip', skipped: 1 });
      expect(decide(rows, speed(21.0), 'replace', undefined, isSpeed).decision).toEqual({ kind: 'insert', deleteIds: [rows[0].id] });
    });
  });

  it('RSI still counts every earlier row of the day, whatever its runAt', () => {
    const rows = [drillRow('RSI', 2.0), drillRow('RSI', 2.1, T9)];
    expect(decide(rows, { metric: 'RSI', value: 2.5 }, 'replace', undefined, higherIsBetter).decision)
      .toEqual({ kind: 'insert', deleteIds: rows.map((r) => r.id) });
  });

  it('a skipped one-per-day row counts its splits like any run', () => {
    expect(decide(flies(), { ...fly(1.28), splits: [{}, {}] }, 'skip').decision).toEqual({ kind: 'skip', skipped: 3 });
  });
});

describe('YARD_FLY10', () => {
  // Every 10 yd yard-fly code the parser can emit comes from FLY10_YD_BY_START
  it('equals the set of yard-fly codes the parser maps', () => {
    expect([...YARD_FLY10].sort()).toEqual(Object.values(FLY10_YD_BY_START).sort());
  });
});
