/**
 * What a privacy export contains: every table with data about the athlete, on every account of the athlete, and nothing of a
 * sibling or of the other parent. The classification of every place is in athlete-data-registry.test.ts.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import express, { type Express } from 'express';
import { randomUUID } from 'crypto';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  achievementDefinitions, athleteFormReviews, athleteProfiles, auditLogs, coppaAuditLog, evaluationRefundChecks, eventInvitations, eventRegistrations, events,
  globalAthleteAuditLog, globalAthleteClaims, globalAthletes, goals, invitations, measurements, parentalConsents, parentAthleteLinks, parentLinkRequests, reports, reportShares,
  sprintFvProfiles, teams, userAchievements, userGlobalAthleteLinks, users, userTeams, waiverSubmissions,
} from '@shared/schema';
import { COPPA_ACTIONS } from '@shared/coppa-utils';
import { testFixtures, uid } from '../helpers/fixtures';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
const mails = vi.hoisted(() => ({ sendExportReadyNotification: vi.fn().mockResolvedValue(true) }));
vi.mock('../../packages/api/services/email-service', () => ({ emailService: mails, EmailService: vi.fn().mockImplementation(function () { return mails; }) }));

import { registerRoutes } from '../../packages/api/routes';

const OTHER = 'another parent or guardian';
const tomorrow = new Date(Date.now() + 86_400_000);

let app: Express;
const fx = testFixtures('expcov_', () => app);
const identityIds: string[] = [];
let org: string;
let team: string;
let event: string;
let achievement: string;
let siteAdmin: any;
let coach: any;
let mom: any;
let dad: any;

const child = (tag: string, extra: object = {}) =>
  fx.mkUser(tag, { [org]: 'athlete' }, { birthDate: '2015-04-02', birthYear: 2015, isMinor: true, coppaStatus: 'consented', ...extra });
const parentLink = (parent: any, athlete: any) =>
  db.insert(parentAthleteLinks).values({ parentEmail: parent.emails[0], parentUserId: parent.id, athleteUserId: athlete.id, organizationId: org });
const measure = (userId: string, notes = 'windy') => db.insert(measurements).values({
  userId, submittedBy: coach.id, date: '2026-05-01', age: 11, metric: 'VERTICAL_JUMP', value: '20', units: 'in', organizationId: org, notes, season: '2026-Spring', mediaUrl: 'https://example.com/SENTINEL',
});
/** The audit record of a merge, and the source as the merge leaves it */
const joinAccounts = async (source: any, target: any) => {
  await db.update(users).set({ isActive: false, deletedAt: new Date() }).where(eq(users.id, source.id));
  await db.insert(auditLogs).values({ userId: siteAdmin.id, action: 'profile_merge', details: JSON.stringify({ sourceUserId: source.id, targetUserId: target.id }) });
};
const mkIdentity = async (owner: any, extra: Partial<typeof globalAthletes.$inferInsert> = {}) => {
  const [row] = await db.insert(globalAthletes).values({
    canonicalFirstName: owner.firstName, canonicalLastName: owner.lastName, canonicalFullName: owner.fullName, birthDate: '2015-04-02', verifiedEmails: owner.emails, primaryEmail: owner.emails[0], createdBy: owner.id, ...extra,
  }).returning();
  identityIds.push(row.id);
  await db.insert(userGlobalAthleteLinks).values({ userId: owner.id, globalAthleteId: row.id, linkStatus: 'confirmed', linkType: 'org_proposed' });
  return row.id;
};
const claim = async (identity: string, by: any, claimedEmail: string) => {
  await db.insert(globalAthleteClaims).values({ globalAthleteId: identity, claimedEmail, token: `SECRET-${uid()}`, expiresAt: tomorrow });
  await db.insert(globalAthleteAuditLog).values({ globalAthleteId: identity, action: 'claim_initiated', actorId: by.id, actorType: 'athlete', details: { claimedEmail } });
};
const mkReport = async (reportType: string, config: object, extra: object = {}) =>
  (await db.insert(reports).values({ organizationId: org, name: `${reportType} report`, reportType, config, ...extra }).returning())[0].id;
const waiver = (extra: Partial<typeof waiverSubmissions.$inferInsert>) => db.insert(waiverSubmissions).values({
  submissionId: randomUUID(), athleteBirthDate: '2015-04-02', parentName: 'Mom Name', parentEmail: mom.emails[0], parentPhone: '555-0100', pdfUrl: 'https://example.com/SENTINEL', rawPayload: { x: 'SENTINEL' }, ...extra,
});

/** One row in each table that this test is about */
const seed = async (athlete: any) => {
  const userId = athlete.id;
  const tag = athlete.lastName;
  await measure(userId, `${tag} result`);
  await db.insert(eventRegistrations).values({ eventId: event, userId, userFullNameSnapshot: athlete.fullName, status: 'approved', athleteNotes: `${tag} asks`, adminNotes: `${tag} told` });
  await db.insert(eventInvitations).values({ eventId: event, userId, email: mom.emails[0], token: `SECRET-${uid()}`, expiresAt: tomorrow });
  await db.insert(sprintFvProfiles).values({ userId, submittedBy: coach.id, organizationId: org, date: '2026-05-01', bodyMassKg: '40', distanceUnit: 'yards', splitTimesJson: { 10: 2 }, sourceMeasurementIds: [], notes: tag });
  await db.insert(goals).values({ userId, metric: 'VERTICAL_JUMP', goalType: 'increase' as any, targetValue: '25', baselineValue: '20', currentValue: '20', targetDate: '2027-01-01', notes: tag });
  await db.insert(userAchievements).values({ organizationId: org, userId, achievementId: achievement, metadata: { tag } });
  await db.insert(athleteProfiles).values({ userId, emergencyContact: 'Gran 555', medicalNotes: `${tag} asthma`, coachNotes: `${tag} is fast` });
  await db.insert(userTeams).values({ userId, teamId: team, season: '2026' });
  await parentLink(mom, athlete);
  await parentLink(dad, athlete);
  await db.insert(parentLinkRequests).values([mom, dad].map((parent) => ({ parentUserId: parent.id, athleteUserId: userId, denialReason: `${parent.lastName} reason`, expiresAt: tomorrow })));
  await db.insert(parentalConsents).values([mom, dad].map((parent) => ({
    athleteUserId: userId, parentEmail: parent.emails[0], tokenHash: `SECRET-${uid()}`, status: 'confirmed' as const, confirmedAt: new Date(), confirmedIp: '10.9.8.7', expiresAt: tomorrow,
  })));
  await db.insert(invitations).values([
    { email: mom.emails[0], playerId: userId, firstName: tag, parentEmail: mom.emails[0] },
    { email: athlete.emails[0], acceptedBy: userId, firstName: tag, parentEmail: dad.emails[0] },
    { email: `friend_${uid()}@example.com`, invitedBy: userId, firstName: 'Friend' },
    { email: athlete.emails[0], acceptedBy: userId, role: 'coach', firstName: 'AsCoach' },
  ].map((row) => ({ organizationId: org, role: 'athlete', token: `SECRET-${uid()}`, expiresAt: tomorrow, ...row })));
  await waiver({ athleteUserId: userId, athleteFirstName: tag });
  await waiver({ athleteFirstName: ` ${athlete.firstName.toUpperCase()}`, athleteLastName: tag }); // not matched to an account
  await mkReport('team', {}, { name: `Team of ${tag}` }).then((reportId) => db.insert(reportShares).values({ reportId, athleteId: userId, sharedBy: coach.id, organizationId: org, message: `well done ${tag}` }));
  await mkReport('individual', { athleteId: userId }, { name: `Report ${tag}`, coachingInsights: `${tag} insight` });
  await mkReport('individual', { athleteIds: [userId] }, { name: `Old report ${tag}`, coachNotes: { summary: `${tag} old note` } });
  await db.insert(athleteFormReviews).values({ athleteId: userId, organizationId: org, title: tag, videoUrl: 'https://youtu.be/x', mediaReleaseConfirmed: true, reviewedOn: '2026-05-02', sessionDate: '2026-05-01', runId: 'run-1' });
  const identity = await mkIdentity(athlete);
  await claim(identity, athlete, `extra_${tag}@example.com`);
};

const askExport = (athlete: any, who: any, accountIds?: string[]) =>
  fx.send(who, 'post', '/api/coppa/data-export/request', { athleteUserId: athlete.id, requestedByEmail: 'x@example.com', accountIds });
const lastLink = () => new URL((mails.sendExportReadyNotification.mock.calls.at(-1) as any)[1].downloadUrl).pathname;
const download = () => fx.send(siteAdmin, 'get', lastLink());
const exported = async (athlete: any, who: any) => {
  const asked = await askExport(athlete, who);
  expect(asked.status, asked.body.message).toBe(200);
  const res = await download();
  expect(res.status, res.body.message).toBe(200);
  return res.body;
};

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  org = await fx.mkOrg('org');
  siteAdmin = await fx.mkUser('siteadmin', {}, { isSiteAdmin: true });
  coach = await fx.mkUser('coach', { [org]: 'coach' });
  mom = await fx.mkUser('mom');
  dad = await fx.mkUser('dad');
  [{ id: team }] = await db.insert(teams).values({ organizationId: org, name: 'U12' }).returning();
  [{ id: event }] = await db.insert(events).values({ organizationId: org, name: 'Spring test', startDate: new Date(), endDate: new Date(), createdBy: coach.id } as any).returning();
  [{ id: achievement }] = await db.insert(achievementDefinitions).values({ code: `expcov_${uid()}`, name: 'First test', category: 'milestone' as any }).returning();
});
beforeEach(() => { mails.sendExportReadyNotification.mockClear().mockResolvedValue(true); });
afterAll(async () => {
  for (const id of fx.userIds) await db.delete(auditLogs).where(like(auditLogs.details, `%${id}%`));
  await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, fx.userIds));
  await db.delete(waiverSubmissions).where(eq(waiverSubmissions.parentEmail, mom.emails[0]));
  await db.delete(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, fx.userIds));
  await db.delete(globalAthletes).where(inArray(globalAthletes.id, identityIds));
  await db.delete(userAchievements).where(eq(userAchievements.achievementId, achievement));
  await db.delete(achievementDefinitions).where(eq(achievementDefinitions.id, achievement));
  await fx.purge();
});

describe('the export of one child', () => {
  let kid: any;
  let twin: any;
  let bundle: any;
  let text: string;

  beforeAll(async () => {
    const details = {
      parentEmail: undefined, graduationYear: 2033, school: 'Central', phoneNumbers: ['555-0199'], positions: ['F'], height: 58, weight: 84, gender: 'Female', oauthEmail: 'kid.oauth@example.com',
    };
    kid = await child('Kid', { ...details, firstName: 'Kira', parentEmail: mom.emails[0] });
    twin = await child('Twin', { ...details, firstName: 'Tessa', parentEmail: mom.emails[0] });
    await seed(kid);
    await seed(twin);
    await mkReport('individual', { athleteIds: [kid.id, twin.id] }, { name: 'Report Kid and Twin' });
    bundle = await exported(kid, mom);
    text = JSON.stringify(bundle);
  });

  it('has every personal field of the account', () => {
    expect(bundle.athlete).toMatchObject({
      id: kid.id, username: kid.username, birthDate: '2015-04-02', birthYear: 2015, graduationYear: 2033, school: 'Central', phoneNumbers: ['555-0199'], positions: ['F'],
      height: 58, weight: 84, gender: 'Female', oauthEmail: 'kid.oauth@example.com', parentEmail: mom.emails[0],
    });
    expect(bundle.otherAccounts).toEqual([]);
  });

  it('has the rows of every table', () => {
    expect(bundle.measurements).toMatchObject([{ metric: 'VERTICAL_JUMP', notes: 'Kid result', season: '2026-Spring', organizationId: org }]);
    expect(bundle.eventParticipations).toMatchObject([{ eventId: event, athleteNotes: 'Kid asks', adminNotes: 'Kid told' }]);
    expect(bundle.eventInvitations).toMatchObject([{ eventId: event, email: mom.emails[0], status: 'pending' }]);
    expect(bundle.sprintProfiles).toMatchObject([{ bodyMassKg: '40.00', splitTimesJson: { 10: 2 }, notes: 'Kid' }]);
    expect(bundle.goals).toMatchObject([{ metric: 'VERTICAL_JUMP', targetValue: '25.000', notes: 'Kid' }]);
    expect(bundle.achievements).toMatchObject([{ name: 'First test', metadata: { tag: 'Kid' } }]);
    expect(bundle.athleteProfiles).toMatchObject([{ emergencyContact: 'Gran 555', medicalNotes: 'Kid asthma', coachNotes: 'Kid is fast' }]);
    expect(bundle.organizationMemberships).toMatchObject([{ organizationId: org, role: 'athlete' }]);
    expect(bundle.teamMemberships).toMatchObject([{ teamId: team, teamName: 'U12', season: '2026' }]);
    expect(bundle.reportShares).toMatchObject([{ reportName: 'Team of Kid', message: 'well done Kid' }]);
    expect(bundle.individualReports.map((r: any) => r.name).sort()).toEqual(['Old report Kid', 'Report Kid']);
    expect(bundle.individualReports.find((r: any) => r.name === 'Report Kid').coachingInsights).toBe('Kid insight');
    expect(bundle.coachNotes).toMatchObject([{ reportName: 'Old report Kid', coachNotes: { summary: 'Kid old note' } }]);
    expect(bundle.reportsAboutSeveralAthletes).toHaveLength(1);
    expect(bundle.formReviews).toMatchObject([{ title: 'Kid', sessionDate: '2026-05-01', runId: 'run-1', includeOnReports: false }]);
    expect(bundle.globalIdentities).toMatchObject([{ canonicalFullName: 'Test Kid', birthDate: '2015-04-02', verifiedEmails: kid.emails, claims: [{ claimedEmail: 'extra_Kid@example.com' }] }]);
  });

  it('has the waivers, also one that was not matched to an account, and none of the twin', () => {
    expect(bundle.waiverSubmissions.map((w: any) => w.athleteFirstName).sort()).toEqual([' KIRA', 'Kid']);
    expect(bundle.waiverSubmissions[0]).toMatchObject({ parentName: 'Mom Name', parentEmail: mom.emails[0], parentPhone: '555-0100', athleteBirthDate: '2015-04-02' });
  });

  it('has the invitations for the child, not what the account did for others', () => {
    expect(bundle.invitations.map((i: any) => [i.email, i.firstName, i.parentEmail]).sort()).toEqual([[mom.emails[0], 'Kid', mom.emails[0]], [kid.emails[0], 'Kid', OTHER]].sort());
  });

  it('shows the parent the own address only', () => {
    for (const list of [bundle.parentLinks, bundle.parentalConsents]) expect(list.map((r: any) => r.parentEmail).sort()).toEqual([OTHER, mom.emails[0]].sort());
    expect(bundle.parentLinkRequests.map((r: any) => [r.requestedBy, r.denialReason]).sort()).toEqual([[mom.emails[0], 'mom reason'], [OTHER, null]].sort());
    expect(text).not.toContain(dad.emails[0]);
    expect(text).not.toContain(dad.id);
  });

  it('has nothing of the twin, and no secret, address of a device or file link', () => {
    for (const value of [twin.id, 'Twin', 'Tessa', 'SECRET', 'SENTINEL', '10.9.8.7', 'Friend', 'AsCoach']) expect(text).not.toContain(value);
  });

  it('shows the other parent their address, and withholds the contact details of the first', async () => {
    const his = await exported(kid, dad);
    expect(his.athlete.parentEmail).toBe(OTHER);
    expect(his.waiverSubmissions[0]).toMatchObject({ parentName: OTHER, parentEmail: OTHER, parentPhone: OTHER });
    expect(his.parentLinks.map((r: any) => r.parentEmail).sort()).toEqual([OTHER, dad.emails[0]].sort());
    for (const value of [...mom.emails, mom.id, 'Mom Name', '555-0100']) expect(JSON.stringify(his)).not.toContain(value);
  });
});

it('withholds the address of the other parent on the account, the sign-in name and the refund notes', async () => {
  const kid = await child('Shared', { emails: [mom.emails[0]], username: mom.emails[0], parentEmail: mom.emails[0] });
  await parentLink(mom, kid);
  await parentLink(dad, kid);
  await db.insert(parentalConsents).values({ athleteUserId: kid.id, parentEmail: mom.emails[0], tokenHash: uid(), status: 'confirmed', confirmedAt: new Date(), expiresAt: tomorrow });
  const [refund] = await db.insert(evaluationRefundChecks).values({ organizationId: org, contactEmail: mom.emails[0], payment: 'paid', markedAt: new Date() }).returning();
  const his = await exported(kid, dad);
  expect(his.athlete).toMatchObject({ username: OTHER, emails: [OTHER] });
  expect(his.sessionData.evaluationRefundChecks).toMatchObject([{ id: refund.id, contactEmail: OTHER }]);
  expect(JSON.stringify(his)).not.toContain(mom.emails[0]);
  const hers = await exported(kid, mom);
  expect(hers.athlete).toMatchObject({ username: mom.emails[0], emails: mom.emails });
  expect(hers.sessionData.evaluationRefundChecks).toMatchObject([{ contactEmail: mom.emails[0] }]);
});

it('leaves out an identity that describes somebody else who shares it', async () => {
  const [kid, sibling] = [await child('Younger'), await child('Older')];
  const identity = await mkIdentity(sibling);
  await db.insert(userGlobalAthleteLinks).values({ userId: kid.id, globalAthleteId: identity, linkStatus: 'confirmed', linkType: 'org_proposed' });
  await parentLink(mom, kid);
  const bundle = await exported(kid, mom);
  expect(bundle.globalIdentities).toEqual([]);
  expect(JSON.stringify(bundle)).not.toContain('Older');
});

it('a share of a report about another athlete does not show its name', async () => {
  const [kid, other] = [await child('Reader'), await child('Subject')];
  for (const type of ['individual', 'eval']) {
    const reportId = await mkReport(type, { athleteId: other.id }, { name: 'Report Subject' });
    await db.insert(reportShares).values({ reportId, athleteId: kid.id, sharedBy: coach.id, organizationId: org });
  }
  const several = await mkReport('individual', { athleteIds: [kid.id, other.id] }, { name: 'Report Reader and Subject' });
  await db.insert(reportShares).values({ reportId: several, athleteId: kid.id, sharedBy: coach.id, organizationId: org });
  const bundle = await exported(kid, siteAdmin);
  expect(bundle.reportShares).toMatchObject([{ reportId: several, reportName: null }]);
  expect(JSON.stringify(bundle)).not.toContain('Subject');
});

describe('an athlete with several accounts', () => {
  it.each(['source', 'target'] as const)('asked for the %s: has the data of both, and says which accounts', async (side) => {
    const pair = { source: await child('Source', { parentEmail: mom.emails[0] }), target: await child('Target', { school: 'North' }) };
    for (const [tag, person] of Object.entries(pair)) {
      await measure(person.id, tag);
      await mkReport('eval', { athleteId: person.id }, { name: tag });
    }
    await parentLink(mom, pair[side]);
    await joinAccounts(pair.source, pair.target);
    const bundle = await exported(pair[side], mom);
    const other = side === 'source' ? pair.target : pair.source;
    expect(bundle.athlete.id).toBe(pair[side].id);
    expect(bundle.otherAccounts.map((a: any) => a.id)).toEqual([other.id]);
    expect(bundle.measurements.map((m: any) => m.notes).sort()).toEqual(['source', 'target']);
    expect(bundle.evalReports.map((r: any) => r.name).sort()).toEqual(['source', 'target']);
    const [delivered] = await db.select().from(coppaAuditLog).where(and(eq(coppaAuditLog.athleteUserId, pair[side].id), eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_EXPORT_DELIVERED)));
    expect(JSON.parse(delivered.details!).accountIds.sort()).toEqual([pair.source.id, pair.target.id].sort());
  });

  it('also has what still names a permanently deleted account', async () => {
    const [source, target] = [await child('Gone'), await child('Stays')];
    await joinAccounts(source, target);
    await measure(source.id);
    await storage.hardDeleteUser(source.id);
    const bundle = await exported(target, siteAdmin);
    expect(bundle.measurements).toHaveLength(1);
    expect(bundle.otherAccounts).toEqual([]);
  });

  it('with different parents is for a site admin only, who names the accounts', async () => {
    const [source, target] = [await child('One'), await child('Two', { parentEmail: dad.emails[0].toUpperCase() })];
    await parentLink(mom, source);
    await joinAccounts(source, target);
    const refused = await askExport(source, mom);
    expect(refused.status).toBe(409);
    expect(refused.body.message).not.toContain(target.id);
    // A parent cannot confirm it
    expect((await askExport(source, mom, [source.id, target.id])).status).toBe(409);

    const shown = await askExport(source, siteAdmin);
    expect(shown.status).toBe(409);
    for (const { id } of [source, target]) expect(shown.body.message).toContain(id);
    expect((await askExport(source, siteAdmin, [source.id])).status).toBe(409);
    expect(mails.sendExportReadyNotification).not.toHaveBeenCalled();
    expect((await askExport(source, siteAdmin, [target.id, source.id])).status).toBe(200);
    expect((await download()).status).toBe(200);
  });

  it('with one parent in common is one family', async () => {
    const [source, target] = [await child('Left', { parentEmail: mom.emails[0] }), await child('Right', { parentEmail: dad.emails[0] })];
    await parentLink(dad, source);
    await joinAccounts(source, target);
    expect((await askExport(source, dad)).status).toBe(200);
  });

  it('is refused when a joined account may be another person', async () => {
    const [source, target] = [await child('Athlete'), await fx.mkUser('Staff', { [org]: 'coach' })];
    await parentLink(mom, source);
    await joinAccounts(source, target);
    const refused = await askExport(source, mom);
    expect(refused.status).toBe(409);
    expect(refused.body.message).not.toContain(target.id);
    const shown = await askExport(source, siteAdmin, [source.id, target.id]);
    expect(shown.status).toBe(409);
    expect(shown.body.message).toContain(target.id);
  });

  it('checks again at the download, and does not use up the link', async () => {
    const [source, target] = [await child('Before'), await child('After', { parentEmail: dad.emails[0] })];
    await parentLink(mom, source);
    expect((await askExport(source, mom)).status).toBe(200);
    await joinAccounts(source, target);
    const refused = await download();
    expect(refused.status).toBe(409);
    expect(refused.body.message).not.toContain(target.id);
    await db.update(users).set({ parentEmail: mom.emails[0] }).where(eq(users.id, target.id));
    expect((await download()).status).toBe(200);
  });
});
