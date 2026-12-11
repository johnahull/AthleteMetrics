/**
 * Device import: derived metrics are recalculated for the dates that were written.
 * Without a date the calculator only revisits days that already have a calculated row, so a Flying 20 on a new day
 * never got its first calculated TOP_SPEED_MPH (production: 10 / fly10_time * 2.045).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { db } from '../../packages/api/db';
import { DeviceImportService } from '../../packages/api/services/device-import-service';
import { customOrgMetrics, importBatches, measurements, organizations, userOrganizations, users } from '@shared/schema';

const HEADER =
  'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed';

describe('device import: recalculation uses the imported dates', () => {
  const importer = new DeviceImportService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lastName = `Recalc${suffix.replace(/[^a-z0-9]/gi, '')}`;
  let orgId: string;
  let coachId: string;
  let athleteId: string;
  const createdMetrics: string[] = [];
  const ORG_DERIVED = `ORG_FLY_COPY_${Date.now()}`;
  let topSpeedBefore: { is_derived: boolean; formula: string | null; dependent_metrics: string[] | null; calculation_config: unknown } | null = null;

  /** A Flying 20 row (Start 20, Final 20) with a gate at 10: legs FLY10_TIME (split) and FLY10_TIME_RI30 (final - split) */
  const flying20 = (day: string, split: number, final: number) => {
    const cols = new Array(HEADER.split(',').length).fill('');
    Object.assign(cols, { 0: `${day} 10:00:00`, 1: 'Chris', 3: lastName, 4: 'Flying', 6: 'Imperial', 7: '20', 8: String(split), 9: '10', 26: String(final), 27: '20' });
    return cols.join(',');
  };
  const file = (...rows: string[]) => Buffer.from([HEADER, ...rows].join('\n'));
  const parse = (buffer: Buffer) => importer.parseAndMatch(buffer, 'run.csv', 'dashr', orgId, coachId);
  const commit = (batchId: string, duplicateStrategy: 'skip' | 'replace' = 'skip') =>
    importer.commitBatch({
      batchId,
      duplicateStrategy,
      addMissingEventMetrics: false,
      athletes: [{ csvName: `Chris ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId: orgId,
    });
  const topSpeeds = () =>
    db
      .select()
      .from(measurements)
      .where(and(eq(measurements.userId, athleteId), eq(measurements.metric, 'TOP_SPEED_MPH')));

  beforeAll(async () => {
    // The CI seed has FLY10_TIME and the RI variants but not FLY20_TIME; insert what is missing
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

    // TOP_SPEED_MPH as it is configured in production: a derived metric fed by the 20 yd run-in fly.
    // Restored in afterAll (the CI seed has it as a plain metric; the earlier test files never set a formula).
    const existing = await db.execute<any>(sql`SELECT is_derived, formula, dependent_metrics, calculation_config FROM site_metrics WHERE code = 'TOP_SPEED_MPH'`);
    topSpeedBefore = (existing[0] as any) ?? null;
    await db.execute(sql`
      INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision, is_derived, formula, dependent_metrics, calculation_config)
      VALUES ('TOP_SPEED_MPH', 'Top Speed (MPH)', 'speed', 'mph', 'higher_is_better', false, true, 924, 2, true,
        '10/fly10_time*2.045', ARRAY['fly10_time'], '{"dateMatchStrategy":"same_date","maxDateDifference":7,"missingSourceBehavior":"skip"}'::jsonb)
      ON CONFLICT (code) DO UPDATE SET is_derived = true, formula = EXCLUDED.formula, dependent_metrics = EXCLUDED.dependent_metrics, calculation_config = EXCLUDED.calculation_config
    `);
    if (!topSpeedBefore) createdMetrics.push('TOP_SPEED_MPH');

    const [org] = await db.insert(organizations).values({ name: `Recalc Org ${suffix}` }).returning();
    orgId = org.id;
    // An organization's own derived metric: it is only created for the organization that triggered the calculation
    await db.insert(customOrgMetrics).values({
      organizationId: orgId, code: ORG_DERIVED, label: 'Org fly copy', unit: 's', metricType: 'lower_is_better',
      isDerived: true, formula: 'fly10_time * 1', dependentMetrics: ['FLY10_TIME'],
      calculationConfig: { dateMatchStrategy: 'same_date', missingSourceBehavior: 'skip' },
    } as any);
    const mk = async (name: string, extra: object = {}) =>
      (
        await db
          .insert(users)
          .values({
            username: `recalc-${name}-${suffix}`,
            emails: [`recalc-${name}-${suffix}@test.com`],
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
  });

  afterAll(async () => {
    await db.delete(importBatches).where(eq(importBatches.organizationId, orgId));
    await db.delete(customOrgMetrics).where(eq(customOrgMetrics.organizationId, orgId));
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

  it('creates the first calculated top speed on a new day (Flying 20, leg 1 of 1.05 s)', async () => {
    const parsed = await parse(file(flying20('12/05/2026', 1.05, 2.14)));
    await commit(parsed.batchId);
    const rows = await topSpeeds();
    expect(rows).toHaveLength(1);
    expect(rows[0].isCalculated).toBe(true);
    expect(rows[0].date).toBe('2026-12-05');
    // 10 / 1.05 * 2.045
    expect(Number(rows[0].value)).toBeCloseTo(19.476, 2);
  });

  it("creates an organization's own derived metric on a new day too", async () => {
    const parsed = await parse(file(flying20('12/05/2026', 1.05, 2.14)));
    await commit(parsed.batchId);
    const rows = await db
      .select()
      .from(measurements)
      .where(and(eq(measurements.userId, athleteId), eq(measurements.metric, ORG_DERIVED)));
    expect(rows).toHaveLength(1);
    expect(rows[0].isCalculated).toBe(true);
    expect(Number(rows[0].value)).toBeCloseTo(1.05, 3);
  });

  it('a rollback removes the calculated top speed again', async () => {
    const parsed = await parse(file(flying20('12/05/2026', 1.05, 2.14)));
    await commit(parsed.batchId);
    expect(await topSpeeds()).toHaveLength(1);
    await importer.rollbackBatch(parsed.batchId, coachId, orgId);
    expect(await topSpeeds()).toHaveLength(0);
  });
});
