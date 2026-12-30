/**
 * Device import: the linked event must belong to the organization the import is for.
 * An event without an organization is for site admins only.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { eq, inArray, sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { db } from '../../packages/api/db';
import { DeviceImportService } from '../../packages/api/services/device-import-service';
import { eventMetrics, events, importBatches, measurements, organizations, userOrganizations, users } from '@shared/schema';

const HEADER =
  'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed';

describe('device import: event organization scope', () => {
  const importer = new DeviceImportService();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lastName = `Scope${suffix.replace(/[^a-z0-9]/gi, '')}`;
  let orgId: string;
  let otherOrgId: string;
  let coachId: string;
  let athleteId: string;
  let ownEventId: string;
  let foreignEventId: string;
  let orglessEventId: string;
  const createdMetrics: string[] = [];

  const cols = new Array(HEADER.split(',').length).fill('');
  Object.assign(cols, { 0: '12/05/2026 10:00:00', 1: 'Chris', 3: lastName, 4: 'Flying', 6: 'Imperial', 7: '20', 8: '1.05', 9: '10', 26: '2.14', 27: '20' });
  const file = Buffer.from([HEADER, cols.join(',')].join('\n'));

  const parse = (eventId: string, isSiteAdmin?: boolean) =>
    importer.parseAndMatch(file, 'run.csv', 'dashr', orgId, coachId, eventId, undefined, isSiteAdmin);
  const commit = (batchId: string, isSiteAdmin?: boolean) =>
    importer.commitBatch({
      batchId,
      duplicateStrategy: 'skip',
      addMissingEventMetrics: true,
      athletes: [{ csvName: `Chris ${lastName}`, matchedAthleteId: athleteId, included: true }],
      committedBy: coachId,
      organizationId: orgId,
      isSiteAdmin,
    });
  /** A batch parsed for the own event, then pointed at another one (stored before the check existed) */
  const batchFor = async (eventId: string) => {
    const { batchId } = await parse(ownEventId);
    await db.update(importBatches).set({ eventId }).where(eq(importBatches.id, batchId));
    return batchId;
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

    orgId = (await db.insert(organizations).values({ name: `Scope Org ${suffix}` }).returning())[0].id;
    otherOrgId = (await db.insert(organizations).values({ name: `Scope Other ${suffix}` }).returning())[0].id;
    const mk = async (name: string, firstName: string, last: string) =>
      (await db.insert(users).values({
        username: `scope-${name}-${suffix}`,
        emails: [`scope-${name}-${suffix}@test.com`],
        password: 'x',
        firstName,
        lastName: last,
        fullName: `${firstName} ${last}`,
      } as any).returning())[0].id;
    athleteId = await mk('athlete', 'Chris', lastName);
    coachId = await mk('coach', 'Coach', `Coach${suffix}`);
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgId, role: 'athlete' },
      { userId: coachId, organizationId: orgId, role: 'coach' },
    ]);
    const mkEvent = async (organizationId: string | null, name: string) =>
      (await db.insert(events).values({
        organizationId, name, startDate: new Date('2026-12-05T00:00:00Z'), createdBy: coachId,
      } as any).returning())[0].id;
    ownEventId = await mkEvent(orgId, `Own ${suffix}`);
    foreignEventId = await mkEvent(otherOrgId, `Foreign ${suffix}`);
    orglessEventId = await mkEvent(null, `Orgless ${suffix}`);
  });

  afterAll(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
    await db.delete(importBatches).where(eq(importBatches.organizationId, orgId));
    await db.delete(events).where(inArray(events.id, [ownEventId, foreignEventId, orglessEventId]));
    await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, orgId));
    await db.delete(users).where(inArray(users.id, [athleteId, coachId]));
    await db.delete(organizations).where(inArray(organizations.id, [orgId, otherOrgId]));
    if (createdMetrics.length > 0) {
      await db.execute(sql`DELETE FROM site_metrics WHERE code IN (${sql.join(createdMetrics.map((c) => sql`${c}`), sql`, `)})`);
    }
  });

  it('parse refuses another organization\'s event, also for a site admin', async () => {
    await expect(parse(foreignEventId)).rejects.toThrow('Event not found');
    await expect(parse(foreignEventId, true)).rejects.toThrow('Event not found');
  });

  it('parse refuses an unknown event', async () => {
    await expect(parse('00000000-0000-4000-8000-000000000000')).rejects.toThrow('Event not found');
  });

  it('an event without an organization is for site admins only', async () => {
    await expect(parse(orglessEventId)).rejects.toThrow('Event not found');
    await expect(commit(await batchFor(orglessEventId))).rejects.toThrow('Event not found');
    await expect(parse(orglessEventId, true)).resolves.toHaveProperty('batchId');
  });

  it('commit refuses a stored batch that points at another organization\'s event', async () => {
    await expect(commit(await batchFor(foreignEventId))).rejects.toThrow('Event not found');
    expect(await db.select().from(measurements).where(eq(measurements.eventId, foreignEventId))).toHaveLength(0);
    expect(await db.select().from(eventMetrics).where(eq(eventMetrics.eventId, foreignEventId))).toHaveLength(0);
  });

  it('the own event still imports', async () => {
    const { batchId } = await parse(ownEventId);
    await expect(commit(batchId)).resolves.toMatchObject({ athletesImported: 1 });
  });
});
