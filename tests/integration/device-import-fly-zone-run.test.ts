/**
 * Device import: both 10 yd legs of one 20 yd DashR fly zone are one run.
 *
 * The parser splits a Flying row with Start Distance 20 and a gate at 10 into a FLY10_TIME leg and a
 * FLY10_TIME_RI30 leg. The import writes them with one calculationMetadata.runId so a reader can show the zone
 * as one rep; a plain 10 yd fly keeps its own run id. Uses only seeded FLY10 metrics (CI database shape).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { eq, inArray } from 'drizzle-orm';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { db } from '../../packages/api/db';
import { DeviceImportService } from '../../packages/api/services/device-import-service';
import { importBatches, measurements, organizations, userOrganizations, users } from '@shared/schema';

const DATE = '2026-10-13';
const HEADER =
  'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';

describe('device import: one run id for both legs of a 20 yd fly zone', () => {
  const importer = new DeviceImportService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lastName = `Zone${suffix.replace(/[^a-z0-9]/gi, '')}`;
  let orgId: string;
  let coachId: string;
  let athleteId: string;

  /** One Flying row: `start` = Start Distance, `final` the Final Time at `distance` yd, optional gate at 10 yd. */
  const flying = (time: string, start: number, distance: number, final: number, split?: number) => {
    const cols = new Array(57).fill('');
    Object.assign(cols, { 0: `10/13/2026 ${time}`, 1: 'Lucy', 3: lastName, 4: 'Flying', 6: 'Imperial', 7: String(start), 26: String(final), 27: String(distance) });
    if (split !== undefined) Object.assign(cols, { 8: String(split), 9: '10' });
    return cols.join(',');
  };

  beforeAll(async () => {
    const [org] = await db.insert(organizations).values({ name: `FlyZone Org ${suffix}` }).returning();
    orgId = org.id;
    const mk = async (name: string, extra: object = {}) =>
      (
        await db
          .insert(users)
          .values({
            username: `flyzone-${name}-${suffix}`,
            emails: [`flyzone-${name}-${suffix}@test.com`],
            password: 'x',
            firstName: name === 'athlete' ? 'Lucy' : 'Coach',
            lastName: name === 'athlete' ? lastName : `Coach${suffix}`,
            fullName: `${name} ${suffix}`,
            ...extra,
          } as any)
          .returning()
      )[0];
    athleteId = (await mk('athlete', { birthDate: '2008-01-01', birthYear: 2008 })).id;
    coachId = (await mk('coach')).id;
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgId, role: 'athlete' },
      { userId: coachId, organizationId: orgId, role: 'coach' },
    ]);
  });

  beforeEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
  });

  const importRows = async (rows: string[]) => {
    const parsed = await importer.parseAndMatch(Buffer.from([HEADER, ...rows].join('\n')), 'fly.csv', 'dashr', orgId, coachId, undefined, DATE);
    return importer.commitBatch({
      batchId: parsed.batchId,
      duplicateStrategy: 'replace',
      addMissingEventMetrics: false,
      athletes: [{ csvName: `Lucy ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId: orgId,
    });
  };

  it('counts a 20 yd zone as one run: one zone + one 10 yd fly is 2 runs from 3 rows', async () => {
    const result = await importRows([flying('10:00:00', 20, 20, 2.2, 1.12), flying('10:10:00', 10, 10, 1.2)]);
    expect(result).toMatchObject({ runsCreated: 2, measurementsCreated: 3 });
  });

  afterAll(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
    await db.delete(importBatches).where(eq(importBatches.organizationId, orgId));
    await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, orgId));
    await db.delete(users).where(inArray(users.id, [athleteId, coachId]));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  });

  it('shares one run id per zone, a new one per zone, and keeps a 10 yd fly on its own', async () => {
    const rows = [
      flying('10:00:00', 20, 20, 2.2, 1.12), // zone 1: FLY10_TIME 1.12 + FLY10_TIME_RI30 1.08
      flying('10:05:00', 20, 20, 2.27, 1.17), // zone 2: FLY10_TIME 1.17 + FLY10_TIME_RI30 1.10
      flying('10:10:00', 10, 10, 1.2), // plain 10 yd fly: FLY10_TIME_RI10
    ];
    const parsed = await importer.parseAndMatch(Buffer.from([HEADER, ...rows].join('\n')), 'fly.csv', 'dashr', orgId, coachId, undefined, DATE);
    await importer.commitBatch({
      batchId: parsed.batchId,
      duplicateStrategy: 'replace',
      addMissingEventMetrics: false,
      athletes: [{ csvName: `Lucy ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId: orgId,
    });

    const stored = await db.select().from(measurements).where(eq(measurements.userId, athleteId));
    const runOf = (metric: string, value: string) =>
      (stored.find((m) => m.metric === metric && m.value === value)?.calculationMetadata as any)?.runId as string | undefined;

    const zone1 = runOf('FLY10_TIME', '1.120');
    const zone2 = runOf('FLY10_TIME', '1.170');
    const single = runOf('FLY10_TIME_RI10', '1.200');
    expect(zone1).toBeTruthy();
    expect(zone2).toBeTruthy();
    expect(single).toBeTruthy();
    expect(runOf('FLY10_TIME_RI30', '1.080')).toBe(zone1);
    expect(runOf('FLY10_TIME_RI30', '1.100')).toBe(zone2);
    expect(new Set([zone1, zone2, single]).size).toBe(3);
  });
});
