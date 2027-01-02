/** A profile merge moves every place that stores data about the athlete, in every organization, and keeps the child status. */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express, { type Express } from 'express';
import { eq, inArray, like } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  achievementDefinitions, apiTokens, athleteNotes, auditLogs, coppaAuditLog, dataDeletionRequests, dataExportRequests, emailVerificationTokens, evaluationRefundChecks, globalAthleteClaims, globalAthletes, invitations,
  measurements, membershipRequests, notificationHistory, notificationPreferences, parentalConsents, parentAthleteLinks, parentLinkRequests, passwordResetTokens, reports, reportSnapshots, sprintFvProfiles,
  userAchievements, userOrganizations, users, waiverSubmissions,
} from '@shared/schema';
import { coppaService } from '../../packages/api/services/coppa-service';
import { storage } from '../../packages/api/storage';
import { profileMergeService } from '../../packages/api/services/profile-merge-service';
import { exportAthleteSessionData } from '../../packages/api/services/athlete-session-data';
import { testFixtures, uid } from '../helpers/fixtures';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

let app: Express;
const fx = testFixtures('pmc_', () => app);
let orgA: string;
let orgB: string;
let siteAdmin: any;
let parent: any;
const run = uid();
const later = new Date(Date.now() + 86_400_000);
const born = `${new Date().getFullYear() - 10}-01-01`;
const CHILD = { birthDate: born, birthYear: Number(born.slice(0, 4)), isMinor: true, coppaStatus: 'consented', parentEmail: `pmc_parent_${run}@example.com` };
const UNKNOWN = { birthDate: null, birthYear: null };

const athlete = (tag: string, extra: Record<string, unknown> = CHILD) => fx.mkUser(tag, { [orgA]: 'athlete' }, extra);
const merge = async (source: any, target: any, path = '') => {
  const res = await fx.send(siteAdmin, 'post', `/api/organizations/${orgA}/merge-profiles${path}`, { sourceUserId: source.id, targetUserId: target.id });
  expect(res.body.message).toBeUndefined();
  expect(res.status).toBe(200);
  return res.body;
};
const add = async (table: any, values: object): Promise<any> => ((await db.insert(table).values(values as any).returning()) as any[])[0];
const link = (person: any, extra: object = {}) => add(parentAthleteLinks, { athleteUserId: person.id, parentEmail: CHILD.parentEmail, organizationId: orgA, ...extra });
const consent = (person: any, extra: object = {}) => add(parentalConsents, {
  athleteUserId: person.id, organizationId: orgA, parentEmail: CHILD.parentEmail, tokenHash: uid(), expiresAt: later, status: 'confirmed', confirmedAt: new Date('2026-01-02'), ...extra,
});
const userRow = async (person: any) => (await db.select().from(users).where(eq(users.id, person.id)))[0];
const linksOf = (person: any) => db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, person.id));

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  orgA = await fx.mkOrg('a_org');
  orgB = await fx.mkOrg('b_org');
  siteAdmin = await fx.mkUser('siteadmin', {}, { isSiteAdmin: true });
  parent = await fx.mkUser('parent', {}, UNKNOWN);
});

afterAll(async () => {
  await db.delete(evaluationRefundChecks).where(inArray(evaluationRefundChecks.organizationId, fx.orgIds));
  await db.delete(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, fx.userIds));
  await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, fx.userIds));
  await db.delete(waiverSubmissions).where(like(waiverSubmissions.submissionId, `pmc_${run}%`));
  await db.delete(globalAthletes).where(eq(globalAthletes.canonicalLastName, `pmc_${run}`));
  for (const table of [dataDeletionRequests, dataExportRequests]) await db.delete(table).where(inArray(table.athleteUserId, fx.userIds));
  await fx.purge();
  await db.delete(achievementDefinitions).where(like(achievementDefinitions.code, `pmc_${run}%`));
});

/** One row about this person in every place the merge did not reach before */
async function seed(person: any) {
  const measurement = (organizationId: string | null) => add(measurements, {
    userId: person.id, submittedBy: siteAdmin.id, organizationId, metric: 'VERTICAL_JUMP', value: '20', units: 'in', date: '2026-05-01', age: 9,
  });
  const report = (reportType: string, config: object) => add(reports, { organizationId: orgB, name: `pmc ${run}`, reportType, config });
  const team = await report('team', {});
  const globalAthlete = await add(globalAthletes, { canonicalFirstName: 'Test', canonicalLastName: `pmc_${run}`, canonicalFullName: 'Test', createdBy: person.id });
  const code = `pmc_${run}_${uid()}`;
  const definition = await add(achievementDefinitions, { code, name: code, category: 'performance' });
  return {
    measurements: [await measurement(orgA), await measurement(orgB), await measurement(null)],
    achievement: await add(userAchievements, { userId: person.id, organizationId: orgB, achievementId: definition.id }),
    sprint: await add(sprintFvProfiles, {
      userId: person.id, submittedBy: siteAdmin.id, organizationId: orgB, date: '2026-05-01', bodyMassKg: '40', distanceUnit: 'yards', splitTimesJson: { 10: 2 }, sourceMeasurementIds: [],
    }),
    notification: await add(notificationHistory, { userId: person.id, type: 'new_measurement', title: 't', body: 'b' }),
    consent: await consent(person),
    link: await link(person, { parentUserId: parent.id }),
    linkRequest: await add(parentLinkRequests, { parentUserId: parent.id, athleteUserId: person.id, expiresAt: later }),
    deletionRequest: await add(dataDeletionRequests, { athleteUserId: person.id, requestedByEmail: CHILD.parentEmail, status: 'completed' }),
    exportRequest: await add(dataExportRequests, { athleteUserId: person.id, requestedByEmail: CHILD.parentEmail }),
    waiver: await add(waiverSubmissions, { submissionId: `pmc_${run}_${uid()}`, athleteUserId: person.id, rawPayload: {} }),
    accepted: await add(invitations, { email: person.emails[0], organizationId: orgA, role: 'athlete', acceptedBy: person.id, token: uid(), expiresAt: later }),
    acceptedAsStaff: await add(invitations, { email: person.emails[0], organizationId: orgA, role: 'coach', acceptedBy: person.id, token: uid(), expiresAt: later }),
    globalAthlete,
    claim: await add(globalAthleteClaims, { globalAthleteId: globalAthlete.id, claimedEmail: person.emails[0], token: uid(), expiresAt: later }),
    evalReport: await report('eval', { athleteId: person.id }),
    oldReport: await report('individual', { athleteIds: [person.id] }),
    snapshot: await add(reportSnapshots, {
      reportId: team.id, publicToken: uid(), expiresAt: later, snapshotData: { athleteRankings: [{ userId: person.id, userName: person.fullName }], best: { athleteId: person.id } },
    }),
  };
}

/** The same rows as they are now */
async function reload(rows: Awaited<ReturnType<typeof seed>>) {
  const one = async (table: any, row: any) => ((await db.select().from(table).where(eq(table.id, row.id))) as any[])[0];
  return {
    people: [
      ...(await db.select({ id: measurements.userId }).from(measurements).where(inArray(measurements.id, rows.measurements.map((m) => m.id)))).map((m) => m.id),
      ...await Promise.all([[userAchievements, rows.achievement], [sprintFvProfiles, rows.sprint], [notificationHistory, rows.notification]].map(async ([t, r]) => (await one(t, r)).userId)),
      ...await Promise.all([
        [parentalConsents, rows.consent], [parentAthleteLinks, rows.link], [parentLinkRequests, rows.linkRequest], [dataDeletionRequests, rows.deletionRequest],
        [dataExportRequests, rows.exportRequest], [waiverSubmissions, rows.waiver],
      ].map(async ([t, r]) => (await one(t, r)).athleteUserId)),
      (await one(invitations, rows.accepted)).acceptedBy,
      (await one(globalAthletes, rows.globalAthlete)).createdBy,
      (await one(reports, rows.evalReport)).config.athleteId,
      (await one(reports, rows.oldReport)).config.athleteIds.join(),
    ],
    staffInvitation: (await one(invitations, rows.acceptedAsStaff)).acceptedBy,
    snapshot: (await one(reportSnapshots, rows.snapshot)).snapshotData,
  };
}

describe('what a merge moves', () => {
  it('moves one row of every place, in every organization, and leaves another athlete alone', async () => {
    const [source, target, sibling] = [await athlete('source'), await athlete('target', UNKNOWN), await athlete('sibling')];
    const [rows, siblingRows] = [await seed(source), await seed(sibling)];
    const siblingBefore = await reload(siblingRows);

    const preview = await merge(source, target, '/preview');
    expect(preview.source).toMatchObject({ measurementCount: 3, achievementCount: 1 });
    expect(Object.fromEntries(preview.otherData.map((d: any) => [d.label, [d.source, d.target]]))).toEqual({
      'Individual reports': [1, 0], 'Evaluation reports': [1, 0], 'Public team report copies': [1, 0], 'Sprint profiles': [1, 0], 'Waiver submissions': [1, 0],
      'Parent links': [1, 0], 'Parent link requests': [1, 0], 'Parental consent records': [1, 0],
    });
    const { summary } = await merge(source, target);
    expect(summary).toMatchObject({
      measurementsTransferred: 3, achievementsTransferred: 1, evalReportsTransferred: 1,
      sprintProfilesTransferred: 1, parentLinksTransferred: 1, parentalConsentsTransferred: 1, waiverSubmissionsTransferred: 1,
    });

    const after = await reload(rows);
    expect(after.people).toEqual(after.people.map(() => target.id));
    expect(after.staffInvitation).toBe(source.id);
    expect(after.snapshot).toEqual({ athleteRankings: [{ userId: target.id, userName: source.fullName }], best: { athleteId: target.id } });
    expect(await reload(siblingRows)).toEqual(siblingBefore);
  });

  it.each(['old individual report', 'public team report copy'])('an org admin cannot change the %s of an organization they do not administer', async (kind) => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const admin = await fx.mkUser('admin', { [orgA]: 'org_admin' });
    const old = kind === 'old individual report';
    const report = await add(reports, { organizationId: orgB, name: 'pmc', reportType: old ? 'individual' : 'team', config: old ? { athleteIds: [source.id] } : {} });
    if (!old) await add(reportSnapshots, { reportId: report.id, publicToken: uid(), expiresAt: later, snapshotData: { athleteRankings: [{ userId: source.id }] } });
    for (const path of ['/preview', '']) {
      const res = await fx.send(admin, 'post', `/api/organizations/${orgA}/merge-profiles${path}`, { sourceUserId: source.id, targetUserId: target.id });
      expect(res.status).toBe(403);
    }
    expect((await userRow(source)).deletedAt).toBeNull();
  });

  it('keeps one achievement per organization', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const { achievement } = await seed(source);
    for (const [person, organizationId] of [[source, orgA], [target, orgA]] as const) {
      await add(userAchievements, { userId: person.id, organizationId, achievementId: achievement.achievementId });
    }
    await merge(source, target);
    const kept = await db.select().from(userAchievements).where(eq(userAchievements.achievementId, achievement.achievementId));
    expect(kept.map((a) => [a.userId, a.organizationId]).sort()).toEqual([[target.id, orgA], [target.id, orgB]].sort());
  });

  it('drops the credentials and address proof of the source; a refund note still follows the address of the parent who consented', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    await add(emailVerificationTokens, { userId: source.id, email: source.emails[0], token: uid(), expiresAt: later, isUsed: true });
    await add(passwordResetTokens, { userId: source.id, tokenHash: uid(), expiresAt: later });
    await add(apiTokens, { userId: source.id, name: 'agent', tokenHash: uid(), tokenPrefix: uid(), expiresAt: later });
    await consent(source);
    const refund = await add(evaluationRefundChecks, { organizationId: orgA, contactEmail: CHILD.parentEmail, payment: 'paid', markedAt: new Date() });

    await merge(source, target);
    for (const table of [emailVerificationTokens, passwordResetTokens, apiTokens]) {
      expect(await db.select({ id: table.id }).from(table).where(inArray(table.userId, [source.id, target.id]))).toEqual([]);
    }
    expect((await exportAthleteSessionData([target.id])).evaluationRefundChecks.map((r) => r.id)).toEqual([refund.id]);
  });
});

describe('child status', () => {
  it('a minor merged into a profile without a birth date stays a minor, and the parent can request the deletion', async () => {
    const [source, target] = [await athlete('source'), await athlete('target', UNKNOWN)];
    await consent(source, { aiConsentGranted: true });
    await link(source, { parentUserId: parent.id });
    const report = await add(reports, { organizationId: orgA, name: 'pmc', reportType: 'individual', config: { athleteId: target.id } });
    const snapshot = await add(reportSnapshots, { reportId: report.id, publicToken: uid(), snapshotData: {}, expiresAt: later });

    expect((await merge(source, target, '/preview')).warnings.join()).toContain('takes over the missing');
    await merge(source, target);

    expect(await userRow(target)).toMatchObject(CHILD);
    expect((await db.select().from(reportSnapshots).where(eq(reportSnapshots.id, snapshot.id)))[0].publicAccessRestricted).toBe(true);
    expect(await coppaService.canAccessAI(target.id)).toBe(true);
    const request = await fx.send(parent, 'post', '/api/coppa/data-deletion/request', { athleteUserId: target.id, requestedByEmail: CHILD.parentEmail });
    expect(request.status).toBe(201);
  });

  it('blocks a merge that would hide an unanswered consent or the age of a child', async () => {
    const pending = await athlete('pending', { ...CHILD, coppaStatus: 'pending_consent' });
    const child = await athlete('child');
    const adult = await athlete('adult', {});
    const noConsent = await athlete('noconsent', { birthDate: CHILD.birthDate, birthYear: CHILD.birthYear });
    const unknown = await athlete('unknown', UNKNOWN);
    const undated = await athlete('undated', { ...UNKNOWN, isMinor: true });
    const teen = await athlete('teen', { birthDate: `${CHILD.birthYear - 5}-01-01`, birthYear: CHILD.birthYear - 5 });
    for (const [source, target] of [[pending, child], [child, adult], [adult, child], [adult, undated], [child, teen], [noConsent, unknown]]) {
      expect(await merge(source, target, '/preview')).toMatchObject({ canMerge: false, conflicts: [{ type: 'child_status', resolution: 'blocked' }] });
      const res = await fx.send(siteAdmin, 'post', `/api/organizations/${orgA}/merge-profiles`, { sourceUserId: source.id, targetUserId: target.id });
      expect(res.status).toBe(400);
      expect((await userRow(source)).deletedAt).toBeNull();
    }
  });

  it('the newest answer of a parent still decides about AI', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    await consent(source, { aiConsentGranted: false, confirmedAt: new Date('2026-03-01') });
    await consent(target, { aiConsentGranted: true, confirmedAt: new Date('2026-02-01') });
    expect(await coppaService.canAccessAI(target.id)).toBe(true);
    await merge(source, target);
    expect(await coppaService.canAccessAI(target.id)).toBe(false);
  });

  it.each(['source', 'target'])('a newer grant on the other profile does not undo the AI withdrawal on the %s', async (side) => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const [withdrawn, other] = side === 'source' ? [source, target] : [target, source];
    await consent(other, { aiConsentGranted: true, confirmedAt: new Date('2026-02-01') });
    await consent(withdrawn, { aiConsentGranted: true, confirmedAt: new Date('2026-01-01') });
    await coppaService.revokeConsent(withdrawn.id, true, siteAdmin.id);
    await merge(source, target);
    expect(await coppaService.canAccessAI(target.id)).toBe(false);
  });

  it('an older refusal that the same profile replaced by a grant does not count', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    await consent(source, { aiConsentGranted: false, confirmedAt: new Date('2026-01-01') });
    await consent(source, { aiConsentGranted: true, confirmedAt: new Date('2026-02-01') });
    await consent(target, { aiConsentGranted: true, confirmedAt: new Date('2026-01-15') });
    await merge(source, target);
    expect(await coppaService.canAccessAI(target.id)).toBe(true);
  });

  it.each([['AI only', true], ['full', false]] as const)('a withdrawal (%s) that waits for a merge reaches the consents that move in', async (_kind, aiOnly) => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    await consent(source, { aiConsentGranted: true, confirmedAt: new Date('2026-02-01') });
    await consent(target, { aiConsentGranted: true, confirmedAt: new Date('2026-01-01') });
    await add(notificationPreferences, { userId: source.id });
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let merging!: Promise<unknown>;
    let withdrawal!: ReturnType<typeof coppaService.revokeConsent>;
    // Holds the merge after it locked the consents, until the withdrawal waits behind it
    await db.transaction(async (tx) => {
      await tx.select().from(notificationPreferences).where(eq(notificationPreferences.userId, source.id)).for('update');
      merging = profileMergeService.mergeProfiles(orgA, source.id, target.id, siteAdmin.id);
      merging.catch(() => undefined);
      await sleep(800);
      withdrawal = coppaService.revokeConsent(target.id, aiOnly, siteAdmin.id);
      await sleep(300);
    });
    await merging;
    expect(await withdrawal).toEqual({ success: true });
    expect(await coppaService.canAccessAI(target.id)).toBe(false);
    const consents = await db.select().from(parentalConsents).where(eq(parentalConsents.athleteUserId, target.id));
    expect(consents.map((c) => (aiOnly ? c.aiConsentGranted : c.status))).toEqual(aiOnly ? [false, false] : ['revoked', 'revoked']);
  });

  it('an unanswered consent link of the source stops working', async () => {
    const waiting = { ...CHILD, coppaStatus: 'pending_consent' };
    const [source, target] = [await athlete('source', waiting), await athlete('target', waiting)];
    const old = await consent(source, { status: 'pending', confirmedAt: null });
    const own = await consent(target, { status: 'pending', confirmedAt: null });
    await merge(source, target);
    expect(await coppaService.confirmConsent({ consentId: old.id, aiConsentGranted: true })).toMatchObject({ success: false });
    expect((await userRow(target)).coppaStatus).toBe('pending_consent');
    expect((await db.select().from(parentalConsents).where(eq(parentalConsents.id, own.id)))[0].status).toBe('pending');
  });

  it('a parent answer at the same moment ends in one clean result', async () => {
    const [source, target] = [await athlete('source'), await athlete('target', { ...CHILD, coppaStatus: 'pending_consent' })];
    await consent(source);
    const own = await consent(target, { status: 'pending', confirmedAt: null });
    const [answer] = await Promise.all([coppaService.confirmConsent({ consentId: own.id, aiConsentGranted: true }), merge(source, target)]);
    expect(answer.success).toBe(true);
    expect((await userRow(target)).coppaStatus).toBe('consented');
  });
});

describe('parent links', () => {
  it.each(['source', 'target'])('refuses a merge when the %s is an active parent account, also for a site admin', async (side) => {
    const [source, target, child] = [await athlete('source'), await athlete('target'), await athlete('child')];
    const asParent = await link(child, { parentUserId: (side === 'source' ? source : target).id });
    expect(await merge(source, target, '/preview')).toMatchObject({ canMerge: false, conflicts: [{ type: 'parent_account', resolution: 'blocked' }] });
    const res = await fx.send(siteAdmin, 'post', `/api/organizations/${orgA}/merge-profiles`, { sourceUserId: source.id, targetUserId: target.id });
    expect(res.status).toBe(400);
    await db.update(parentAthleteLinks).set({ isActive: false }).where(eq(parentAthleteLinks.id, asParent.id));
    await merge(source, target);
  });

  it('an unverified athlete who shares the address of a waiting parent link can still be merged', async () => {
    const shared = { ...CHILD, emails: [CHILD.parentEmail], isEmailVerified: false };
    const [source, target, sibling] = [await athlete('source', shared), await athlete('target', shared), await athlete('sibling')];
    await link(sibling);
    await merge(source, target);
  });

  it('the link of the target stays, and an ended one does not become active again', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const ended = await link(target, { isActive: false });
    await link(source, { parentEmail: CHILD.parentEmail.toUpperCase(), parentUserId: parent.id });
    const other = await link(source, { parentEmail: `pmc_other_${run}@example.com` });
    await merge(source, target);
    const links = await linksOf(target);
    expect(links.map((l) => l.id).sort()).toEqual([ended.id, other.id].sort());
    expect(links.find((l) => l.id === ended.id)).toMatchObject({ isActive: false, parentUserId: null });
    expect(await linksOf(source)).toEqual([]);
  });

  it('an ended link of a parent account does not come back under another address', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const ended = await link(target, { isActive: false, parentUserId: parent.id });
    await link(source, { parentEmail: `pmc_other_${run}@example.com`, parentUserId: parent.id });
    await merge(source, target);
    expect((await linksOf(target)).map((l) => l.id)).toEqual([ended.id]);
  });

  it('an active link takes over the parent account it lacks', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const kept = await link(target);
    await link(source, { parentUserId: parent.id });
    await merge(source, target);
    expect(await linksOf(target)).toMatchObject([{ id: kept.id, isActive: true, parentUserId: parent.id }]);
  });

  it('keeps one active link per verified parent account, also when the two links have different addresses', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const verified = await fx.mkUser('twolinks', {}, { ...UNKNOWN, isEmailVerified: true });
    const kept = await link(target, { parentUserId: verified.id });
    await link(source, { parentEmail: `pmc_other_${run}@example.com`, parentUserId: verified.id });
    await merge(source, target);
    expect(await linksOf(target)).toMatchObject([{ id: kept.id, isActive: true }]);
  });

  it('keeps both links of an unverified parent account, which may lose the one whose address it does not prove', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    const unverified = await fx.mkUser('unproven', {}, { ...UNKNOWN, isEmailVerified: false });
    await link(target, { parentUserId: unverified.id });
    await link(source, { parentEmail: `pmc_other_${run}@example.com`, parentUserId: unverified.id });
    await merge(source, target);
    expect((await linksOf(target)).map((l) => l.isActive)).toEqual([true, true]);
  });

  it('no link is active after a merge into a profile whose consent was withdrawn', async () => {
    const [source, target] = [await athlete('source'), await athlete('target', { ...CHILD, coppaStatus: 'consent_revoked' })];
    await link(source, { parentUserId: parent.id });
    await merge(source, target);
    expect((await userRow(target)).coppaStatus).toBe('consent_revoked');
    expect((await linksOf(target)).map((l) => l.isActive)).toEqual([false]);
  });

  it('keeps one waiting link request per parent', async () => {
    const [source, target] = [await athlete('source'), await athlete('target')];
    for (const person of [source, target]) await add(parentLinkRequests, { parentUserId: parent.id, athleteUserId: person.id, expiresAt: later });
    await merge(source, target);
    expect(await db.select({ athlete: parentLinkRequests.athleteUserId }).from(parentLinkRequests)
      .where(inArray(parentLinkRequests.athleteUserId, [source.id, target.id]))).toEqual([{ athlete: target.id }]);
  });
});

describe.skipIf(!allowsUnlinkedAccounts)('a join request linked to an existing athlete', () => {
  /** An athlete without a sign-in, the only kind that can be linked */
  const unlinked = (tag: string, extra: object = {}) => athlete(tag, { ...CHILD, password: null, ...extra });
  /** `person` asks to join orgA; the answer links them to `existing` */
  const ask = async (person: any) => (await add(membershipRequests, { userId: person.id, organizationId: orgA })).id;
  const membershipsOf = async (person: any) =>
    (await db.select().from(userOrganizations).where(eq(userOrganizations.userId, person.id))).map((m) => `${m.organizationId} ${m.role}`).sort();
  const requestStatus = async (id: string) => (await storage.getMembershipRequest(id))!.status;

  it('moves everything a merge moves, with the child status and the other memberships', async () => {
    const [existing, requester, sibling] = [await unlinked('existing'), await fx.mkUser('requester', {}, UNKNOWN), await athlete('sibling')];
    await fx.join(existing.id, orgB, 'athlete');
    const [rows, siblingRows] = [await seed(existing), await seed(sibling)];
    const siblingBefore = await reload(siblingRows);
    const note = await add(athleteNotes, { organizationId: orgA, athleteId: existing.id, authorId: siteAdmin.id, body: 'note', observedOn: '2026-05-01' });

    await storage.approveMembershipRequest(await ask(requester), siteAdmin.id, existing.id);

    const after = await reload(rows);
    expect(after.people).toEqual(after.people.map(() => requester.id));
    expect((await db.select().from(athleteNotes).where(eq(athleteNotes.id, note.id)))[0].athleteId).toBe(requester.id);
    expect(await reload(siblingRows)).toEqual(siblingBefore);
    expect(await userRow(requester)).toMatchObject({ ...CHILD, isActive: true, isEmailVerified: true, emails: requester.emails });
    expect(await userRow(existing)).toMatchObject({ isActive: false });
    expect(await membershipsOf(requester)).toEqual([`${orgA} athlete`, `${orgB} athlete`].sort());
    expect(await membershipsOf(existing)).toEqual([]);
  });

  it('needs the authority of a merge', async () => {
    const admin = await fx.mkUser('admin', { [orgA]: 'org_admin' });
    const existing = await unlinked('existing');
    const elsewhere = await add(athleteNotes, { organizationId: orgB, athleteId: existing.id, authorId: siteAdmin.id, body: 'note', observedOn: '2026-05-01' });
    const requester = await fx.mkUser('requester', {}, UNKNOWN);
    const staff = await fx.mkUser('staff', { [orgB]: 'coach' }, UNKNOWN);
    const id = await ask(requester);
    await expect(storage.approveMembershipRequest(id, admin.id, existing.id)).rejects.toThrow('Unauthorized');
    expect(await requestStatus(id)).toBe('pending');
    expect(await userRow(existing)).toMatchObject({ isActive: true });
    expect(await membershipsOf(requester)).toEqual([]);

    await db.delete(athleteNotes).where(eq(athleteNotes.id, elsewhere.id));
    await expect(storage.approveMembershipRequest(await ask(staff), admin.id, existing.id)).rejects.toThrow('Unauthorized');
    await storage.approveMembershipRequest(id, admin.id, existing.id);
    expect(await membershipsOf(requester)).toEqual([`${orgA} athlete`]);
  });

  it('is refused when a merge would be blocked, or the athlete is no longer an active athlete of the organization', async () => {
    const requester = await fx.mkUser('requester', {}, UNKNOWN);
    const id = await ask(requester);
    const refused = async (existing: any, message: string) => {
      await expect(storage.approveMembershipRequest(id, siteAdmin.id, existing.id)).rejects.toThrow(message);
      expect(await requestStatus(id)).toBe('pending');
    };
    await refused(await unlinked('pending', { coppaStatus: 'pending_consent' }), 'Cannot merge');
    await refused(await unlinked('inactive', { isActive: false }), 'can no longer be approved');
    await refused(await unlinked('deleted', { deletedAt: new Date() }), 'can no longer be approved');
    await refused(await fx.mkUser('left', { [orgB]: 'athlete' }, { ...CHILD, password: null }), 'can no longer be approved');
    await refused(await fx.mkUser('coach', { [orgA]: 'coach' }, { ...CHILD, password: null }), 'can no longer be approved');
    // They got a sign-in after the list was shown
    await refused(await athlete('password'), 'can no longer be approved');
    await refused(await unlinked('google', { googleId: uid() }), 'can no longer be approved');
    await refused(await unlinked('apple', { appleId: uid() }), 'can no longer be approved');
    await refused(requester, 'can no longer be approved');
  });

  it('is refused when the requester or the existing athlete is a parent account', async () => {
    const child = await athlete('child');
    const [existing, requester] = [await unlinked('existing'), await fx.mkUser('requester', {}, UNKNOWN)];
    const id = await ask(requester);
    for (const person of [requester, existing]) {
      const asParent = await link(child, { parentUserId: person.id });
      await expect(storage.approveMembershipRequest(id, siteAdmin.id, existing.id)).rejects.toThrow('parent or guardian');
      expect(await requestStatus(id)).toBe('pending');
      await db.delete(parentAthleteLinks).where(eq(parentAthleteLinks.id, asParent.id));
    }
  });

  it('is refused when the requester is a parent who did not verify their address yet', async () => {
    const child = await athlete('child');
    const email = `pmc_waiting_${uid()}@example.com`;
    const existing = await unlinked('existing');
    const requester = await fx.mkUser('requester', {}, { ...UNKNOWN, emails: [email.toUpperCase()], isEmailVerified: false });
    await link(child, { parentEmail: email });
    const id = await ask(requester);
    await expect(storage.approveMembershipRequest(id, siteAdmin.id, existing.id)).rejects.toThrow('parent or guardian');
    expect(await requestStatus(id)).toBe('pending');
  });

  it('records what moved in the entry of the approval', async () => {
    const [existing, requester] = [await unlinked('existing'), await fx.mkUser('requester', {}, UNKNOWN)];
    await consent(existing, { aiConsentGranted: false });
    await add(athleteNotes, { organizationId: orgA, athleteId: existing.id, authorId: siteAdmin.id, body: 'note', observedOn: '2026-05-01' });
    const id = await ask(requester);
    await storage.approveMembershipRequest(id, siteAdmin.id, existing.id, { ipAddress: '10.0.0.1', userAgent: 'test' });
    const entries = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id));
    expect(entries).toMatchObject([{ userId: siteAdmin.id, action: 'membership_request_approved', ipAddress: '10.0.0.1', userAgent: 'test' }]);
    expect(JSON.parse(entries[0].details!)).toMatchObject({
      requesterId: requester.id, organizationId: orgA, linkedAthleteId: existing.id, aiRefused: true,
      summary: { athleteNotesTransferred: 1, parentalConsentsTransferred: 1 }, childStatusTaken: expect.arrayContaining(['isMinor', 'coppaStatus']),
    });
  });

  it('two approvals at the same moment end in one approval and one clean refusal', async () => {
    const [existing, requester] = [await unlinked('existing'), await fx.mkUser('requester', {}, UNKNOWN)];
    const id = await ask(requester);
    const results = await Promise.allSettled([1, 2].map(() => storage.approveMembershipRequest(id, siteAdmin.id, existing.id)));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { message: 'Only pending requests can be approved' } });
  });

  it('the route answers a refusal with its reason', async () => {
    const admin = await fx.mkUser('admin', { [orgA]: 'org_admin' });
    const existing = await unlinked('existing');
    await fx.join(existing.id, orgB, 'athlete');
    const pending = await unlinked('pending', { coppaStatus: 'pending_consent' });
    const id = await ask(await fx.mkUser('requester', {}, UNKNOWN));
    const approve = (linkToAthleteId: string) => fx.send(admin, 'post', `/api/membership-requests/${id}/approve`, { linkToAthleteId });
    expect(await approve(existing.id)).toMatchObject({ status: 403, body: { message: expect.stringContaining('Only a site administrator') } });
    expect(await approve(pending.id)).toMatchObject({ status: 400, body: { message: expect.stringContaining('Cannot merge') } });
  });
});
