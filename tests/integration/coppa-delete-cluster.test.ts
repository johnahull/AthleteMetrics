/**
 * A privacy request covers every account of the athlete: a profile merge and a join request that is linked to an existing
 * athlete leave the old account behind, with part of the data.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import express, { type Express } from 'express';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  athleteNotes, auditLogs, coppaAuditLog, dataDeletionRequests, dataExportRequests, globalAthletes, invitations, measurements, membershipRequests, parentalConsents, parentAthleteLinks,
  reports, reportSnapshots, userGlobalAthleteLinks, userOrganizations, users, waiverSubmissions,
} from '@shared/schema';
import { COPPA_ACTIONS } from '@shared/coppa-utils';
import { testFixtures, uid } from '../helpers/fixtures';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
const mails = vi.hoisted(() => ({
  sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
  sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  sendExportReadyNotification: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../packages/api/services/email-service', () => ({ emailService: mails, EmailService: vi.fn().mockImplementation(function () { return mails; }) }));

import { registerRoutes } from '../../packages/api/routes';
import { coppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { accountCluster } from '../../packages/api/services/athlete-identity-data';

let app: Express;
const fx = testFixtures('delclu_', () => app);
let org: string;
let siteAdmin: any;
let orgAdmin: any;

const child = (tag: string, extra: object = {}, member = true) =>
  fx.mkUser(tag, member ? { [org]: 'athlete' } : {}, { birthDate: '2015-04-02', isMinor: true, coppaStatus: 'consented', ...extra });
const measure = (userId: string) =>
  db.insert(measurements).values({ userId, submittedBy: orgAdmin.id, date: '2026-05-01', age: 11, metric: 'VERTICAL_JUMP', value: '20', units: 'in', organizationId: org });
const note = (athleteId: string) =>
  db.insert(athleteNotes).values({ organizationId: org, athleteId, authorId: orgAdmin.id, body: 'note', observedOn: '2026-05-01' });
const rowsLeft = async (...people: any[]) => {
  const ids = people.map((p) => p.id);
  return (await db.select().from(measurements).where(inArray(measurements.userId, ids))).length
    + (await db.select().from(athleteNotes).where(inArray(athleteNotes.athleteId, ids))).length;
};
const userRow = async (person: any) => (await db.select().from(users).where(eq(users.id, person.id)))[0];
const idsOf = (...people: any[]) => people.map((p) => p.id).sort();

/** For tests that link a join request */
const itLinks = it.skipIf(!allowsUnlinkedAccounts);

/** A coach-made athlete with a result, joined to the account that asked to join. The note is one that an older version left behind */
const joined = async () => {
  const old = await child('old', { password: null });
  await measure(old.id);
  const own = await child('own', {}, false);
  const [row] = await db.insert(membershipRequests).values({ userId: own.id, organizationId: org, status: 'pending' }).returning();
  const res = await fx.send(orgAdmin, 'post', `/api/membership-requests/${row.id}/approve`, { linkToAthleteId: old.id });
  expect(res.status).toBe(200);
  await note(old.id);
  return { old, own, requestId: row.id };
};
const merged = async (source: any, target: any) =>
  expect((await fx.send(siteAdmin, 'post', `/api/organizations/${org}/merge-profiles`, { sourceUserId: source.id, targetUserId: target.id })).status).toBe(200);

const ask = (person: any, who = siteAdmin) =>
  fx.send(who, 'post', '/api/coppa/data-deletion/request', { athleteUserId: person.id, requestedByEmail: 'x@example.com' });
const asked = async (person: any) => {
  const res = await ask(person);
  expect(res.status, res.body.message).toBe(201);
  return res.body.requestId as string;
};
const view = async (requestId: string) => (await fx.send(siteAdmin, 'get', `/api/coppa/data-deletion/${requestId}`)).body;
const process_ = (requestId: string, accountIds?: string[]) => fx.send(siteAdmin, 'post', `/api/coppa/data-deletion/${requestId}/process`, { accountIds });
const askExport = (person: any) => fx.send(siteAdmin, 'post', '/api/coppa/data-export/request', { athleteUserId: person.id, requestedByEmail: 'x@example.com' });
const oldAudit = (action: string, details: string) =>
  db.insert(auditLogs).values({ userId: siteAdmin.id, action, resourceType: 'user', resourceId: uid(), details });

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  org = await fx.mkOrg('org');
  siteAdmin = await fx.mkUser('siteadmin', {}, { isSiteAdmin: true });
  orgAdmin = await fx.mkUser('orgadmin', { [org]: 'org_admin' });
});
beforeEach(() => { for (const mail of Object.values(mails)) mail.mockResolvedValue(true); });
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  for (const id of fx.userIds) await db.delete(auditLogs).where(like(auditLogs.details, `%${id}%`));
  await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, fx.userIds));
  await db.delete(waiverSubmissions).where(inArray(waiverSubmissions.athleteUserId, fx.userIds));
  await fx.purge();
});

describe('a deletion covers every account of the athlete', () => {
  itLinks.each(['old', 'own'] as const)('requested for the %s account after a linked join request', async (side) => {
    const pair = await joined();
    const { old, own } = pair;
    await db.insert(parentalConsents).values({ athleteUserId: old.id, parentEmail: 'p@example.com', tokenHash: randomUUID(), status: 'revoked', expiresAt: new Date() });
    await db.insert(waiverSubmissions).values({ submissionId: randomUUID(), athleteUserId: old.id, athleteFirstName: 'old', parentEmail: 'p@example.com', rawPayload: {} });
    await db.insert(invitations).values({ email: 'p@example.com', organizationId: org, role: 'athlete', token: randomUUID(), acceptedBy: old.id, status: 'accepted', expiresAt: new Date() });
    const [report] = await db.insert(reports).values({ organizationId: org, name: 'Team', reportType: 'team', config: {} }).returning();
    await db.insert(reportSnapshots).values({ reportId: report.id, publicToken: randomUUID(), expiresAt: new Date(), snapshotData: { athleteRankings: [{ userId: old.id }] } });
    const retained = async () => [
      await db.select().from(parentalConsents).where(eq(parentalConsents.athleteUserId, old.id)),
      await db.select().from(waiverSubmissions).where(eq(waiverSubmissions.athleteUserId, old.id)),
    ];
    const before = await retained();
    const requestId = await asked(pair[side]);

    const request = await view(requestId);
    expect(request.accounts.map((a: any) => a.id)).toEqual(idsOf(old, own));
    expect(request.accounts.find((a: any) => a.id === own.id)).toMatchObject({ fullName: 'Test own', isActive: true, alreadyDeleted: false, rowCounts: { measurements: 1 } });
    expect(request.accounts.find((a: any) => a.id === old.id)).toMatchObject({ isActive: false, rowCounts: { athlete_notes: 1 } });
    expect(JSON.stringify(request)).not.toContain('password');

    // The site admin says which accounts, so a wrong merge is seen
    for (const ids of [undefined, [old.id], [...idsOf(old, own), siteAdmin.id]]) expect((await process_(requestId, ids)).status).toBe(409);
    expect(await rowsLeft(old, own)).toBe(2);
    expect((await view(requestId)).status).toBe('pending');

    expect((await process_(requestId, idsOf(own, old).reverse())).status).toBe(200);
    expect(await rowsLeft(old, own)).toBe(0);
    for (const person of [old, own]) {
      expect(await userRow(person)).toMatchObject({ fullName: '[Deleted]', emails: [], isActive: false });
      expect(await db.select().from(coppaAuditLog).where(and(eq(coppaAuditLog.athleteUserId, person.id), eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_DELETION_COMPLETED)))).toHaveLength(1);
    }
    expect(await db.select().from(invitations).where(eq(invitations.acceptedBy, old.id))).toEqual([]);
    expect(await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id))).toEqual([]);
    expect(await retained()).toEqual(before);

    // The email and the audit entry name the kept records, and not as deleted
    const [, sent] = mails.sendDeletionCompletedNotification.mock.lastCall as any;
    expect(sent.retained.join('\n')).toMatch(/consent records.* \(1\)\n.*waivers.*\(1 linked/);
    for (const kept of [/consent.*IP address and browser/, /Privacy requests.*IP address and browser/, /activity.*IP addresses and browser/, /YouTube.*online/, /[Ii]nvitations and import previews.*not linked/]) {
      expect(sent.retained).toContainEqual(expect.stringMatching(kept));
    }
    expect(sent.deletedCategories.join()).not.toMatch(/consent|waiver|audit/);
    const [entry] = await db.select().from(coppaAuditLog).where(and(eq(coppaAuditLog.athleteUserId, old.id), eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_DELETION_COMPLETED)));
    expect(JSON.parse(entry.details!)).toMatchObject({ retained: sent.retained, deletedCategories: expect.not.arrayContaining([expect.stringContaining('retained')]) });
  });

  it('a profile that was merged away can be asked for, and keeps the day it was merged', async () => {
    const [source, target] = [await child('source'), await child('target')];
    await measure(source.id);
    await merged(source, target);
    const mergedOn = (await userRow(source)).deletedAt;
    expect((await process_(await asked(source), idsOf(source, target))).status).toBe(200);
    expect(await rowsLeft(source, target)).toBe(0);
    expect((await userRow(source)).deletedAt).toEqual(mergedOn);
  });

  it('is allowed when only the old account says that the athlete is a minor', async () => {
    const [source, target] = [await child('minor'), await child('unflagged', { isMinor: false, coppaStatus: 'not_applicable' })];
    await merged(source, target);
    await asked(target);
    const adult = await child('adult', { birthDate: '1990-04-02', isMinor: false });
    expect((await ask(adult)).status).toBe(400);
  });

  it('works for an athlete that staff deleted, and so does an export', async () => {
    const athlete = await child('staffdeleted');
    await measure(athlete.id);
    const parent = await fx.mkUser('parent');
    await db.insert(parentAthleteLinks).values({ parentEmail: parent.emails[0], parentUserId: parent.id, athleteUserId: athlete.id });
    await storage.deleteUser(athlete.id);
    expect((await askExport(athlete)).status).toBe(200);
    const url = (mails.sendExportReadyNotification.mock.calls.at(-1) as any)[1].downloadUrl as string;
    const download = await fx.send(siteAdmin, 'get', new URL(url).pathname);
    expect(download.status).toBe(200);
    expect(download.body.measurements).toHaveLength(1);
    const res = await ask(athlete, parent);
    expect(res.status).toBe(201);
    expect((await process_(res.body.requestId)).status).toBe(200);
    expect(await rowsLeft(athlete)).toBe(0);
  });

  it('empties an identity that only the accounts of the athlete share, and leaves one of somebody else', async () => {
    const [source, target, sibling] = [await child('source'), await child('target'), await child('sibling')];
    const identity = async (owner: any) => (await db.insert(globalAthletes).values({
      canonicalFirstName: owner.firstName, canonicalLastName: owner.lastName, canonicalFullName: `Known ${owner.lastName}`, birthDate: '2015-04-02', verifiedEmails: owner.emails, createdBy: siteAdmin.id,
    }).returning())[0].id;
    const [own, others] = [await identity(source), await identity(sibling)];
    // The links as they are when both accounts still have one
    await db.insert(userGlobalAthleteLinks).values([
      { userId: source.id, globalAthleteId: own, linkStatus: 'confirmed', linkType: 'org_proposed' },
      { userId: target.id, globalAthleteId: own, linkStatus: 'pending', linkType: 'org_proposed' },
      { userId: sibling.id, globalAthleteId: others, linkStatus: 'confirmed', linkType: 'org_proposed' },
    ]);
    await db.update(users).set({ isActive: false }).where(eq(users.id, source.id));
    await oldAudit('membership_request_approved', JSON.stringify({ linkedAthleteId: source.id, requesterId: target.id }));
    expect((await process_(await asked(target), idsOf(source, target))).status).toBe(200);
    const names = async (id: string) => (await db.select().from(globalAthletes).where(eq(globalAthletes.id, id)))[0].canonicalFullName;
    expect([await names(own), await names(others)]).toEqual(['[Deleted]', 'Known sibling']);
    await db.delete(globalAthletes).where(inArray(globalAthletes.id, [own, others]));
  });

  itLinks('has one pending request, and completes older ones with it', async () => {
    const { old, own } = await joined();
    const requestId = await asked(old);
    expect((await ask(own)).status).toBe(409);
    // From before the accounts were joined
    const [earlier] = await db.insert(dataDeletionRequests).values({ athleteUserId: own.id, requestedByEmail: 'earlier@example.com' }).returning();
    expect((await process_(requestId, idsOf(old, own))).status).toBe(200);
    expect((await view(earlier.id)).status).toBe('completed');
    expect(mails.sendDeletionCompletedNotification.mock.calls.map((c: any[]) => [c[0], c[1].requestId])).toEqual(
      expect.arrayContaining([['earlier@example.com', earlier.id], [expect.any(String), requestId]]));
  });

  itLinks('a deletion that missed the other account does not block a new one; after that one nothing is left to ask for', async () => {
    const { old, own } = await joined();
    // What a deletion did before it looked at other accounts
    const [first] = await db.insert(dataDeletionRequests).values({ athleteUserId: old.id, requestedByEmail: 'x@example.com', status: 'completed' }).returning();
    await db.transaction((tx) => coppaDeletionService.deleteAccountData(tx, [old.id], { requestId: first.id, processedBy: siteAdmin.id }));
    expect(await rowsLeft(own)).toBe(1);

    expect((await askExport(old)).status).toBe(200);
    const requestId = await asked(old);
    expect((await view(requestId)).accounts.map((a: any) => [a.id, a.alreadyDeleted])).toEqual(idsOf(old, own).map((id) => [id, id === old.id]));
    const { downloadToken } = (await db.select().from(dataExportRequests).where(eq(dataExportRequests.athleteUserId, old.id)))[0];
    expect(downloadToken).toBeTruthy();
    const url = (mails.sendExportReadyNotification.mock.calls.at(-1) as any)[1].downloadUrl as string;
    expect((await process_(requestId, idsOf(old, own))).status).toBe(200);
    expect(await rowsLeft(old, own)).toBe(0);

    for (const person of [old, own]) {
      expect((await ask(person)).status).toBe(404);
      expect((await askExport(person)).status).toBe(404);
    }
    expect((await fx.send(siteAdmin, 'get', new URL(url).pathname)).status).toBe(404);
  });

  itLinks('stops when a joined account is active again', async () => {
    const { old, own } = await joined();
    const requestId = await asked(own);
    await db.update(users).set({ isActive: true }).where(eq(users.id, old.id));
    const request = await view(requestId);
    expect(request.accounts).toBeNull();
    expect(request.accountsError).toContain(old.id);
    expect((await process_(requestId, idsOf(old, own))).status).toBe(409);
    expect(await rowsLeft(old, own)).toBe(2);
    await db.delete(dataDeletionRequests).where(eq(dataDeletionRequests.id, requestId));
    for (const refused of [await ask(own), await askExport(own)]) {
      expect(refused.status).toBe(409);
      expect(refused.body.message).not.toContain(old.id);
    }
  });

  describe('an account that was permanently deleted', () => {
    const gone = async (person: any) => {
      await storage.hardDeleteUser(person.id);
      expect(await rowsLeft(person)).toBe(1);
    };

    it('is shown, must be named, and its data goes too', async () => {
      const [source, target] = [await child('gone'), await child('survivor')];
      await merged(source, target);
      await measure(source.id);
      await gone(source);
      const requestId = await asked(target);
      const request = await view(requestId);
      expect(request.accounts.map((a: any) => [a.id, a.missing])).toEqual(idsOf(source, target).map((id) => [id, id === source.id]));
      expect(request.accounts.find((a: any) => a.missing)).toMatchObject({ fullName: null, alreadyDeleted: false, rowCounts: { measurements: 1 } });
      expect((await process_(requestId)).status).toBe(409);
      expect((await process_(requestId, [target.id])).status).toBe(409);
      expect(await rowsLeft(source)).toBe(1);

      expect((await process_(requestId, idsOf(source, target))).status).toBe(200);
      expect(await rowsLeft(source, target)).toBe(0);
      expect((await ask(target)).status).toBe(404); // nothing is left to ask for
    });

    it('after the request: the site admin is told, and can still process it', async () => {
      const athlete = await child('goneafter');
      await measure(athlete.id);
      const requestId = await asked(athlete);
      const [entry] = await db.select().from(coppaAuditLog).where(and(eq(coppaAuditLog.athleteUserId, athlete.id), eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_DELETION_REQUESTED)));
      expect(JSON.parse(entry.details!)).toMatchObject({ requestId, accountIds: [athlete.id] });
      await gone(athlete);

      const request = await view(requestId);
      expect(request).toMatchObject({ athleteUserId: null, accounts: [{ id: athlete.id, missing: true, rowCounts: { measurements: 1 } }] });
      const refused = await process_(requestId);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toContain('permanently deleted');
      expect((await process_(requestId, [athlete.id])).status).toBe(200);
      expect(await rowsLeft(athlete)).toBe(0);
      expect((await view(requestId)).status).toBe('completed');
    });

    it('without a record of who it was, the site admin is told that too', async () => {
      const [request] = await db.insert(dataDeletionRequests).values({ requestedByEmail: 'x@example.com' }).returning();
      expect(await view(request.id)).toMatchObject({ accounts: null, accountsError: expect.stringContaining('permanently deleted') });
      expect((await process_(request.id)).status).toBe(409);
      await db.delete(dataDeletionRequests).where(eq(dataDeletionRequests.id, request.id));
    });
  });

  describe('an account that may be another person', () => {
    const roles: [string, (person: any, kid: any) => Promise<unknown>, object][] = [
      ['staff', (person) => db.insert(userOrganizations).values({ userId: person.id, organizationId: org, role: 'coach' }), { staffRoles: ['coach'] }],
      ['a site admin', (person) => db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, person.id)), { isSiteAdmin: true }],
      ['a parent', (person, kid) => db.insert(parentAthleteLinks).values({ parentEmail: person.emails[0], parentUserId: person.id, athleteUserId: kid.id }), { parentOf: 1 }],
    ];
    it.each(roles)('stops for %s, until the join is corrected', async (_name, make, shown) => {
      const [athlete, other, kid] = [await child('athlete', { parentEmail: 'p@example.com' }), await fx.mkUser('other'), await child('kid')];
      await db.update(users).set({ isActive: false }).where(eq(users.id, athlete.id));
      await measure(athlete.id);
      await measure(other.id);
      await make(other, kid);
      await oldAudit('membership_request_approved', JSON.stringify({ linkedAthleteId: athlete.id, requesterId: other.id }));
      const requestId = await asked(athlete);

      const request = await view(requestId);
      expect(request.accounts.find((a: any) => a.id === other.id)).toMatchObject({ isSiteAdmin: false, staffRoles: [], parentOf: 0, ...shown });
      expect(request.accounts.find((a: any) => a.id === athlete.id)).toMatchObject({ coppaStatus: 'consented', parentEmail: 'p@example.com', isSiteAdmin: false, staffRoles: [], parentOf: 0 });
      const refused = await process_(requestId, idsOf(athlete, other));
      expect(refused.status).toBe(409);
      for (const message of [refused.body.message, request.accountsError]) {
        expect(message).toContain(other.id);
        expect(message).toContain('docs/DEPLOYMENT.md');
      }
      expect(await rowsLeft(athlete, other)).toBe(2);

      // The statement that the guide gives for a wrong join
      const [join] = await db.select().from(auditLogs).where(like(auditLogs.details, `%${other.id}%`));
      const guide = readFileSync('docs/DEPLOYMENT.md', 'utf8').match(/UPDATE audit_logs[^;]+;/)![0];
      await db.execute(sql.raw(guide.replace('<audit record id>', join.id).replace('<your user id>', siteAdmin.id)));
      expect((await view(requestId)).accounts.map((a: any) => a.id)).toEqual([athlete.id]);
      expect((await process_(requestId)).status).toBe(200);
      expect([await rowsLeft(athlete), await rowsLeft(other)]).toEqual([0, 1]);
      expect((await userRow(other)).fullName).toBe('Test other');
    });

    it('does not stop for one account with such a role', async () => {
      const athlete = await child('youngcoach');
      await db.update(userOrganizations).set({ role: 'coach' }).where(eq(userOrganizations.userId, athlete.id));
      const requestId = await asked(athlete);
      expect(await view(requestId)).not.toHaveProperty('accountsError');
      expect((await process_(requestId)).status).toBe(200);
    });
  });

  it('an account named twice is not a match', async () => {
    const athlete = await child('twice');
    expect((await process_(await asked(athlete), [athlete.id, athlete.id])).status).toBe(409);
  });

  it('changes nothing when the accounts change while it waits for the locks', async () => {
    const [athlete, later] = [await child('waits'), await child('later')];
    await measure(athlete.id);
    const requestId = await asked(athlete);
    let processing!: ReturnType<typeof process_>;
    await db.transaction(async (tx) => { // what a merge does
      await tx.select().from(users).where(inArray(users.id, [athlete.id, later.id])).orderBy(users.id).for('no key update');
      processing = process_(requestId);
      void processing.then(() => {}, () => {});
      await new Promise((resolve) => setTimeout(resolve, 700)); // it has read the accounts and waits for the row
      await tx.update(measurements).set({ userId: later.id }).where(eq(measurements.userId, athlete.id));
      await tx.update(users).set({ isActive: false, deletedAt: new Date() }).where(eq(users.id, athlete.id));
      await tx.insert(auditLogs).values({ userId: siteAdmin.id, action: 'profile_merge', details: JSON.stringify({ sourceUserId: athlete.id, targetUserId: later.id }) });
    });
    expect((await processing).status).toBe(409);
    expect((await view(requestId)).status).toBe('pending');
    expect(await rowsLeft(later)).toBe(1);
    expect((await userRow(athlete)).fullName).toBe('Test waits');
  });

  itLinks('two at the same time, for two requests of the same athlete: one is done, the other is refused', async () => {
    const { old, own } = await joined();
    const requestId = await asked(old);
    const [other] = await db.insert(dataDeletionRequests).values({ athleteUserId: own.id, requestedByEmail: 'x@example.com' }).returning();
    const results = await Promise.all([requestId, other.id].map((id) => coppaDeletionService.processDeletion(id, siteAdmin.id, undefined, undefined, idsOf(old, own))));
    expect(results.map((r) => r.statusCode ?? 200).sort()).toEqual([200, 409]);
    expect(await rowsLeft(old, own)).toBe(0);
  });
});

describe('which accounts belong together', () => {
  const cluster = async (person: any) => (await accountCluster(db, person.id)).map((a) => a.id);

  it('follows every kind of record in both directions, also in a circle', async () => {
    const inactive = { isActive: false };
    const [a, b, c, d, stranger] = [await child('a', inactive), await child('b', inactive), await child('c', inactive), await child('d', inactive), await child('stranger')];
    await oldAudit('profile_merge', JSON.stringify({ sourceUserId: a.id, targetUserId: b.id }));
    await oldAudit('membership_request_approved', JSON.stringify({ linkedAthleteId: b.id, requesterId: c.id }));
    await oldAudit('user_deleted', JSON.stringify({ operation: 'user_merged', mergedFrom: c.id, mergedTo: d.id }));
    await oldAudit('profile_merge', JSON.stringify({ sourceUserId: d.id, targetUserId: a.id }));
    for (const person of [a, b, c, d]) expect(await cluster(person)).toEqual(idsOf(a, b, c, d));

    // None of these joins two accounts
    await oldAudit('membership_request_approved', JSON.stringify({ requesterId: stranger.id, linkedAthleteId: null }));
    await oldAudit('membership_request_approved', JSON.stringify({ requesterId: stranger.id, reason: 'auto_approved_on_email_verification' }));
    await oldAudit('user_deleted', JSON.stringify({ userId: stranger.id, mergedTo: a.id }));
    await oldAudit('user_deleted', `deleted ${stranger.id}`);
    await oldAudit('user_deleted', JSON.stringify({ userId: stranger.id, fullName: 'user_merged' }));
    await oldAudit('profile_merge', JSON.stringify({ sourceUserId: a.id, targetUserId: b.id, targetUserFullName: stranger.id }));
    expect(await cluster(stranger)).toEqual([stranger.id]);
  });

  it.each([
    ['profile_merge', (id: string) => `{"sourceUserId":"${id}","targetUs`],
    ['membership_request_approved', (id: string) => JSON.stringify({ linkedAthleteId: id })],
    ['user_deleted', (id: string) => `{"operation":"user_merged","mergedFrom":"${id}"`],
  ])('stops at a %s record that cannot be read', async (action, details) => {
    const person = await child('unreadable');
    await oldAudit(action, details(person.id));
    await expect(cluster(person)).rejects.toThrow('cannot be read');
    expect((await ask(person)).status).toBe(409);
  });
});

describe('approving a join request that is linked to an existing athlete', () => {
  itLinks('records the link in the same transaction', async () => {
    const { old, own, requestId } = await joined();
    const [row, ...others] = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, requestId));
    expect(others).toEqual([]);
    expect(JSON.parse(row.details!)).toMatchObject({ summary: { measurementsTransferred: 1 }, requesterId: own.id, organizationId: org, linkedAthleteId: old.id });
    expect(row).toMatchObject({ userId: orgAdmin.id, action: 'membership_request_approved', resourceType: 'membership_request' });
    expect(row.ipAddress).toBeTruthy();
  });

  itLinks('moves nothing when the record cannot be written', async () => {
    const [old, own] = [await child('old', { password: null }), await child('own', {}, false)];
    await measure(old.id);
    const [row] = await db.insert(membershipRequests).values({ userId: own.id, organizationId: org, status: 'pending' }).returning();
    await expect(storage.approveMembershipRequest(row.id, orgAdmin.id, old.id, { ipAddress: 'x'.repeat(46) })).rejects.toThrow();
    expect((await db.select().from(membershipRequests).where(eq(membershipRequests.id, row.id)))[0].status).toBe('pending');
    expect(await rowsLeft(old)).toBe(1);
  });

  itLinks.each([{ isActive: false }, { deletedAt: new Date() }])('refuses an athlete that was joined or deleted meanwhile (%o)', async (state) => {
    const [old, own] = [await child('old', { password: null, ...state }), await child('own', {}, false)];
    const [row] = await db.insert(membershipRequests).values({ userId: own.id, organizationId: org, status: 'pending' }).returning();
    await expect(storage.approveMembershipRequest(row.id, orgAdmin.id, old.id)).rejects.toThrow('This request can no longer be approved');
  });
});
