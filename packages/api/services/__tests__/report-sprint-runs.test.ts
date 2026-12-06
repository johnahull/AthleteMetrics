import { describe, it, expect } from 'vitest';
import { toReportSprintRunRow, toReportFlyRunRow } from '../report-sprint-runs';
import { classifyFlyRunSource } from '@shared/report-sprint-runs-types';

const row = {
  metric: 'DASH_10YD',
  value: '1.800',
  date: '2026-03-01',
  isVerified: true,
  organizationId: 'org-1',
  importBatchId: 'batch-1',
  notes: 'Split from DASH_30YD — imported from private-team-file.csv',
  calculationMetadata: {
    formula: 'direct_import_split',
    sourceValues: { a: 1 },
    calculatedAt: '2026-03-01T00:00:00Z',
    parentMetric: 'DASH_30YD',
    runId: 'run-1',
    triggeredBy: { event: 'bulk_import' as const, userId: 'coach-secret-id' },
  },
};

describe('toReportSprintRunRow', () => {
  it('keeps the fields run grouping reads', () => {
    expect(toReportSprintRunRow(row)).toEqual({
      metric: 'DASH_10YD',
      value: '1.800',
      date: '2026-03-01',
      isVerified: true,
      organizationId: 'org-1',
      importBatchId: 'batch-1',
      notes: 'Split from DASH_30YD',
      calculationMetadata: { formula: 'direct_import_split', parentMetric: 'DASH_30YD', runId: 'run-1' },
    });
  });

  it('drops file names, coach ids and free-text notes', () => {
    const json = JSON.stringify(toReportSprintRunRow(row));
    expect(json).not.toContain('private-team-file');
    expect(json).not.toContain('coach-secret-id');
    expect(json).not.toContain('triggeredBy');
    expect(json).not.toContain('sourceValues');
  });

  it('drops a free-text note that is not a split marker', () => {
    expect(toReportSprintRunRow({ ...row, notes: 'felt a tweak in hamstring' }).notes).toBeNull();
    expect(toReportSprintRunRow({ ...row, notes: null }).notes).toBeNull();
  });

  it('maps missing metadata to null', () => {
    expect(toReportSprintRunRow({ ...row, calculationMetadata: null }).calculationMetadata).toBeNull();
  });
});

describe('toReportFlyRunRow', () => {
  const fly = {
    metric: 'FLY10_TIME',
    value: '1.120',
    date: '2026-03-01',
    isVerified: true,
    organizationId: 'org-1',
    importBatchId: 'batch-1',
    importSource: 'dashr_csv',
    notes: 'Imported from private-team-file.csv',
    calculationMetadata: {
      formula: 'direct_import',
      sourceValues: {},
      calculatedAt: '2026-03-01T00:00:00Z',
      runId: 'zone-run-1',
      triggeredBy: { event: 'bulk_import' as const, userId: 'coach-secret-id' },
    },
  };

  it('keeps only what fly grouping needs, with the run id and a device source', () => {
    expect(toReportFlyRunRow(fly)).toEqual({
      metric: 'FLY10_TIME',
      value: '1.120',
      date: '2026-03-01',
      isVerified: true,
      organizationId: 'org-1',
      importBatchId: 'batch-1',
      runId: 'zone-run-1',
      source: 'device',
      isSplit: false,
    });
  });

  it('drops file names, coach ids and notes', () => {
    const json = JSON.stringify(toReportFlyRunRow({ ...fly, notes: 'OCR Import - Raw: secret text' }));
    expect(json).not.toContain('private-team-file');
    expect(json).not.toContain('secret text');
    expect(json).not.toContain('coach-secret-id');
    expect(json).not.toContain('triggeredBy');
  });

  it('marks a photo (OCR) fly and a manual fly, which have no run id', () => {
    const base = { ...fly, importBatchId: null, importSource: null, calculationMetadata: null };
    expect(toReportFlyRunRow({ ...base, notes: 'OCR Import - Raw: 1.12 (Confidence: 90%)' })).toMatchObject({ source: 'photo', runId: null });
    expect(toReportFlyRunRow({ ...base, notes: 'windy' })).toMatchObject({ source: 'manual', runId: null });
    expect(toReportFlyRunRow({ ...base, notes: null })).toMatchObject({ source: 'manual', runId: null });
  });
});

describe('classifyFlyRunSource', () => {
  it('is device when the row has an import source, whatever the note', () => {
    expect(classifyFlyRunSource({ importSource: 'dashr_csv', notes: 'OCR Import - Raw: x' })).toBe('device');
    expect(classifyFlyRunSource({ importSource: 'dashr_csv', notes: null })).toBe('device');
  });

  it("is photo for the photo import's 'OCR Import' note prefix", () => {
    expect(classifyFlyRunSource({ importSource: null, notes: 'OCR Import - Raw: 1.12 (Confidence: 90%)' })).toBe('photo');
  });

  it('is manual otherwise', () => {
    expect(classifyFlyRunSource({ importSource: null, notes: 'hand timed' })).toBe('manual');
    expect(classifyFlyRunSource({ importSource: null, notes: null })).toBe('manual');
    expect(classifyFlyRunSource({})).toBe('manual');
    expect(classifyFlyRunSource({ notes: 'Edited: OCR Import - Raw' })).toBe('manual');
  });
});

describe('toReportFlyRunRow isSplit', () => {
  const leg = {
    metric: 'FLY10_TIME_RI30', value: '1.080', date: '2026-03-01', isVerified: true, organizationId: 'org-1',
    importBatchId: 'batch-1', importSource: 'dashr_csv', notes: 'Split from FLY20_TIME — imported from f.csv',
    calculationMetadata: {
      formula: 'direct_import_split', parentMetric: 'FLY20_TIME', runId: 'fly20-run', sourceValues: {}, calculatedAt: '2026-03-01T00:00:00Z',
    },
  };

  it('flags a split leg of a Flying 20 run and keeps its run id', () => {
    expect(toReportFlyRunRow(leg)).toMatchObject({ isSplit: true, runId: 'fly20-run', source: 'device' });
  });

  it('is false for a drill row and for rows without metadata', () => {
    expect(toReportFlyRunRow({ ...leg, metric: 'FLY20_TIME', calculationMetadata: { ...leg.calculationMetadata, formula: 'direct_import', parentMetric: undefined } }).isSplit).toBe(false);
    expect(toReportFlyRunRow({ ...leg, importSource: null, notes: null, calculationMetadata: null }).isSplit).toBe(false);
  });
});
