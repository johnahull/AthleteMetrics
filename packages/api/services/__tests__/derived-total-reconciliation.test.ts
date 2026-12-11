/**
 * Unit tests for derived-total drift detection (issue #526).
 * detectDrift is a pure function: given the source rows and calculated total rows
 * for one (athlete, derived metric, date), it says whether the total needs repair.
 */
import { describe, it, expect } from 'vitest';
import { detectDrift } from '../derived-total-reconciliation';

const deps = ['MQ_A', 'MQ_B'];
const src = (id: string, metric: string, value = '3.000') => ({ id, metric, value });
const total = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  value: '6.000',
  calculatedFromMeasurementIds: ['a', 'b'],
  calculationMetadata: { sourceValues: { mq_a: 3, mq_b: 3 } },
  ...over,
});
const base = { dependentMetrics: deps, hasDirectTotal: false };

describe('detectDrift', () => {
  it('returns null when sources and total agree', () => {
    expect(
      detectDrift({ ...base, sources: [src('a', 'MQ_A'), src('b', 'MQ_B')], totals: [total()] })
    ).toBeNull();
  });

  it('flags missing_total when the source set is complete and no total exists', () => {
    expect(
      detectDrift({ ...base, sources: [src('a', 'MQ_A'), src('b', 'MQ_B')], totals: [] })
    ).toBe('missing_total');
  });

  it('does not flag an incomplete source set without a total', () => {
    expect(detectDrift({ ...base, sources: [src('a', 'MQ_A')], totals: [] })).toBeNull();
  });

  it('does not flag a missing total when a direct measurement owns the date', () => {
    expect(
      detectDrift({
        ...base,
        hasDirectTotal: true,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B')],
        totals: [],
      })
    ).toBeNull();
  });

  it('matches dependent metric codes case-insensitively', () => {
    expect(
      detectDrift({
        dependentMetrics: ['mq_a', 'mq_b'],
        hasDirectTotal: false,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B')],
        totals: [],
      })
    ).toBe('missing_total');
  });

  it('flags orphaned_total when a source was removed but the total remains', () => {
    expect(
      detectDrift({ ...base, sources: [src('a', 'MQ_A')], totals: [total()] })
    ).toBe('orphaned_total');
  });

  it('flags orphaned_total when a direct measurement coexists with a calculated total', () => {
    expect(
      detectDrift({
        ...base,
        hasDirectTotal: true,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B')],
        totals: [total()],
      })
    ).toBe('orphaned_total');
  });

  it('flags stale_total when a referenced source value changed', () => {
    expect(
      detectDrift({
        ...base,
        sources: [src('a', 'MQ_A', '5.000'), src('b', 'MQ_B')],
        totals: [total()],
      })
    ).toBe('stale_total');
  });

  it('flags stale_total when a referenced source no longer exists', () => {
    expect(
      detectDrift({
        ...base,
        sources: [src('a', 'MQ_A'), src('b2', 'MQ_B')],
        totals: [total()],
      })
    ).toBe('stale_total');
  });

  it('flags stale_total when a source row is not referenced by the total', () => {
    expect(
      detectDrift({
        ...base,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B'), src('c', 'MQ_B', '4.000')],
        totals: [total()],
      })
    ).toBe('stale_total');
  });

  it('flags stale_total when the total records no source ids', () => {
    expect(
      detectDrift({
        ...base,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B')],
        totals: [total({ calculatedFromMeasurementIds: null })],
      })
    ).toBe('stale_total');
  });

  it('flags duplicate_totals when more than one calculated row exists', () => {
    expect(
      detectDrift({
        ...base,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B')],
        totals: [total(), total({ id: 't2' })],
      })
    ).toBe('duplicate_totals');
  });

  it('does not flag a worse same-date retest the calculator would not select', () => {
    expect(
      detectDrift({
        ...base,
        sources: [src('a', 'MQ_A'), src('b', 'MQ_B'), src('c', 'MQ_B', '2.000')],
        totals: [total()],
      })
    ).toBeNull();
  });

  it('flags a better retest, honouring lower-is-better metrics', () => {
    const sources = [src('a', 'MQ_A'), src('b', 'MQ_B'), src('c', 'MQ_B', '2.000')];
    expect(
      detectDrift({ ...base, higherIsBetter: { MQ_B: false }, sources, totals: [total()] })
    ).toBe('stale_total');
  });

  it('breaks value ties by newest createdAt like the calculator', () => {
    const sources = [
      { ...src('a', 'MQ_A'), createdAt: 1 },
      { ...src('b', 'MQ_B'), createdAt: 1 },
      { ...src('c', 'MQ_B'), createdAt: 2 },
    ];
    expect(detectDrift({ ...base, sources, totals: [total()] })).toBe('stale_total');
  });

  describe('latest_event selection', () => {
    const ev = (id: string, metric: string, eventId: string, start: number, value = '3.000') => ({
      id, metric, value, eventId, eventStart: start, eventCreatedAt: start, createdAt: start,
    });
    const refsOld = total({ calculatedFromMeasurementIds: ['a', 'b'] });
    const refsNew = total({ calculatedFromMeasurementIds: ['a2', 'b2'] });

    it('does not flag an older complete event on the same date', () => {
      expect(
        detectDrift({
          ...base,
          latestEvent: true,
          sources: [ev('a', 'MQ_A', 'e1', 1), ev('b', 'MQ_B', 'e1', 1), ev('a2', 'MQ_A', 'e2', 2), ev('b2', 'MQ_B', 'e2', 2)],
          totals: [refsNew],
        })
      ).toBeNull();
    });

    it('flags a total still built from the older event', () => {
      expect(
        detectDrift({
          ...base,
          latestEvent: true,
          sources: [ev('a', 'MQ_A', 'e1', 1), ev('b', 'MQ_B', 'e1', 1), ev('a2', 'MQ_A', 'e2', 2), ev('b2', 'MQ_B', 'e2', 2)],
          totals: [refsOld],
        })
      ).toBe('stale_total');
    });

    it('treats an incomplete latest event as no total, even if an older event is complete', () => {
      const sources = [ev('a', 'MQ_A', 'e1', 1), ev('b', 'MQ_B', 'e1', 1), ev('a2', 'MQ_A', 'e2', 2)];
      expect(detectDrift({ ...base, latestEvent: true, sources, totals: [] })).toBeNull();
      expect(detectDrift({ ...base, latestEvent: true, sources, totals: [refsOld] })).toBe('orphaned_total');
    });
  });

  it('returns null for a derived metric with no dependencies', () => {
    expect(detectDrift({ dependentMetrics: [], hasDirectTotal: false, sources: [], totals: [] })).toBeNull();
  });
});

describe('detectDrift with alternativeSources (TOP_SPEED_MPH from FLY10_TIME or FLY10_TIME_RI30)', () => {
  const flyBase = {
    dependentMetrics: ['FLY10_TIME', 'FLY10_TIME_RI30'],
    alternativeSources: { FLY10_TIME: ['FLY10_TIME_RI30'] },
    higherIsBetter: { FLY10_TIME: false, FLY10_TIME_RI30: false },
    hasDirectTotal: false,
  };
  const speed = (ids: string[], fly10: number, over: Record<string, unknown> = {}) => ({
    id: 't1', value: '19.000', calculatedFromMeasurementIds: ids, calculationMetadata: { sourceValues: { fly10_time: fly10 } }, ...over,
  });

  it('a 30 yd run-in leg alone is a complete source set: no drift with its total, missing_total without one', () => {
    const sources = [src('r', 'FLY10_TIME_RI30', '1.090')];
    expect(detectDrift({ ...flyBase, sources, totals: [speed(['r'], 1.09)] })).toBeNull();
    expect(detectDrift({ ...flyBase, sources, totals: [] })).toBe('missing_total');
  });

  it('expects the faster of the two codes, so a total built from the slower leg is stale', () => {
    const sources = [src('a', 'FLY10_TIME', '1.050'), src('b', 'FLY10_TIME_RI30', '1.000')];
    expect(detectDrift({ ...flyBase, sources, totals: [speed(['b'], 1.0)] })).toBeNull();
    expect(detectDrift({ ...flyBase, sources, totals: [speed(['a'], 1.05)] })).toBe('stale_total');
  });

  it('notices a changed value of the chosen leg through the recorded source value', () => {
    const sources = [src('b', 'FLY10_TIME_RI30', '1.000')];
    expect(detectDrift({ ...flyBase, sources, totals: [speed(['b'], 0.99)] })).toBe('stale_total');
  });

  it('without alternativeSources a lone 30 yd leg is an incomplete source set: null (cannot tell), not missing_total', () => {
    const { alternativeSources, ...plain } = flyBase;
    expect(detectDrift({ ...plain, sources: [src('r', 'FLY10_TIME_RI30', '1.090')], totals: [] })).toBeNull();
  });
});
