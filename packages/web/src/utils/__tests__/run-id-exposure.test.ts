import { describe, it, expect } from 'vitest';
import { groupSprintRuns, type SprintRunMeasurement } from '../sprint-runs';
import { groupFlyDrills, type FlyRunMeasurement } from '../fly-runs';

const dash = (runId: string | null, batch: string | null = null): SprintRunMeasurement => ({
  metric: 'DASH_40YD', value: '5.5', date: '2026-10-30', isVerified: true, organizationId: 'o', importBatchId: batch, notes: null,
  calculationMetadata: runId ? { formula: 'direct_import', runId } : null,
});
const fly = (runId: string | null, source: FlyRunMeasurement['source'] = 'device'): FlyRunMeasurement => ({
  metric: 'FLY10_TIME_RI30', value: '1.0', date: '2026-10-30', isVerified: true, organizationId: 'o',
  importBatchId: source === 'device' ? 'b' : null, runId, isSplit: false, source,
});

describe('runId on grouped runs (AM-FEAT-035)', () => {
  it('a sprint run carries its device run id; batch and pooled runs have none', () => {
    expect(groupSprintRuns([dash('abc')], 'YD')[0].runId).toBe('abc');
    expect(groupSprintRuns([dash(null, 'batch-1')], 'YD')[0].runId).toBeUndefined();
    expect(groupSprintRuns([dash(null)], 'YD')[0].runId).toBeUndefined();
  });

  it('a fly rep carries its device run id; rows without one, and manual flies, have none', () => {
    const [session] = groupFlyDrills([fly('r1'), fly(null), fly('r2', 'manual')], 'YD').filter(s => s.source === 'device');
    expect(session.reps.map(r => r.runId).sort()).toEqual(['r1', undefined]);
    const [manual] = groupFlyDrills([fly('r2', 'manual')], 'YD');
    expect(manual.reps[0].runId).toBeUndefined();
  });
});
