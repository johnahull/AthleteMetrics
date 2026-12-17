/**
 * Integration tests: a session must not outlive the access it was granted with.
 *
 * - The revoke query finds every session of a user: sessions.user_id is only filled on a session's second request,
 *   so a session that made one request (the login) is found through sess.user.id.
 * - Every access change revokes: deactivation, COPPA deletion, org role change, membership removal, org
 *   deactivation, password change (the session that changed it survives), user deletion, profile merge.
 * - requireAuth / requireSiteAdmin / /api/auth/me re-check the user row on each request: inactive, deleted, or a
 *   password changed after login answers 401 even if nobody called a revoke.
 *
 * Run: npm run test:integration -- tests/integration/session-revocation.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { eq, or, sql, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { sessions, coppaAuditLog, dataDeletionRequests } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { RoleManager } from '../../packages/api/auth/role-manager';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {
    sendParentalConsentRequest: vi.fn().mockResolvedValue(true),
    sendConsentConfirmedNotification: vi.fn().mockResolvedValue(true),
    sendEmailVerification: vi.fn().mockResolvedValue(true),
    sendInvitation: vi.fn().mockResolvedValue(true),
    sendWelcome: vi.fn().mockResolvedValue(true),
    sendPasswordReset: vi.fn().mockResolvedValue(true),
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  },
  EmailService: vi.fn().mockImplementation(() => ({
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  })),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'srv_';
const PASSWORD = 'SessionPass1!';
const NEW_PASSWORD = 'SessionPass2@';
const uid = () => crypto.randomBytes(4).toString('hex');
const ts = Date.now();

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let siteAdmin: any;
let adminCookie: string;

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

/** Log in with one request only: the session's user_id column is still NULL afterwards. */
const login = async (who: { username: string }, password = PASSWORD) => {
  const res = await request(app).post('/api/auth/login').send({ username: who.username, password });
  if (res.status !== 200) throw new Error(`login failed (${res.status}): ${JSON.stringify(res.body)}`);
  return res.headers['set-cookie'][0] as string;
};
const sidOf = (cookie: string) => decodeURIComponent(cookie.split(';')[0].split('=')[1]).slice(2).split('.')[0];
const sessionsOf = async (userId: string) =>
  db.select({ sid: sessions.sid, userId: sessions.userId }).from(sessions)
    .where(or(eq(sessions.userId, userId), sql`${sessions.sess}->'user'->>'id' = ${userId}`));
/** What the web client polls for its session (no requireAuth on it) */
const me = (cookie: string) => request(app).get('/api/auth/me/organizations').set('Cookie', cookie);
/** A route behind requireAuth (middleware.ts) */
const authed = (cookie: string, userId: string) => request(app).get(`/api/users/${userId}/profile`).set('Cookie', cookie);

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  siteAdmin = await mkUser('siteadmin', { isSiteAdmin: true });
  adminCookie = await login(siteAdmin);
});

afterAll(async () => {
  if (userIds.length) {
    await db.delete(sessions).where(or(inArray(sessions.userId, userIds), inArray(sql`${sessions.sess}->'user'->>'id'`, userIds)));
    await db.delete(coppaAuditLog).where(inArray(coppaAuditLog.athleteUserId, userIds));
    await db.delete(dataDeletionRequests).where(inArray(dataDeletionRequests.athleteUserId, userIds));
  }
  await purgeTestRows({ userIds, orgIds });
});

describe('storage revoke queries', () => {
  const insertSession = async (sid: string, userId: string | null, sessUserId: string) =>
    db.insert(sessions).values({ sid, sess: { cookie: {}, user: { id: sessUserId } }, expire: new Date(Date.now() + 3600_000), userId } as any);

  it('revokeAllUserSessions deletes sessions found by the user_id column or by sess.user.id, and only those', async () => {
    const a = await mkUser('revA');
    const b = await mkUser('revB');
    await insertSession(`${PREFIX}col_${uid()}`, a.id, a.id);
    await insertSession(`${PREFIX}json_${uid()}`, null, a.id);
    const keep = `${PREFIX}keep_${uid()}`;
    await insertSession(keep, null, b.id);

    expect(await storage.revokeAllUserSessions(a.id)).toBe(2);
    expect(await sessionsOf(a.id)).toEqual([]);
    expect((await sessionsOf(b.id)).map((s) => s.sid)).toEqual([keep]);
  });

  it('revokeAllUserSessions keeps exceptSid', async () => {
    const a = await mkUser('revExcept');
    const mine = `${PREFIX}mine_${uid()}`;
    await insertSession(mine, a.id, a.id);
    await insertSession(`${PREFIX}other_${uid()}`, null, a.id);

    expect(await storage.revokeAllUserSessions(a.id, { exceptSid: mine })).toBe(1);
    expect((await sessionsOf(a.id)).map((s) => s.sid)).toEqual([mine]);
  });

  it('revokeSessionsForUsers revokes every listed user in one call, except exceptSid', async () => {
    const a = await mkUser('manyA');
    const b = await mkUser('manyB');
    const c = await mkUser('manyC');
    const mine = `${PREFIX}manymine_${uid()}`;
    await insertSession(`${PREFIX}ma_${uid()}`, null, a.id);
    await insertSession(`${PREFIX}mb_${uid()}`, b.id, b.id);
    await insertSession(mine, null, b.id);
    const keep = `${PREFIX}mc_${uid()}`;
    await insertSession(keep, null, c.id);

    expect(await storage.revokeSessionsForUsers([a.id, b.id], { exceptSid: mine })).toBe(2);
    expect(await sessionsOf(a.id)).toEqual([]);
    expect((await sessionsOf(b.id)).map((s) => s.sid)).toEqual([mine]);
    expect((await sessionsOf(c.id)).map((s) => s.sid)).toEqual([keep]);
    expect(await storage.revokeSessionsForUsers([])).toBe(0);
  });

  it('storage.deleteUser revokes a session that only has sess.user.id', async () => {
    const a = await mkUser('del');
    await insertSession(`${PREFIX}del_${uid()}`, null, a.id);
    await storage.deleteUser(a.id);
    expect(await sessionsOf(a.id)).toEqual([]);
  });

  it('profile merge revokes the source user\'s sessions found by sess.user.id', async () => {
    const org = await mkOrg('merge');
    const src = await mkUser('msrc');
    const dst = await mkUser('mdst');
    await join(src.id, org, 'athlete');
    await join(dst.id, org, 'athlete');
    await insertSession(`${PREFIX}merge_${uid()}`, null, src.id);
    const merge = await new ProfileMergeService().mergeProfiles(org, src.id, dst.id, siteAdmin.id);
    expect(merge.summary.sessionsInvalidated).toBe(1);
    expect(await sessionsOf(src.id)).toEqual([]);
  });

  it('updatePasswordChangedAt writes passwordChangedAt, not lastLoginAt', async () => {
    const a = await mkUser('pwdat');
    const before = Date.now();
    await storage.updatePasswordChangedAt(a.id);
    const [row] = await db.select().from(users).where(eq(users.id, a.id));
    expect(row.passwordChangedAt).toBeTruthy();
    expect(row.passwordChangedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.lastLoginAt).toBeNull();
  });
});

describe('every access change revokes the user\'s sessions', () => {
  it('a session that made only its login request is found (user_id column still NULL)', async () => {
    const b = await mkUser('onereq');
    const cookie = await login(b);
    const rows = await sessionsOf(b.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBeNull();
    expect(rows[0].sid).toBe(sidOf(cookie));
  });

  it('deactivating a user (PUT /api/users/:id/status) revokes their sessions', async () => {
    const b = await mkUser('deact');
    const cookie = await login(b);
    const res = await request(app).put(`/api/users/${b.id}/status`).set('Cookie', adminCookie).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await me(cookie)).status).toBe(401);
  });

  it('PUT /api/users/:id/status is answered by user-routes (its self-deactivation message)', async () => {
    const res = await request(app).put(`/api/users/${siteAdmin.id}/status`).set('Cookie', adminCookie).send({ isActive: false });
    expect(res.body.message).toBe('Cannot deactivate your own account');
  });

  it('COPPA deletion revokes the athlete\'s sessions', async () => {
    const b = await mkUser('coppa');
    const cookie = await login(b);
    const [req] = await db.insert(dataDeletionRequests).values({
      athleteUserId: b.id, requestedByEmail: `parent-${uid()}@test.local`, status: 'pending',
    } as any).returning({ id: dataDeletionRequests.id });
    const result = await new CoppaDeletionService().processDeletion(req.id, siteAdmin.id);
    expect(result.success).toBe(true);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await me(cookie)).status).toBe(401);
  });

  it('changing a member\'s org role revokes their sessions', async () => {
    const org = await mkOrg('role');
    const orgAdmin = await mkUser('roleadmin');
    const b = await mkUser('rolemember');
    await join(orgAdmin.id, org, 'org_admin');
    await join(b.id, org, 'athlete');
    const adminSession = await login(orgAdmin);
    const cookie = await login(b);
    const res = await request(app).put(`/api/organizations/${org}/users/${b.id}/role`).set('Cookie', adminSession).send({ role: 'coach' });
    expect(res.status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await me(cookie)).status).toBe(401);
  });

  it('RoleManager.assignRole revokes the target\'s sessions', async () => {
    const org = await mkOrg('rm');
    const orgAdmin = await mkUser('rmadmin');
    const b = await mkUser('rmmember');
    await join(orgAdmin.id, org, 'org_admin');
    await join(b.id, org, 'athlete');
    await login(b);
    const result = await RoleManager.assignRole(orgAdmin.id, b.id, 'coach' as any, org, '127.0.0.1');
    expect(result.success).toBe(true);
    expect(await sessionsOf(b.id)).toEqual([]);
  });

  it('removing a member from an organization revokes their sessions', async () => {
    const org = await mkOrg('remove');
    const orgAdmin = await mkUser('rmvadmin');
    const b = await mkUser('rmvmember');
    await join(orgAdmin.id, org, 'org_admin');
    await join(b.id, org, 'athlete');
    const adminSession = await login(orgAdmin);
    const cookie = await login(b);
    const res = await request(app).delete(`/api/organizations/${org}/users/${b.id}`).set('Cookie', adminSession);
    expect(res.status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await me(cookie)).status).toBe(401);
  });

  it('deactivating an organization revokes every member\'s sessions but not the acting admin\'s', async () => {
    const org = await mkOrg('orgdeact');
    const b = await mkUser('orgmember1');
    const c = await mkUser('orgmember2');
    await join(b.id, org, 'athlete');
    await join(c.id, org, 'coach');
    const cb = await login(b);
    const cc = await login(c);
    const res = await request(app).patch(`/api/organizations/${org}/status`).set('Cookie', adminCookie).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect(await sessionsOf(c.id)).toEqual([]);
    expect((await me(cb)).status).toBe(401);
    expect((await me(cc)).status).toBe(401);
    expect((await me(adminCookie)).status).toBe(200);
  });

  // PUT /api/profile/password is not covered: on develop it always answers 400 (UserService.changePassword
  // validates with changePasswordSchema but never passes confirmPassword), a separate bug.

  it('POST /api/enhanced-auth/change-password keeps the session that changed it and revokes the others', async () => {
    const b = await mkUser('pwd2');
    const mine = await login(b);
    const other = await login(b);
    const res = await request(app).post('/api/enhanced-auth/change-password').set('Cookie', mine)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect((await me(mine)).status).toBe(200);
    expect((await authed(mine, b.id)).status).toBe(200);
    expect((await me(other)).status).toBe(401);
    expect((await sessionsOf(b.id)).map((s) => s.sid)).toEqual([sidOf(mine)]);
  });
});

describe('per-request re-check of the session user', () => {
  it('a user deactivated directly in the DB gets 401 on the next request, with no revoke call', async () => {
    const b = await mkUser('liveinactive');
    const cookie = await login(b);
    expect((await authed(cookie, b.id)).status).toBe(200);
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions');
    try {
      await db.update(users).set({ isActive: false }).where(eq(users.id, b.id));
      expect((await authed(cookie, b.id)).status).toBe(401);
      expect(revoke).not.toHaveBeenCalled();
    } finally {
      revoke.mockRestore();
    }
    // the session was destroyed, so re-activation does not bring it back
    await db.update(users).set({ isActive: true }).where(eq(users.id, b.id));
    expect((await authed(cookie, b.id)).status).toBe(401);
  });

  it('/api/auth/me answers 401 for a deactivated user', async () => {
    const b = await mkUser('livemedeact');
    const cookie = await login(b);
    await db.update(users).set({ isActive: false }).where(eq(users.id, b.id));
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('a soft-deleted user gets 401', async () => {
    const b = await mkUser('livedeleted');
    const cookie = await login(b);
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, b.id));
    expect((await authed(cookie, b.id)).status).toBe(401);
  });

  it('a password changed after login answers 401', async () => {
    const b = await mkUser('livepwd');
    const cookie = await login(b);
    await db.update(users).set({ passwordChangedAt: new Date(Date.now() + 1000) }).where(eq(users.id, b.id));
    expect((await authed(cookie, b.id)).status).toBe(401);
  });

  it('a session from before deploy (no authenticatedAt) ignores passwordChangedAt but not deactivation', async () => {
    const b = await mkUser('livelegacy');
    const cookie = await login(b);
    await db.update(sessions).set({ sess: sql`${sessions.sess} - 'authenticatedAt'` }).where(eq(sessions.sid, sidOf(cookie)));
    await db.update(users).set({ passwordChangedAt: new Date(Date.now() + 1000) }).where(eq(users.id, b.id));
    expect((await authed(cookie, b.id)).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, b.id));
    expect((await authed(cookie, b.id)).status).toBe(401);
  });

  it('a site admin who is demoted loses the session (its site_admin role is stale too)', async () => {
    const admin2 = await mkUser('liveadmin', { isSiteAdmin: true });
    const cookie = await login(admin2);
    expect((await request(app).get('/api/site-admins').set('Cookie', cookie)).status).toBe(200);
    await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, admin2.id));
    expect((await request(app).get('/api/site-admins').set('Cookie', cookie)).status).toBe(401);
  });

  it('requireSiteAdmin rejects a deactivated site admin', async () => {
    const admin2 = await mkUser('liveadmin2', { isSiteAdmin: true });
    const cookie = await login(admin2);
    await db.update(users).set({ isActive: false }).where(eq(users.id, admin2.id));
    expect((await request(app).get('/api/site-admins').set('Cookie', cookie)).status).toBe(401);
  });

  it('a user promoted to site admin gets site admin access without signing in again', async () => {
    const b = await mkUser('livepromote');
    const cookie = await login(b);
    expect((await request(app).get('/api/site-admins').set('Cookie', cookie)).status).toBe(403);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, b.id));
    expect((await request(app).get('/api/site-admins').set('Cookie', cookie)).status).toBe(200);
  });

  it('impersonation keeps working: the check follows the admin who logged in', async () => {
    const admin2 = await mkUser('impadmin', { isSiteAdmin: true });
    const target = await mkUser('imptarget');
    const cookie = await login(admin2);
    const start = await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie);
    expect(start.status).toBe(200);
    // the target changing their password does not end the admin's session
    await db.update(users).set({ passwordChangedAt: new Date(Date.now() + 1000) }).where(eq(users.id, target.id));
    // (not /api/auth/me: it fails on impersonated sessions for an unrelated reason, impersonationStartTime is a string)
    const profile = await authed(cookie, target.id);
    expect(profile.status).toBe(200);
    expect(profile.body.id).toBe(target.id);
    expect((await me(cookie)).status).toBe(200);
    const stop = await request(app).post('/api/admin/stop-impersonation').set('Cookie', cookie);
    expect(stop.status).toBe(200);
    expect(stop.body.user.id).toBe(admin2.id);
  });

  it('impersonation ends when the impersonating admin is deactivated', async () => {
    const admin2 = await mkUser('impadmin2', { isSiteAdmin: true });
    const target = await mkUser('imptarget2');
    const cookie = await login(admin2);
    expect((await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie)).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, admin2.id));
    expect((await authed(cookie, target.id)).status).toBe(401);
  });
});
