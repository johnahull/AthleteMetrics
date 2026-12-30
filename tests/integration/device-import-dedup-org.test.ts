/**
 * Device import without an event: duplicates are looked up in the importing organization only, so an athlete in two
 * organizations never has one organization's device rows replaced or counted by the other's import.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { eq, inArray } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { db } from '../../packages/api/db';
import { DeviceImportService } from '../../packages/api/services/device-import-service';
import { importBatches, measurements, organizations, userOrganizations, users } from '@shared/schema';

const DATE = '2026-10-13';

describe('device import: duplicates stay within the organization', () => {
  const importer = new DeviceImportService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lastName = `Diaz${suffix.replace(/[^a-z0-9]/gi, '')}`;
  let orgA: string;
  let orgB: string;
  let coachId: string;
  let athleteId: string;

  const HEADER = 'Date,First Name,Last Name,Type,Units,Final Time,Final Distance';
  const file = Buffer.from(`${HEADER}\n10/13/2026 17:27:42,Lucy,${lastName},Dash,Imperial,4.08,30`);

  const importInto = async (organizationId: string, duplicateStrategy: 'skip' | 'replace') => {
    const parsed = await importer.parseAndMatch(file, 'run.csv', 'dashr', organizationId, coachId, undefined, DATE);
    return importer.commitBatch({
      batchId: parsed.batchId,
      duplicateStrategy,
      addMissingEventMetrics: false,
      athletes: [{ csvName: `Lucy ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId,
    });
  };
  const athleteRows = () => db.select().from(measurements).where(eq(measurements.userId, athleteId));

  beforeAll(async () => {
    const orgs = await db.insert(organizations)
      .values([{ name: `DedupOrg A ${suffix}` }, { name: `DedupOrg B ${suffix}` }])
      .returning();
    [orgA, orgB] = orgs.map((o) => o.id);
    const inserted = await db.insert(users)
      .values(['athlete', 'coach'].map((name) => ({
        username: `deduporg-${name}-${suffix}`,
        emails: [`deduporg-${name}-${suffix}@test.com`],
        password: 'x',
        firstName: name === 'athlete' ? 'Lucy' : 'Coach',
        lastName: name === 'athlete' ? lastName : `Coach${suffix}`,
        fullName: `${name} ${suffix}`,
      })) as any)
      .returning();
    [athleteId, coachId] = inserted.map((u) => u.id);
    await db.insert(userOrganizations).values([orgA, orgB].flatMap((organizationId) => [
      { userId: athleteId, organizationId, role: 'athlete' },
      { userId: coachId, organizationId, role: 'coach' },
    ]));
  });

  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
  });

  afterAll(async () => {
    await db.delete(importBatches).where(inArray(importBatches.organizationId, [orgA, orgB]));
    await db.delete(userOrganizations).where(inArray(userOrganizations.organizationId, [orgA, orgB]));
    await db.delete(users).where(inArray(users.id, [athleteId, coachId]));
    await db.delete(organizations).where(inArray(organizations.id, [orgA, orgB]));
  });

  it.each(['replace', 'skip'] as const)('%s leaves the other organization alone', async (strategy) => {
    await importInto(orgA, 'replace');
    const before = await athleteRows();
    expect(before).toHaveLength(1);

    const result = await importInto(orgB, strategy);

    expect(result).toMatchObject({ measurementsCreated: 1, measurementsReplaced: 0, measurementsSkipped: 0 });
    const after = await athleteRows();
    expect(after.map((r) => r.organizationId).sort()).toEqual([orgA, orgB].sort());
    expect(after.map((r) => r.id)).toContain(before[0].id);
  });
});
