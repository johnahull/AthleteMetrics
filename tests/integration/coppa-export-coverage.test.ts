/**
 * What a privacy export contains: every table with data about the athlete, on every account of the athlete, and nothing of a
 * sibling or of the other parent. The classification of every place is in athlete-data-registry.test.ts.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  achievementDefinitions, athleteFormReviews, athleteProfiles, auditLogs, coppaAuditLog, dataExportRequests, evaluationRefundChecks, eventInvitations, eventRegistrations, events,
  evaluationRequests, globalAthleteAuditLog, globalAthleteClaims, globalAthletes, goals, invitations, measurements, parentalConsents, parentAthleteLinks, parentLinkRequests, reports, reportShares,
  sessionLocations, sprintFvProfiles, teams, trainingSessions, userAchievements, userGlobalAthleteLinks, userOrganizations, users, userTeams, waiverSubmissions,
} from '@shared/schema';
import { COPPA_ACTIONS } from '@shared/coppa-utils';
import { testFixtures, uid } from '../helpers/fixtures';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
const mails = vi.hoisted(() => ({ sendExportReadyNotification: vi.fn().mockResolvedValue(true), sendExportNoticeToOtherParent: vi.fn().mockResolvedValue(true) }));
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
  await waiver({ athleteUserId: userId, athleteFirstName: athlete.firstName, athleteLastName: tag });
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
const exported = async (athlete: any, who: any, accountIds?: string[]) => {
  const asked = await askExport(athlete, who, accountIds);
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
beforeEach(() => { for (const mail of Object.values(mails)) mail.mockClear().mockResolvedValue(true); });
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
    expect(bundle.waiverSubmissions.map((w: any) => w.athleteFirstName).sort()).toEqual([' KIRA', 'Kira']);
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
    // Nothing says any more that it was the same person
    expect((await askExport(target, siteAdmin)).status).toBe(409);
    const bundle = await exported(target, siteAdmin, [source.id, target.id]);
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

  it.each([
    ['different birth dates', {}, { birthDate: '2013-01-01' }],
    ['the same birth date and another first and last name', { firstName: 'Ann' }, { firstName: 'Beth' }],
    ['no birth date and another first name', { firstName: 'Ann', lastName: 'Lee' }, { birthDate: null, birthYear: null, firstName: 'Beth', lastName: 'Lee' }],
    ['no birth date and another last name', { lastName: 'Lee' }, { birthDate: null, birthYear: null, lastName: 'Ray' }],
    ['no birth date and another birth year', { lastName: 'Lee', birthYear: null }, { birthDate: null, birthYear: 2013, lastName: 'Lee' }],
  ])('with %s needs a site admin who names the accounts, also with the same parent', async (_name, one, two) => {
    const [source, target] = [await child('One', one), await child('Two', two)];
    await parentLink(mom, source);
    await parentLink(mom, target);
    await joinAccounts(source, target);
    const refused = await askExport(source, mom);
    expect(refused.status).toBe(409);
    expect(refused.body.message).not.toContain(target.id);
    expect((await askExport(source, siteAdmin)).body.message).toContain(target.id);
    await exported(source, siteAdmin, [source.id, target.id]);
  });

  it.each([
    ['the same birth date and last name', { firstName: 'Ann', lastName: 'Lee' }, { firstName: 'Annie', lastName: 'Lee' }],
    ['the same birth date and first name', { lastName: 'Lee' }, { lastName: 'Ray' }],
    ['the same name, one birth date and no birth year', { firstName: 'Ann', lastName: 'Lee' }, { birthDate: null, birthYear: null, firstName: ' ANN', lastName: 'lee' }],
    ['the same name, one birth date and its year', { firstName: 'Ann', lastName: 'Lee' }, { birthDate: null, firstName: 'Ann', lastName: 'Lee' }],
  ])('with %s is one person', async (_name, one, two) => {
    const [source, target] = [await child('One', one), await child('Two', two)];
    await parentLink(mom, source);
    await joinAccounts(source, target);
    expect((await askExport(source, mom)).status).toBe(200);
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

describe('who else is a parent', () => {
  it('a parent invitation shows name and address to that parent only', async () => {
    const kid = await child('Invited', { emails: ['invited.dad@example.com'] });
    await parentLink(mom, kid);
    await db.insert(invitations).values({
      email: 'invited.dad@example.com', playerId: kid.id, role: 'parent', firstName: 'Dadfirst', lastName: 'Dadlast', organizationId: org, token: uid(), expiresAt: tomorrow,
    });
    const hers = await exported(kid, mom);
    expect(hers.invitations).toMatchObject([{ role: 'parent', email: OTHER, firstName: OTHER, lastName: OTHER }]);
    expect(JSON.stringify(hers)).not.toMatch(/invited\.dad|Dadfirst|Dadlast/);
    await parentLink({ id: dad.id, emails: ['invited.dad@example.com'] }, kid);
    expect((await exported(kid, dad)).invitations).toMatchObject([{ email: 'invited.dad@example.com', firstName: 'Dadfirst', lastName: 'Dadlast' }]);
  });

  it.each<[string, (kid: any) => Promise<unknown>]>([
    ['an evaluation request', async (kid) => {
      const [location] = await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'North', address: '1 Main St' }).returning();
      const [session] = await db.insert(trainingSessions).values({
        organizationId: org, name: 'Evaluation', sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', locationId: location.id, spots: 5, levels: ['middle_school'], bookingMode: 'request',
      } as any).returning();
      await db.insert(evaluationRequests).values({
        organizationId: org, sessionId: session.id, athleteId: kid.id, status: 'requested', confirmedAt: new Date(), parentFirstName: 'Dad', parentLastName: 'Dad', contactEmail: dad.emails[0], contactPhone: '1',
        athleteFirstName: 'Test', athleteLastName: 'Kid', birthDate: '2015-04-02', sport: 'Soccer', injuryAnswer: 'no', confirmTokenHash: uid(),
      } as any);
    }],
    ['a waiver that was not matched', async (kid) => {
      await db.insert(parentalConsents).values({ athleteUserId: kid.id, parentEmail: mom.emails[0], tokenHash: uid(), status: 'confirmed', confirmedAt: new Date(), expiresAt: tomorrow });
      await db.insert(waiverSubmissions).values({ submissionId: randomUUID(), rawPayload: {}, athleteFirstName: 'Test', athleteBirthDate: '2015-04-02', athleteEmail: mom.emails[0], parentEmail: dad.emails[0] });
    }],
    ['a request to be linked', (kid) => db.insert(parentLinkRequests).values({ parentUserId: dad.id, athleteUserId: kid.id, expiresAt: tomorrow })],
  ])('the address of %s is a parent address, also on the account of the athlete', async (_name, add) => {
    const kid = await child('Known', { emails: [dad.emails[0]] });
    await parentLink(mom, kid);
    expect((await exported(kid, mom)).athlete.emails).toEqual(dad.emails);
    await add(kid);
    const bundle = await exported(kid, mom);
    expect(bundle.athlete.emails).toEqual([OTHER]);
    expect(JSON.stringify(bundle)).not.toContain(dad.emails[0]);
    await db.delete(waiverSubmissions).where(eq(waiverSubmissions.parentEmail, dad.emails[0]));
  });
});

describe('a waiver on the wrong account', () => {
  it.each([{ athleteFirstName: 'Tessa' }, { athleteFirstName: 'Kira', athleteBirthDate: '2012-01-01' }])('of somebody else (%o): only the id and the dates', async (of) => {
    const kid = await child('Wrong', { firstName: 'Kira' });
    await parentLink(mom, kid);
    await waiver({ athleteUserId: kid.id, athleteLastName: 'Elsewho', signedAt: new Date(), ...of });
    const bundle = await exported(kid, mom);
    expect(bundle.waiverSubmissions).toHaveLength(1);
    expect(bundle.waiverSubmissions[0]).toEqual({ id: expect.any(String), signedAt: expect.any(String), processedAt: null, createdAt: expect.any(String) });
  });

  it('of this athlete on the account of a sibling: exported by address, first name and birth date', async () => {
    const [kid, sibling] = [await child('Right', { firstName: 'Kora' }), await child('Sibling', { firstName: 'Tara' })];
    await parentLink(mom, kid);
    await parentLink(mom, sibling);
    for (const athlete of [kid, sibling]) {
      await db.insert(parentalConsents).values({ athleteUserId: athlete.id, parentEmail: mom.emails[0], tokenHash: uid(), status: 'confirmed', confirmedAt: new Date(), expiresAt: tomorrow });
    }
    await waiver({ athleteUserId: sibling.id, athleteFirstName: 'Kora' });
    await waiver({ athleteUserId: sibling.id, athleteFirstName: 'Tara' });
    const bundle = await exported(kid, mom);
    expect(bundle.waiverSubmissions).toMatchObject([{ athleteFirstName: 'Kora' }]);
    expect(JSON.stringify(bundle)).not.toContain(sibling.id);
  });
});

it('a parent sends only the athlete, like the parent page does, and the link comes to them', async () => {
  const kid = await child('Page');
  await parentLink(mom, kid);
  const res = await fx.send(mom, 'post', '/api/coppa/data-export/request', { athleteUserId: kid.id });
  expect(res.status).toBe(200);
  expect(res.body.sentToParent).toBe(false);
  expect(mails.sendExportReadyNotification.mock.calls.map((call: any) => call[0])).toEqual([mom.emails[0]]);
});

describe('an org admin who asks', () => {
  let admin: any;
  const consent = (kid: any, parentEmail: string, extra: object = {}) =>
    db.insert(parentalConsents).values({ athleteUserId: kid.id, parentEmail, tokenHash: uid(), status: 'confirmed', confirmedAt: new Date(), expiresAt: tomorrow, ...extra }).returning();
  const sentTo = () => mails.sendExportReadyNotification.mock.calls.map((call: any) => call[0]);
  const refusedFor = async (kid: any, who = admin) => {
    const res = await askExport(kid, who);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/verified/);
    expect(sentTo()).toEqual([]);
    expect(await db.select().from(dataExportRequests).where(eq(dataExportRequests.athleteUserId, kid.id))).toEqual([]);
  };

  beforeAll(async () => { admin = await fx.mkUser('orgadmin', { [org]: 'org_admin' }); });

  it('does not get the link: it goes to the verified address of the parent, whose view the file has', async () => {
    const kid = await child('Asked', { parentEmail: mom.emails[0] });
    await parentLink(dad, kid);
    await parentLink(mom, kid);
    await consent(kid, mom.emails[0]);
    const res = await askExport(kid, admin);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, exportRequestId: expect.any(String), sentToParent: true });
    expect(sentTo()).toEqual([mom.emails[0]]);
    const [asked] = await db.select().from(coppaAuditLog).where(and(eq(coppaAuditLog.athleteUserId, kid.id), eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_EXPORT_REQUESTED)));
    expect(asked).toMatchObject({ actorUserId: admin.id, actorEmail: admin.emails[0] });
    const bundle = (await download()).body;
    expect(bundle.athlete.parentEmail).toBe(mom.emails[0]);
    expect(JSON.stringify(bundle)).not.toContain(dad.emails[0]);
  });

  it('every other verified parent gets a notice without the link; nobody does when a parent or a site admin asks', async () => {
    const [kid, gran] = [await child('Both', { parentEmail: mom.emails[0] }), await fx.mkUser('gran')];
    for (const parent of [dad, mom, gran, admin]) await parentLink(parent, kid);
    for (const parent of [dad, mom, admin]) await consent(kid, parent.emails[0]); // gran's address is not verified
    for (const who of [mom, siteAdmin]) expect((await askExport(kid, who)).status).toBe(200);
    expect(mails.sendExportNoticeToOtherParent).not.toHaveBeenCalled();

    expect((await askExport(kid, admin)).status).toBe(200);
    expect(sentTo().at(-1)).toBe(mom.emails[0]);
    expect(mails.sendExportNoticeToOtherParent.mock.calls).toEqual([[dad.emails[0], { athleteName: 'Test Both' }]]);
  });

  it('is told when no parent address is verified, and a site admin can still ask', async () => {
    const kid = await child('Unproven', { parentEmail: dad.emails[0] });
    await parentLink(dad, kid);
    await consent(kid, mom.emails[0], { status: 'pending', confirmedAt: null });
    await refusedFor(kid);
    expect((await askExport(kid, siteAdmin)).body.sentToParent).toBe(false);
    expect(sentTo()).toEqual([siteAdmin.emails[0]]);
  });

  it('a parent whose link ended is not a parent any more, also with a confirmed consent', async () => {
    const kid = await child('Ended');
    await parentLink(mom, kid);
    await consent(kid, mom.emails[0]);
    await db.update(parentAthleteLinks).set({ isActive: false }).where(eq(parentAthleteLinks.athleteUserId, kid.id));
    await refusedFor(kid);
  });

  it('finds the parent on a joined account', async () => {
    const [source, target] = [await child('Old'), await child('New')];
    await consent(source, mom.emails[0]);
    await joinAccounts(source, target);
    expect((await askExport(target, admin)).status).toBe(200);
    expect(sentTo()).toEqual([mom.emails[0]]);
  });

  it('cannot be the parent who receives it: not by the own address, a link or a consent', async () => {
    const kid = await child('Own', { parentEmail: admin.emails[0] });
    await parentLink(admin, kid);
    await parentLink({ id: admin.id, emails: ['alias@example.com'] }, kid);
    await consent(kid, 'alias@example.com');
    const [{ id: consentId }] = await consent(kid, admin.emails[0]);
    await refusedFor(kid);
    const colleague = await fx.mkUser('colleague', { [org]: 'org_admin' });
    await refusedFor(kid, colleague);
    // Without a login, with the consent id
    const res = await request(app).post('/api/coppa/data-export/request').send({ consentId, parentEmail: admin.emails[0].toUpperCase() });
    expect(res.status).toBe(409);
    expect(sentTo()).toEqual([]);
  });

  it('is an org admin also when another role comes first in the session', async () => {
    const first = await fx.mkOrg('aaa');
    const who = await fx.mkUser('twohats', { [first]: 'coach', [org]: 'org_admin' });
    const kid = await child('Hats');
    await parentLink(who, kid);
    await consent(kid, who.emails[0]);
    await refusedFor(kid, who);
  });

  it('cannot use a link that was sent to them, and the parent can use theirs after the admin has left', async () => {
    const kid = await child('Later');
    const who = await fx.mkUser('becomesadmin');
    await parentLink(who, kid);
    expect((await askExport(kid, who)).status).toBe(200);
    await db.insert(userOrganizations).values({ userId: who.id, organizationId: org, role: 'org_admin' });
    expect((await download()).status).toBe(403);

    await consent(kid, mom.emails[0]);
    expect((await askExport(kid, who)).status).toBe(200);
    expect(sentTo().at(-1)).toBe(mom.emails[0]);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, who.id));
    await db.update(users).set({ isActive: false }).where(eq(users.id, who.id));
    expect((await download()).status).toBe(200);
  });

  it('the link stops when the parent is not verified any more', async () => {
    const kid = await child('Revoked');
    await consent(kid, mom.emails[0]);
    expect((await askExport(kid, admin)).status).toBe(200);
    const set = (status: 'revoked' | 'confirmed') => db.update(parentalConsents).set({ status }).where(eq(parentalConsents.athleteUserId, kid.id));
    await set('revoked');
    expect((await download()).status).toBe(403);
    await set('confirmed');
    expect((await download()).status).toBe(200);
  });
});

describe('the download', () => {
  it('is not stored by a browser or proxy', async () => {
    const kid = await child('Cached');
    await askExport(kid, siteAdmin);
    expect((await download()).headers['cache-control']).toBe('private, no-store');
  });

  it.each<[string, () => Promise<{ who: any; kid: any; end: () => Promise<unknown>; restore: () => Promise<unknown> }>]>([
    ['a parent whose link ended', async () => {
      const [who, kid] = [await fx.mkUser('exparent'), await child('Unlinked')];
      await parentLink(who, kid);
      const set = (isActive: boolean) => db.update(parentAthleteLinks).set({ isActive }).where(eq(parentAthleteLinks.parentUserId, who.id));
      return { who, kid, end: () => set(false), restore: () => set(true) };
    }],
    ['a site admin who lost the right', async () => {
      const [who, kid] = [await fx.mkUser('exsite', {}, { isSiteAdmin: true }), await child('Any')];
      const set = (isSiteAdmin: boolean) => db.update(users).set({ isSiteAdmin }).where(eq(users.id, who.id));
      return { who, kid, end: () => set(false), restore: () => set(true) };
    }],
    ['a deactivated account', async () => {
      const [who, kid] = [await fx.mkUser('exuser', {}, { isSiteAdmin: true }), await child('Someone')];
      const set = (isActive: boolean) => db.update(users).set({ isActive }).where(eq(users.id, who.id));
      return { who, kid, end: () => set(false), restore: () => set(true) };
    }],
  ])('is refused for %s, and does not use up the link', async (_name, make) => {
    const { who, kid, end, restore } = await make();
    expect((await askExport(kid, who)).status).toBe(200);
    await end();
    expect((await download()).status).toBe(403);
    await restore();
    expect((await download()).status).toBe(200);
  });

  it('is refused for a request by consent id once that consent is revoked, and does not use up the link', async () => {
    const kid = await child('Consented');
    const [{ id: consentId }] = await db.insert(parentalConsents)
      .values({ athleteUserId: kid.id, parentEmail: mom.emails[0], tokenHash: uid(), status: 'confirmed', confirmedAt: new Date(), expiresAt: tomorrow }).returning();
    expect((await request(app).post('/api/coppa/data-export/request').send({ consentId, parentEmail: mom.emails[0] })).status).toBe(200);
    const set = (status: 'revoked' | 'confirmed') => db.update(parentalConsents).set({ status }).where(eq(parentalConsents.id, consentId));
    await set('revoked');
    expect((await download()).status).toBe(403);
    await set('confirmed');
    expect((await download()).status).toBe(200);
  });

  it('works for a parent whose link moved to the surviving account', async () => {
    const [source, target] = [await child('Moved'), await child('Survivor')];
    await parentLink(mom, source);
    expect((await askExport(source, mom)).status).toBe(200);
    await joinAccounts(source, target);
    await db.update(parentAthleteLinks).set({ athleteUserId: target.id }).where(eq(parentAthleteLinks.athleteUserId, source.id));
    expect((await download()).status).toBe(200);
  });

  it('a site admin who lost the right cannot use an earlier confirmation', async () => {
    const [source, target] = [await child('One'), await child('Two', { birthDate: '2013-01-01' })];
    await joinAccounts(source, target);
    const who = await fx.mkUser('demoted', { [org]: 'org_admin' }, { isSiteAdmin: true });
    expect((await askExport(source, who, [source.id, target.id])).status).toBe(200);
    await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, who.id));
    expect((await download()).status).toBe(409);
  });
});
