/**
 * Integration tests — signing up with a join code (POST /api/auth/register and /api/profile/complete { joinCode }).
 *
 * The server creates the membership request at registration, so an under-13 athlete (who gets no session) keeps
 * the join link through parental consent. Until consent the row is hidden from staff; it is cancelled on denial or
 * revocation, deleted with the child's data, and included in the parent's export.
 *
 * Run:
 *   npx dotenv -e <env file> -- npx vitest run --config vitest.integration.config.ts tests/integration/register-join-code.test.ts
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations, membershipRequests } from '@shared/schema/tables/membership';
import { coppaAuditLog, parentalConsents, dataDeletionRequests, dataExportRequests } from '@shared/schema/tables/coppa';
import { auditLogs } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { exactlyAge } from '../shared/age-helpers';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

const emailMocks = vi.hoisted(() => ({
  sendParentalConsentRequest: vi.fn().mockResolvedValue(true),
  sendConsentConfirmedNotification: vi.fn().mockResolvedValue(true),
  sendParentNotification: vi.fn().mockResolvedValue(true),
  sendEmailVerification: vi.fn().mockResolvedValue(true),
  sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../packages/api/services/email-service', () => ({
  emailService: emailMocks,
  EmailService: vi.fn().mockImplementation(function () { return emailMocks; }),
}));

import { registerRoutes } from '../../packages/api/routes';
import { coppaService } from '../../packages/api/services/coppa-service';
import { generateParentEmailToken } from '../../packages/api/services/coppa-email-token-store';
import { coppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { coppaExportService } from '../../packages/api/services/coppa-export-service';

const PREFIX = 'regjoin_';
const PASSWORD = 'TestPassword1!';
const run = crypto.randomBytes(3).toString('hex');
const DAY = 86_400_000;

let app: Express;
let autoOrg: typeof organizations.$inferSelect;
let manualOrg: typeof organizations.$inferSelect;
let closedOrg: typeof organizations.$inferSelect;
let adminId: string;
let coachCookie: string;
let siteAdminCookie: string;
let counter = 0;

async function register(age: number, extra: Record<string, unknown> = {}) {
  const username = `${PREFIX}${run}_${++counter}`;
  const res = await request(app).post('/api/auth/register').send({
    firstName: 'Join',
    lastName: 'Tester',
    email: `${username}@example.com`,
    username,
    password: PASSWORD,
    legalAcceptedAt: new Date().toISOString(),
    birthDate: exactlyAge(age),
    ...(age < 13 && { parentEmail: `parent_${username}@example.com` }),
    ...extra,
  });
  const [user] = await db.select().from(users).where(eq(users.username, username));
  return { res, user };
}

const requestsOf = (userId: string) => db.select().from(membershipRequests).where(eq(membershipRequests.userId, userId));
const membershipOf = async (userId: string, orgId: string) => (await db.select().from(userOrganizations)
  .where(and(eq(userOrganizations.userId, userId), eq(userOrganizations.organizationId, orgId))))[0];
const newestConsent = async (userId: string) => (await db.select().from(parentalConsents)
  .where(eq(parentalConsents.athleteUserId, userId)).orderBy(desc(parentalConsents.createdAt)).limit(1))[0];
const confirm = async (userId: string) =>
  coppaService.confirmConsent({ consentId: (await newestConsent(userId)).id, aiConsentGranted: false });
const coachList = async (orgId: string) =>
  (await request(app).get(`/api/membership-requests/organization/${orgId}`).set('Cookie', coachCookie)).body
    .requests.map((r: { userId: string }) => r.userId);

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  await registerRoutes(app);

  // Production has this index (migration 0069); db:push does not create it
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS membership_requests_unique_pending
    ON membership_requests (user_id, organization_id) WHERE status = 'pending'`);

  const mk = async (label: string, extra: Partial<typeof organizations.$inferInsert>) =>
    (await db.insert(organizations).values({
      name: `RegJoin ${label} ${run}`, orgType: 'club', joinCode: `${label}${run}`.toUpperCase(), ...extra,
    }).returning())[0];
  autoOrg = await mk('AUTO', { autoApproveRequests: true });
  manualOrg = await mk('MAN', { autoApproveRequests: false });
  closedOrg = await mk('SHUT', { allowMembershipRequests: false });

  const staff = async (label: string, role: 'coach' | 'org_admin') => {
    const username = `${PREFIX}${run}_${label}`;
    const [u] = await db.insert(users).values({
      username, firstName: label, lastName: 'Staff', fullName: `${label} Staff`, emails: [`${username}@example.com`],
      password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS), isEmailVerified: true, birthDate: '1990-01-01',
    }).returning();
    for (const org of [autoOrg, manualOrg]) {
      await db.insert(userOrganizations).values({ userId: u.id, organizationId: org.id, role });
    }
    return u;
  };
  adminId = (await staff('admin', 'org_admin')).id;
  const coach = await staff('coach', 'coach');
  const login = await request(app).post('/api/auth/login').send({ username: coach.username, password: PASSWORD });
  coachCookie = login.headers['set-cookie'][0];
  const siteAdmin = await staff('siteadmin', 'coach');
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, siteAdmin.id));
  siteAdminCookie = (await request(app).post('/api/auth/login')
    .send({ username: siteAdmin.username, password: PASSWORD })).headers['set-cookie'][0];
});

// restoreAllMocks also drops the resolved value of the hoisted mocks, and the routes read this one
beforeEach(() => { emailMocks.sendParentalConsentRequest.mockResolvedValue(true); });
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await purgeTestRows({
    usernameLike: [`${PREFIX}${run}%`],
    userIds: deletedIds,
    orgIds: [autoOrg?.id, manualOrg?.id, closedOrg?.id],
  });
});

/** Users whose username the deletion service rewrote */
const deletedIds: string[] = [];

describe('under-13 signup with a join code', () => {
  it('auto-approve org: hidden pending request before consent, membership after', async () => {
    const { res, user } = await register(10, { joinCode: autoOrg.joinCode });

    expect(res.status).toBe(201);
    expect(res.body.requiresParentalConsent).toBe(true);
    expect(res.body.join).toEqual({
      status: 'pending', organizationName: autoOrg.name, awaitingParentalConsent: true,
    });
    const [row] = await requestsOf(user.id);
    expect(row).toMatchObject({ status: 'pending', organizationId: autoOrg.id, discoveryMethod: 'direct_link' });
    expect(await membershipOf(user.id, autoOrg.id)).toBeUndefined();
    expect(await coachList(autoOrg.id)).not.toContain(user.id);

    const audit = await db.select().from(auditLogs).where(eq(auditLogs.resourceId, row.id));
    expect(audit.map((a) => a.action)).toContain('membership_request_created');

    expect((await confirm(user.id)).success).toBe(true);
    expect((await membershipOf(user.id, autoOrg.id))?.role).toBe('athlete');
  });

  it('manual org: staff see the request only after consent', async () => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    const pendingIds = async () =>
      (await storage.getPendingMembershipRequestsForOrganizations([manualOrg.id])).map((r) => r.userId);
    expect(await coachList(manualOrg.id)).not.toContain(user.id);
    expect(await pendingIds()).not.toContain(user.id);

    await confirm(user.id);

    expect(await coachList(manualOrg.id)).toContain(user.id);
    expect(await pendingIds()).toContain(user.id);
    expect(await membershipOf(user.id, manualOrg.id)).toBeUndefined();
  });

  it('a late consent gives a manual org 30 days to decide', async () => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    const inAnHour = new Date(Date.now() + 3_600_000);
    await db.update(membershipRequests).set({ expiresAt: inAnHour }).where(eq(membershipRequests.userId, user.id));

    await confirm(user.id);

    const [row] = await requestsOf(user.id);
    expect(row.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  it('consent does not revive an expired request', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    await db.update(membershipRequests).set({ expiresAt: new Date(Date.now() - DAY) }).where(eq(membershipRequests.userId, user.id));

    await confirm(user.id);

    expect((await requestsOf(user.id))[0].expiresAt!.getTime()).toBeLessThan(Date.now());
    expect(await membershipOf(user.id, autoOrg.id)).toBeUndefined();
  });

  it('staff cannot approve or reject the request before consent', async () => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    const [row] = await requestsOf(user.id);

    for (const action of ['approve', 'reject']) {
      const res = await request(app).post(`/api/membership-requests/${row.id}/${action}`).set('Cookie', coachCookie).send({});
      expect(res.status, action).toBe(400);
      expect(res.body.message, action).toMatch(/can no longer be/);
    }
    expect((await requestsOf(user.id))[0].status).toBe('pending');
  });

  it('a consent resent after the request expired still joins', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    await db.update(membershipRequests).set({ expiresAt: new Date(Date.now() - DAY) }).where(eq(membershipRequests.userId, user.id));

    await coppaService.initiateConsent({ athleteUserId: user.id, parentEmail: user.parentEmail! });

    const consent = await newestConsent(user.id);
    expect((await requestsOf(user.id))[0].expiresAt).toEqual(consent.expiresAt);
    await confirm(user.id);
    expect(await membershipOf(user.id, autoOrg.id)).toBeDefined();
  });

  it('denied consent cancels the request, and a later consent does not join', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    expect((await coppaService.denyConsent((await newestConsent(user.id)).id)).success).toBe(true);
    expect((await requestsOf(user.id))[0].status).toBe('cancelled');

    await coppaService.initiateConsent({ athleteUserId: user.id, parentEmail: user.parentEmail! });
    expect((await confirm(user.id)).success).toBe(true);
    expect(await membershipOf(user.id, autoOrg.id)).toBeUndefined();
  });

  it('full revocation cancels a pending request; revoking only AI consent does not', async () => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    await confirm(user.id);

    expect((await coppaService.revokeConsent(user.id, true, adminId)).success).toBe(true);
    expect((await requestsOf(user.id))[0].status).toBe('pending');
    expect((await coppaService.revokeConsent(user.id, false, adminId)).success).toBe(true);
    expect((await requestsOf(user.id))[0].status).toBe('cancelled');
  });

  it('the parent data export includes the request', async () => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    const rawToken = crypto.randomBytes(32).toString('hex');
    await db.insert(dataExportRequests).values({
      athleteUserId: user.id, requestedByEmail: user.parentEmail!, status: 'ready',
      downloadToken: crypto.createHash('sha256').update(rawToken).digest('hex'),
      downloadExpiresAt: new Date(Date.now() + DAY),
    });

    const result = await coppaExportService.downloadExport(rawToken);

    expect(result.bundle?.membershipRequests).toEqual([
      expect.objectContaining({ organizationId: manualOrg.id, organizationName: manualOrg.name, status: 'pending' }),
    ]);
  });

  it('COPPA deletion removes the request', async () => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    deletedIds.push(user.id);
    const [deletion] = await db.insert(dataDeletionRequests)
      .values({ athleteUserId: user.id, requestedByEmail: user.parentEmail!, status: 'pending' }).returning();

    const result = await coppaDeletionService.processDeletion(deletion.id, adminId);

    expect(result.success).toBe(true);
    expect(result.deletedCategories).toContain('membership_requests (1)');
    expect(await requestsOf(user.id)).toHaveLength(0);
  });
});

describe('the consent request names the organization', () => {
  /** joinRequests given to the newest consent email */
  const emailed = () => emailMocks.sendParentalConsentRequest.mock.lastCall![1].joinRequests;
  const auto = () => ({ organizationName: autoOrg.name, autoApprove: true });
  const manual = () => ({ organizationName: manualOrg.name, autoApprove: false });
  const verifyPage = async (userId: string) => {
    await coppaService.initiateConsent({ athleteUserId: userId, parentEmail: 'parent@example.com' });
    const token = emailMocks.sendParentalConsentRequest.mock.lastCall![1].consentToken;
    return (await request(app).get(`/api/coppa/consent/verify/${token}`)).body;
  };

  it('in the signup email and on the consent page, with the effect of approving', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    expect(emailed()).toEqual([auto()]);
    expect((await verifyPage(user.id)).joinRequests).toEqual([auto()]);

    const second = await register(10, { joinCode: manualOrg.joinCode });
    expect(emailed()).toEqual([manual()]);
    expect((await verifyPage(second.user.id)).joinRequests).toEqual([manual()]);
  });

  it('is empty without a join code', async () => {
    const { user } = await register(10);
    expect(emailed()).toEqual([]);
    expect((await verifyPage(user.id)).joinRequests).toEqual([]);
  });

  it('in the email resent from the parent-email page, even after the request expired', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    await db.update(membershipRequests).set({ expiresAt: new Date(Date.now() - DAY) }).where(eq(membershipRequests.userId, user.id));
    emailMocks.sendParentalConsentRequest.mockClear();
    await request(app).post('/api/coppa/consent/update-parent-email')
      .send({ token: generateParentEmailToken(user.id), parentEmail: user.parentEmail });
    expect(emailed()).toEqual([auto()]);
  });

  it('in the email an admin re-sends', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    emailMocks.sendParentalConsentRequest.mockClear();
    const res = await request(app).post(`/api/admin/coppa/re-initiate/${user.id}`)
      .set('Cookie', siteAdminCookie).send({ parentEmail: user.parentEmail });
    expect(res.status).toBe(200);
    expect(emailed()).toEqual([auto()]);
  });

  it('leaves out cancelled requests and deactivated organizations', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, autoOrg.id));
    try {
      expect((await verifyPage(user.id)).joinRequests).toEqual([]);
    } finally {
      await db.update(organizations).set({ isActive: true }).where(eq(organizations.id, autoOrg.id));
    }
    await coppaService.denyConsent((await newestConsent(user.id)).id);
    expect((await verifyPage(user.id)).joinRequests).toEqual([]);
  });

  it('a closed auto-approve organization is not promised as automatic', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    await db.update(organizations).set({ allowMembershipRequests: false }).where(eq(organizations.id, autoOrg.id));
    try {
      expect((await verifyPage(user.id)).joinRequests).toEqual([{ ...auto(), autoApprove: false }]);
    } finally {
      await db.update(organizations).set({ allowMembershipRequests: true }).where(eq(organizations.id, autoOrg.id));
    }
  });

  it('leaves out an organization the child already belongs to', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    await db.insert(userOrganizations).values({ userId: user.id, organizationId: autoOrg.id, role: 'athlete' });
    expect((await verifyPage(user.id)).joinRequests).toEqual([]);
  });

  const lastToken = () => emailMocks.sendParentalConsentRequest.mock.lastCall![1].consentToken as string;
  const decide = (token: string, body: object) =>
    request(app).post(`/api/coppa/consent/verify/${token}`).send({ aiConsentGranted: false, ...body });

  it.each(['auto', 'manual'] as const)('granting what the page showed acts on exactly that organization (%s)', async (kind) => {
    const org = kind === 'auto' ? autoOrg : manualOrg;
    const { user } = await register(10, { joinCode: org.joinCode });
    const token = lastToken();
    const shown = (await request(app).get(`/api/coppa/consent/verify/${token}`)).body.joinRequests;
    expect(shown).toEqual([kind === 'auto' ? auto() : manual()]);

    expect((await decide(token, { granted: true, joinRequests: shown })).status).toBe(200);

    const memberships = await db.select().from(userOrganizations).where(eq(userOrganizations.userId, user.id));
    expect(memberships.map((m) => m.organizationId)).toEqual(kind === 'auto' ? [autoOrg.id] : []);
    expect((await requestsOf(user.id)).map((r) => [r.organizationId, r.status]))
      .toEqual([[org.id, kind === 'auto' ? 'approved' : 'pending']]);
    const [audit] = await db.select().from(coppaAuditLog)
      .where(and(eq(coppaAuditLog.athleteUserId, user.id), eq(coppaAuditLog.action, 'coppa_consent_confirmed')));
    expect(JSON.parse(audit.details!).joinRequests).toEqual(shown);
  });

  it.each([
    ['the organization now approves by itself', [{ organizationName: () => manualOrg.name, autoApprove: true }]],
    ['the organization was renamed', [{ organizationName: () => 'Old Name', autoApprove: false }]],
    ['nothing was displayed', undefined],
  ])('answers 409 and keeps the token when the request changed: %s', async (_label, stale) => {
    const { user } = await register(10, { joinCode: manualOrg.joinCode });
    const token = lastToken();
    const joinRequests = stale?.map((r) => ({ ...r, organizationName: r.organizationName() }));

    const res = await decide(token, { granted: true, joinRequests });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe('The request changed. Reload the page and review it again.');
    expect((await newestConsent(user.id)).status).toBe('pending');
    expect((await db.select().from(users).where(eq(users.id, user.id)))[0].coppaStatus).toBe('pending_consent');
    expect((await decide(token, { granted: true, joinRequests: [manual()] })).status).toBe(200);
  });

  it('a parent can deny whatever was displayed', async () => {
    await register(10, { joinCode: manualOrg.joinCode });
    expect((await decide(lastToken(), { granted: false })).status).toBe(200);
  });

  describe('when the consent email cannot be sent', () => {
    const auditActions = async (userId: string) => (await db.select().from(coppaAuditLog)
      .where(eq(coppaAuditLog.athleteUserId, userId))).map((a) => a.action);

    it('initiate answers 502 and writes no "resent" audit row', async () => {
      const { res, user } = await register(16);
      const cookie = ([] as string[]).concat(res.headers['set-cookie'])[0];
      await db.update(users).set({ coppaStatus: 'pending_consent' }).where(eq(users.id, user.id));
      emailMocks.sendParentalConsentRequest.mockResolvedValueOnce(false);
      const sent = await request(app).post('/api/coppa/consent/initiate').set('Cookie', cookie)
        .send({ parentEmail: 'parent@example.com' });
      expect(sent.status).toBe(502);
      expect(await auditActions(user.id)).not.toContain('coppa_consent_email_resent');
    });

    it('admin re-initiate answers 502', async () => {
      const { user } = await register(10);
      const before = (await auditActions(user.id)).length;
      emailMocks.sendParentalConsentRequest.mockResolvedValueOnce(false);
      const res = await request(app).post(`/api/admin/coppa/re-initiate/${user.id}`)
        .set('Cookie', siteAdminCookie).send({ parentEmail: user.parentEmail });
      expect(res.status).toBe(502);
      expect(await auditActions(user.id)).toHaveLength(before + 1); // only initiateConsent's own row
    });

    it('update-parent-email keeps its neutral answer and logs the failure', async () => {
      const { user } = await register(10);
      const before = (await auditActions(user.id)).length;
      const errorLog = vi.spyOn(console, 'error');
      emailMocks.sendParentalConsentRequest.mockResolvedValueOnce(false);
      const res = await request(app).post('/api/coppa/consent/update-parent-email')
        .send({ token: generateParentEmailToken(user.id), parentEmail: user.parentEmail });
      expect(res.status).toBe(200);
      expect(res.body.message).toBe('If the account exists, a consent email has been sent.');
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('update-parent-email: consent email not sent'));
      expect(await auditActions(user.id)).toHaveLength(before + 1);
    });
  });

  it('no email is sent when the organizations cannot be read', async () => {
    const { user } = await register(10, { joinCode: autoOrg.joinCode });
    emailMocks.sendParentalConsentRequest.mockClear();
    vi.spyOn(coppaService, 'getPendingJoinRequests').mockRejectedValueOnce(new Error('db down'));
    const result = await coppaService.initiateConsent({ athleteUserId: user.id, parentEmail: user.parentEmail! });
    expect(result).toMatchObject({ success: true, emailSent: false });
    expect(emailMocks.sendParentalConsentRequest).not.toHaveBeenCalled();
  });
});

describe('13+ signup with a join code', () => {
  it('auto-approve org: pending until the email is verified, then a member (no second request needed)', async () => {
    const { res, user } = await register(16, { joinCode: autoOrg.joinCode!.toLowerCase() });
    expect(res.status).toBe(201);
    expect(res.body.join).toEqual({
      status: 'pending', organizationName: autoOrg.name, awaitingEmailVerification: true,
    });

    const { token } = await storage.createEmailVerificationToken(user.id, user.emails![0]);
    await request(app).post('/api/enhanced-auth/verify-email').send({ token });

    expect((await membershipOf(user.id, autoOrg.id))?.role).toBe('athlete');
  });

  it('manual org: pending with no "awaiting" flag', async () => {
    const { res } = await register(30, { joinCode: manualOrg.joinCode });
    expect(res.body.join).toEqual({ status: 'pending', organizationName: manualOrg.name });
  });

  it('without a code there is no join result and no request', async () => {
    const { res, user } = await register(30);
    expect(res.body).not.toHaveProperty('join');
    expect(await requestsOf(user.id)).toHaveLength(0);
  });
});

describe('a bad code never fails account creation', () => {
  it.each([['too long', 'X'.repeat(21)], ['not a string', { a: 1 }], ['null', null]])('malformed (%s)', async (_label, joinCode) => {
    const { res, user } = await register(30, { joinCode });
    expect(res.status).toBe(201);
    expect(user).toBeDefined();
    expect(await requestsOf(user.id)).toHaveLength(0);
  });

  it.each([10, 30])('unknown or closed (age %i)', async (age) => {
    const unknown = await register(age, { joinCode: 'NOSUCHCODE' });
    expect(unknown.res.status).toBe(201);
    expect(unknown.res.body.join).toEqual({ error: 'Organization not found or join code is invalid' });

    const closed = await register(age, { joinCode: closedOrg.joinCode });
    expect(closed.res.status).toBe(201);
    expect(closed.res.body.join).toEqual({ error: 'Organization does not accept membership requests' });
  });

  it('an unexpected failure is reported without its text', async () => {
    vi.spyOn(storage, 'createMembershipRequest').mockRejectedValueOnce(new Error('relation "secret" does not exist'));
    const { res } = await register(30, { joinCode: autoOrg.joinCode });
    expect(res.status).toBe(201);
    expect(res.body.join).toEqual({ error: 'Could not join the organization' });
  });

  it('a failed join audit does not report the join as failed', async () => {
    const real = storage.createAuditLog.bind(storage);
    vi.spyOn(storage, 'createAuditLog').mockImplementation(async (log) => {
      if (log.action === 'membership_request_created') throw new Error('audit down');
      return real(log);
    });
    const { res, user } = await register(30, { joinCode: manualOrg.joinCode });
    expect(res.body.join).toEqual({ status: 'pending', organizationName: manualOrg.name });
    expect(await requestsOf(user.id)).toHaveLength(1);
  });
});

describe('completing a profile (first Google sign-in) with a join code', () => {
  /** Signed in with no birthdate, like a new OAuth user */
  const signedInWithoutDob = async () => {
    const username = `${PREFIX}${run}_${++counter}`;
    const [user] = await db.insert(users).values({
      username, firstName: 'Join', lastName: 'Google', fullName: 'Join Google', emails: [`${username}@example.com`],
      password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS), isEmailVerified: true,
    }).returning();
    const agent = request.agent(app);
    expect((await agent.post('/api/auth/login').send({ username, password: PASSWORD })).status).toBe(200);
    const complete = (age: number, extra: Record<string, unknown> = {}) => agent.post('/api/profile/complete').send({
      birthDate: exactlyAge(age), ...(age < 13 && { parentEmail: `parent_${username}@example.com` }), ...extra,
    });
    return { user, agent, complete };
  };

  it('under 13: hidden request named in the consent email, membership after consent', async () => {
    const { user, complete } = await signedInWithoutDob();
    const res = await complete(10, { joinCode: autoOrg.joinCode });

    expect(res.status).toBe(200);
    expect(res.body.requiresParentalConsent).toBe(true);
    expect(res.body.join).toEqual({ status: 'pending', organizationName: autoOrg.name, awaitingParentalConsent: true });
    expect(emailMocks.sendParentalConsentRequest.mock.lastCall![1].joinRequests)
      .toEqual([{ organizationName: autoOrg.name, autoApprove: true }]);
    expect(await coachList(autoOrg.id)).not.toContain(user.id);

    expect((await confirm(user.id)).success).toBe(true);
    expect((await membershipOf(user.id, autoOrg.id))?.role).toBe('athlete');
  });

  it('under 13: a failed consent request removes this request and keeps an older one', async () => {
    const { user, complete } = await signedInWithoutDob();
    const older = await storage.createMembershipRequest({ userId: user.id, organizationId: manualOrg.id });
    vi.spyOn(coppaService, 'initiateConsent').mockResolvedValueOnce({ success: false, error: 'x' });

    expect((await complete(10, { joinCode: autoOrg.joinCode })).status).toBe(500);
    expect((await requestsOf(user.id)).map((r) => r.id)).toEqual([older.id]);
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.userId, user.id));
    const audited = (action: string) => audits.filter((a) => a.action === action).map((a) => a.resourceId);
    expect(audited('membership_request_cancelled')).toHaveLength(1);
    expect(audited('membership_request_cancelled')).toEqual(audited('membership_request_created'));

    // the child can retry with the same code
    expect((await complete(10, { joinCode: autoOrg.joinCode })).body.join.organizationName).toBe(autoOrg.name);
  });

  it.each([
    ['malformed', () => ({ a: 1 }), undefined],
    ['too long', () => 'X'.repeat(21), undefined],
    ['unknown', () => 'NOSUCHCODE', { error: 'Organization not found or join code is invalid' }],
    ['closed', () => closedOrg.joinCode, { error: 'Organization does not accept membership requests' }],
  ])('under 13: a %s code does not stop the profile', async (_label, code, join) => {
    const { user, complete } = await signedInWithoutDob();
    const res = await complete(10, { joinCode: code() });
    expect(res.status).toBe(200);
    expect(res.body.requiresParentalConsent).toBe(true);
    expect(res.body.join).toEqual(join);
    expect(await requestsOf(user.id)).toHaveLength(0);
  });

  it('13+: nothing is requested, because the user confirms on the join page', async () => {
    const { user, complete } = await signedInWithoutDob();
    const res = await complete(16, { joinCode: autoOrg.joinCode });
    expect(res.body).toEqual({ success: true });
    expect(await requestsOf(user.id)).toHaveLength(0);
  });

  it('an incomplete profile can read the organization behind the code, but not request membership directly', async () => {
    const { agent } = await signedInWithoutDob();
    const org = await agent.get(`/api/organizations/join/${autoOrg.joinCode}`);
    expect(org.status).toBe(200);
    expect(org.body.organization.name).toBe(autoOrg.name);
    const direct = await agent.post('/api/membership-requests').send({ organizationId: autoOrg.id });
    expect(direct.body.code).toBe('profile_incomplete');
  });
});

describe('storage edge cases', () => {
  it('a saved request is not reported as failed when a later user read fails', async () => {
    const real = storage.createMembershipRequest.bind(storage);
    vi.spyOn(storage, 'createMembershipRequest').mockImplementationOnce(async (data) => {
      const created = await real(data);
      vi.spyOn(storage, 'getUser').mockRejectedValue(new Error('db down'));
      return created;
    });
    const { res } = await register(30, { joinCode: manualOrg.joinCode });
    expect(res.body.join).toEqual({ status: 'pending', organizationName: manualOrg.name });
  });

  it('losing a race on the unique index gives the "already pending" message', async () => {
    const { user } = await register(30, { joinCode: manualOrg.joinCode });
    vi.spyOn(storage, 'hasPendingMembershipRequest').mockResolvedValueOnce(false);
    await expect(storage.createMembershipRequest({ userId: user.id, organizationId: manualOrg.id }))
      .rejects.toThrow('You already have a pending membership request for this organization');
  });

  it('a request whose requester was deleted cannot be rejected', async () => {
    const { user } = await register(30, { joinCode: manualOrg.joinCode });
    const [row] = await requestsOf(user.id);
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, user.id));
    await expect(storage.rejectMembershipRequest(row.id, adminId)).rejects.toThrow(/can no longer be rejected/);
  });
});

describe('expired requests', () => {
  it('an expired request does not block a new one, and only one stays pending', async () => {
    const { user } = await register(30, { joinCode: manualOrg.joinCode });
    const [old] = await requestsOf(user.id);
    await db.update(membershipRequests).set({ expiresAt: new Date(Date.now() - DAY) }).where(eq(membershipRequests.id, old.id));
    expect(await storage.hasPendingMembershipRequest(user.id, manualOrg.id)).toBe(false);

    const fresh = await storage.createMembershipRequest({ userId: user.id, organizationId: manualOrg.id });

    // the unique index on pending rows (migration 0069) allows one pending row per user and organization
    const rows = await requestsOf(user.id);
    expect(rows.find((r) => r.id === old.id)?.status).toBe('cancelled');
    expect(rows.filter((r) => r.status === 'pending').map((r) => r.id)).toEqual([fresh.id]);
    await expect(storage.createMembershipRequest({ userId: user.id, organizationId: manualOrg.id }))
      .rejects.toThrow(/already have a pending/);
  });
});
