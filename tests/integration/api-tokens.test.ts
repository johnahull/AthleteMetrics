/**
 * Integration tests: personal API tokens + the organization MCP switch (AM-FEAT-036, PR 1).
 *
 * A token acts as its user and never as more: only coaches / org admins (by getOrgRole, not the session role) may
 * create one, a site admin who is not a coach gets nothing, the secret is stored only as a hash, and everything a
 * user holds is revoked when their password changes.
 *
 * Run: npm run test:run -- tests/integration/api-tokens.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { eq, and, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { createApiToken, ApiTokenPasswordChangedError } from '../../packages/api/services/api-token-service';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { apiTokens, auditLogs } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { hashToken } from '../../packages/api/lib/token-hash';
import { requireApiToken } from '../../packages/api/middleware/api-token-auth';
import { purgeTestRows } from '../helpers/purge-test-rows';

const sendApiTokenCreated = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {
    sendApiTokenCreated,
    sendEmailVerification: vi.fn().mockResolvedValue(true),
    sendInvitation: vi.fn().mockResolvedValue(true),
    sendWelcome: vi.fn().mockResolvedValue(true),
    sendPasswordReset: vi.fn().mockResolvedValue(true),
  },
  EmailService: vi.fn().mockImplementation(function () { return {}; }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'apt_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');
const ts = Date.now();

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '1990-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${ts}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const create = async (who: any, body: Record<string, unknown> = {}) =>
  request(app).post('/api/api-tokens').set('Cookie', await as(who)).send({ name: 'agent', password: PASSWORD, ...body });
const stored = async (id: string) => (await db.select().from(apiTokens).where(eq(apiTokens.id, id)))[0];
const mkToken = async (userId: string, extra: Record<string, unknown> = {}) => {
  const raw = `am_pat_${crypto.randomBytes(24).toString('base64url')}`;
  const [row] = await db.insert(apiTokens).values({
    userId, name: `${PREFIX}direct`, tokenHash: hashToken(raw), tokenPrefix: raw.slice(7, 15), scope: 'read',
    expiresAt: new Date(Date.now() + 86_400_000), ...extra,
  } as any).returning();
  return { raw, row };
};
const probe = (raw?: string) => {
  const req = request(app).get('/__test/token-probe');
  return raw ? req.set('Authorization', `Bearer ${raw}`) : req;
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  app.get('/__test/token-probe', requireApiToken, (req: any, res) =>
    res.json({ id: req.user.id, email: req.user.email, isSiteAdmin: req.user.isSiteAdmin, scope: req.apiToken.scope }));

  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'coach2', 'orgadmin', 'orgadminA', 'athlete', 'parent', 'mixed', 'oauth', 'validator']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  u.siteadminCoach = await mkUser('siteadmincoach', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.coach2.id, orgB, 'coach');
  await join(u.validator.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.orgadminA.id, orgA, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.mixed.id, orgA, 'athlete'); // athlete in the first organization ...
  await join(u.mixed.id, orgB, 'coach'); // ... coach in the second: the session role says nothing
  await join(u.siteadminCoach.id, orgB, 'coach');
  await join(u.oauth.id, orgB, 'coach');
});

afterAll(async () => {
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('POST /api/api-tokens', () => {
  it('a coach creates a token: secret shown once, stored only as a hash, defaults read / 90 days, email sent', async () => {
    sendApiTokenCreated.mockClear();
    const res = await create(u.coach);
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^am_pat_[A-Za-z0-9_-]{43}$/);
    expect(res.body.apiToken).toMatchObject({ name: 'agent', scope: 'read', tokenPrefix: res.body.token.slice(7, 15) });
    expect(res.body.apiToken.tokenHash).toBeUndefined();

    const row = await stored(res.body.apiToken.id);
    expect(row.userId).toBe(u.coach.id);
    expect(row.tokenHash).toBe(hashToken(res.body.token));
    expect(JSON.stringify(row)).not.toContain(res.body.token);
    const days = (row.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
    expect(sendApiTokenCreated).toHaveBeenCalledWith(u.coach.emails[0], expect.objectContaining({ tokenName: 'agent', scope: 'read' }));
  });

  it('accepts read_write and 30 / 365 days; rejects other expiries, scopes and unknown keys', async () => {
    const who = u.validator; // its own user: the create limiter allows 10 requests per user per window
    const ok = await create(who, { scope: 'read_write', expiresInDays: 30 });
    expect(ok.status).toBe(201);
    expect(ok.body.apiToken.scope).toBe('read_write');
    const days = (t: any) => Math.round((new Date(t.expiresAt).getTime() - Date.now()) / 86_400_000);
    expect(days(ok.body.apiToken)).toBe(30);
    const year = await create(who, { expiresInDays: 365 });
    expect(year.status).toBe(201);
    expect(days(year.body.apiToken)).toBe(365);
    expect(days((await create(who)).body.apiToken)).toBe(90); // the default
    expect((await create(who, { expiresInDays: 7 })).status).toBe(400);
    expect((await create(who, { scope: 'admin' })).status).toBe(400);
    expect((await create(who, { userId: u.coach2.id })).status).toBe(400);
    expect((await create(who, { name: '  ' })).status).toBe(400);
  });

  it('an org admin and a user who is a coach only in a later organization may create one', async () => {
    expect((await create(u.orgadmin)).status).toBe(201);
    expect((await create(u.mixed)).status).toBe(201);
  });

  it('athletes, users with no organization and site admins who are not coaches get 403', async () => {
    expect((await create(u.athlete)).status).toBe(403);
    expect((await create(u.parent)).status).toBe(403);
    expect((await create(u.siteadmin)).status).toBe(403);
  });

  it('needs the account password: missing 400, wrong 403, OAuth-only account told to set one', async () => {
    expect((await create(u.coach, { password: undefined })).status).toBe(400);
    expect((await create(u.coach, { password: 'WrongPassword1!' })).status).toBe(403);
    await as(u.oauth); // sign in first, then drop the password (an OAuth-only account is signed in by its provider)
    await db.update(users).set({ password: null }).where(eq(users.id, u.oauth.id));
    const oauth = await create(u.oauth);
    expect(oauth.status).toBe(400);
    expect(oauth.body.message).toMatch(/set a password/i);
  });

  it('answers 401 without a session', async () => {
    expect((await request(app).post('/api/api-tokens').send({ name: 'x', password: PASSWORD })).status).toBe(401);
  });
});

describe('GET / DELETE /api/api-tokens', () => {
  it('lists only the caller\'s active tokens, never the hash; revoke is own-only', async () => {
    const mine = await create(u.coach2, { name: 'mine' });
    const theirs = await create(u.coach, { name: 'theirs' });
    const revoked = await create(u.coach2, { name: 'gone' });
    expect((await request(app).delete(`/api/api-tokens/${revoked.body.apiToken.id}`).set('Cookie', await as(u.coach2))).status).toBe(204);

    const list = await request(app).get('/api/api-tokens').set('Cookie', await as(u.coach2));
    expect(list.status).toBe(200);
    const names = list.body.tokens.map((t: any) => t.name);
    expect(names).toContain('mine');
    expect(names).not.toContain('gone');
    expect(names).not.toContain('theirs');
    expect(JSON.stringify(list.body)).not.toMatch(/tokenHash|am_pat_[A-Za-z0-9_-]{20}/);

    const foreign = await request(app).delete(`/api/api-tokens/${theirs.body.apiToken.id}`).set('Cookie', await as(u.coach2));
    expect(foreign.status).toBe(404);
    expect((await stored(theirs.body.apiToken.id)).revokedAt).toBeNull();
    expect((await stored(mine.body.apiToken.id)).revokedAt).toBeNull();
    expect((await stored(revoked.body.apiToken.id)).revokedAt).not.toBeNull();
  });
});

describe('requireApiToken', () => {
  it('accepts a good token and acts as its user, never as site admin', async () => {
    const { raw } = await mkToken(u.coach.id);
    const res = await probe(raw);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: u.coach.id, isSiteAdmin: false, scope: 'read' });

    const sa = await mkToken(u.siteadminCoach.id);
    expect((await probe(sa.raw)).body).toMatchObject({ id: u.siteadminCoach.id, isSiteAdmin: false });
  });

  it('answers the same 401 for missing, malformed, unknown, revoked and expired tokens', async () => {
    const revoked = await mkToken(u.coach.id, { revokedAt: new Date() });
    const expired = await mkToken(u.coach.id, { expiresAt: new Date(Date.now() - 1000) });
    const bodies = [];
    for (const attempt of [probe(), probe('nonsense'), probe('am_pat_unknown'), probe(revoked.raw), probe(expired.raw)]) {
      const res = await attempt;
      expect(res.status).toBe(401);
      bodies.push(res.body);
    }
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
  });

  it('rejects a token whose user lost the coach role, was deactivated or is an athlete', async () => {
    const lost = await mkUser('lost');
    await join(lost.id, orgB, 'coach');
    const { raw } = await mkToken(lost.id);
    expect((await probe(raw)).status).toBe(200);
    await db.update(userOrganizations).set({ role: 'athlete' }).where(eq(userOrganizations.userId, lost.id));
    expect((await probe(raw)).status).toBe(401);
    await db.update(userOrganizations).set({ role: 'coach' }).where(eq(userOrganizations.userId, lost.id));
    expect((await probe(raw)).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, lost.id));
    expect((await probe(raw)).status).toBe(401);
  });

  it('records lastUsedAt, at most once a minute', async () => {
    const { raw, row } = await mkToken(u.coach.id);
    expect(row.lastUsedAt).toBeNull();
    await probe(raw);
    const first = (await stored(row.id)).lastUsedAt;
    expect(first).not.toBeNull();
    await probe(raw);
    expect((await stored(row.id)).lastUsedAt?.getTime()).toBe(first!.getTime());
  });
});

describe('password change revokes every token of the user', () => {
  it('storage.updateUserPassword (the change path) revokes; other users keep theirs', async () => {
    const who = await mkUser('changer');
    await join(who.id, orgB, 'coach');
    const mine = await mkToken(who.id);
    const other = await mkToken(u.coach.id);
    await storage.updateUserPassword(who.id, await bcrypt.hash('Zq7!velocityRun', BCRYPT_SALT_ROUNDS));
    expect((await stored(mine.row.id)).revokedAt).not.toBeNull();
    expect((await stored(other.row.id)).revokedAt).toBeNull();
  });

  it('storage.changeUserPassword (the reset and profile change paths) revokes; other users keep theirs', async () => {
    const who = await mkUser('changer2');
    await join(who.id, orgB, 'coach');
    const mine = await mkToken(who.id);
    const other = await mkToken(u.coach.id);
    await storage.changeUserPassword(who.id, await bcrypt.hash('Zq7!velocityRun3', BCRYPT_SALT_ROUNDS));
    expect((await stored(mine.row.id)).revokedAt).not.toBeNull();
    expect((await stored(other.row.id)).revokedAt).toBeNull();
  });

  it('storage.updateUser with a password (the admin-set path) revokes too', async () => {
    const who = await mkUser('resetter');
    await join(who.id, orgB, 'coach');
    const t = await mkToken(who.id);
    await storage.updateUser(who.id, { firstName: 'Renamed' });
    expect((await stored(t.row.id)).revokedAt).toBeNull();
    await storage.updateUser(who.id, { password: 'Zq7!velocityRun2' });
    expect((await stored(t.row.id)).revokedAt).not.toBeNull();
  });
});

describe('organization token management (org admin)', () => {
  it('an org admin lists and revokes tokens of the organization\'s coaches; others get 404 / 403', async () => {
    const t = await mkToken(u.coach2.id, { name: `${PREFIX}org-visible` });
    const list = await request(app).get(`/api/organizations/${orgB}/api-tokens`).set('Cookie', await as(u.orgadmin));
    expect(list.status).toBe(200);
    const row = list.body.tokens.find((x: any) => x.id === t.row.id);
    expect(row).toMatchObject({ name: `${PREFIX}org-visible`, userId: u.coach2.id, ownerName: 'Test coach2' });
    expect(JSON.stringify(list.body)).not.toContain('tokenHash');
    // a token of an athlete is never listed
    const athleteToken = await mkToken(u.athlete.id);
    expect(list.body.tokens.some((x: any) => x.id === athleteToken.row.id)).toBe(false);

    expect((await request(app).get(`/api/organizations/${orgB}/api-tokens`).set('Cookie', await as(u.coach))).status).toBe(403);
    expect((await request(app).get(`/api/organizations/${orgB}/api-tokens`).set('Cookie', await as(u.orgadminA))).status).toBe(403);

    const wrongOrg = await request(app).delete(`/api/organizations/${orgA}/api-tokens/${t.row.id}`).set('Cookie', await as(u.orgadminA));
    expect(wrongOrg.status).toBe(404);
    expect((await stored(t.row.id)).revokedAt).toBeNull();

    const ok = await request(app).delete(`/api/organizations/${orgB}/api-tokens/${t.row.id}`).set('Cookie', await as(u.orgadmin));
    expect(ok.status).toBe(204);
    expect((await stored(t.row.id)).revokedAt).not.toBeNull();
  });
});

describe('PATCH /api/organizations/:id/org-settings mcpEnabled', () => {
  const patch = async (who: any, body: Record<string, unknown>) =>
    request(app).patch(`/api/organizations/${orgB}/org-settings`).set('Cookie', await as(who)).send(body);

  it('is off by default; enabling needs the accepted notice; acceptance and an audit row are stored', async () => {
    expect((await storage.getOrganization(orgB))?.mcpEnabled).toBe(false);

    expect((await patch(u.orgadmin, { mcpEnabled: true })).status).toBe(400);
    expect((await patch(u.orgadmin, { mcpEnabled: true, mcpNoticeAccepted: false })).status).toBe(400);
    expect((await storage.getOrganization(orgB))?.mcpEnabled).toBe(false);

    const ok = await patch(u.orgadmin, { mcpEnabled: true, mcpNoticeAccepted: true });
    expect(ok.status).toBe(200);
    const org = await storage.getOrganization(orgB);
    expect(org).toMatchObject({ mcpEnabled: true, mcpNoticeAcceptedBy: u.orgadmin.id });
    expect(org?.mcpNoticeAcceptedAt).toBeTruthy();
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, orgB), eq(auditLogs.action, 'org_mcp_enabled')));
    expect(logs).toHaveLength(1);

    const off = await patch(u.orgadmin, { mcpEnabled: false });
    expect(off.status).toBe(200);
    expect((await storage.getOrganization(orgB))?.mcpEnabled).toBe(false);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.resourceId, orgB), eq(auditLogs.action, 'org_mcp_disabled')))).length).toBe(1);
  });

  it('a coach cannot change the switch', async () => {
    expect((await patch(u.coach, { mcpEnabled: true, mcpNoticeAccepted: true })).status).toBe(403);
    expect((await storage.getOrganization(orgB))?.mcpEnabled).toBe(false);
  });
});

describe('more guards', () => {
  it('refuses to create a token while impersonating', async () => {
    const agent = request.agent(app);
    expect((await agent.post('/api/auth/login').send({ username: u.siteadmin.username, password: PASSWORD })).status).toBe(200);
    expect((await agent.post(`/api/admin/impersonate/${u.coach2.id}`)).status).toBe(200);
    const res = await agent.post('/api/api-tokens').send({ name: 'x', password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/impersonat/i);
  });

  it('an invitation-placeholder password is told to set one, not "incorrect"', async () => {
    const who = await mkUser('pending');
    await join(who.id, orgB, 'coach');
    await as(who);
    await db.update(users).set({ password: 'INVITATION_PENDING' }).where(eq(users.id, who.id));
    const res = await create(who);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/set a password/i);
  });

  it('soft-deleting the user revokes their tokens', async () => {
    const who = await mkUser('leaver');
    await join(who.id, orgB, 'coach');
    const t = await mkToken(who.id);
    await storage.deleteUser(who.id);
    expect((await stored(t.row.id)).revokedAt).not.toBeNull();
    expect((await probe(t.raw)).status).toBe(401);
  });

  it('a token stops working when the only organization it covers is deactivated', async () => {
    const orgDead = await mkOrg('dead');
    const who = await mkUser('deadcoach');
    await join(who.id, orgDead, 'coach');
    const t = await mkToken(who.id);
    expect((await probe(t.raw)).status).toBe(200);
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, orgDead));
    expect((await probe(t.raw)).status).toBe(401);
  });

  it('expired tokens are not listed', async () => {
    const who = await mkUser('expirer');
    await join(who.id, orgB, 'coach');
    await mkToken(who.id, { name: `${PREFIX}old`, expiresAt: new Date(Date.now() - 1000) });
    const list = await request(app).get('/api/api-tokens').set('Cookie', await as(who));
    expect(list.body.tokens).toEqual([]);
  });

  it('an org admin of another organization cannot change the MCP switch', async () => {
    const res = await request(app).patch(`/api/organizations/${orgB}/org-settings`).set('Cookie', await as(u.orgadminA)).send({ mcpEnabled: true, mcpNoticeAccepted: true });
    expect([403, 404]).toContain(res.status);
    expect((await storage.getOrganization(orgB))?.mcpEnabled).toBe(false);
  });
});

describe('review hardening', () => {
  it('a site_admin membership role alone is not a token user, and inactive accounts cannot create', async () => {
    const siteRole = await mkUser('siterole');
    await join(siteRole.id, orgB, 'site_admin');
    // develop now ends the session of a user whose session claims site admin without being one (401); either way no token
    expect([401, 403]).toContain((await create(siteRole)).status);
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, siteRole.id))).toHaveLength(0);
    const gone = await mkUser('inactive');
    await join(gone.id, orgB, 'coach');
    await as(gone);
    await db.update(users).set({ isActive: false }).where(eq(users.id, gone.id));
    // develop now ends the session of a deactivated account (401); either way no token is made
    expect([401, 403]).toContain((await create(gone)).status);
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, gone.id))).toHaveLength(0);
  });

  it('a password change between the check and the insert refuses the token (no token survives it)', async () => {
    const who = await mkUser('racer');
    await join(who.id, orgB, 'coach');
    const staleHash = (await storage.getUser(who.id))!.password!;
    await storage.updateUserPassword(who.id, 'AnotherPass456!');
    await expect(createApiToken(who.id, { name: 'late', scope: 'read', expiresInDays: 30 }, staleHash)).rejects.toThrow(ApiTokenPasswordChangedError);
    expect(await db.select().from(apiTokens).where(eq(apiTokens.userId, who.id))).toHaveLength(0);
  });

  it('the Bearer scheme is case-insensitive', async () => {
    const t = await mkToken(u.coach2.id);
    const res = await request(app).get('/__test/token-probe').set('Authorization', `bearer ${t.raw}`);
    expect(res.status).toBe(200);
  });

  it('a token created while the password is being changed never survives the change', async () => {
    const who = await mkUser('racer2');
    await join(who.id, orgB, 'coach');
    const hash = (await storage.getUser(who.id))!.password!;
    const results = await Promise.allSettled([
      createApiToken(who.id, { name: 'race', scope: 'read', expiresInDays: 30 }, hash),
      storage.updateUserPassword(who.id, 'AnotherPass789!'),
    ]);
    expect(results[1].status).toBe('fulfilled');
    const active = (await db.select().from(apiTokens).where(eq(apiTokens.userId, who.id))).filter((t) => t.revokedAt === null);
    expect(active).toHaveLength(0);
  });

  it('a malformed organization id is a 400, not a 403; a second revoke of the same token is a 404', async () => {
    const bad = await request(app).get('/api/organizations/not-a-uuid/api-tokens').set('Cookie', await as(u.orgadmin));
    expect(bad.status).toBe(400);
    const t = await mkToken(u.coach2.id);
    const first = await request(app).delete(`/api/organizations/${orgB}/api-tokens/${t.row.id}`).set('Cookie', await as(u.orgadmin));
    const again = await request(app).delete(`/api/organizations/${orgB}/api-tokens/${t.row.id}`).set('Cookie', await as(u.orgadmin));
    expect([first.status, again.status]).toEqual([204, 404]);
  });

  it('simultaneous requests write lastUsedAt once', async () => {
    const { raw, row } = await mkToken(u.coach.id);
    await Promise.all([probe(raw), probe(raw), probe(raw)]);
    const stamp = (await stored(row.id)).lastUsedAt;
    expect(stamp).not.toBeNull();
    await probe(raw);
    expect((await stored(row.id)).lastUsedAt?.getTime()).toBe(stamp!.getTime());
  });

  it('updateUser with a password and a token being created at the same moment leaves no active token', async () => {
    const who = await mkUser('racer3');
    await join(who.id, orgB, 'coach');
    const hash = (await storage.getUser(who.id))!.password!;
    await Promise.allSettled([
      createApiToken(who.id, { name: 'race', scope: 'read', expiresInDays: 30 }, hash),
      storage.updateUser(who.id, { password: 'NewerPass123!' } as any),
    ]);
    const active = (await db.select().from(apiTokens).where(eq(apiTokens.userId, who.id))).filter((t) => t.revokedAt === null);
    expect(active).toHaveLength(0);
  });

  it('five wrong passwords lock the account for token creation too, even for the right password', async () => {
    const locky = await mkUser('locky');
    await join(locky.id, orgB, 'coach');
    const cookie = await as(locky);
    const post = (password: string) => request(app).post('/api/api-tokens').set('Cookie', cookie).send({ name: 'agent', password });
    for (let i = 0; i < 3; i++) expect((await post('WrongPassword1!')).status).toBe(403);
    expect((await post(PASSWORD)).status).toBe(201); // a right password gives its attempt back
    for (let i = 0; i < 2; i++) expect((await post('WrongPassword1!')).status).toBe(403); // the fifth counted attempt locks
    expect((await post(PASSWORD)).status).toBe(423);
  });

  it('creating and revoking a token leave audit rows with the token id and never the secret', async () => {
    const who = await mkUser('audited');
    await join(who.id, orgB, 'coach');
    const made = await create(who);
    expect(made.status).toBe(201);
    const del = await request(app).delete(`/api/api-tokens/${made.body.apiToken.id}`).set('Cookie', await as(who));
    expect(del.status).toBe(204);
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.userId, who.id), inArray(auditLogs.action, ['api_token_created', 'api_token_revoked'])));
    expect(logs.map((l) => l.action).sort()).toEqual(['api_token_created', 'api_token_revoked']);
    for (const l of logs) {
      expect(l.details).toContain(made.body.apiToken.id);
      expect(l.details).not.toContain(made.body.token);
    }
  });

  it('a token user\'s email skips placeholder addresses', async () => {
    const who = await mkUser('placeholder');
    await join(who.id, orgB, 'coach');
    await db.update(users).set({ emails: [`${PREFIX}ph@temp.local`, `${PREFIX}real_${uid()}@example.com`] }).where(eq(users.id, who.id));
    const t = await mkToken(who.id);
    const res = await request(app).get('/__test/token-probe').set('Authorization', `Bearer ${t.raw}`);
    expect(res.status).toBe(200);
    expect(res.body.email).toMatch(/real_.*@example\.com$/);
  });
});
