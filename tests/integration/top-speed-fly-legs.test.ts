/**
 * Top speed (TOP_SPEED_MPH) is the fastest 10 yd fly with a 20 or 30 yd run-in of the day: FLY10_TIME (run-in 20) and
 * FLY10_TIME_RI30. One rule in the calculator, so typed, CSV, photo, event-grid and device import entries agree.
 * mph = 10 / time * 2.045 (the production formula).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { db } from '../../packages/api/db';
import { DeviceImportService } from '../../packages/api/services/device-import-service';
import { DerivedMetricCalculator } from '../../packages/api/services/derived-metric-calculator';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { importBatches, measurements, organizations, userOrganizations, users } from '@shared/schema';

const HEADER =
  'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed';
const mph = (t: number) => (10 / t) * 2.045;
const DAY = '2026-12-05';

describe('top speed from 20 and 30 yd run-in flies', () => {
  const importer = new DeviceImportService();
  const service = new MeasurementService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lastName = `Fly${suffix.replace(/[^a-z0-9]/gi, '')}`;
  let orgId: string;
  let coachId: string;
  let athleteId: string;
  const createdMetrics: string[] = [];
  let topSpeedBefore: { is_derived: boolean; formula: string | null; dependent_metrics: string[] | null; calculation_config: unknown } | null = null;

  const topSpeeds = () =>
    db.select().from(measurements).where(and(eq(measurements.userId, athleteId), eq(measurements.metric, 'TOP_SPEED_MPH')));
  const typed = (metric: string, value: number) =>
    service.createMeasurement({ userId: athleteId, date: `${DAY}T12:00:00.000Z`, metric, value } as any, coachId, 'coach', undefined, {
      authorizedOrganizationId: orgId,
    });
  const flying20 = (split: number, final: number) => {
    const cols = new Array(HEADER.split(',').length).fill('');
    Object.assign(cols, { 0: '12/05/2026 10:00:00', 1: 'Chris', 3: lastName, 4: 'Flying', 6: 'Imperial', 7: '20', 8: String(split), 9: '10', 26: String(final), 27: '20' });
    return Buffer.from([HEADER, cols.join(',')].join('\n'));
  };

  beforeAll(async () => {
    const inserted = await db.execute<{ code: string }>(sql`
      INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision)
      VALUES
        ('FLY10_TIME', 'Test fly 10', 'speed', 's', 'lower_is_better', false, true, 930, 3),
        ('FLY10_TIME_RI30', 'Test fly 10 RI30', 'speed', 's', 'lower_is_better', false, true, 931, 3),
        ('FLY20_TIME', 'Test fly 20', 'speed', 's', 'lower_is_better', false, true, 932, 3)
      ON CONFLICT (code) DO NOTHING
      RETURNING code
    `);
    createdMetrics.push(...inserted.map((r) => r.code));

    // TOP_SPEED_MPH as the migration leaves it: fed by either 20 or 30 yd run-in fly, the faster one wins.
    // Restored in afterAll (the CI seed has it as a plain metric).
    const existing = await db.execute<any>(sql`SELECT is_derived, formula, dependent_metrics, calculation_config FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`);
    topSpeedBefore = (existing[0] as any) ?? null;
    await db.execute(sql`
      INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision, is_derived, formula, dependent_metrics, calculation_config)
      VALUES ('TOP_SPEED_MPH', 'Top Speed (MPH)', 'speed', 'mph', 'higher_is_better', false, true, 924, 2, true,
        '10/fly10_time*2.045', ARRAY['FLY10_TIME', 'FLY10_TIME_RI30'],
        '{"dateMatchStrategy":"same_date","maxDateDifference":7,"missingSourceBehavior":"skip","alternativeSources":{"FLY10_TIME":["FLY10_TIME_RI30"]}}'::jsonb)
      ON CONFLICT (code) DO UPDATE SET is_derived = true, formula = EXCLUDED.formula, dependent_metrics = EXCLUDED.dependent_metrics, calculation_config = EXCLUDED.calculation_config
    `);
    if (!topSpeedBefore) createdMetrics.push('TOP_SPEED_MPH');

    const [org] = await db.insert(organizations).values({ name: `Fly Legs Org ${suffix}` }).returning();
    orgId = org.id;
    const mk = async (name: string, extra: object = {}) =>
      (
        await db
          .insert(users)
          .values({
            username: `flylegs-${name}-${suffix}`,
            emails: [`flylegs-${name}-${suffix}@test.com`],
            password: 'x',
            firstName: name === 'athlete' ? 'Chris' : 'Coach',
            lastName: name === 'athlete' ? lastName : `Coach${suffix}`,
            fullName: `${name} ${suffix}`,
            ...extra,
          } as any)
          .returning()
      )[0];
    athleteId = (await mk('athlete', { birthDate: '2010-06-15', birthYear: 2010 })).id;
    coachId = (await mk('coach')).id;
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgId, role: 'athlete' },
      { userId: coachId, organizationId: orgId, role: 'coach' },
    ]);
  });

  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
    // Some tests change the metric's config: back to the migration's shape
    await db.execute(sql`UPDATE site_metrics SET dependent_metrics = ARRAY['FLY10_TIME', 'FLY10_TIME_RI30'],
      calculation_config = '{"dateMatchStrategy":"same_date","maxDateDifference":7,"missingSourceBehavior":"skip","alternativeSources":{"FLY10_TIME":["FLY10_TIME_RI30"]}}'::jsonb WHERE code = 'TOP_SPEED_MPH'`);
  });

  afterAll(async () => {
    await db.delete(importBatches).where(eq(importBatches.organizationId, orgId));
    await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, orgId));
    await db.delete(users).where(inArray(users.id, [athleteId, coachId]));
    await db.delete(organizations).where(eq(organizations.id, orgId));
    if (topSpeedBefore) {
      await db.execute(sql`
        UPDATE site_metrics SET is_derived = ${topSpeedBefore.is_derived}, formula = ${topSpeedBefore.formula},
          dependent_metrics = ${topSpeedBefore.dependent_metrics == null ? null : `{${topSpeedBefore.dependent_metrics.join(',')}}`}::text[], calculation_config = ${topSpeedBefore.calculation_config == null ? null : JSON.stringify(topSpeedBefore.calculation_config)}::jsonb
        WHERE code = 'TOP_SPEED_MPH'`);
    }
    if (createdMetrics.length > 0) {
      await db.execute(sql`DELETE FROM site_metrics WHERE code IN (${sql.join(createdMetrics.map((c) => sql`${c}`), sql`, `)})`);
    }
  });

  it('a 30 yd run-in fly alone gives a top speed (typed entry)', async () => {
    await typed('FLY10_TIME_RI30', 1.09);
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].value)).toBeCloseTo(mph(1.09), 2);
  });

  it('a 20 yd run-in fly alone gives a top speed (typed entry)', async () => {
    await typed('FLY10_TIME', 1.05);
    expect(Number((await topSpeeds())[0].value)).toBeCloseTo(mph(1.05), 2);
  });

  it('the faster of the two legs wins, whichever is entered last', async () => {
    await typed('FLY10_TIME', 1.05);
    await typed('FLY10_TIME_RI30', 1.09);
    expect((await topSpeeds()).map((r) => Number(r.value))).toEqual([expect.closeTo(mph(1.05), 2)]);
    await typed('FLY10_TIME_RI30', 1.0);
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].value)).toBeCloseTo(mph(1.0), 2);
  });

  it('deleting the faster leg falls back to the other', async () => {
    await typed('FLY10_TIME', 1.05);
    const fast = await typed('FLY10_TIME_RI30', 1.0);
    await service.deleteMeasurement(fast.id);
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].value)).toBeCloseTo(mph(1.05), 2);
  });

  it('CSV and photo entries (processNewMeasurement) give the same value', async () => {
    const [leg] = await db
      .insert(measurements)
      .values({ userId: athleteId, submittedBy: coachId, date: DAY, metric: 'FLY10_TIME_RI30', value: '1.090', units: 's', age: 15, isVerified: true, isCalculated: false } as any)
      .returning();
    await new DerivedMetricCalculator(db).processNewMeasurement(leg, { event: 'bulk_import', userId: coachId, sourceMeasurementId: leg.id });
    expect(Number((await topSpeeds())[0].value)).toBeCloseTo(mph(1.09), 2);
  });

  it('the createMissing backfill finds a day that only has a 30 yd run-in leg', async () => {
    await db.insert(measurements).values({ userId: athleteId, submittedBy: coachId, date: DAY, metric: 'FLY10_TIME_RI30', value: '1.090', units: 's', age: 15, isVerified: true, isCalculated: false } as any);
    expect(await topSpeeds()).toHaveLength(0);
    await new DerivedMetricCalculator(db).recalculateAllDerivedMetrics({ metricCode: 'TOP_SPEED_MPH', createMissing: true });
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].value)).toBeCloseTo(mph(1.09), 2);
  });

  it('the createMissing backfill leaves a day that has a direct top speed alone', async () => {
    await db.insert(measurements).values([
      { userId: athleteId, submittedBy: coachId, date: DAY, metric: 'FLY10_TIME', value: '1.050', units: 's', age: 15, isVerified: true, isCalculated: false },
      { userId: athleteId, submittedBy: coachId, date: DAY, metric: 'TOP_SPEED_MPH', value: '19.000', units: 'mph', age: 15, isVerified: true, isCalculated: false },
    ] as any);
    await new DerivedMetricCalculator(db).recalculateAllDerivedMetrics({ metricCode: 'TOP_SPEED_MPH', createMissing: true });
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(rows[0].isCalculated).toBe(false);
  });

  it('records the chosen leg as the source of the calculated value', async () => {
    await typed('FLY10_TIME', 1.05);
    const fast = await typed('FLY10_TIME_RI30', 1.0);
    const [row] = await topSpeeds();
    expect(row.calculatedFromMeasurementIds).toEqual([fast.id]);
    expect((row.calculationMetadata as { sourceValues?: Record<string, number> }).sourceValues).toEqual({ fly10_time: 1 });
  });

  it('matches the config case-insensitively (the production row used lowercase codes before the migration)', async () => {
    await db.execute(sql`UPDATE site_metrics SET dependent_metrics = ARRAY['fly10_time', 'fly10_time_ri30'],
      calculation_config = '{"dateMatchStrategy":"same_date","missingSourceBehavior":"skip","alternativeSources":{"fly10_time":["fly10_time_ri30"]}}'::jsonb WHERE code = 'TOP_SPEED_MPH'`);
    await typed('FLY10_TIME_RI30', 1.09);
    expect(Number((await topSpeeds())[0].value)).toBeCloseTo(mph(1.09), 2);
  });

  it('the createMissing backfill also works when the alternative code is listed first', async () => {
    await db.execute(sql`UPDATE site_metrics SET dependent_metrics = ARRAY['FLY10_TIME_RI30', 'FLY10_TIME'] WHERE code = 'TOP_SPEED_MPH'`);
    // The day only has the 20 yd run-in leg, whose code is the key, not the first dependent
    await db.insert(measurements).values({ userId: athleteId, submittedBy: coachId, date: DAY, metric: 'FLY10_TIME', value: '1.050', units: 's', age: 15, isVerified: true, isCalculated: false } as any);
    await new DerivedMetricCalculator(db).recalculateAllDerivedMetrics({ metricCode: 'TOP_SPEED_MPH', createMissing: true });
    expect(Number((await topSpeeds())[0].value)).toBeCloseTo(mph(1.05), 2);
  });

  it('an unverified leg gives no top speed', async () => {
    const [leg] = await db
      .insert(measurements)
      .values({ userId: athleteId, submittedBy: coachId, date: DAY, metric: 'FLY10_TIME', value: '1.050', units: 's', age: 15, isVerified: false, isCalculated: false } as any)
      .returning();
    await new DerivedMetricCalculator(db).processNewMeasurement(leg, { event: 'bulk_import', userId: coachId, sourceMeasurementId: leg.id });
    expect(await topSpeeds()).toHaveLength(0);
  });

  it('a 5, 10 or 15 yd run-in fly never gives a top speed', async () => {
    for (const metric of ['FLY10_TIME_RI5', 'FLY10_TIME_RI10', 'FLY10_TIME_RI15']) {
      const made = await db.execute<{ code: string }>(sql`INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision)
        VALUES (${metric}, ${metric}, 'speed', 's', 'lower_is_better', false, true, 940, 3) ON CONFLICT (code) DO NOTHING RETURNING code`);
      createdMetrics.push(...made.map((r) => r.code));
      await typed(metric, 1.1);
    }
    expect(await topSpeeds()).toHaveLength(0);
  });

  it('a device import Flying 20 uses its faster leg, here the 30 yd run-in leg', async () => {
    // split 1.10 (yd 20-30, FLY10_TIME), final 2.14 so yd 30-40 is 1.04 (FLY10_TIME_RI30)
    const parsed = await importer.parseAndMatch(flying20(1.1, 2.14), 'run.csv', 'dashr', orgId, coachId);
    await importer.commitBatch({
      batchId: parsed.batchId,
      duplicateStrategy: 'skip',
      addMissingEventMetrics: false,
      athletes: [{ csvName: `Chris ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId: orgId,
    });
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].value)).toBeCloseTo(mph(1.04), 2);
    expect(rows[0].isCalculated).toBe(true);
  });
});
