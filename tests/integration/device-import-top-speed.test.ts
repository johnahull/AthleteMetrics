/**
 * Device import: a yard dash gives the 20 and 30 yd run-in flies (yards 20-30 and 30-40) and the calculator makes
 * TOP_SPEED_MPH from the faster one (10 / time * 2.045, in mph). A slower re-import never replaces a faster top speed.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { db } from '../../packages/api/db';
import { DeviceImportService } from '../../packages/api/services/device-import-service';
import { importBatches, measurements, organizations, userOrganizations, users } from '@shared/schema';

const HEADER =
  'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed';

describe('device import: derived top speed', () => {
  const importer = new DeviceImportService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lastName = `Speed${suffix.replace(/[^a-z0-9]/gi, '')}`;
  let orgId: string;
  let coachId: string;
  let athleteId: string;
  const createdMetrics: string[] = [];
  let topSpeedBefore: { is_derived: boolean; formula: string | null; dependent_metrics: string[] | null; calculation_config: unknown } | null = null;

  /** One 40 yd Dash row with 10 / 20 / 30 yd gates; the 30-40 gap is final - 4.3 */
  const row = (final: number) => {
    const cols = new Array(HEADER.split(',').length).fill('');
    Object.assign(cols, { 0: '12/03/2026 10:00:00', 1: 'Lucy', 3: lastName, 4: 'Dash', 6: 'Imperial', 8: '1.8', 9: '10', 11: '3.1', 12: '20', 14: '4.3', 15: '30', 26: String(final), 27: '40' });
    return cols.join(',');
  };
  const file = (...rows: string[]) => Buffer.from([HEADER, ...rows].join('\n'));
  const importFile = async (buffer: Buffer, duplicateStrategy: 'skip' | 'replace') => {
    const parsed = await importer.parseAndMatch(buffer, 'run.csv', 'dashr', orgId, coachId);
    return importer.commitBatch({
      batchId: parsed.batchId,
      duplicateStrategy,
      addMissingEventMetrics: false,
      athletes: [{ csvName: `Lucy ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId: orgId,
    });
  };
  const topSpeeds = () =>
    db.select().from(measurements).where(and(eq(measurements.userId, athleteId), eq(measurements.metric, 'TOP_SPEED_MPH')));

  beforeAll(async () => {
    // The CI seed has TOP_SPEED_MPH (mph, higher is better) but no yard dash split codes
    const inserted = await db.execute<{ code: string }>(sql`
      INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision)
      VALUES
        ('DASH_10YD', 'Test 10 yd', 'speed', 's', 'lower_is_better', false, true, 920, 3),
        ('DASH_20YD', 'Test 20 yd', 'speed', 's', 'lower_is_better', false, true, 921, 3),
        ('DASH_30YD', 'Test 30 yd', 'speed', 's', 'lower_is_better', false, true, 923, 3)
      ON CONFLICT (code) DO NOTHING
      RETURNING code
    `);
    createdMetrics.push(...inserted.map((r) => r.code));
    // TOP_SPEED_MPH as production has it after migration 0195; restored in afterAll (the CI seed has a plain metric)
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
    const [org] = await db.insert(organizations).values({ name: `TopSpeed Org ${suffix}` }).returning();
    orgId = org.id;
    const mk = async (name: string, extra: object = {}) =>
      (
        await db
          .insert(users)
          .values({
            username: `topspeed-${name}-${suffix}`,
            emails: [`topspeed-${name}-${suffix}@test.com`],
            password: 'x',
            firstName: name === 'athlete' ? 'Lucy' : 'Coach',
            lastName: name === 'athlete' ? lastName : `Coach${suffix}`,
            fullName: `${name} ${suffix}`,
            ...extra,
          } as any)
          .returning()
      )[0];
    athleteId = (await mk('athlete', { birthDate: '2008-06-15', birthYear: 2008 })).id;
    coachId = (await mk('coach')).id;
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgId, role: 'athlete' },
      { userId: coachId, organizationId: orgId, role: 'coach' },
    ]);
  });

  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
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

  it('makes the top speed from the faster of the 20 and 30 yd run-in flies of the dash', async () => {
    await importFile(file(row(5.2)), 'skip');
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    // 10 / 0.9 s (yards 30-40, FLY10_TIME_RI30) * 2.045; yards 20-30 took 1.2 s
    expect(Number(rows[0].value)).toBeCloseTo(22.72, 2);
    expect(rows[0].units).toBe('mph');
    expect(rows[0].isCalculated).toBe(true);
  });

  it('a slower replace re-import keeps the faster top speed (higher is better), a faster one raises it', async () => {
    await importFile(file(row(5.2)), 'skip');
    await importFile(file(row(5.4)), 'replace');
    expect((await topSpeeds()).map((r) => Number(r.value))).toEqual([expect.closeTo(22.72, 2)]);
    await importFile(file(row(5.15)), 'replace');
    // 30-40 yd in 0.85 s
    expect((await topSpeeds()).map((r) => Number(r.value))).toEqual([expect.closeTo(24.06, 2)]);
  });
});
