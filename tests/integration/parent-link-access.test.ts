/**
 * Integration tests — AM-FEAT-038 PR 1: parent invitations and parent rights.
 *
 *  - accepting a parent invitation creates no organization membership and no team membership
 *  - parent rights come from an active link plus a verified email, whatever other role the account holds
 *  - the acceptance links an email-only link, and marks the address verified only when the invitation proves it
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations, teams } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { dataDeletionRequests, dataExportRequests, parentAthleteLinks, parentalConsents } from '@shared/schema/tables/coppa';
import { invitations, reports, reportShares, userTeams } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

const emailMocks = vi.hoisted(() => ({
  sendEmailVerification: vi.fn().mockResolvedValue(true),
  sendParentalConsentRequest: vi.fn().mockResolvedValue(true),
  sendConsentConfirmedNotification: vi.fn().mockResolvedValue(true),
  sendInvitation: vi.fn().mockResolvedValue(true),
  sendWelcome: vi.fn().mockResolvedValue(true),
  sendParentInvitation: vi.fn().mockResolvedValue(true),
  sendParentNotification: vi.fn().mockResolvedValue(true),
  sendExportReadyNotification: vi.fn().mockResolvedValue(true),
  sendDataDeletionConfirmation: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: emailMocks,
  EmailService: vi.fn().mockImplementation(function () { return emailMocks; }),
}));

import { registerRoutes } from '../../packages/api/routes';
import { linkedChildAmong, linkedChildren } from '../../packages/api/permissions/parent-middleware';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { exactlyAge } from '../shared/age-helpers';
import { coppaAuditLog } from '@shared/schema/tables/coppa';
import { COPPA_ACTIONS } from '@shared/coppa-utils';

const PREFIX = 'plink_test_';
const PASSWORD = 'TestPassword1!';
const id = () => crypto.randomBytes(5).toString('hex');
const hashToken = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');

let app: Express;
let orgId: string;
let otherOrgId: string;
let passwordHash: string;
let orgAdmin: { id: string; username: string };
let child: { id: string };

async function makeUser(opts: { role?: string; org?: string; verified?: boolean; birthDate?: string; email?: string } = {}) {
  const suffix = id();
  const [user] = await db.insert(users).values({
    username: `${PREFIX}${suffix}`,
    firstName: 'Test',
    lastName: 'Person',
    fullName: 'Test Person',
    emails: [opts.email ?? `${PREFIX}${suffix}@example.com`],
    password: passwordHash,
    birthDate: opts.birthDate ?? '1985-05-05',
    isMinor: !!opts.birthDate,
    isEmailVerified: opts.verified ?? true,
    coppaStatus: 'not_applicable',
  }).returning();
  if (opts.role) {
    await db.insert(userOrganizations).values({ userId: user.id, organizationId: opts.org ?? orgId, role: opts.role });
  }
  return user;
}

async function seedInvitation(params: { email: string; playerId?: string | null; role?: string; emailSent?: boolean; teamIds?: string[] }) {
  const raw = crypto.randomUUID();
  await db.insert(invitations).values({
    email: params.email,
    firstName: 'Invited',
    lastName: 'Parent',
    organizationId: orgId,
    teamIds: params.teamIds ?? [],
    role: params.role ?? 'parent',
    invitedBy: orgAdmin.id,
    playerId: params.playerId === undefined ? child.id : params.playerId,
    token: hashToken(raw),
    emailSent: params.emailSent ?? true,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });
  return raw;
}

const acceptBody = () => ({
  firstName: 'Invited',
  lastName: 'Parent',
  username: `${PREFIX}new${id()}`,
  password: PASSWORD,
  legalAcceptedAt: new Date().toISOString(),
});

async function signedIn(user: { username: string }) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ username: user.username, password: PASSWORD });
  expect(res.status).toBe(200);
  return agent;
}

const link = (parentUserId: string | null, athleteUserId: string, extra: Partial<typeof parentAthleteLinks.$inferInsert> = {}) =>
  db.insert(parentAthleteLinks).values({
    parentEmail: `${PREFIX}${id()}@example.com`,
    parentUserId,
    athleteUserId,
    organizationId: orgId,
    ...extra,
  }).returning();

const membershipsOf = (userId: string) =>
  db.select().from(userOrganizations).where(eq(userOrganizations.userId, userId));
const linksOf = (athleteUserId: string) =>
  db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, athleteUserId));
const reload = async (userId: string) => (await db.select().from(users).where(eq(users.id, userId)))[0];

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  passwordHash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  const [org] = await db.insert(organizations).values({ name: `${PREFIX}org_${id()}` }).returning();
  const [other] = await db.insert(organizations).values({ name: `${PREFIX}other_${id()}` }).returning();
  orgId = org.id;
  otherOrgId = other.id;
  orgAdmin = await makeUser({ role: 'org_admin' });
});

beforeEach(async () => {
  child = await makeUser({ role: 'athlete', birthDate: exactlyAge(15) });
  emailMocks.sendEmailVerification.mockClear();
  emailMocks.sendParentInvitation.mockClear().mockResolvedValue(true);
});

afterAll(async () => {
  const orgIds = [orgId, otherOrgId].filter(Boolean);
  await db.delete(parentAthleteLinks).where(inArray(parentAthleteLinks.organizationId, orgIds));
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds });
});

describe('accepting a parent invitation', () => {
  it('creates the link but no organization or team membership, and signs in a working parent session', async () => {
    const [team] = await db.insert(teams).values({ name: `${PREFIX}team_${id()}`, organizationId: orgId, level: 'Club' }).returning();
    const email = `${PREFIX}${id()}@example.com`;
    const token = await seedInvitation({ email, teamIds: [team.id] });
    const agent = request.agent(app);

    const res = await agent.post(`/api/invitations/${token}/accept`).send(acceptBody());

    expect(res.status).toBe(200);
    expect(res.body.redirectUrl).toBe('/parent-dashboard');
    expect(res.body.user.role).toBe('parent');
    expect(res.body.user.emailVerified).toBe(true);
    const parentId = res.body.user.id;
    expect(await membershipsOf(parentId)).toEqual([]);
    expect(await db.select().from(userTeams).where(eq(userTeams.userId, parentId))).toEqual([]);

    const children = await agent.get('/api/parent/children');
    expect(children.status).toBe(200);
    expect(children.body.map((c: { athleteId: string }) => c.athleteId)).toEqual([child.id]);
    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(200);
  });

  it('keeps working after the parent signs in again', async () => {
    const token = await seedInvitation({ email: `${PREFIX}${id()}@example.com` });
    const body = acceptBody();
    await request(app).post(`/api/invitations/${token}/accept`).send(body).expect(200);

    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ username: body.username, password: PASSWORD });

    expect(login.body.redirectUrl).toBe('/parent-dashboard');
    expect(login.body.user).toMatchObject({ role: 'parent', missingProfileFields: [], hasLinkedChildren: true });
    expect((await agent.get('/api/parent/children')).body).toHaveLength(1);
    const me = await agent.get('/api/auth/me');
    expect(me.body.user).toMatchObject({ role: 'parent', missingProfileFields: [], hasLinkedChildren: true });
  });

  it('leaves the existing memberships of a signed-in coach untouched and adds none in the inviting organization', async () => {
    const coach = await makeUser({ role: 'coach', org: otherOrgId });
    const token = await seedInvitation({ email: coach.emails[0] });
    const agent = await signedIn(coach);

    const res = await agent.post(`/api/invitations/${token}/accept`).send({ legalAcceptedAt: new Date().toISOString() });

    expect(res.status).toBe(200);
    expect(res.body.redirectUrl).toBe('/parent-dashboard');
    expect(res.body.user.role).toBe('coach');
    expect((await membershipsOf(coach.id)).map(m => [m.organizationId, m.role])).toEqual([[otherOrgId, 'coach']]);
    expect((await agent.get(`/api/parent/children/${child.id}/measurements`)).status).toBe(200);
  });

  it('claims an existing email-only link (any letter case) instead of leaving it without a parent account', async () => {
    const local = `${PREFIX}${id()}`;
    const [existing] = await link(null, child.id, { parentEmail: `${local}@example.com` });
    const token = await seedInvitation({ email: `${local.toUpperCase()}@Example.com` });
    const agent = request.agent(app);

    const res = await agent.post(`/api/invitations/${token}/accept`).send(acceptBody());

    expect(res.status).toBe(200);
    const rows = await linksOf(child.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: existing.id, parentUserId: res.body.user.id, isActive: true });
    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(200);
  });

  it('does not bring an ended link back: the acceptance is refused and nothing is written', async () => {
    const email = `${PREFIX}${id()}@example.com`;
    await link(null, child.id, { parentEmail: email, isActive: false });
    const token = await seedInvitation({ email });
    const body = acceptBody();

    const res = await request(app).post(`/api/invitations/${token}/accept`).send(body);

    expect(res.status).toBe(403);
    expect(await linksOf(child.id)).toMatchObject([{ isActive: false, parentUserId: null }]);
    expect(await db.select().from(users).where(eq(users.username, body.username))).toEqual([]);
    const [invitation] = await db.select().from(invitations).where(eq(invitations.token, hashToken(token)));
    expect(invitation.isUsed).toBe(false);
  });

  it('does not count an invitation that was never emailed as proof of the address: the parent must verify it', async () => {
    const email = `${PREFIX}${id()}@example.com`;
    const token = await seedInvitation({ email, emailSent: false });
    const agent = request.agent(app);

    const res = await agent.post(`/api/invitations/${token}/accept`).send(acceptBody());

    expect(res.status).toBe(200);
    expect(res.body.user.emailVerified).toBe(false);
    expect((await reload(res.body.user.id)).isEmailVerified).not.toBe(true);
    expect(emailMocks.sendEmailVerification).toHaveBeenCalledWith(email, expect.anything());
    const children = await agent.get('/api/parent/children');
    expect(children.status).toBe(403);
    expect(children.body.code).toBe('email_verification_required');

    // Verified afterwards: works in the same session
    await db.update(users).set({ isEmailVerified: true }).where(eq(users.id, res.body.user.id));
    expect((await agent.get('/api/parent/children')).status).toBe(200);
  });

  it('a coach invitation does not verify the address (its link is also shown to the inviter)', async () => {
    const token = await seedInvitation({ email: `${PREFIX}${id()}@example.com`, role: 'coach', playerId: null });
    const res = await request(app).post(`/api/invitations/${token}/accept`).send(acceptBody());
    expect(res.status).toBe(200);
    expect((await reload(res.body.user.id)).isEmailVerified).not.toBe(true);
  });

  it('claims a link that a consent request writes at the same moment', async () => {
    const email = `${PREFIX}${id()}@example.com`;
    const token = await seedInvitation({ email });
    let accepting!: Promise<request.Response>;
    // Not committed until the acceptance waits for this row
    await db.transaction(async (tx) => {
      await tx.insert(parentAthleteLinks).values({ parentEmail: email, athleteUserId: child.id, organizationId: orgId });
      accepting = request(app).post(`/api/invitations/${token}/accept`).send(acceptBody()).then((r) => r);
      await vi.waitFor(async () => {
        const waiting = await db.execute(sql`select 1 from pg_locks where not granted and locktype = 'transactionid'
          and pid in (select pid from pg_stat_activity where datname = current_database())`);
        expect(waiting.length).toBeGreaterThan(0);
      }, { timeout: 8000, interval: 50 });
    });

    const res = await accepting;
    expect(res.status).toBe(200);
    expect(await linksOf(child.id)).toMatchObject([{ parentEmail: email, parentUserId: res.body.user.id, isActive: true }]);
  });

  it('asks an existing account to verify the invited address, not its first one', async () => {
    const parent = await makeUser({ verified: false });
    const invited = `${PREFIX}${id()}@example.com`;
    await db.update(users).set({ emails: [parent.emails[0], invited] }).where(eq(users.id, parent.id));
    const agent = await signedIn(parent);
    const token = await seedInvitation({ email: invited });
    emailMocks.sendEmailVerification.mockClear();

    const res = await agent.post(`/api/invitations/${token}/accept`).send({ legalAcceptedAt: new Date().toISOString() });

    expect(res.status).toBe(200);
    // Parent access needs a verified account, which only the first address gives, so both are asked
    const sent = emailMocks.sendEmailVerification.mock.calls;
    expect(sent.map((c) => c[0])).toEqual([invited, parent.emails[0]]);
    for (const [, mail] of [...sent].reverse()) {
      expect((await storage.verifyEmailToken(mail.verificationLink.split('token=')[1])).success).toBe(true);
    }
    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(200);
  });

  it('the inviter gets the parent link only when the email could not be sent', async () => {
    const admin = await signedIn(orgAdmin);
    const invite = () => admin.post('/api/invitations').send({
      email: `${PREFIX}${id()}@example.com`, role: 'parent', organizationId: orgId, athleteId: child.id,
    });

    const sent = await invite();
    expect(sent.status).toBe(201);
    expect(sent.body.inviteLink).toBeUndefined();

    emailMocks.sendParentInvitation.mockResolvedValue(false);
    const failed = await invite();
    expect(failed.status).toBe(201);
    expect(failed.body.inviteLink).toContain('token=');
  });
});

describe('parent rights come from an active link, whatever role the account holds', () => {
  it.each(['coach', 'org_admin', 'athlete'])('a linked %s of another organization can use the parent pages', async (role) => {
    const user = await makeUser({ role, org: otherOrgId });
    await link(user.id, child.id);
    const agent = await signedIn(user);

    expect((await agent.get('/api/auth/me')).body.user.hasLinkedChildren).toBe(true);
    const children = await agent.get('/api/parent/children');
    expect(children.status).toBe(200);
    expect(children.body).toHaveLength(1);
    expect((await agent.get(`/api/parent/children/${child.id}/reports`)).status).toBe(200);
  });

  it('refuses the same account another child, and refuses a user with no link', async () => {
    const other = await makeUser({ role: 'athlete', birthDate: exactlyAge(14) });
    const parent = await makeUser({ role: 'coach', org: otherOrgId });
    await link(parent.id, child.id);
    expect((await (await signedIn(parent)).get(`/api/parent/children/${other.id}/profile`)).status).toBe(403);

    const stranger = await signedIn(await makeUser({ role: 'coach', org: otherOrgId }));
    expect((await stranger.get('/api/auth/me')).body.user.hasLinkedChildren).toBe(false);
    expect((await stranger.get('/api/parent/children')).status).toBe(403);
    expect((await stranger.get(`/api/parent/children/${child.id}/profile`)).status).toBe(403);
  });

  it('refuses an ended link at once, in the session that had it', async () => {
    const parent = await makeUser({ role: 'coach', org: otherOrgId });
    const [row] = await link(parent.id, child.id);
    const agent = await signedIn(parent);
    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(200);

    await db.update(parentAthleteLinks).set({ isActive: false }).where(eq(parentAthleteLinks.id, row.id));

    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(403);
    expect((await agent.get('/api/parent/children')).status).toBe(403);
  });

  it('an ended link beside an active one (another address) does not hide the active one', async () => {
    const parent = await makeUser();
    await link(parent.id, child.id, { isActive: false });
    await link(parent.id, child.id);
    expect((await (await signedIn(parent)).get(`/api/parent/children/${child.id}/profile`)).status).toBe(200);
  });

  it('gives a deleted parent account no children', async () => {
    const parent = await makeUser();
    await link(parent.id, child.id);
    expect([await linkedChildAmong(parent, [child.id]), await linkedChildren(parent)]).toEqual([child.id, [child.id]]);
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, parent.id));
    expect([await linkedChildAmong(parent, [child.id]), await linkedChildren(parent)]).toEqual([undefined, []]);
  });

  it('refuses a linked user whose email is not verified, on the parent pages and the data requests', async () => {
    const parent = await makeUser({ role: 'coach', org: otherOrgId, verified: false });
    await link(parent.id, child.id);
    const agent = await signedIn(parent);

    for (const path of ['/api/parent/children', `/api/parent/children/${child.id}/profile`]) {
      const res = await agent.get(path);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('email_verification_required');
    }
    expect((await agent.post('/api/coppa/data-export/request').send({ athleteUserId: child.id, requestedByEmail: 'x@example.com' })).status).toBe(403);
    expect((await agent.post('/api/coppa/data-deletion/request').send({ athleteUserId: child.id, requestedByEmail: 'x@example.com' })).status).toBe(403);
  });

  it('a linked coach may request the export and the deletion of their child, and not of another child', async () => {
    const other = await makeUser({ role: 'athlete', birthDate: exactlyAge(14) });
    const parent = await makeUser({ role: 'coach', org: otherOrgId });
    await link(parent.id, child.id);
    const agent = await signedIn(parent);

    for (const path of ['/api/coppa/data-export/request', '/api/coppa/data-deletion/request']) {
      expect((await agent.post(path).send({ athleteUserId: other.id, requestedByEmail: 'x@example.com' })).status).toBe(403);
      expect((await agent.post(path).send({ athleteUserId: child.id, requestedByEmail: 'x@example.com' })).status).toBeLessThan(300);
    }
  });

  it.each(['export', 'deletion'])('the parent page sends only the athlete for the data %s, and the request is for the address of the parent', async (kind) => {
    const kid = await makeUser({ role: 'athlete', birthDate: exactlyAge(14) });
    const parent = await makeUser();
    await link(parent.id, kid.id);
    const res = await (await signedIn(parent)).post(`/api/coppa/data-${kind}/request`).send({ athleteUserId: kid.id });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const table = kind === 'export' ? dataExportRequests : dataDeletionRequests;
    const rows = await db.select({ email: table.requestedByEmail }).from(table).where(eq(table.athleteUserId, kid.id));
    expect(rows).toEqual([{ email: parent.emails[0] }]);
  });

  it('a linked coach may open a report shared with their child, and an unlinked coach may not', async () => {
    const [report] = await db.insert(reports).values({
      name: `${PREFIX}report`, reportType: 'individual', organizationId: orgId, createdBy: orgAdmin.id,
      config: { athleteId: child.id, metrics: [] },
    }).returning();
    await db.insert(reportShares).values({ reportId: report.id, athleteId: child.id, organizationId: orgId, sharedBy: orgAdmin.id });
    const parent = await makeUser({ role: 'coach', org: otherOrgId });
    await link(parent.id, child.id);

    expect((await (await signedIn(parent)).get(`/api/reports/${report.id}`)).status).toBe(200);
    const stranger = await makeUser({ role: 'coach', org: otherOrgId });
    expect((await (await signedIn(stranger)).get(`/api/reports/${report.id}`)).status).toBe(404);
  });

  it('a linked coach may ask to link a second child; an unlinked coach may not', async () => {
    const parent = await makeUser({ role: 'coach', org: otherOrgId });
    await link(parent.id, child.id);
    const send = async (user: { username: string }) =>
      (await signedIn(user)).post('/api/parent/link-requests').send({ childIdentifier: 'nobody' });

    expect((await send(parent)).status).toBe(200);
    expect((await send(await makeUser({ role: 'coach', org: otherOrgId }))).status).toBe(403);
  });

  it('verifying some other address does not open the child of the address the account was linked by', async () => {
    const user = await makeUser({ verified: false });
    const [row] = await link(user.id, child.id, { parentEmail: user.emails[0] });
    const agent = await signedIn(user);
    const own = `${PREFIX}${id()}@example.com`;
    expect((await agent.put('/api/profile').send({ emails: [own] })).status).toBe(200);
    const { token } = await storage.createEmailVerificationToken(user.id, own);
    expect((await storage.verifyEmailToken(token)).success).toBe(true);

    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(403);
    // Still there for whoever proves the linked address
    const [after] = await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.id, row.id));
    expect(after).toMatchObject({ parentUserId: null, isActive: true });
  });

  it('verifying the linked address opens the child', async () => {
    const user = await makeUser({ verified: false });
    await link(user.id, child.id, { parentEmail: user.emails[0].toUpperCase() });
    const agent = await signedIn(user);
    const { token } = await storage.createEmailVerificationToken(user.id, user.emails[0]);
    await storage.verifyEmailToken(token);
    expect((await agent.get(`/api/parent/children/${child.id}/profile`)).status).toBe(200);
  });
});

describe('a parent link is attached to an account only by proof of the linked address', () => {
  const victimLink = async () => {
    const email = `${PREFIX}${id()}@example.com`;
    const [row] = await link(null, child.id, { parentEmail: email });
    return { email, row };
  };
  const linkRow = async (rowId: string) => (await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.id, rowId)))[0];
  const register = async (email: string) => {
    const username = `${PREFIX}reg${id()}`;
    const res = await request(app).post('/api/auth/register/parent').send({
      firstName: 'Reg', lastName: 'Istered', email, username, password: PASSWORD, legalAcceptedAt: new Date().toISOString(),
    });
    expect(res.status).toBe(201);
    const [user] = await db.select().from(users).where(eq(users.username, username));
    return user;
  };
  const childStatus = async (agent: Awaited<ReturnType<typeof signedIn>>) =>
    (await agent.get(`/api/parent/children/${child.id}/profile`)).status;
  /** The attacker moves the account to an address of their own */
  const moveTo = async (agent: Awaited<ReturnType<typeof signedIn>>, email: string) =>
    expect((await agent.put('/api/profile').send({ emails: [email] })).status).toBe(200);

  it('registering does not attach the child; the parent is asked to verify, and verifying attaches it', async () => {
    const { email, row } = await victimLink();
    const user = await register(email);
    expect((await linkRow(row.id)).parentUserId).toBeNull();

    const agent = await signedIn(user);
    const me = (await agent.get('/api/auth/me')).body.user;
    expect(me).toMatchObject({ role: 'parent', hasLinkedChildren: true, missingProfileFields: [] });
    const waiting = await agent.get('/api/parent/children');
    expect([waiting.status, waiting.body.code]).toEqual([403, 'email_verification_required']);
    expect(await childStatus(agent)).toBe(403);

    const { token } = await storage.createEmailVerificationToken(user.id, email);
    await storage.verifyEmailToken(token);
    expect((await linkRow(row.id)).parentUserId).toBe(user.id);
    expect(await childStatus(agent)).toBe(200);
  });

  // Links attached before this rule existed are the ones an unverified account can still hold
  it.each(['registered now', 'attached earlier'])('accepting an emailed parent invitation to another address opens only the invited child (%s)', async (kind) => {
    const { email, row } = await victimLink();
    const attacker = await register(email);
    if (kind === 'attached earlier') await db.update(parentAthleteLinks).set({ parentUserId: attacker.id }).where(eq(parentAthleteLinks.id, row.id));
    const agent = await signedIn(attacker);
    const own = `${PREFIX}${id()}@example.com`;
    await moveTo(agent, own);
    const ownChild = await makeUser({ role: 'athlete', birthDate: exactlyAge(14) });
    const token = await seedInvitation({ email: own, playerId: ownChild.id });
    expect((await agent.post(`/api/invitations/${token}/accept`).send({ legalAcceptedAt: new Date().toISOString() })).status).toBe(200);

    expect((await agent.get(`/api/parent/children/${ownChild.id}/profile`)).status).toBe(200);
    expect(await childStatus(agent)).toBe(403);
    expect((await linkRow(row.id)).parentUserId).toBeNull();
  });

  it('a parental consent verifies an account without opening children linked to it', async () => {
    const { email, row } = await victimLink();
    const attacker = await register(email);
    await db.update(parentAthleteLinks).set({ parentUserId: attacker.id }).where(eq(parentAthleteLinks.id, row.id));
    const agent = await signedIn(attacker);
    const { coppaService } = await import('../../packages/api/services/coppa-service');
    const [consent] = await db.insert(parentalConsents).values({
      athleteUserId: attacker.id, parentEmail: `${PREFIX}${id()}@example.com`, tokenHash: id() + id(), status: 'pending',
      expiresAt: new Date(Date.now() + 3600_000),
    }).returning();
    expect((await coppaService.confirmConsent({ consentId: consent.id, aiConsentGranted: false })).success).toBe(true);

    expect((await reload(attacker.id)).isEmailVerified).toBe(true);
    expect((await linkRow(row.id)).parentUserId).toBeNull();
    expect(await childStatus(agent)).toBe(403);
  });

  it('a parental consent leaves the links of an account that was already verified', async () => {
    const parent = await makeUser();
    const kid = await makeUser({ role: 'athlete', birthDate: exactlyAge(12) });
    const [row] = await link(parent.id, kid.id);
    await db.transaction((tx) => storage.markEmailVerified(parent.id, null, tx));
    expect((await linkRow(row.id)).parentUserId).toBe(parent.id);
  });

  it('an unverified squatter does not keep the link from the parent who proves the address', async () => {
    const { email, row } = await victimLink();
    const squatter = await register(email);
    await db.update(parentAthleteLinks).set({ parentUserId: squatter.id }).where(eq(parentAthleteLinks.id, row.id));
    await moveTo(await signedIn(squatter), `${PREFIX}${id()}@example.com`);
    const token = await seedInvitation({ email });
    const parent = request.agent(app);
    const res = await parent.post(`/api/invitations/${token}/accept`).send(acceptBody());
    expect(res.status).toBe(200);
    expect((await linkRow(row.id)).parentUserId).toBe(res.body.user.id);
    expect(await childStatus(parent)).toBe(200);
  });

  it('does not take the link from a verified parent', async () => {
    const holder = await makeUser();
    const email = `${PREFIX}${id()}@example.com`;
    const [row] = await link(holder.id, child.id, { parentEmail: email });
    const other = await makeUser({ verified: false, email });
    const { token } = await storage.createEmailVerificationToken(other.id, email);
    await storage.verifyEmailToken(token);
    expect((await linkRow(row.id)).parentUserId).toBe(holder.id);
  });

  it('a child who shares the family address does not become a parent by verifying it', async () => {
    const { email, row } = await victimLink();
    const sibling = await makeUser({ role: 'athlete', birthDate: exactlyAge(15), verified: false, email });
    const unknownAge = await makeUser({ role: 'athlete', verified: false, email });
    await db.update(users).set({ birthDate: null }).where(eq(users.id, unknownAge.id));
    for (const user of [sibling, unknownAge]) {
      const { token } = await storage.createEmailVerificationToken(user.id, email);
      expect((await storage.verifyEmailToken(token)).success).toBe(true);
      expect((await linkRow(row.id)).parentUserId).toBeNull();
    }
  });

  it('refuses a parent invitation accepted by the person who sent it', async () => {
    const coach = await makeUser({ role: 'coach' });
    const token = await seedInvitation({ email: coach.emails[0] });
    await db.update(invitations).set({ invitedBy: coach.id }).where(eq(invitations.token, hashToken(token)));
    const agent = await signedIn(coach);
    const res = await agent.post(`/api/invitations/${token}/accept`).send({ legalAcceptedAt: new Date().toISOString() });
    expect([res.status, res.body.code]).toEqual([403, 'ACCOUNT_NOT_ELIGIBLE']);
    expect(await childStatus(agent)).toBe(403);
    const [invitation] = await db.select().from(invitations).where(eq(invitations.token, hashToken(token)));
    expect(invitation.isUsed).toBe(false);
  });

  it('staff who did not send a parent invitation cannot accept one addressed to another account', async () => {
    const invited = await makeUser();
    for (const role of ['coach', 'org_admin']) {
      const agent = await signedIn(await makeUser({ role }));
      const token = await seedInvitation({ email: invited.emails[0] });
      const res = await agent.post(`/api/invitations/${token}/accept`).send(acceptBody());
      expect([res.status, res.body.code]).toEqual([403, 'WRONG_ACCOUNT']);
      expect(await childStatus(agent)).toBe(403);
    }
    expect(await linksOf(child.id)).toEqual([]);
  });

  it('asking for consent again sends it only to the parent address on file', async () => {
    const onFile = `${PREFIX}${id()}@example.com`;
    const kid = await makeUser({ birthDate: exactlyAge(12) });
    await db.update(users).set({ parentEmail: onFile }).where(eq(users.id, kid.id));
    const agent = await signedIn(kid);
    await db.update(users).set({ coppaStatus: 'pending_consent' }).where(eq(users.id, kid.id));
    const initiate = (parentEmail: string) => agent.post('/api/coppa/consent/initiate').send({ parentEmail });

    expect((await initiate(`${PREFIX}${id()}@example.com`)).body.code).toBe('parent_email_on_file');
    expect((await reload(kid.id)).parentEmail).toBe(onFile);
    expect(await linksOf(kid.id)).toEqual([]);
    // Letter case differs on either side
    await db.update(users).set({ parentEmail: onFile.toUpperCase() }).where(eq(users.id, kid.id));
    expect((await initiate(onFile)).status).toBe(200);
    expect((await initiate(` ${onFile.toUpperCase()} `)).status).toBe(200);
  });
});

describe('a parent revokes the consent for their own child', () => {
  /** A consented child under 13 who is also a member of the organization, with a stored session */
  const consentedChild = async (role = 'athlete') => {
    const kid = await makeUser({ role, birthDate: exactlyAge(11) });
    await db.update(users).set({ coppaStatus: 'consented' }).where(eq(users.id, kid.id));
    await db.insert(parentalConsents).values({
      athleteUserId: kid.id, parentEmail: `${PREFIX}${id()}@example.com`, tokenHash: hashToken(id()), status: 'confirmed',
      aiConsentGranted: true, confirmedAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000),
    });
    return kid;
  };
  const revoke = async (user: { username: string }, body: object) =>
    (await signedIn(user)).post('/api/coppa/consent/revoke').send(body);
  const consentOf = async (kidId: string) => (await db.select().from(parentalConsents).where(eq(parentalConsents.athleteUserId, kidId)))[0];
  const auditOf = (kidId: string) => db.select({ action: coppaAuditLog.action, actorUserId: coppaAuditLog.actorUserId })
    .from(coppaAuditLog).where(eq(coppaAuditLog.athleteUserId, kidId));
  const expectUntouched = async (kidId: string) => {
    expect(await consentOf(kidId)).toMatchObject({ status: 'confirmed', aiConsentGranted: true });
    expect((await reload(kidId)).coppaStatus).toBe('consented');
  };

  it.each([['no other role', {}], ['a coach elsewhere', { role: 'coach' }]])('everything, with the body the parent page sends (%s)', async (_name, opts) => {
    const kid = await consentedChild();
    const parent = await makeUser({ ...opts, org: otherOrgId });
    await link(parent.id, kid.id);
    const kidAgent = await signedIn(kid);
    expect((await kidAgent.get('/api/auth/me')).status).toBe(200);

    const res = await revoke(parent, { athleteUserId: kid.id });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await consentOf(kid.id)).status).toBe('revoked');
    expect((await reload(kid.id)).coppaStatus).toBe('consent_revoked');
    expect((await linksOf(kid.id)).map((l) => l.isActive)).toEqual([false]);
    expect([401, 403]).toContain((await kidAgent.get('/api/auth/me')).status);
    expect(await auditOf(kid.id)).toContainEqual({ action: COPPA_ACTIONS.CONSENT_REVOKED, actorUserId: parent.id });
  });

  it('the AI part only, which leaves the account and the link active', async () => {
    const kid = await consentedChild();
    const parent = await makeUser();
    await link(parent.id, kid.id);

    expect((await revoke(parent, { athleteUserId: kid.id, revokeAiOnly: true })).status).toBe(200);

    expect(await consentOf(kid.id)).toMatchObject({ status: 'confirmed', aiConsentGranted: false });
    expect((await reload(kid.id)).coppaStatus).toBe('consented');
    expect((await linksOf(kid.id))[0].isActive).toBe(true);
    expect(await auditOf(kid.id)).toContainEqual({ action: COPPA_ACTIONS.AI_CONSENT_DENIED, actorUserId: parent.id });
  });

  it.each([true, false])('names the site admin who does it while impersonating the parent (AI only: %s)', async (revokeAiOnly) => {
    const kid = await consentedChild();
    const parent = await makeUser();
    await link(parent.id, kid.id);
    const siteAdmin = await makeUser();
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, siteAdmin.id));
    const agent = await signedIn(siteAdmin);
    expect((await agent.post(`/api/admin/impersonate/${parent.id}`)).status).toBe(200);

    expect((await agent.post('/api/coppa/consent/revoke').send({ athleteUserId: kid.id, revokeAiOnly })).status).toBe(200);

    const [row] = await db.select().from(coppaAuditLog).where(eq(coppaAuditLog.athleteUserId, kid.id));
    expect(row.actorUserId).toBe(parent.id);
    expect(JSON.parse(row.details!)).toEqual({ revokeAiOnly, impersonatedBy: siteAdmin.id });
  });

  it.each(['false', 1, null])('refuses revokeAiOnly: %j instead of guessing which part is meant', async (revokeAiOnly) => {
    const kid = await consentedChild();
    const parent = await makeUser();
    await link(parent.id, kid.id);
    expect((await revoke(parent, { athleteUserId: kid.id, revokeAiOnly })).status).toBe(400);
    await expectUntouched(kid.id);
  });

  it.each([false, true])('not for another child, over an ended link, or with an unverified email (AI only: %s)', async (revokeAiOnly) => {
    const kid = await consentedChild();
    const otherParent = await makeUser();
    await link(otherParent.id, child.id);
    const ended = await makeUser();
    await link(ended.id, kid.id, { isActive: false });
    const unverified = await makeUser({ verified: false });
    await link(unverified.id, kid.id);
    const emailOnly = await makeUser();
    await link(null, kid.id, { parentEmail: emailOnly.emails[0] });

    for (const user of [otherParent, ended, unverified, emailOnly]) {
      expect((await revoke(user, { athleteUserId: kid.id, revokeAiOnly })).status).toBe(403);
    }
    await expectUntouched(kid.id);
  });

  it.each(['athlete', 'org_admin'])('never by the child on themself (%s), even with a link that names them', async (role) => {
    const kid = await consentedChild(role);
    await link(kid.id, kid.id);

    for (const revokeAiOnly of [false, true]) {
      expect((await revoke(kid, { athleteUserId: kid.id, revokeAiOnly })).status).toBe(403);
    }
    await expectUntouched(kid.id);
  });
});
