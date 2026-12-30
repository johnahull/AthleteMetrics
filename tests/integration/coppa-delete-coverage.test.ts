/**
 * What a privacy deletion removes besides the performance data: identity, invitations, sign-in tokens, sprint profiles
 * and public team links. The classification of every place is in athlete-data-registry.test.ts.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import {
  accountLinkingTokens, apiTokens, coppaAuditLog, dataDeletionRequests, emailVerificationTokens, globalAthleteAuditLog, globalAthleteClaims, globalAthletes,
  invitations, measurements, organizations, parentalConsents, parentAthleteLinks, parentLinkRequests, passwordResetTokens, reportSnapshots, reports, sprintFvProfiles,
  userGlobalAthleteLinks, userOrganizations, users, waiverSubmissions,
} from '@shared/schema';
import { userColumns } from '../../scripts/clean-orphan-rows';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {},
  EmailService: vi.fn().mockImplementation(function () { return {
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  }; }),
}));

const suffix = randomUUID().slice(0, 8);
const tomorrow = new Date(Date.now() + 86_400_000);
const FAMILY = `family-${suffix}@test.local`;
const mail = (tag: string) => `${tag}-${suffix}@test.local`;

const u: Record<string, string> = {};
const identity: Record<string, string> = {};
const invitation: Record<string, string> = {};
const snapshot: Record<string, string> = {};
let orgId: string;

const mkUser = async (tag: string, emails: string[], extra: Partial<typeof users.$inferInsert> = {}) => {
  const [row] = await db.insert(users).values({
    username: `delcov-${tag}-${suffix}`, emails, password: 'x', firstName: tag, lastName: 'Delcov', fullName: `${tag} Delcov`,
    birthDate: '2015-04-02', gender: 'Female', graduationYear: 2033, isMinor: true, parentEmail: FAMILY, ...extra,
  }).returning({ id: users.id });
  u[tag] = row.id;
};

const mkIdentity = async (tag: string, createdBy: string, name: string, verifiedEmails: string[], primaryEmail: string | null = null) => {
  const [row] = await db.insert(globalAthletes).values({
    verifiedEmails, primaryEmail, canonicalFirstName: name, canonicalLastName: 'Delcov', canonicalFullName: `${name} Delcov`, birthDate: '2015-04-02', createdBy,
  }).returning({ id: globalAthletes.id });
  identity[tag] = row.id;
  await db.insert(globalAthleteClaims).values({ globalAthleteId: row.id, claimedEmail: mail(`claim-${tag}`), token: randomUUID(), expiresAt: tomorrow });
  await db.insert(globalAthleteAuditLog).values({ globalAthleteId: row.id, action: 'created', actorId: createdBy, actorType: 'system' });
};

const link = (tag: string, identityTag: string, linkStatus: 'confirmed' | 'pending' | 'revoked') =>
  db.insert(userGlobalAthleteLinks).values({ userId: u[tag], globalAthleteId: identity[identityTag], linkStatus, linkType: 'org_proposed' });

const mkInvitation = async (tag: string, values: Partial<typeof invitations.$inferInsert>) => {
  const [row] = await db.insert(invitations).values({
    email: FAMILY, organizationId: orgId, role: 'athlete', token: randomUUID(), expiresAt: tomorrow, ...values,
  }).returning({ id: invitations.id });
  invitation[tag] = row.id;
};

const mkSnapshot = async (tag: string, athletes: string[]) => {
  const [report] = await db.insert(reports).values({ organizationId: orgId, name: `Team ${suffix}`, reportType: 'team', config: {} }).returning({ id: reports.id });
  const [row] = await db.insert(reportSnapshots).values({
    reportId: report.id, publicToken: randomUUID(), expiresAt: tomorrow,
    snapshotData: { reportType: 'team', athleteRankings: athletes.map((t) => ({ userId: u[t], userName: `${t} Delcov` })) },
  }).returning({ id: reportSnapshots.id });
  snapshot[tag] = row.id;
};

/** One row in each place that this test is about, the same for both children of the family */
const seedChild = async (tag: string) => {
  const userId = u[tag];
  await db.insert(userOrganizations).values({ userId, organizationId: orgId, role: 'athlete' });
  await db.insert(measurements).values({
    userId, submittedBy: u.coach, date: '2026-05-01', age: 11, metric: 'VERTICAL_JUMP', value: '20', units: 'in', organizationId: orgId, globalAthleteId: identity[tag],
  });
  await db.insert(sprintFvProfiles).values({
    userId, submittedBy: u.coach, organizationId: orgId, date: '2026-05-01', bodyMassKg: '40', distanceUnit: 'yards', splitTimesJson: {} as any, sourceMeasurementIds: [],
  });
  await db.insert(emailVerificationTokens).values({ userId, email: FAMILY, token: randomUUID(), expiresAt: tomorrow });
  await db.insert(accountLinkingTokens).values({ userId, token: randomUUID(), provider: 'google', providerId: 'g', providerEmail: FAMILY, expiresAt: tomorrow });
  await db.insert(passwordResetTokens).values({ userId, tokenHash: randomUUID(), ipAddress: '10.0.0.1', expiresAt: tomorrow });
  await db.insert(apiTokens).values({ userId, name: 'agent', tokenHash: randomUUID(), tokenPrefix: 'abcdefgh', expiresAt: tomorrow });
  await db.insert(parentAthleteLinks).values({ parentEmail: FAMILY, parentUserId: u.parent, athleteUserId: userId });
  await db.insert(parentLinkRequests).values({ parentUserId: u.parent, athleteUserId: userId, expiresAt: tomorrow });
  await db.insert(parentalConsents).values({ athleteUserId: userId, parentEmail: FAMILY, tokenHash: randomUUID(), status: 'revoked', expiresAt: tomorrow });
  await db.insert(waiverSubmissions).values({ submissionId: randomUUID(), athleteUserId: userId, athleteFirstName: tag, parentEmail: FAMILY, rawPayload: {} });
  await mkInvitation(`${tag}Player`, { playerId: userId, firstName: tag, birthDate: '2015-04-02', parentEmail: FAMILY });
  await mkInvitation(`${tag}Accepted`, { acceptedBy: userId, firstName: tag, birthDate: '2015-04-02', status: 'accepted', isUsed: true });
};

/** Every row that names the account, per column */
const rowsOf = async (userId: string) => {
  const found: Record<string, unknown[]> = {};
  for (const { name, table, column } of userColumns().filter((c) => c.target === 'users')) {
    const rows = await db.execute(sql`SELECT * FROM ${sql.identifier(table)} t WHERE t.${sql.identifier(column)}::text = ${userId}`) as unknown as unknown[];
    if (rows.length > 0) found[name] = [...rows];
  }
  return found;
};

const remove = async (tag: string) => {
  const [request] = await db.insert(dataDeletionRequests).values({ athleteUserId: u[tag], requestedByEmail: FAMILY }).returning({ id: dataDeletionRequests.id });
  const result = await new CoppaDeletionService().processDeletion(request.id, u.coach);
  expect(result.error).toBeUndefined();
  return result.deletedCategories!;
};

const identityRow = async (tag: string) => (await db.select().from(globalAthletes).where(eq(globalAthletes.id, identity[tag])))[0];
const claimsOf = (tag: string) => db.select().from(globalAthleteClaims).where(eq(globalAthleteClaims.globalAthleteId, identity[tag]));
const SCRUBBED = { canonicalFirstName: '[Deleted]', canonicalLastName: '[Deleted]', canonicalFullName: '[Deleted]', birthDate: null, primaryEmail: null, verifiedEmails: [] };

describe('privacy deletion coverage', () => {
  let categories: string[];
  let twinBefore: unknown;
  let consentAndWaiverBefore: unknown;

  const twinState = async () => ({
    rows: await rowsOf(u.twin), user: await db.select().from(users).where(eq(users.id, u.twin)), identity: await identityRow('twin'), claims: await claimsOf('twin'),
  });
  const consentAndWaiver = async () => ({
    consents: await db.select().from(parentalConsents).where(eq(parentalConsents.athleteUserId, u.child)),
    waivers: await db.select().from(waiverSubmissions).where(eq(waiverSubmissions.athleteUserId, u.child)),
  });

  beforeAll(async () => {
    [{ id: orgId }] = await db.insert(organizations).values({ name: `Delcov ${suffix}` }).returning({ id: organizations.id });
    const adult = { isMinor: false, parentEmail: null, birthDate: '1985-01-01' };
    await mkUser('coach', [mail('coach')], adult);
    await mkUser('parent', [FAMILY], adult);
    // Twins: the same parent, address and birth date
    await mkUser('child', [FAMILY]);
    await mkUser('twin', [FAMILY]);
    // The profile that was merged into the child's: its identity stays behind, only the moved results still point to it
    await mkUser('merged', [mail('old')], { deletedAt: new Date(), isActive: false });
    await mkIdentity('child', u.child, 'child', [mail('child')], mail('child'));
    await mkIdentity('twin', u.twin, 'twin', [mail('twin')], mail('twin'));
    await mkIdentity('merged', u.merged, 'merged', [mail('old')], mail('old'));
    await link('child', 'child', 'confirmed');
    await link('twin', 'twin', 'confirmed');
    await seedChild('child');
    await seedChild('twin');
    await db.insert(measurements).values({
      userId: u.child, submittedBy: u.coach, date: '2025-05-01', age: 10, metric: 'VERTICAL_JUMP', value: '18', units: 'in', organizationId: orgId, globalAthleteId: identity.merged,
    });
    await mkInvitation('childSent', { invitedBy: u.child, email: mail('friend') });
    await mkInvitation('childAsCoach', { acceptedBy: u.child, role: 'coach', status: 'accepted' });
    await mkInvitation('parentOwn', { acceptedBy: u.parent, role: 'coach', status: 'accepted' });
    await mkSnapshot('both', ['child', 'twin']);
    await mkSnapshot('twinOnly', ['twin']);

    twinBefore = await twinState();
    consentAndWaiverBefore = await consentAndWaiver();
    categories = await remove('child');
  });

  afterAll(async () => {
    const ids = Object.values(u);
    await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, ids));
    await db.delete(waiverSubmissions).where(inArray(waiverSubmissions.athleteUserId, ids));
    await db.delete(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, ids));
    await db.delete(globalAthletes).where(inArray(globalAthletes.id, Object.values(identity)));
    await purgeTestRows({ userIds: ids, orgIds: [orgId] });
  });

  it('leaves only retained records and what the account did for others', async () => {
    expect(Object.keys(await rowsOf(u.child)).sort()).toEqual([
      'coppa_audit_log.athlete_user_id', 'data_deletion_requests.athlete_user_id', 'parental_consents.athlete_user_id', 'waiver_submissions.athlete_user_id',
      'global_athlete_audit_log.actor_id', 'global_athletes.created_by', 'invitations.accepted_by', 'invitations.invited_by',
    ].sort());
    const left = await db.select({ id: invitations.id }).from(invitations).where(inArray(invitations.id, Object.values(invitation)));
    expect(left.map((r) => r.id).sort()).toEqual(
      [invitation.childSent, invitation.childAsCoach, invitation.parentOwn, invitation.twinPlayer, invitation.twinAccepted].sort());
  });

  it('keeps consents and waivers as they were', async () => {
    expect(await consentAndWaiver()).toEqual(consentAndWaiverBefore);
  });

  it('changes nothing of a twin with the same parent and address', async () => {
    expect(await twinState()).toEqual(twinBefore);
  });

  it('clears gender and graduation year on the account', async () => {
    const [row] = await db.select({ gender: users.gender, graduationYear: users.graduationYear }).from(users).where(eq(users.id, u.child));
    expect(row).toEqual({ gender: null, graduationYear: null });
  });

  it('empties the identity, also one left behind by a merge, and keeps its audit log', async () => {
    for (const tag of ['child', 'merged']) {
      expect(await identityRow(tag)).toMatchObject(SCRUBBED);
      expect(await claimsOf(tag)).toEqual([]);
      expect(await db.select().from(globalAthleteAuditLog).where(eq(globalAthleteAuditLog.globalAthleteId, identity[tag]))).toHaveLength(1);
    }
  });

  it('deletes a public team link that shows the child, and no other', async () => {
    const left = await db.select({ id: reportSnapshots.id }).from(reportSnapshots).where(inArray(reportSnapshots.id, Object.values(snapshot)));
    expect(left).toEqual([{ id: snapshot.twinOnly }]);
  });

  it('records what was deleted', () => {
    expect(categories).toEqual(expect.arrayContaining([
      'sprint_fv_profiles (1)', 'email_verification_tokens (1)', 'account_linking_tokens (1)', 'password_reset_tokens (1)', 'api_tokens (1)',
      'parent_link_requests (1)', 'invitations (2)', 'global_athlete_identities_cleared (2)', 'team_report_public_links (1)',
    ]));
  });

  it.each(['confirmed', 'pending'] as const)('rebuilds an identity from the account that shares it (%s link)', async (status) => {
    const [gone, stays] = [`gone-${status}`, `stays-${status}`];
    const kept = mail(`Kept-${status}`);
    await mkUser(gone, [mail(gone)]);
    await mkUser(stays, [kept], { birthDate: '2014-01-01' });
    await mkIdentity(status, u[gone], gone, [mail(gone), kept.toLowerCase()], mail(gone));
    await link(gone, status, 'confirmed');
    await link(stays, status, status);

    await remove(gone);

    expect(await identityRow(status)).toMatchObject({
      canonicalFirstName: stays, canonicalFullName: `${stays} Delcov`, birthDate: '2014-01-01', primaryEmail: null, verifiedEmails: [kept.toLowerCase()],
    });
    const [other] = await db.select().from(userGlobalAthleteLinks).where(eq(userGlobalAthleteLinks.userId, u[stays]));
    expect(other.linkStatus).toBe(status);
  });

  it('does not rebuild an identity from a link that was ended', async () => {
    await mkUser('gone', [mail('gone')]);
    await mkUser('left', [mail('left')]);
    await mkIdentity('ended', u.gone, 'gone', [mail('gone')], mail('gone'));
    await link('gone', 'ended', 'confirmed');
    await link('left', 'ended', 'revoked');
    await remove('gone');
    expect(await identityRow('ended')).toMatchObject(SCRUBBED);
  });
});
