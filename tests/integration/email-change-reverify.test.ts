/**
 * Changing the primary email address (emails[0]) ends the account's email verification, on every write path.
 * The user can verify the new address, and a parent then has the same children as before.
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { parentAthleteLinks } from '@shared/schema/tables/coppa';
import { invitations } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

const emailMocks = vi.hoisted(() => ({
  sendEmailVerification: vi.fn().mockResolvedValue(true),
  sendInvitation: vi.fn().mockResolvedValue(true),
  sendWelcome: vi.fn().mockResolvedValue(true),
  sendParentInvitation: vi.fn().mockResolvedValue(true),
  sendParentNotification: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: emailMocks,
  EmailService: vi.fn().mockImplementation(function () { return emailMocks; }),
}));

const limits = vi.hoisted(() => ({ on: false }));
vi.mock('../../packages/api/utils/rate-limit-utils', async (original) => ({ ...(await original<object>()), shouldSkipRateLimiting: () => !limits.on }));

import { registerRoutes } from '../../packages/api/routes';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { exactlyAge } from '../shared/age-helpers';

const PREFIX = 'emchg_test_';
const PASSWORD = 'TestPassword1!';
const id = () => crypto.randomBytes(5).toString('hex');
const mail = () => `${PREFIX}${id()}@example.com`;

let app: Express;
let orgId: string;
let passwordHash: string;
let orgAdmin: typeof users.$inferSelect;
let child: typeof users.$inferSelect;

async function makeUser(opts: { role?: string } & Partial<typeof users.$inferInsert> = {}) {
  const { role, ...columns } = opts;
  const [user] = await db.insert(users).values({
    username: `${PREFIX}${id()}`, firstName: 'Test', lastName: 'Person', fullName: 'Test Person',
    emails: [mail()], password: passwordHash, birthDate: '1985-05-05', isEmailVerified: true, ...columns,
  }).returning();
  if (role) await db.insert(userOrganizations).values({ userId: user.id, organizationId: orgId, role });
  return user;
}

async function signedIn(user: { username: string }) {
  const agent = request.agent(app);
  expect((await agent.post('/api/auth/login').send({ username: user.username, password: PASSWORD })).status).toBe(200);
  return agent;
}

const verified = async (userId: string) => (await db.select().from(users).where(eq(users.id, userId)))[0].isEmailVerified;
const prove = async (userId: string, email: string) => {
  const { token } = await storage.createEmailVerificationToken(userId, email);
  expect((await storage.verifyEmailToken(token)).success).toBe(true);
};
const linkTo = async (parentUserId: string, parentEmail: string) =>
  (await db.insert(parentAthleteLinks).values({ parentUserId, parentEmail, athleteUserId: child.id, organizationId: orgId }).returning())[0];
const holderOf = async (linkId: string) =>
  (await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.id, linkId)))[0].parentUserId;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  passwordHash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  orgId = (await db.insert(organizations).values({ name: `${PREFIX}org_${id()}` }).returning())[0].id;
  orgAdmin = await makeUser({ role: 'org_admin' });
});

beforeEach(async () => {
  child = await makeUser({ role: 'athlete', birthDate: exactlyAge(15), isMinor: true });
  emailMocks.sendEmailVerification.mockClear();
});

afterAll(async () => {
  await db.delete(parentAthleteLinks).where(eq(parentAthleteLinks.organizationId, orgId));
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgId] });
});

describe('a new primary address ends the verification', () => {
  it('PUT /api/profile, and /api/auth/me shows it at once', async () => {
    const user = await makeUser({ role: 'coach' });
    const agent = await signedIn(user);
    expect((await agent.get('/api/auth/me')).body.user.emailVerified).toBe(true);
    expect((await agent.put('/api/profile').send({ emails: [mail()] })).status).toBe(200);
    expect(await verified(user.id)).toBe(false);
    expect((await agent.get('/api/auth/me')).body.user.emailVerified).toBe(false);
  });

  it('PUT /api/profile with the old address kept as the second one', async () => {
    const user = await makeUser({ role: 'coach' });
    expect((await (await signedIn(user)).put('/api/profile').send({ emails: [mail(), user.emails[0]] })).status).toBe(200);
    expect(await verified(user.id)).toBe(false);
  });

  it('PUT /api/athletes/:id, by the athlete and by an org admin', async () => {
    const self = await makeUser({ role: 'athlete' });
    expect((await (await signedIn(self)).put(`/api/athletes/${self.id}`).send({ emails: [mail()] })).status).toBe(200);
    expect(await verified(self.id)).toBe(false);

    const unclaimed = await makeUser({ role: 'athlete', password: 'INVITATION_PENDING', isActive: false });
    expect((await (await signedIn(orgAdmin)).put(`/api/athletes/${unclaimed.id}`).send({ emails: [mail()] })).status).toBe(200);
    expect(await verified(unclaimed.id)).toBe(false);
  });

  it('a profile merge that gives a target without an address its first one', async () => {
    const source = await makeUser({ role: 'athlete' });
    const target = await makeUser({ role: 'athlete', emails: [] });
    await new ProfileMergeService().mergeProfiles(orgId, source.id, target.id, orgAdmin.id);
    const [after] = await db.select().from(users).where(eq(users.id, target.id));
    expect([after.emails, after.isEmailVerified]).toEqual([source.emails, false]);

    const other = await makeUser({ role: 'athlete' });
    const kept = await makeUser({ role: 'athlete' });
    await new ProfileMergeService().mergeProfiles(orgId, other.id, kept.id, orgAdmin.id);
    expect(await verified(kept.id)).toBe(true);
  });
});

describe('anything else keeps the verification', () => {
  it.each([
    ['the same address', (e: string) => ({ emails: [e] })],
    ['another letter case', (e: string) => ({ emails: [e.toUpperCase()] })],
    ['a second address', (e: string) => ({ emails: [e, mail()] })],
    ['no address', () => ({ firstName: 'Renamed' })],
  ])('%s', async (_name, body) => {
    const user = await makeUser({ role: 'athlete' });
    const agent = await signedIn(user);
    expect((await agent.put('/api/profile').send(body(user.emails[0]))).status).toBe(200);
    expect(await verified(user.id)).toBe(true);
    expect((await agent.put(`/api/athletes/${user.id}`).send(body(user.emails[0]))).status).toBe(200);
    expect(await verified(user.id)).toBe(true);
  });

  it('does not verify an account that was not verified', async () => {
    const user = await makeUser({ isEmailVerified: false });
    await storage.updateUser(user.id, { emails: user.emails });
    expect(await verified(user.id)).toBe(false);
  });

  it('a write that proves the new address sets it', async () => {
    const user = await makeUser();
    await storage.updateUser(user.id, { emails: [mail()], isEmailVerified: true } as any);
    expect(await verified(user.id)).toBe(true);
  });
});

describe('verifying again', () => {
  it('a parent asks for the email, redeems it and has the child back', async () => {
    const parent = await makeUser({ isEmailVerified: false });
    const link = await linkTo(parent.id, parent.emails[0]);
    await prove(parent.id, parent.emails[0]);
    const agent = await signedIn(parent);
    const profile = `/api/parent/children/${child.id}/profile`;
    expect((await agent.get(profile)).status).toBe(200);

    const next = mail();
    expect((await agent.put('/api/profile').send({ emails: [next] })).status).toBe(200);
    expect((await agent.get(profile)).body.code).toBe('email_verification_required');
    expect((await agent.get('/api/auth/me')).body.user.hasLinkedChildren).toBe(true);

    expect((await agent.post('/api/enhanced-auth/request-email-verification').send({})).body.success).toBe(true);
    const [to, { verificationLink }] = emailMocks.sendEmailVerification.mock.calls.at(-1)!;
    expect(to).toBe(next);
    const token = verificationLink.split('token=')[1];
    expect((await agent.post('/api/enhanced-auth/verify-email').send({ token })).body.success).toBe(true);

    expect(await holderOf(link.id)).toBe(parent.id);
    expect((await agent.get(profile)).status).toBe(200);
    expect((await agent.get('/api/auth/me')).body.user.emailVerified).toBe(true);
  });

  it('a link proven earlier is not taken while the parent has a new address to verify', async () => {
    const parent = await makeUser({ isEmailVerified: false });
    const link = await linkTo(parent.id, parent.emails[0]);
    await prove(parent.id, parent.emails[0]);
    await storage.updateUser(parent.id, { emails: [mail()] });
    const other = await makeUser({ isEmailVerified: false, emails: parent.emails });
    await prove(other.id, parent.emails[0]);
    expect(await holderOf(link.id)).toBe(parent.id);
  });

  it.each([[true, 'keeps'], [false, 'loses']])('a parent whose Google address is verified: %s, %s the child after a change', async (oauthEmailVerified, _result) => {
    const old = mail();
    const parent = await makeUser({ emails: [old], oauthEmail: old.toUpperCase(), oauthEmailVerified });
    const link = await linkTo(parent.id, old);
    const next = mail();
    await storage.updateUser(parent.id, { emails: [next] });
    if (oauthEmailVerified) {
      const other = await makeUser({ isEmailVerified: false, emails: [old] });
      await prove(other.id, old);
      expect(await holderOf(link.id)).toBe(parent.id);
    }
    await prove(parent.id, next);
    expect(await holderOf(link.id)).toBe(oauthEmailVerified ? parent.id : null);
  });

  it('a placeholder in first place does not stop the real address from verifying the account', async () => {
    const real = mail();
    const user = await makeUser({ isEmailVerified: false, emails: [`${id()}@temp.local`, real] });
    await prove(user.id, real);
    expect(await verified(user.id)).toBe(true);
  });
});

describe('an existing account accepts a parent invitation only with proof of the invited address', () => {
  const invite = async (email: string, emailSent: boolean) => {
    const raw = crypto.randomUUID();
    await db.insert(invitations).values({
      email, firstName: 'In', lastName: 'Vited', organizationId: orgId, teamIds: [], role: 'parent',
      invitedBy: orgAdmin.id, playerId: child.id, emailSent,
      token: crypto.createHash('sha256').update(raw).digest('hex'), expiresAt: new Date(Date.now() + 3600_000),
    });
    return raw;
  };
  const accept = (agent: Awaited<ReturnType<typeof signedIn>>, raw: string) =>
    agent.post(`/api/invitations/${raw}/accept`).send({ legalAcceptedAt: new Date().toISOString() });
  const childStatus = async (agent: Awaited<ReturnType<typeof signedIn>>) =>
    (await agent.get(`/api/parent/children/${child.id}/profile`)).status;

  it.each([
    ['second', (own: string, invited: string) => [own, invited]],
    ['first', (own: string, invited: string) => [invited, own]],
  ])('refuses it when the invited address was only added in %s place, then works once it is verified', async (_place, emails) => {
    const coach = await makeUser({ role: 'coach' });
    const own = coach.emails[0];
    await prove(coach.id, own);
    const agent = await signedIn(coach);
    const invited = mail();
    expect((await agent.put('/api/profile').send({ emails: emails(own, invited) })).status).toBe(200);
    const raw = await invite(invited, false);

    const refused = await accept(agent, raw);
    expect([refused.status, refused.body.code]).toEqual([403, 'EMAIL_NOT_PROVEN']);
    expect(await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, child.id))).toEqual([]);
    await prove(coach.id, own); // the other address proves nothing about the invited one
    expect((await accept(agent, raw)).status).toBe(403);
    expect(await childStatus(agent)).toBe(403);

    // The refusal emailed a link to the invited address; the invitation is still open
    const [to, { verificationLink, accountName }] = emailMocks.sendEmailVerification.mock.calls.at(-1)!;
    expect(to).toBe(invited);
    expect(accountName).toBe(coach.username); // the owner of the mailbox can tell whose account it is
    expect((await storage.verifyEmailToken(verificationLink.split('token=')[1])).success).toBe(true);
    expect((await accept(agent, raw)).status).toBe(200);
    expect(await childStatus(agent)).toBe(200);
  });

  it('the refusal shares the hourly limits of the verification email, per account and per address', async () => {
    const ask = (agent: Awaited<ReturnType<typeof signedIn>>, email: string) =>
      agent.post('/api/enhanced-auth/request-email-verification').send({ email });
    const tooMany = [429, 'Too many verification emails, please try again in an hour'];
    const [first, second, shared] = [mail(), mail(), mail()];
    const byAccount = await makeUser({ role: 'coach', emails: [first, second] });
    const accountAgent = await signedIn(byAccount);
    const raw = await invite(second, false);
    const asker = await makeUser({ emails: [shared] });
    const askerAgent = await signedIn(asker);
    const byAddress = await makeUser({ role: 'coach' });
    const addressAgent = await signedIn(byAddress);
    const sharedRaw = await invite(shared, false);

    limits.on = true;
    try {
      for (let i = 0; i < 3; i++) expect((await ask(accountAgent, first)).status).toBe(200);
      for (let i = 0; i < 2; i++) expect((await accept(accountAgent, raw)).body.code).toBe('EMAIL_NOT_PROVEN');
      const overAccount = await accept(accountAgent, raw);
      expect([overAccount.status, overAccount.body.message]).toEqual(tooMany);

      for (let i = 0; i < 5; i++) expect((await ask(askerAgent, shared)).status).toBe(200);
      await storage.updateUser(asker.id, { emails: [mail()] });
      await storage.updateUser(byAddress.id, { emails: [byAddress.emails[0], shared] });
      const overAddress = await accept(addressAgent, sharedRaw);
      expect([overAddress.status, overAddress.body.message]).toEqual(tooMany);
    } finally {
      limits.on = false;
    }
    expect(emailMocks.sendEmailVerification).toHaveBeenCalledTimes(10);
  });

  it('an invitation emailed to the second address is its proof', async () => {
    const invited = mail();
    const coach = await makeUser({ role: 'coach', emails: [mail(), invited] });
    const agent = await signedIn(coach);
    expect((await accept(agent, await invite(invited, true))).status).toBe(200);
    expect(await childStatus(agent)).toBe(200);
  });

  it('an emailed invitation to the second address does not verify an unverified account', async () => {
    const invited = mail();
    const user = await makeUser({ isEmailVerified: false, emails: [mail(), invited] });
    const agent = await signedIn(user);
    expect((await accept(agent, await invite(invited, true))).status).toBe(200);
    expect(await verified(user.id)).toBe(false);
    expect(await childStatus(agent)).toBe(403);
    await prove(user.id, user.emails[0]);
    expect(await childStatus(agent)).toBe(200);
  });

  it('an address proven earlier, or by a Google sign-in, is enough when the invitation was not emailed', async () => {
    const user = await makeUser();
    await prove(user.id, user.emails[0]);
    const google = await makeUser({ oauthEmailVerified: true });
    await db.update(users).set({ oauthEmail: google.emails[0] }).where(eq(users.id, google.id));
    for (const parent of [user, google]) {
      const agent = await signedIn(parent);
      expect((await accept(agent, await invite(parent.emails[0], false))).status).toBe(200);
      expect(await childStatus(agent)).toBe(200);
    }
  });
});
