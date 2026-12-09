/**
 * Behavior that must not change when zod moves from 3 to 4 (issue #488).
 * tsc cannot see these: v4 changes defaults inside optional/partial, object defaults and error text at run time.
 */
import { describe, it, expect } from 'vitest';
import { ocrConfigSchema } from '../ocr-types';
import { createReportTemplateSchema } from '../report-template-schemas';
import { resultNotesSchema } from '../result-notes';
import { resultNotesOverrideSchema, evalSelectionInputSchema } from '../eval-report-config';
import {
  insertAthleteSchema,
  insertMeasurementSchema,
  insertTeamSchema,
  insertUserSchema,
  updateEventSchema,
} from '../schema-original';

/** Names of the fields a schema requires (an absent value does not parse). */
function requiredKeys(schema: { shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }) {
  return Object.entries(schema.shape)
    .filter(([, field]) => !field.safeParse(undefined).success)
    .map(([key]) => key)
    .sort();
}

describe('object defaults still fill their inner defaults', () => {
  it('ocrConfigSchema parses nothing into a full config', () => {
    const config = ocrConfigSchema.parse(undefined);
    expect(config.confidenceThreshold).toBe(50);
    expect(config.imageProcessing).toEqual({
      enabled: true, greyscale: true, normalize: true, sharpen: true, convertToPng: true,
    });
    expect(config.validation.nameMinLength).toBe(2);
    expect(config.validation.measurementRanges.DASH_40YD).toEqual({ min: 3.0, max: 8.0 });
    expect(config.validation.dateFormats).toContain('YYYY-MM-DD');
    expect(ocrConfigSchema.parse({ imageProcessing: {} }).imageProcessing.enabled).toBe(true);
  });

  it('report template defaults: empty id lists and empty charts', () => {
    const parsed = createReportTemplateSchema.parse({ name: 'Weekly', metrics: ['TOP_SPEED'] });
    expect(parsed.benchmarkSetIds).toEqual([]);
    expect(parsed.siteBenchmarkIds).toEqual([]);
    expect(parsed.customBenchmarkIds).toEqual([]);
    expect(parsed.charts).toEqual({});
  });
});

describe('PATCH {} writes nothing (a partial schema must not apply base defaults)', () => {
  // None of these schemas has a zod default today, so partial() adds nothing; this catches a new default or a drizzle-zod change.
  // (insertUserSchema has role / isSiteAdmin defaults but is never used with partial().)
  it.each([
    ['athlete', insertAthleteSchema],
    ['team', insertTeamSchema],
    ['measurement', insertMeasurementSchema],
    ['event update', updateEventSchema],
  ] as const)('%s', (_name, schema) => {
    expect(schema.partial().parse({})).toEqual({});
  });
});

describe('create defaults for insertUserSchema', () => {
  it('role defaults to athlete and isSiteAdmin is never true (v4 applies the default inside optional(): false, was undefined)', () => {
    const parsed = insertUserSchema.safeParse({
      username: 'coach1', emails: ['coach1@example.com'], firstName: 'Ada', lastName: 'Lee', password: 'Str0ng!Passw0rd#',
    });
    expect(parsed.success, JSON.stringify(parsed.success ? '' : parsed.error.issues)).toBe(true);
    if (parsed.success) {
      expect(parsed.data.isSiteAdmin).not.toBe(true);
      expect(parsed.data.role).toBe('athlete');
    }
  });
});

describe('insert schemas keep the same required fields', () => {
  it('insertUserSchema', () => {
    expect(requiredKeys(insertUserSchema as never)).toMatchInlineSnapshot(`
      [
        "emails",
        "firstName",
        "lastName",
        "password",
        "username",
      ]
    `);
  });
  it('insertMeasurementSchema', () => {
    expect(requiredKeys(insertMeasurementSchema as never)).toMatchInlineSnapshot(`
      [
        "date",
        "metric",
        "userId",
        "value",
      ]
    `);
  });
  it('insertTeamSchema', () => {
    expect(requiredKeys(insertTeamSchema as never)).toMatchInlineSnapshot(`
      [
        "name",
      ]
    `);
  });
});

describe('stored JSON still parses to the same value', () => {
  it('reports.result_notes', () => {
    const stored = {
      TOP_SPEED: { text: 'Faster than the group average.', status: 'ahead', editedBy: 'u1', editedAt: '2026-11-01T10:00:00.000Z' },
      DASH_40YD: { text: '', status: 'behind', hidden: true, editedBy: 'u1', editedAt: '2026-11-01T10:00:00.000Z' },
    };
    expect(resultNotesSchema.parse(stored)).toEqual(stored);
    expect(resultNotesSchema.safeParse({ TOP_SPEED: { ...stored.TOP_SPEED, extra: 1 } }).success).toBe(false);
  });

  it('eval resultNotesOverride drops empty entries and keeps the rest', () => {
    expect(
      resultNotesOverrideSchema.parse({ TOP_SPEED: { text: 'Good' }, DASH_40YD: {}, RSI: { hidden: true } }),
    ).toEqual({ TOP_SPEED: { text: 'Good' }, RSI: { hidden: true } });
  });

  it('eval selection record of booleans', () => {
    const input = { preset: 'senior', metricKeys: ['TOP_SPEED'], metricCollegeGauge: { TOP_SPEED: true, RSI: false } };
    expect(evalSelectionInputSchema.parse(input)).toEqual(input);
    expect(evalSelectionInputSchema.safeParse({ metricCollegeGauge: { RSI: 'yes' } }).success).toBe(false);
  });
});

describe('messages users see', () => {
  it('a missing field still says Required', () => {
    const result = insertUserSchema.safeParse({});
    const messages = result.success ? [] : result.error.issues.filter((i) => i.path[0] === 'firstName').map((i) => i.message);
    expect(messages).toEqual(['Required']);
  });

  it('explicit messages survive', () => {
    const result = insertUserSchema.safeParse({ firstName: '' });
    expect(result.success).toBe(false);
    const messages = result.success ? [] : result.error.issues.filter((i) => i.path[0] === 'firstName').map((i) => i.message);
    expect(messages).toContain('First name is required');
  });
});
