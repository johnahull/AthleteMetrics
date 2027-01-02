import { describe, it, expect } from 'vitest';
import { reportGrowthLine } from '@shared/result-note-copy';
import { buildMeasurementRows, buildBenchmarkRows, buildStatsRows, buildAchievementRows, groupLabelFor } from '../pdf-metric-rows';

const groups = [
  { group: 'speed', label: 'Speed', codes: ['DASH_10YD', 'DASH_20YD'] },
  { group: 'power', label: 'Power', codes: ['JUMP_CMJ_HOH'] },
  { group: 'body_composition', label: 'Body Composition', codes: ['BODY_WEIGHT'] },
] as any[];
const labels: Record<string, string> = { DASH_10YD: '10 yd', DASH_20YD: '20 yd', JUMP_CMJ_HOH: 'CMJ', BODY_WEIGHT: 'Weight' };
const units: Record<string, string> = { DASH_10YD: 's', DASH_20YD: 's', JUMP_CMJ_HOH: 'in', BODY_WEIGHT: 'lb' };
const durationText = () => null;
const heading = (label: string, colSpan: number) => ({
  content: label,
  colSpan,
  styles: { fontStyle: 'bold', fillColor: [241, 245, 249] },
});

describe('buildMeasurementRows', () => {
  const measurements = { DASH_10YD: 1.7, DASH_20YD: 2.9, JUMP_CMJ_HOH: 20, BODY_WEIGHT: 150 };

  it('inserts a heading row before each group, in group order', () => {
    const rows = buildMeasurementRows({
      measurements, percentiles: { DASH_10YD: 50 }, labels, units, showPercentile: true, durationText, metricGroups: groups,
    });
    expect(rows).toEqual([
      [heading('Speed', 3)],
      ['10 yd', '1.70 s', '50.0'],
      ['20 yd', '2.90 s', 'N/A'],
      [heading('Power', 3)],
      ['CMJ', '20.00 in', 'N/A'],
      [heading('Body Composition', 3)],
      ['Weight', '150.00 lb', 'N/A'],
    ]);
  });

  it('prints a third decimal only when the result has one', () => {
    const rows = buildMeasurementRows({
      measurements: { DASH_10YD: 1.683, DASH_20YD: 2.9 }, percentiles: {}, labels, units, showPercentile: false, durationText,
    });
    expect(rows).toEqual([['10 yd', '1.683 s'], ['20 yd', '2.90 s']]);
  });

  it('uses colSpan 2 without percentiles and skips groups with no data', () => {
    const rows = buildMeasurementRows({
      measurements: { JUMP_CMJ_HOH: 20 }, percentiles: {}, labels, units, showPercentile: false, durationText, metricGroups: groups,
    });
    expect(rows).toEqual([[heading('Power', 2)], ['CMJ', '20.00 in']]);
  });

  it('keeps metrics missing from metricGroups in a trailing group without a heading', () => {
    const rows = buildMeasurementRows({
      measurements: { MYSTERY: 5, JUMP_CMJ_HOH: 20 }, percentiles: {}, labels, units, showPercentile: false,
      durationText, metricGroups: groups,
    });
    expect(rows).toEqual([[heading('Power', 2)], ['CMJ', '20.00 in'], ['MYSTERY', '5.00']]);
  });

  it('falls back to plain entry order without metricGroups', () => {
    const rows = buildMeasurementRows({
      measurements: { JUMP_CMJ_HOH: 20 }, percentiles: {}, labels, units, showPercentile: false, durationText,
    });
    expect(rows).toEqual([['CMJ', '20.00 in']]);
  });

  it('prefers durationText when it returns a value', () => {
    const rows = buildMeasurementRows({
      measurements: { DASH_10YD: 90 }, percentiles: {}, labels, units, showPercentile: false,
      durationText: () => '1:30', metricGroups: groups,
    });
    expect(rows[1]).toEqual(['10 yd', '1:30']);
  });
});

describe('buildMeasurementRows unranked metrics', () => {
  it('prints a dash, not N/A, in the percentile column of an unranked (tracking) metric', () => {
    const rows = buildMeasurementRows({
      measurements: { BODY_WEIGHT: 150, JUMP_CMJ_HOH: 20 }, percentiles: {}, labels, units, showPercentile: true,
      durationText, unranked: ['BODY_WEIGHT'],
    });
    expect(rows).toEqual([['Weight', '150.00 lb', '-'], ['CMJ', '20.00 in', 'N/A']]);
  });
});

describe('buildBenchmarkRows', () => {
  const tier = (name: string, order: number, color: string) => ({
    tierName: name, tierOrder: order, tierColor: color, benchmarkName: 'B', athleteValue: 2, isBestTier: true,
  });
  const single = { benchmarkName: 'Bench', benchmarkValue: 3, athleteValue: 2, meetsOrExceeds: true };
  const benchmarkComparisons = {
    BODY_WEIGHT: [single],
    JUMP_CMJ_HOH: [tier('Elite', 1, 'green'), single],
    DASH_10YD: [tier('Varsity', 2, 'blue')],
  };

  it('prints no Yes/No verdict for a metric marked not representative', () => {
    const { singleRows } = buildBenchmarkRows({ benchmarkComparisons: { BODY_WEIGHT: [single] }, labels, units, durationText, hidden: new Set(['BODY_WEIGHT']) });
    expect((singleRows[0] as any[])[4]).toBe('-');
  });

  it('groups tier and single rows with headings and aligned color array', () => {
    const { tierRows, tierColors, singleRows } = buildBenchmarkRows({
      benchmarkComparisons, labels, units, durationText, metricGroups: groups,
    });
    expect(tierRows).toHaveLength(4);
    expect(tierRows[0]).toEqual([heading('Speed', 4)]);
    expect((tierRows[1] as any[])[0]).toBe('10 yd');
    expect(tierRows[2]).toEqual([heading('Power', 4)]);
    expect(tierColors).toEqual([null, 'blue', null, 'green']);

    expect(singleRows.map((r) => (r.length === 1 ? (r[0] as any).content : r[0]))).toEqual([
      'Power', 'CMJ', 'Body Composition', 'Weight',
    ]);
    expect(singleRows[0]).toEqual([heading('Power', 5)]);
    expect((singleRows[1] as any[])[4]).toBe('Yes');
  });

  it('keeps benchmark rows for metrics missing from metricGroups', () => {
    const { tierRows, tierColors, singleRows } = buildBenchmarkRows({
      benchmarkComparisons: { MYSTERY: [tier('Elite', 1, 'green'), single] },
      labels, units, durationText, metricGroups: groups,
    });
    expect(tierRows).toHaveLength(1);
    expect(tierColors).toEqual(['green']);
    expect(singleRows).toHaveLength(1);
  });

  it('returns empty arrays when nothing applies', () => {
    expect(buildBenchmarkRows({ benchmarkComparisons: {}, labels, units, durationText, metricGroups: groups }))
      .toEqual({ tierRows: [], tierColors: [], singleRows: [] });
  });
});

describe('buildStatsRows', () => {
  const stat = (metric: string, average: number | null) => ({
    metric, average, median: average, min: average, max: average, topPerformer: average === null ? null : { userName: 'Ann' },
  });

  it('uses labels, heads each group, and keeps N/A for missing values', () => {
    const rows = buildStatsRows({
      stats: [stat('DASH_10YD', 1.7), stat('DASH_20YD', null), stat('JUMP_CMJ_HOH', 20)],
      labels, durationText, metricGroups: groups,
    });
    expect(rows).toEqual([
      [heading('Speed', 6)],
      ['10 yd', '1.70', '1.70', '1.70', '1.70', 'Ann'],
      ['20 yd', 'N/A', 'N/A', 'N/A', 'N/A', 'N/A'],
      [heading('Power', 6)],
      ['CMJ', '20.00', '20.00', '20.00', '20.00', 'Ann'],
    ]);
  });

  it('keeps average and median at 2 decimals; min and max are recorded results', () => {
    const rows = buildStatsRows({
      stats: [{ ...stat('DASH_10YD', 1.7), average: 1.7346, median: 1.7125, min: 1.683, max: 1.8 }], labels, durationText,
    });
    expect(rows).toEqual([['10 yd', '1.73', '1.71', '1.683', '1.80', 'Ann']]);
  });

  it('prints durations via durationText and adds no headings without metricGroups', () => {
    const rows = buildStatsRows({
      stats: [stat('DASH_10YD', 402.5)], labels, durationText: (m, v) => (m === 'DASH_10YD' ? `${v}!` : null),
    });
    expect(rows).toEqual([['10 yd', '402.5!', '402.5!', '402.5!', '402.5!', 'Ann']]);
  });
});

describe('buildStatsRows unranked metrics', () => {
  it('prints a dash for the top performer of an unranked (tracking) metric', () => {
    const rows = buildStatsRows({
      stats: [
        { metric: 'BODY_WEIGHT', average: 150, median: 150, min: 150, max: 150 },
        { metric: 'JUMP_CMJ_HOH', average: 20, median: 20, min: 20, max: 20 },
      ],
      labels, durationText, unranked: ['BODY_WEIGHT'],
    });
    expect(rows).toEqual([
      ['Weight', '150.00', '150.00', '150.00', '150.00', '-'],
      ['CMJ', '20.00', '20.00', '20.00', '20.00', 'N/A'],
    ]);
  });
});

describe('groupLabelFor', () => {
  it('returns the group label for a code, null when ungrouped or no groups', () => {
    expect(groupLabelFor('DASH_20YD', groups)).toBe('Speed');
    expect(groupLabelFor('NOPE', groups)).toBeNull();
    expect(groupLabelFor('DASH_20YD', undefined)).toBeNull();
  });
});

describe('buildBenchmarkRows tier distance', () => {
  it('prints the distance to the next tier with its third decimal, like the web caption', () => {
    const { tierRows } = buildBenchmarkRows({
      benchmarkComparisons: {
        JUMP_CMJ_HOH: [{ tierName: 'JV', tierGroupName: 'CMJ', nextTierName: 'Varsity', distanceToNextTier: 1.234, athleteValue: 20 }],
      },
      labels, units, durationText,
    });
    expect(tierRows[0][2]).toBe('JV (1.234 in to Varsity)');
  });
});

describe('buildMeasurementRows result notes', () => {
  it('prints the chip and note under the label; metrics without one are unchanged', () => {
    const rows = buildMeasurementRows({
      measurements: { DASH_10YD: 1.7, DASH_20YD: 2.9 }, percentiles: {}, labels, units, showPercentile: false, durationText,
      resultNotes: { DASH_10YD: { band: 'behind', note: 'Top speed is below the benchmark today.' }, DASH_20YD: { band: 'near', note: null } },
    });
    expect(rows).toEqual([
      ['10 yd\nBehind: Top speed is below the benchmark today.', '1.70 s'],
      ['20 yd\nNear', '2.90 s'],
    ]);
  });

  it('prints neither chip nor note for a hidden metric', () => {
    const rows = buildMeasurementRows({
      measurements: { DASH_10YD: 1.7 }, percentiles: {}, labels, units, showPercentile: false, durationText,
      resultNotes: { DASH_10YD: { band: 'behind', note: 'auto', hidden: true } },
    });
    expect(rows).toEqual([['10 yd', '1.70 s']]);
  });

  it('prints an unrated note under the label without a chip; nothing when hidden or empty', () => {
    const rows = buildMeasurementRows({
      measurements: { DASH_10YD: 1.7, DASH_20YD: 2.9, JUMP_CMJ_HOH: 20 }, percentiles: {}, labels, units, showPercentile: false, durationText,
      unratedNotes: { DASH_10YD: { note: 'Smooth and tall today.' }, DASH_20YD: { note: null, hidden: true }, JUMP_CMJ_HOH: { note: null, stale: true } },
    });
    expect(rows.map((r) => r[0])).toEqual(['10 yd\nSmooth and tall today.', '20 yd', labels.JUMP_CMJ_HOH ?? 'JUMP_CMJ_HOH']);
  });

  it('ignores resultNotes when absent', () => {
    const rows = buildMeasurementRows({ measurements: { DASH_10YD: 1.7 }, percentiles: {}, labels, units, showPercentile: false, durationText });
    expect(rows).toEqual([['10 yd', '1.70 s']]);
  });
});

describe('reportGrowthLine (individual PDF)', () => {
  const note = { band: 'behind', note: 'Building.' } as any;
  it('returns the line when the flag is set and a note is visible', () => {
    expect(reportGrowthLine(true, { A: note })).toMatch(/Growth timing/);
  });
  it.each([
    ['flag false', false, { A: note }],
    ['flag absent (old snapshot)', undefined, { A: note }],
    ['no notes', true, undefined],
    ['only hidden notes', true, { A: { ...note, hidden: true } }],
    ['chip without note text', true, { A: { band: 'near', note: null } }],
  ])('returns null: %s', (_n, flag, notes) => {
    expect(reportGrowthLine(flag as any, notes as any)).toBeNull();
  });
});

describe('PDF benchmark achievement rows (same counting as the screen)', () => {
  const comp = (benchmarkName: string, meetsOrExceeds: boolean) => ({ benchmarkName, meetsOrExceeds });

  it('one row per benchmark name, each athlete once, plus those who met none', () => {
    const rows = buildAchievementRows([
      // same name twice on one metric and again on another: one athlete
      { userId: 'a', benchmarkComparisons: { FLY10_TIME: [comp('D1', true), comp('D1', true)], DASH_40YD: [comp('D1', true)] } },
      { userId: 'b', benchmarkComparisons: { FLY10_TIME: [comp('D1', false)] } },
    ]);
    expect(rows).toEqual([['D1', '1', '50%'], ['No benchmark met', '1', '50%']]);
  });

  it('is empty without benchmarks', () => {
    expect(buildAchievementRows([{ userId: 'a' }])).toEqual([]);
  });
});
