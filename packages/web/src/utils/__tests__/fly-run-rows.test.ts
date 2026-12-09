import { describe, it, expect, vi } from 'vitest';
import { classifyFlyRunSource } from '@shared/report-sprint-runs-types';
import { toFlyRunRows, type FlyRunSourceRow } from '../fly-run-rows';

// The source rule lives in shared code used by the server mapper too: spy on it to prove the web mapper uses it
vi.mock('@shared/report-sprint-runs-types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/report-sprint-runs-types')>();
  return { ...actual, classifyFlyRunSource: vi.fn(actual.classifyFlyRunSource) };
});

function row(o: Partial<FlyRunSourceRow> & { metric: string }): FlyRunSourceRow {
  return {
    value: '1.10',
    date: '2026-12-02',
    isVerified: true,
    organizationId: 'org-1',
    importBatchId: null,
    importSource: null,
    notes: null,
    calculationMetadata: null,
    ...o,
  } as FlyRunSourceRow;
}

describe('toFlyRunRows', () => {
  it('keeps only the fly metrics: 10 yd flies, the Flying 20 drill and the 10 m fly', () => {
    const rows = toFlyRunRows([
      row({ metric: 'FLY10_TIME_RI5' }),
      row({ metric: 'FLY10_TIME_RI10' }),
      row({ metric: 'FLY10_TIME_RI15' }),
      row({ metric: 'FLY10_TIME' }),
      row({ metric: 'FLY10_TIME_RI30' }),
      row({ metric: 'FLY10M_TIME' }),
      row({ metric: 'FLY20_TIME' }),
      row({ metric: 'DASH_40YD' }),
      row({ metric: 'VERTICAL_JUMP' }),
    ]);
    expect(rows.map(r => r.metric)).toEqual([
      'FLY10_TIME_RI5',
      'FLY10_TIME_RI10',
      'FLY10_TIME_RI15',
      'FLY10_TIME',
      'FLY10_TIME_RI30',
      'FLY10M_TIME',
      'FLY20_TIME',
    ]);
  });

  it('drops unverified rows and flies derived from dash gates', () => {
    const rows = toFlyRunRows([
      row({ metric: 'FLY10_TIME', isVerified: false }),
      row({ metric: 'FLY10_TIME', importSource: 'dashr_csv', calculationMetadata: { formula: 'direct_import', derivedFrom: 'DASH_40YD' } as FlyRunSourceRow['calculationMetadata'] }),
      // develop also derives FLY20_TIME from 40 and 60 yd dashes
      row({ metric: 'FLY20_TIME', importSource: 'dashr_csv', calculationMetadata: { formula: 'direct_import', derivedFrom: 'DASH_40YD' } as FlyRunSourceRow['calculationMetadata'] }),
      row({ metric: 'FLY10_TIME', value: '1.02' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].value).toBe('1.02');
  });

  it('maps a row like the report server does: run id and source', () => {
    const [device, photo, manual] = toFlyRunRows([
      row({
        metric: 'FLY10_TIME_RI10',
        importSource: 'dashr_csv',
        importBatchId: 'b1',
        notes: 'Device import',
        calculationMetadata: { formula: 'direct_import', runId: 'run-1' } as FlyRunSourceRow['calculationMetadata'],
      }),
      row({ metric: 'FLY10_TIME_RI10', notes: 'OCR Import from photo' }),
      row({ metric: 'FLY10_TIME_RI10', notes: 'hand timed' }),
    ]);
    expect(device).toEqual({
      metric: 'FLY10_TIME_RI10',
      value: '1.10',
      date: '2026-12-02',
      isVerified: true,
      organizationId: 'org-1',
      importBatchId: 'b1',
      runId: 'run-1',
      isSplit: false,
      source: 'device',
    });
    expect(photo).toMatchObject({ runId: null, source: 'photo' });
    expect(manual).toMatchObject({ runId: null, source: 'manual' });
    expect(manual).not.toHaveProperty('notes');
  });

  it('takes the source from the shared classifier the server uses', () => {
    vi.mocked(classifyFlyRunSource).mockClear();
    const source = row({ metric: 'FLY10_TIME', notes: 'OCR Import from photo' });
    toFlyRunRows([source]);
    expect(classifyFlyRunSource).toHaveBeenCalledWith(source);
  });

  it('marks the split legs of a Flying 20 drill', () => {
    const meta = (formula: string) => ({ formula, runId: 'f20' }) as FlyRunSourceRow['calculationMetadata'];
    const rows = toFlyRunRows([
      row({ metric: 'FLY20_TIME', value: '2.20', importSource: 'dashr_csv', calculationMetadata: meta('direct_import') }),
      row({ metric: 'FLY10_TIME', importSource: 'dashr_csv', calculationMetadata: meta('direct_import_split') }),
      row({ metric: 'FLY10_TIME_RI30', importSource: 'dashr_csv', calculationMetadata: meta('direct_import_split') }),
    ]);
    expect(rows.map(r => [r.metric, r.runId, r.isSplit])).toEqual([
      ['FLY20_TIME', 'f20', false],
      ['FLY10_TIME', 'f20', true],
      ['FLY10_TIME_RI30', 'f20', true],
    ]);
  });
});
