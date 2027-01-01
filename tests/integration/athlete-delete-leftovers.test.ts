/**
 * Deleting an athlete (storage.deleteAthlete) also removes what no foreign key reaches: wellness answers, event registrations,
 * sprint profiles, reports about the athlete, public team links that show them, their global identity and their invitations.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { ReportService } from '../../packages/api/services/report-service';
import {
  eventRegistrations, events, globalAthleteAuditLog, globalAthletes, invitations, reports, reportSnapshots, sprintFvProfiles, userGlobalAthleteLinks, waiverSubmissions, wellnessResponses,
} from '@shared/schema';
import { testFixtures, uid } from '../helpers/fixtures';

const fx = testFixtures('delleft_', () => { throw new Error('no requests here'); });
const soon = new Date(Date.now() + 86_400_000);
const identities: string[] = [];
let org: string;
let coach: any;
let eventId: string;

const report = async (reportType: string, config: object) =>
  (await db.insert(reports).values({ organizationId: org, name: `Report ${uid()}`, reportType, config } as typeof reports.$inferInsert).returning())[0];
const teamLink = async (...people: any[]) => {
  const { id } = await report('team', {});
  const [row] = await db.insert(reportSnapshots).values({
    reportId: id, publicToken: randomUUID(), expiresAt: soon, snapshotData: { athleteRankings: people.map((p) => ({ userId: p.id, userName: p.fullName })) },
  }).returning();
  return row;
};
const identityRow = async (id: string) => (await db.select().from(globalAthletes).where(eq(globalAthletes.id, id)))[0];

/** One row in each place, for one athlete */
const seed = async (tag: string) => {
  const athlete = await fx.mkUser(tag, { [org]: 'athlete' }, { birthDate: '2010-04-02' });
  const userId = athlete.id;
  await db.insert(sprintFvProfiles).values({
    userId, submittedBy: coach.id, organizationId: org, date: '2026-05-01', bodyMassKg: '40', distanceUnit: 'yards', splitTimesJson: {} as any, sourceMeasurementIds: [],
  });
  await db.insert(wellnessResponses).values({
    organizationId: org, templateId: 't', userId, userFullName: athlete.fullName, submittedAt: new Date(), date: '2026-05-01', responses: {},
  });
  await db.insert(eventRegistrations).values({ eventId, userId, userFullNameSnapshot: athlete.fullName });
  await report('eval', { athleteId: userId });
  await report('individual', { athleteId: userId });
  await report('individual', { athleteIds: [userId] }); // as older rows name the athlete
  const invite = { email: athlete.emails[0], organizationId: org, expiresAt: soon, firstName: 'Test' };
  await db.insert(invitations).values([
    { ...invite, role: 'athlete', token: randomUUID(), playerId: userId },
    { ...invite, role: 'athlete', token: randomUUID(), acceptedBy: userId, status: 'accepted' },
  ]);
  const [identity] = await db.insert(globalAthletes).values({
    canonicalFirstName: 'Test', canonicalLastName: tag, canonicalFullName: athlete.fullName, birthDate: '2010-04-02', primaryEmail: athlete.emails[0], verifiedEmails: athlete.emails,
  }).returning();
  identities.push(identity.id);
  await db.insert(userGlobalAthleteLinks).values({ userId, globalAthleteId: identity.id, linkStatus: 'confirmed', linkType: 'org_proposed' });
  await db.insert(globalAthleteAuditLog).values({ globalAthleteId: identity.id, action: 'created', actorType: 'system' });
  return { athlete, identity: identity.id, link: await teamLink(athlete) };
};

const rowsOf = async ({ athlete, identity, link }: Awaited<ReturnType<typeof seed>>) => ({
  fv: await db.select().from(sprintFvProfiles).where(eq(sprintFvProfiles.userId, athlete.id)),
  wellness: await db.select().from(wellnessResponses).where(eq(wellnessResponses.userId, athlete.id)),
  registrations: await db.select().from(eventRegistrations).where(eq(eventRegistrations.userId, athlete.id)),
  reports: (await db.select().from(reports).where(eq(reports.organizationId, org))).filter((r) => JSON.stringify(r.config).includes(athlete.id)),
  invitations: await db.select().from(invitations).where(eq(invitations.email, athlete.emails[0])),
  links: await db.select().from(reportSnapshots).where(eq(reportSnapshots.id, link.id)),
  identity: await identityRow(identity),
});

beforeAll(async () => {
  org = await fx.mkOrg('org');
  coach = await fx.mkUser('coach', { [org]: 'coach' });
  [{ id: eventId }] = await db.insert(events).values({
    organizationId: org, name: 'e', eventCode: uid(), startDate: new Date(), endDate: new Date(),
  } as typeof events.$inferInsert).returning();
});
afterAll(async () => {
  await db.delete(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, fx.userIds));
  await db.delete(globalAthletes).where(inArray(globalAthletes.id, identities));
  await fx.purge();
});

describe('storage.deleteAthlete', () => {
  it('leaves no row about the athlete, and changes nothing of another athlete', async () => {
    const [gone, stays] = [await seed('gone'), await seed('stays')];
    const shared = await teamLink(gone.athlete, stays.athlete);
    const several = await report('individual', { athleteIds: [gone.athlete.id, stays.athlete.id] });
    const [staffInvitation] = await db.insert(invitations).values({
      email: `${uid()}@example.com`, organizationId: org, role: 'coach', token: randomUUID(), expiresAt: soon, acceptedBy: gone.athlete.id, status: 'accepted',
    }).returning();
    const [waiver] = await db.insert(waiverSubmissions).values({ submissionId: randomUUID(), athleteUserId: gone.athlete.id, rawPayload: {} }).returning();
    const before = await rowsOf(stays);
    expect(before).toMatchObject({ fv: [{}], wellness: [{}], registrations: [{}], invitations: [{}, {}], links: [{}] });

    expect(await storage.deleteAthlete(gone.athlete.id)).toBe(true);

    const left = await rowsOf(gone);
    expect({ ...left, reports: left.reports.map((r) => r.id) }).toMatchObject({
      fv: [], wellness: [], registrations: [], invitations: [], links: [],
      reports: [several.id], // holds only the id, and is about the other athlete too
      identity: { canonicalFullName: '[Deleted]', birthDate: null, primaryEmail: null, verifiedEmails: [] },
    });
    expect(await db.select().from(globalAthleteAuditLog).where(eq(globalAthleteAuditLog.globalAthleteId, gone.identity))).toHaveLength(1);
    expect(await db.select().from(reportSnapshots).where(eq(reportSnapshots.id, shared.id))).toEqual([]);
    expect(await db.select({ by: invitations.acceptedBy }).from(invitations).where(eq(invitations.id, staffInvitation.id))).toEqual([{ by: null }]);
    expect(await db.select({ of: waiverSubmissions.athleteUserId }).from(waiverSubmissions).where(eq(waiverSubmissions.id, waiver.id))).toEqual([{ of: null }]);
    expect(await rowsOf(stays)).toEqual(before);
    await db.delete(waiverSubmissions).where(eq(waiverSubmissions.id, waiver.id));
  });

  it.each(['pending', 'rejected'] as const)('leaves the identity of another person with the same name alone when the own link was only %s', async (linkStatus) => {
    const { athlete: owner, identity } = await seed('samename');
    const namesake = await fx.mkUser('samename', { [org]: 'athlete' });
    await db.insert(userGlobalAthleteLinks).values({ userId: namesake.id, globalAthleteId: identity, linkStatus, linkType: 'org_proposed' });
    const before = await identityRow(identity);
    await storage.deleteAthlete(namesake.id);
    expect(await identityRow(identity)).toEqual(before);
    await storage.deleteAthlete(owner.id);
    expect((await identityRow(identity)).canonicalFullName).toBe('[Deleted]');
  });

  it('works for several athletes of one public link at the same time, as the bulk delete does', async () => {
    const people = await Promise.all(['a', 'b', 'c', 'd'].map((tag) => fx.mkUser(tag, { [org]: 'athlete' })));
    const links = [await teamLink(...people), await teamLink(...[...people].reverse())];
    await Promise.all(people.map((p) => storage.deleteAthlete(p.id)));
    expect(await db.select().from(reportSnapshots).where(inArray(reportSnapshots.id, links.map((l) => l.id)))).toEqual([]);
  });

  it('a public team link that is made during the deletion does not show the athlete', async () => {
    const racer = await fx.mkUser('racer', { [org]: 'athlete' });
    const { id } = await report('team', {});
    const service = new ReportService();
    const generated = (rankings: object[]) => ({ reportType: 'team', athleteRankings: rankings }) as any;
    const generate = vi.spyOn(service, 'generateTeamReport').mockImplementation(async () => {
      await storage.deleteAthlete(racer.id); // the data below was read before
      return generated([{ userId: racer.id, userName: racer.fullName }]);
    });
    await expect(service.createSnapshot(id, coach.id)).rejects.toThrow('deleted');
    expect(await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, id))).toEqual([]);

    // Results of an athlete who was deleted long ago have no name, and do not stop the link
    generate.mockResolvedValue(generated([{ userId: racer.id, userName: 'Unknown' }]));
    expect((await service.createSnapshot(id, coach.id)).reportId).toBe(id);
  });
});
