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
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations, teams } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { parentAthleteLinks } from '@shared/schema/tables/coppa';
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
  EmailService: vi.fn().mockImplementation(() => emailMocks),
}));

import { registerRoutes } from '../../packages/api/routes';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { exactlyAge } from '../shared/age-helpers';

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
