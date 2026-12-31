/**
 * AM-FEAT-015: rows of the CSV / OCR imports get the same metric-aware value
 * validation as any other MeasurementService write (0-3 for MQ scores, positive elsewhere).
 * Re-applies migration 0146 in beforeAll.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { measurements, organizations, userOrganizations, users } from '@shared/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('imported measurement value validation', () => {
  const service = new MeasurementService();
  let athleteId: string;
  let coachId: string;
  let orgId: string;

  beforeAll(async () => {
    const upSql = fs.readFileSync(path.resolve(__dirname, '../../migrations/0146_seed_mqi_metrics.sql'), 'utf-8');
    await db.execute(sql.raw(upSql));
  });

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const mk = async (tag: string) =>
      (
        await db
          .insert(users)
          .values({
            username: `imp-${tag}-${suffix}`,
            emails: [`imp-${tag}-${suffix}@test.com`],
            password: 'x',
            firstName: 'Imp',
            lastName: tag,
            fullName: `Imp ${tag}`,
            birthDate: '2008-01-01',
          } as any)
          .returning()
      )[0].id;
    athleteId = await mk('ath');
    coachId = await mk('coach');
    [{ id: orgId }] = await db.insert(organizations).values({ name: `Imp Org ${suffix}` }).returning();
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgId, role: 'athlete' },
      { userId: coachId, organizationId: orgId, role: 'coach' },
    ]);
  });

  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
    await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, orgId));
    await db.delete(users).where(inArray(users.id, [athleteId, coachId]));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  });

  const create = (metric: string, value: number, units?: string) =>
    service.createMeasurement({ userId: athleteId, metric, value, date: '2026-03-10' } as any, coachId, 'coach', undefined, {
      imported: true, suppressSideEffects: true, units, authorizedOrganizationId: orgId,
    });

  it('accepts a 0 MQ score', async () => {
    const m = await create('MQ_JUMP', 0);
    expect(Number(m.value)).toBe(0);
  });

  it.each([
    [4, /at most 3/],
    [-1, /at least 0/],
    [2.5, /whole number/],
  ])('rejects MQ score %s', async (value, message) => {
    await expect(create('MQ_JUMP', value)).rejects.toThrow(message);
    const rows = await db.select().from(measurements).where(eq(measurements.userId, athleteId));
    expect(rows).toHaveLength(0);
  });

  it('rejects NaN (unparseable CSV value)', async () => {
    await expect(create('FLY10_TIME', NaN)).rejects.toThrow(/finite number/);
  });

  it.each([
    ['FLY10_TIME', 0],
    ['RSI_ASYM', -5],
    ['NO_SUCH_METRIC', 0],
  ])('rejects non-positive %s (%s)', async (metric, value) => {
    await expect(create(metric, value)).rejects.toThrow(/positive/i);
    const rows = await db.select().from(measurements).where(eq(measurements.userId, athleteId));
    expect(rows).toHaveLength(0);
  });

  it('rejects a manual MQ total (MQI_TOTAL / MQ_TRANSITION_TOTAL) and writes nothing', async () => {
    await expect(create('MQI_TOTAL', 12)).rejects.toThrow(/calculated automatically/);
    await expect(create('MQ_TRANSITION_TOTAL', 6)).rejects.toThrow(/calculated automatically/);
    const rows = await db.select().from(measurements).where(eq(measurements.userId, athleteId));
    expect(rows).toHaveLength(0);
  });

  it("stores an MQ score with the metric's configured unit", async () => {
    const m = await create('MQ_JUMP', 2);
    expect(m.units).toBe('score');
  });

  // The CSV import fills a missing unit with getDefaultUnit(metric) = 's';
  // an MQ score keeps 'score', while a standard metric honors the caller's unit.
  it("keeps 'score' for an MQ score even when the caller supplies another unit", async () => {
    const mq = await create('MQ_JUMP', 2, 's');
    expect(mq.units).toBe('score');
    const std = await create('FLY10_TIME', 1.5, 'ms');
    expect(std.units).toBe('ms');
  });

  it('accepts a positive standard value', async () => {
    const m = await create('FLY10_TIME', 1.52);
    expect(Number(m.value)).toBe(1.52);
  });
});
