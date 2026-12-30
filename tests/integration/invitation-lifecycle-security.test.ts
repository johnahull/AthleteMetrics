/**
 * Invitation cancel / resend / new link / accept rules: who may do it, which states refuse it, failed-attempt
 * counting and lockout, and the audit trail. Account takeover: invitation-existing-account.test.ts.
 * Age rules: invitation-coppa-accept.test.ts. List visibility: credential-exposure.test.ts.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { db } from '../../packages/api/db';
import { auditLogs, invitations, organizations, userOrganizations, users } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { hashToken } from '../../packages/api/lib/token-hash';
import { MAX_INVITATION_ATTEMPTS } from '../../packages/api/constants/invitations';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { storage } from '../../packages/api/storage';
import { registerRoutes } from '../../packages/api/routes';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'InvLife123!pass';
const PREFIX = 'invlife_';

describe('invitation lifecycle security', () => {
  let app: Express;
  let orgId: string, otherOrgId: string;
  let coach: any, admin: any, outsider: any;
  const cookies: Record<string, string> = {};
  const id = () => crypto.randomUUID().slice(0, 8);

  const mk = async (organizationId: string, role: string, hashed: string) => {
    const username = `${PREFIX}${id()}`;
    const [user] = await db.insert(users).values({
      username, emails: [`${username}@test.com`], password: hashed,
      firstName: 'Inv', lastName: role, fullName: `Inv ${role}`, birthDate: '1990-01-01', birthYear: 1990,
    }).returning();
    await db.insert(userOrganizations).values({ userId: user.id, organizationId, role });
    return user;
  };

  const seed = async (values: Partial<typeof invitations.$inferInsert> = {}) => {
    const token = crypto.randomUUID();
    const [row] = await db.insert(invitations).values({
      email: `${PREFIX}${id()}@test.com`, organizationId: orgId, teamIds: [], role: 'athlete',
      invitedBy: coach.id, token: hashToken(token), expiresAt: new Date(Date.now() + 86400000),
      ...values,
    }).returning();
    return { token, id: row.id, email: row.email };
  };
  const row = async (invitationId: string) =>
    (await db.select().from(invitations).where(eq(invitations.id, invitationId)))[0];
  const audit = async (invitationId: string, action: string) =>
    (await db.select().from(auditLogs)
      .where(and(eq(auditLogs.resourceId, invitationId), eq(auditLogs.action, action))))[0];

  const act = (who: string, invitationId: string, action: 'cancel' | 'resend' | 'link') =>
    request(app).post(`/api/invitations/${invitationId}/${action}`).set('Cookie', cookies[who]).send({});
  const accept = (token: string, body: Record<string, unknown> = {}) => {
    const username = `${PREFIX}new${id()}`;
    return request(app).post(`/api/invitations/${token}/accept`).set('User-Agent', 'lifecycle-test').send({
      firstName: 'New', lastName: 'Invitee', username, password: PASSWORD,
      birthDate: '1995-01-01', legalAcceptedAt: new Date().toISOString(), ...body,
    });
  };

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);

    orgId = (await db.insert(organizations).values({ name: `${PREFIX}a_${id()}` }).returning())[0].id;
    otherOrgId = (await db.insert(organizations).values({ name: `${PREFIX}b_${id()}` }).returning())[0].id;
    const hashed = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
    coach = await mk(orgId, 'coach', hashed);
    admin = await mk(orgId, 'org_admin', hashed);
    outsider = await mk(otherOrgId, 'org_admin', hashed);
    for (const [name, u] of Object.entries({ coach, admin, outsider })) {
      const login = await request(app).post('/api/auth/login').send({ username: u.username, password: PASSWORD });
      expect(login.status, `${name} login`).toBe(200);
      cookies[name] = login.headers['set-cookie'][0];
    }
  });

  afterAll(async () => {
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgId, otherOrgId] });
  });

  describe('cancel, resend and link', () => {
    it.each(['cancel', 'resend', 'link'] as const)('%s needs a session', async (action) => {
      const inv = await seed();
      expect((await request(app).post(`/api/invitations/${inv.id}/${action}`).send({})).status).toBe(401);
    });

    it.each(['cancel', 'resend', 'link'] as const)('%s is refused to an admin of another organization', async (action) => {
      const inv = await seed();
      expect((await act('outsider', inv.id, action)).status).toBe(403);
      expect((await row(inv.id)).status).toBe('pending');
    });

    it.each(['cancel', 'resend', 'link'] as const)('%s of a coach invitation is refused to a coach', async (action) => {
      const inv = await seed({ role: 'coach' });
      expect((await act('coach', inv.id, action)).status).toBe(403);
      expect((await row(inv.id)).status).toBe('pending');
    });

    it.each(['cancel', 'resend', 'link'] as const)('%s refuses an accepted invitation', async (action) => {
      const inv = await seed({ isUsed: true, status: 'accepted' });
      expect((await act('coach', inv.id, action)).status).toBe(400);
      expect((await row(inv.id)).status).toBe('accepted');
    });

    it.each(['cancel', 'resend', 'link'] as const)('%s refuses a cancelled invitation', async (action) => {
      const inv = await seed({ status: 'cancelled' });
      expect((await act('coach', inv.id, action)).status).toBe(400);
      expect((await row(inv.id)).status).toBe('cancelled');
    });

    it('cancel records who cancelled and writes an audit row', async () => {
      const inv = await seed();
      expect((await act('coach', inv.id, 'cancel')).status).toBe(200);
      expect(await row(inv.id)).toMatchObject({ status: 'cancelled', cancelledBy: coach.id });
      expect((await audit(inv.id, 'invitation_cancelled'))?.userId).toBe(coach.id);
    });

    const tokenIn = (link: string) => new URL(link).searchParams.get('token')!;

    it('link returns a new working link, ends the earlier one and writes an audit row without the token', async () => {
      const inv = await seed({ expiresAt: new Date(Date.now() - 1000) });
      const res = await act('coach', inv.id, 'link');
      expect(res.status).toBe(200);
      const token = tokenIn(res.body.inviteLink);
      expect((await request(app).get(`/api/invitations/${token}`)).status).toBe(200);
      expect((await request(app).get(`/api/invitations/${inv.token}`)).status).toBe(404);
      const log = await audit(inv.id, 'invitation_resent');
      expect(log?.details).toContain('"copiedLink":true');
      expect(log?.userId).toBe(coach.id);
      expect(JSON.stringify(log)).not.toContain(token);
    });

    it.each([
      ['an account that must sign in to accept', () => ({ email: outsider.emails[0] })],
      ['a parent invitation', () => ({ role: 'parent', playerId: coach.id })],
    ])('link is not given for %s, and the emailed link keeps working', async (_label, values) => {
      const inv = await seed(values());
      const res = await act('admin', inv.id, 'link');
      expect(res.status).toBe(409);
      expect(res.body).not.toHaveProperty('inviteLink');
      expect((await row(inv.id)).token).toBe(hashToken(inv.token));
    });

    it('link gives nothing when the invitation changed in the meantime', async () => {
      const inv = await seed({ role: 'coach' });
      const read = vi.spyOn(storage, 'getInvitationAccount').mockImplementationOnce(async () => {
        // A resend at this moment
        await db.update(invitations).set({ token: hashToken(`resent-${inv.id}`) }).where(eq(invitations.id, inv.id));
        return undefined;
      });
      const res = await act('admin', inv.id, 'link');
      read.mockRestore();
      expect(res.status).toBe(409);
      expect((await row(inv.id)).token).toBe(hashToken(`resent-${inv.id}`));
    });

    it('resend revives an expired invitation and writes an audit row', async () => {
      const inv = await seed({ expiresAt: new Date(Date.now() - 1000), status: 'expired' });
      expect((await act('coach', inv.id, 'resend')).status).toBe(200);
      const after = await row(inv.id);
      expect(after.status).toBe('pending');
      expect(after.expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect((await audit(inv.id, 'invitation_resent'))?.userId).toBe(coach.id);
    });
  });

  describe('create', () => {
    it('writes an audit row', async () => {
      const res = await request(app).post('/api/invitations').set('Cookie', cookies.coach)
        .send({ email: `${PREFIX}${id()}@test.com`, role: 'athlete', organizationId: orgId });
      expect(res.status).toBe(201);
      expect((await audit(res.body.id, 'invitation_created'))?.userId).toBe(coach.id);
    });
  });

  describe('accept', () => {
    it.each([
      ['used', { isUsed: true, status: 'accepted' }, 'accepted'],
      ['cancelled', { status: 'cancelled' }, 'cancelled'],
      ['expired', { expiresAt: new Date(Date.now() - 1000) }, 'expired'],
    ])('refuses a %s invitation and counts the attempt', async (_label, values, status) => {
      const inv = await seed(values);
      expect((await accept(inv.token)).status).toBe(400);
      const after = await row(inv.id);
      expect(after.attemptCount).toBe(1);
      expect(after.lastAttemptAt).not.toBeNull();
      expect(after.status).toBe(status);
    });

    it('locks and cancels an invitation that reached the attempt limit', async () => {
      const inv = await seed({ attemptCount: MAX_INVITATION_ATTEMPTS });
      expect((await accept(inv.token)).status).toBe(429);
      expect((await row(inv.id)).status).toBe('cancelled');
    });

    it.each([
      ['a weak password', { password: 'short' }],
      ['an invalid username', { username: 'no spaces@allowed' }],
    ])('refuses %s without consuming the invitation', async (_label, body) => {
      const inv = await seed();
      expect((await accept(inv.token, body)).status).toBe(400);
      expect((await row(inv.id)).isUsed).toBe(false);
      expect(await db.select().from(users).where(eq(users.username, String((body as any).username ?? '')))).toHaveLength(0);
    });

    it('creates the account with the invited role once, and audits it with the client address', async () => {
      const inv = await seed();
      const username = `${PREFIX}ok${id()}`;
      expect((await accept(inv.token, { username })).status).toBe(200);
      const [created] = await db.select().from(users).where(eq(users.username, username));
      const [membership] = await db.select().from(userOrganizations).where(eq(userOrganizations.userId, created.id));
      expect(membership).toMatchObject({ organizationId: orgId, role: 'athlete' });

      const log = await audit(inv.id, 'invitation_accepted');
      expect(log).toMatchObject({ userId: created.id, userAgent: 'lifecycle-test' });
      expect(log?.ipAddress).toBeTruthy();

      expect((await accept(inv.token)).status).toBe(400);
    });
  });
});
