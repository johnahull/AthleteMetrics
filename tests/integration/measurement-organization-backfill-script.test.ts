/**
 * The backfill gives an organization only to verified, staff-entered measurements whose athlete belonged to exactly
 * one organization on that date. It writes nothing without --apply and lists every row it leaves alone.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { events, measurements, organizations, teams, userOrganizations, userTeams, users } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { assignOrganizations, findMeasurementsWithoutOrganization } from '../../scripts/backfill-measurement-organization';

const PREFIX = 'orgbackfill_';
const DATE = '2026-03-10';
const BEFORE = new Date('2026-01-01T12:00:00Z');
const id = () => crypto.randomBytes(5).toString('hex');

describe('measurement organization backfill script', () => {
  let orgA: string, orgB: string, teamA: string, teamA2: string, teamB: string, eventB: string;
  let coachA: string, coachB: string, siteAdmin: string, departed: string, coachBAthleteA: string;
  let orglessEvent: string;

  const makeUser = async (extra: Partial<typeof users.$inferInsert> = {}) => {
    const name = `${PREFIX}${id()}`;
    const [user] = await db.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: 'x', firstName: 'O', lastName: 'B', fullName: 'O B', ...extra,
    }).returning();
    return user.id;
  };
  const member = (userId: string, organizationId: string, createdAt = BEFORE, role = 'athlete') =>
    db.insert(userOrganizations).values({ userId, organizationId, role, createdAt });
  const onTeam = (userId: string, teamId: string, extra: Partial<typeof userTeams.$inferInsert> = {}) =>
    db.insert(userTeams).values({ userId, teamId, joinedAt: BEFORE, ...extra });
  const measure = async (userId: string, extra: Partial<typeof measurements.$inferInsert> = {}) => {
    const [row] = await db.insert(measurements).values({
      userId, submittedBy: coachA, verifiedBy: coachA, isVerified: true, date: DATE, age: 16, metric: 'VERTICAL_JUMP',
      value: '30', units: 'in', createdAt: new Date(`${DATE}T18:00:00Z`), ...extra,
    }).returning();
    return row.id;
  };
  const find = async (measurementId: string) =>
    (await findMeasurementsWithoutOrganization()).find((r) => r.id === measurementId);
  const organizationOf = async (measurementId: string) =>
    (await db.select().from(measurements).where(eq(measurements.id, measurementId)))[0].organizationId;

  beforeAll(async () => {
    const orgs = await db.insert(organizations).values([{ name: `${PREFIX}A${id()}` }, { name: `${PREFIX}B${id()}` }]).returning();
    [orgA, orgB] = orgs.map((o) => o.id);
    const made = await db.insert(teams).values([
      { name: 'A', organizationId: orgA, level: 'College' },
      { name: 'A2', organizationId: orgA, level: 'College', isArchived: true },
      { name: 'B', organizationId: orgB, level: 'College' },
    ]).returning();
    [teamA, teamA2, teamB] = made.map((t) => t.id);
    coachA = await makeUser();
    coachB = await makeUser();
    departed = await makeUser();
    coachBAthleteA = await makeUser();
    await member(coachBAthleteA, orgA);
    await member(coachBAthleteA, orgB, BEFORE, 'coach');
    siteAdmin = await makeUser({ isSiteAdmin: true });
    await member(coachA, orgA, BEFORE, 'coach');
    await member(coachB, orgB, BEFORE, 'coach');
    await member(siteAdmin, orgB, BEFORE, 'coach');
    const [event] = await db.insert(events).values({
      name: 'E', organizationId: orgB, createdBy: coachB, startDate: new Date(`${DATE}T00:00:00Z`), endDate: new Date(`${DATE}T00:00:00Z`),
    } as any).returning();
    eventB = event.id;
    const [orgless] = await db.insert(events).values({
      name: 'N', createdBy: coachA, startDate: new Date(`${DATE}T00:00:00Z`), endDate: new Date(`${DATE}T00:00:00Z`),
    } as any).returning();
    orglessEvent = orgless.id;
  });

  afterAll(async () => {
    await db.delete(events).where(inArray(events.id, [eventB, orglessEvent]));
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgA, orgB] });
  });

  describe('assigns the only organization on that date', () => {
    it.each<[string, (athlete: string) => Promise<unknown>, Partial<typeof measurements.$inferInsert>?]>([
      ['by membership', (a) => member(a, orgA)],
      ['by several teams of it, one archived since', async (a) => { await onTeam(a, teamA); await onTeam(a, teamA2); }],
      ['by a team the athlete left later', (a) => onTeam(a, teamA, { isActive: false, leftAt: new Date('2026-05-01T00:00:00Z') })],
      ['when the other organization ended before', async (a) => {
        await member(a, orgA);
        await onTeam(a, teamB, { isActive: false, leftAt: new Date('2026-02-01T00:00:00Z') });
      }],
    ])('%s', async (_name, setup, extra) => {
      const athlete = await makeUser();
      await setup(athlete);
      expect(await find(await measure(athlete, extra))).toMatchObject({ organizationId: orgA, reason: null });
    });

    it('for a row entered by a site admin', async () => {
      const athlete = await makeUser();
      await member(athlete, orgA);
      expect(await find(await measure(athlete, { submittedBy: siteAdmin }))).toMatchObject({ organizationId: orgA });
    });
  });

  describe('lists, without an organization', () => {
    it.each<[string, (athlete: string) => Promise<unknown>, () => Partial<typeof measurements.$inferInsert>, RegExp]>([
      ['two organizations on that date', async (a) => { await member(a, orgA); await onTeam(a, teamB); }, () => ({}), /several organizations/],
      ['another one joined before the row was written (a later import of older results)', async (a) => {
        await member(a, orgA);
        await member(a, orgB, new Date('2026-06-01T00:00:00Z'));
      }, () => ({ createdAt: new Date('2026-06-01T01:00:00Z') }), /several organizations/],
      // Removing and re-adding restarts the start date, so a later one does not prove the tie was absent
      ['another one recorded after the row was written (a re-inserted membership)', async (a) => {
        await member(a, orgA);
        await member(a, orgB, new Date('2026-08-01T00:00:00Z'));
      }, () => ({}), /several organizations/],
      ['another team recorded after the row was written', async (a) => {
        await member(a, orgA);
        await onTeam(a, teamB, { joinedAt: new Date('2026-08-01T00:00:00Z'), createdAt: new Date('2026-08-01T00:00:00Z') });
      }, () => ({}), /several organizations/],
      ['another one left at an unknown time', async (a) => { await member(a, orgA); await onTeam(a, teamB, { isActive: false }); },
        () => ({}), /several organizations/],
      ['none on that date, one later', (a) => member(a, orgA, new Date('2026-06-01T00:00:00Z')), () => ({}), /no organization/],
      ['none at all', async () => {}, () => ({}), /no organization/],
      ["a team of another organization on the row", (a) => member(a, orgA), () => ({ teamId: teamB }), /team/],
      ['a deleted team on the row', (a) => member(a, orgA), () => ({ teamId: crypto.randomUUID() }), /team/],
      ['an event of another organization on the row', (a) => member(a, orgA), () => ({ eventId: eventB }), /event/],
      ['entered by staff of another organization only', (a) => member(a, orgA), () => ({ submittedBy: coachB }), /entered by/],
      ['entered by someone who has left every organization', (a) => member(a, orgA), () => ({ submittedBy: departed }), /entered by/],
      ['entered by an athlete of it who coaches elsewhere', (a) => member(a, orgA), () => ({ submittedBy: coachBAthleteA }),
        /entered by/],
      ['a deleted event on the row', (a) => member(a, orgA), () => ({ eventId: crypto.randomUUID() }), /event/],
      ['an event without an organization on the row', (a) => member(a, orgA), () => ({ eventId: orglessEvent }), /event/],
      ['a team of another organization rejoined since the row was written', async (a) => {
        await member(a, orgA);
        await onTeam(a, teamB, { joinedAt: new Date('2026-08-01T00:00:00Z'), createdAt: BEFORE });
      }, () => ({}), /several organizations/],
    ])('%s', async (_name, setup, extra, reason) => {
      const athlete = await makeUser();
      await setup(athlete);
      const measurementId = await measure(athlete, extra());
      const found = await find(measurementId);
      expect(found).toMatchObject({ organizationId: null });
      expect(found!.reason).toMatch(reason);
      await assignOrganizations();
      expect(await organizationOf(measurementId)).toBeNull();
    });
  });

  it('never considers self-submitted, unverified or already assigned rows', async () => {
    const athlete = await makeUser();
    await member(athlete, orgA);
    const own = await measure(athlete, { submittedBy: athlete });
    const unverified = await measure(athlete, { isVerified: false, verifiedBy: null });
    const assigned = await measure(athlete, { organizationId: orgB });
    const ids = (await findMeasurementsWithoutOrganization()).map((r) => r.id);
    for (const measurementId of [own, unverified, assigned]) expect(ids).not.toContain(measurementId);
    await assignOrganizations();
    expect(await Promise.all([own, unverified, assigned].map(organizationOf))).toEqual([null, null, orgB]);
  });

  it('writes only with --apply, and a second run has nothing left to assign', async () => {
    const athlete = await makeUser();
    await member(athlete, orgA);
    const measurementId = await measure(athlete);
    const run = (...args: string[]) =>
      execFileSync('npx', ['tsx', 'scripts/backfill-measurement-organization.ts', ...args], { encoding: 'utf8', env: process.env });

    const dry = run();
    expect(dry).toContain('Dry run');
    expect(dry).toContain(measurementId);
    expect(await organizationOf(measurementId)).toBeNull();

    expect(run('--apply')).toContain(`${measurementId}`);
    expect(await organizationOf(measurementId)).toBe(orgA);
    expect(await assignOrganizations()).toEqual([]);
  }, 60_000);
});
