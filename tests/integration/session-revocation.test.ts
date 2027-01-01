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
import { sessions, coppaAuditLog, dataDeletionRequests, emailVerificationTokens, auditLogs } from '@shared/schema';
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
  EmailService: vi.fn().mockImplementation(function () { return {
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  }; }),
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

  it('revoking an admin also removes the session in which they impersonate someone (sess.originalUser.id)', async () => {
    const admin = await mkUser('revImpAdmin');
    const target = await mkUser('revImpTarget');
    const sid = `${PREFIX}imp_${uid()}`;
    // while impersonating, the session holds the target as user (and the sync middleware sets user_id to it)
    await db.insert(sessions).values({
      sid, sess: { cookie: {}, user: { id: target.id }, originalUser: { id: admin.id } }, expire: new Date(Date.now() + 3600_000), userId: target.id,
    } as any);
    expect(await storage.revokeAllUserSessions(admin.id)).toBe(1);
    expect(await db.select().from(sessions).where(eq(sessions.sid, sid))).toEqual([]);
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

  it('deactivation revokes before and after the write; reactivation does not revoke', async () => {
    const b = await mkUser('deactorder');
    const calls: Array<[string, string]> = [];
    const realRevoke = storage.revokeAllUserSessions.bind(storage);
    const realUpdate = storage.updateUser.bind(storage);
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockImplementation(async (id: string, opts?: any) => { calls.push(['revoke', id]); return realRevoke(id, opts); });
    const update = vi.spyOn(storage, 'updateUser').mockImplementation((async (id: string, data: any) => { calls.push(['write', id]); return realUpdate(id, data); }) as any);
    try {
      const actor = await login(siteAdmin);
      calls.length = 0;
      expect((await request(app).put(`/api/users/${b.id}/status`).set('Cookie', actor).send({ isActive: false })).status).toBe(200);
      expect(calls.filter(([, id]) => id === b.id).map(([k]) => k)).toEqual(['revoke', 'write', 'revoke']);
      calls.length = 0;
      expect((await request(app).put(`/api/users/${b.id}/status`).set('Cookie', actor).send({ isActive: true })).status).toBe(200);
      expect(calls.filter(([, id]) => id === b.id).map(([k]) => k)).toEqual(['write']);
    } finally {
      revoke.mockRestore();
      update.mockRestore();
    }
  });

  it('deactivation: if revoking fails nothing is deactivated (500)', async () => {
    const b = await mkUser('deactfail');
    const cookie = await login(b);
    const actor = await login(siteAdmin);
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      expect((await request(app).put(`/api/users/${b.id}/status`).set('Cookie', actor).send({ isActive: false })).status).toBe(500);
    } finally { revoke.mockRestore(); }
    const [row] = await db.select({ isActive: users.isActive }).from(users).where(eq(users.id, b.id));
    expect(row.isActive).toBe(true);
    expect((await me(cookie)).status).toBe(200);
  });

  it('deactivating a user (PUT /api/users/:id/status) revokes their sessions', async () => {
    const b = await mkUser('deact');
    const cookie = await login(b);
    const res = await request(app).put(`/api/users/${b.id}/status`).set('Cookie', await login(siteAdmin)).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await me(cookie)).status).toBe(401);
  });

  it('PATCH /api/athletes/:id/status: deactivation revokes, and reactivation does not revive the old session', async () => {
    const org = await mkOrg('athstatus');
    const b = await mkUser('athstatus');
    await join(b.id, org, 'athlete');
    const cookie = await login(b);
    const actor = await login(siteAdmin);
    const patch = (isActive: boolean) => request(app).patch(`/api/athletes/${b.id}/status`).set('Cookie', actor).send({ isActive });
    expect((await patch(false)).status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await patch(true)).status).toBe(200);
    expect((await me(cookie)).status).toBe(401);
  });

  it('PATCH /api/athletes/:id/status: if revoking fails nothing is deactivated (500)', async () => {
    const org = await mkOrg('athfail');
    const b = await mkUser('athfail');
    await join(b.id, org, 'athlete');
    const actor = await login(siteAdmin);
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      expect((await request(app).patch(`/api/athletes/${b.id}/status`).set('Cookie', actor).send({ isActive: false })).status).toBe(500);
    } finally { revoke.mockRestore(); }
    const [row] = await db.select({ isActive: users.isActive }).from(users).where(eq(users.id, b.id));
    expect(row.isActive).toBe(true);
  });

  it('PUT /api/users/:id/status is answered by user-routes, and self-deactivation is a 400', async () => {
    const res = await request(app).put(`/api/users/${siteAdmin.id}/status`).set('Cookie', await login(siteAdmin)).send({ isActive: false });
    expect(res.body.message).toBe('Cannot deactivate your own account');
    expect(res.status).toBe(400);
  });

  it('a password reset (forgot password) revokes every session, including one with user_id still NULL', async () => {
    const b = await mkUser('reset');
    const cookie = await login(b);
    const token = `${PREFIX}rst${uid()}${uid()}`;
    await storage.createPasswordResetToken({ userId: b.id, token, expiresAt: new Date(Date.now() + 3600_000), ipAddress: '127.0.0.1' });
    const res = await request(app).post('/api/auth/reset-password').send({ token, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect((await me(cookie)).status).toBe(401);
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
    const actingAdmin = await login(siteAdmin);
    const res = await request(app).patch(`/api/organizations/${org}/status`).set('Cookie', actingAdmin).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(await sessionsOf(b.id)).toEqual([]);
    expect(await sessionsOf(c.id)).toEqual([]);
    expect((await me(cb)).status).toBe(401);
    expect((await me(cc)).status).toBe(401);
    expect((await me(actingAdmin)).status).toBe(200);
  });

  it('PUT /api/profile/password keeps the session that changed it and revokes the others', async () => {
    const b = await mkUser('pwd');
    const mine = await login(b);
    const other = await login(b);
    const res = await request(app).put('/api/profile/password').set('Cookie', mine)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect((await me(mine)).status).toBe(200);
    expect((await authed(mine, b.id)).status).toBe(200);
    expect((await me(other)).status).toBe(401);
    expect((await sessionsOf(b.id)).map((s) => s.sid)).toEqual([sidOf(mine)]);
    await login(b, NEW_PASSWORD);
  });

  it('PUT /api/profile/password still enforces the password rules and the confirmation', async () => {
    const b = await mkUser('pwdrules');
    const mine = await login(b);
    const put = (body: object) => request(app).put('/api/profile/password').set('Cookie', mine).send(body);
    const weak = await put({ currentPassword: PASSWORD, newPassword: 'weak', confirmPassword: 'weak' });
    expect(weak.status).toBe(400);
    // a readable message, not the serialized list of validation issues
    expect(weak.body.message).toMatch(/password/i);
    expect(weak.body.message).not.toMatch(/^\s*\[/);
    expect((await put({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: 'Other1!pass' })).status).toBe(400);
    expect((await put({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(400);
    await login(b); // unchanged
  });

  it('PUT /api/profile/password: when revoking fails nothing is written and the session survives', async () => {
    const b = await mkUser('pwdfail');
    const mine = await login(b);
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      const res = await request(app).put('/api/profile/password').set('Cookie', mine)
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
      expect(res.status).toBe(500);
    } finally {
      revoke.mockRestore();
    }
    const [row] = await db.select().from(users).where(eq(users.id, b.id));
    expect(row.passwordChangedAt).toBeNull();
    expect((await authed(mine, b.id)).status).toBe(200);
    await login(b); // old password still works
  });

  it('POST /api/enhanced-auth/change-password: when revoking fails nothing is written and the session survives', async () => {
    const b = await mkUser('pwdfail2');
    const mine = await login(b);
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      const res = await request(app).post('/api/enhanced-auth/change-password').set('Cookie', mine)
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
    } finally {
      revoke.mockRestore();
    }
    const [row] = await db.select().from(users).where(eq(users.id, b.id));
    expect(row.passwordChangedAt).toBeNull();
    expect((await authed(mine, b.id)).status).toBe(200);
    await login(b);
  });

  it('POST /api/enhanced-auth/change-password: a wrong current password or a weak new one is a 400', async () => {
    const b = await mkUser('pwdinvalid2');
    const mine = await login(b);
    const post = (body: object) => request(app).post('/api/enhanced-auth/change-password').set('Cookie', mine).send(body);
    const wrong = await post({ currentPassword: 'WrongPass1!', newPassword: NEW_PASSWORD });
    expect(wrong.status).toBe(400);
    expect(wrong.body.success).toBe(false);
    expect((await post({ currentPassword: PASSWORD, newPassword: 'weak' })).status).toBe(400);
    const ok = await post({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
  });

  it('PUT /api/profile/password: a user that no longer exists is a 404, not a 500', async () => {
    const b = await mkUser('pwdgone');
    const mine = await login(b);
    const getUser = vi.spyOn(storage, 'getUser').mockResolvedValue(undefined);
    try {
      const res = await request(app).put('/api/profile/password').set('Cookie', mine)
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
      expect(res.status).toBe(404);
    } finally {
      getUser.mockRestore();
    }
  });

  it('PUT /api/profile/password: a wrong current password is a 400', async () => {
    const b = await mkUser('pwdwrong');
    const mine = await login(b);
    const res = await request(app).put('/api/profile/password').set('Cookie', mine)
      .send({ currentPassword: 'WrongPass1!', newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
    expect(res.status).toBe(400);
  });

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
    const profile = await authed(cookie, target.id);
    expect(profile.status).toBe(200);
    expect(profile.body.id).toBe(target.id);
    expect((await me(cookie)).status).toBe(200);
    const stop = await request(app).post('/api/admin/stop-impersonation').set('Cookie', cookie);
    expect(stop.status).toBe(200);
    expect(stop.body.user.id).toBe(admin2.id);
  });

  it('impersonation survives a reload and gives the banner both users', async () => {
    const admin2 = await mkUser('impbanner', { isSiteAdmin: true });
    const target = await mkUser('impbannertarget');
    const cookie = await login(admin2);
    const start = await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie);
    expect(start.status).toBe(200);
    // both are read back from the session store, where startTime is a string
    const reload = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(reload.status).toBe(200);
    expect(reload.body.impersonating.startedAt).toMatch(/^\d{4}-/);
    const status = await request(app).get('/api/admin/impersonation-status').set('Cookie', cookie);
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ isImpersonating: true, originalUser: { id: admin2.id }, targetUser: { id: target.id } });
  });

  it('impersonation ends when the impersonating admin is deactivated', async () => {
    const admin2 = await mkUser('impadmin2', { isSiteAdmin: true });
    const target = await mkUser('imptarget2');
    const cookie = await login(admin2);
    expect((await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie)).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, admin2.id));
    expect((await authed(cookie, target.id)).status).toBe(401);
  });

  it('impersonating a user who is deactivated or deleted meanwhile answers 401', async () => {
    for (const change of [{ isActive: false }, { deletedAt: new Date() }]) {
      const admin2 = await mkUser('impadmin3', { isSiteAdmin: true });
      const target = await mkUser('imptarget3');
      const cookie = await login(admin2);
      expect((await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie)).status).toBe(200);
      expect((await me(cookie)).status).toBe(200);
      await db.update(users).set(change as any).where(eq(users.id, target.id));
      expect((await me(cookie)).status, JSON.stringify(change)).toBe(401);
    }
  });

  it('a request after the impersonated user was deactivated ends the whole session: stop then also gets 401', async () => {
    const admin2 = await mkUser('impadmin5', { isSiteAdmin: true });
    const target = await mkUser('imptarget5');
    const cookie = await login(admin2);
    expect((await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie)).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, target.id));
    expect((await authed(cookie, target.id)).status).toBe(401);
    expect((await request(app).post('/api/admin/stop-impersonation').set('Cookie', cookie)).status).toBe(401);
    expect((await me(cookie)).status).toBe(401);
  });

  it('stop-impersonation as the first request after the impersonated user was deactivated still works', async () => {
    const admin2 = await mkUser('impadmin4', { isSiteAdmin: true });
    const target = await mkUser('imptarget4');
    const cookie = await login(admin2);
    expect((await request(app).post(`/api/admin/impersonate/${target.id}`).set('Cookie', cookie)).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, target.id));
    const stop = await request(app).post('/api/admin/stop-impersonation').set('Cookie', cookie);
    expect(stop.status).toBe(200);
    expect(stop.body.user.id).toBe(admin2.id);
    expect((await me(cookie)).status).toBe(200);
  });
});

describe('logins store authenticatedAt in the session row', () => {
  const storedSession = async (cookie: string) =>
    (await db.select({ sess: sessions.sess }).from(sessions).where(eq(sessions.sid, sidOf(cookie))))[0]?.sess as any;

  it('password login', async () => {
    const b = await mkUser('atlogin');
    const before = Date.now();
    const sess = await storedSession(await login(b));
    expect(sess.authenticatedAt).toBeGreaterThanOrEqual(before);
  });

  it('registration', async () => {
    const name = `${PREFIX}reg${uid()}`;
    const before = Date.now();
    const res = await request(app).post('/api/auth/register').send({
      firstName: 'Reg', lastName: 'User', email: `${name}@example.com`, username: name, password: PASSWORD,
      legalAcceptedAt: new Date().toISOString(), birthDate: '1990-01-01',
    });
    expect(res.status).toBe(201);
    const [row] = await db.select({ id: users.id }).from(users).where(eq(users.username, name));
    userIds.push(row.id);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('connect.sid='))!;
    const sess = await storedSession(cookie);
    expect(sess.user.id).toBe(row.id);
    expect(sess.authenticatedAt).toBeGreaterThanOrEqual(before);
  });

  it('accepting an invitation as a new account', async () => {
    const org = await mkOrg('inv');
    const inviter = await mkUser('inviter');
    await join(inviter.id, org, 'org_admin');
    const name = `${PREFIX}inv${uid()}`;
    const inv = await storage.createInvitation({
      email: `${name}@example.com`, firstName: 'Invited', lastName: 'Person', organizationId: org,
      role: 'athlete', invitedBy: inviter.id, expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    } as any);
    const before = Date.now();
    const res = await request(app).post(`/api/invitations/${inv.token}/accept`).send({
      firstName: 'Invited', lastName: 'Person', username: name, password: PASSWORD,
      legalAcceptedAt: new Date().toISOString(), birthDate: '1990-01-01',
    });
    expect(res.status).toBe(200);
    const [row] = await db.select({ id: users.id }).from(users).where(eq(users.username, name));
    userIds.push(row.id);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('connect.sid='))!;
    const sess = await storedSession(cookie);
    expect(sess.user.id).toBe(row.id);
    expect(sess.authenticatedAt).toBeGreaterThanOrEqual(before);
  });
});

describe('enhanced-auth routes run the per-request check', () => {
  it('a valid session still gets its answer', async () => {
    const b = await mkUser('eaok');
    const cookie = await login(b);
    expect((await request(app).get('/api/enhanced-auth/security-events').set('Cookie', cookie)).status).toBe(200);
  });

  it('recalculate-derived-metrics (requireOrganizationAccess) answers 401 to a deactivated org admin', async () => {
    const org = await mkOrg('recalc');
    const b = await mkUser('recalcadmin');
    await join(b.id, org, 'org_admin');
    const cookie = await login(b);
    await db.update(users).set({ isActive: false }).where(eq(users.id, b.id));
    expect((await request(app).post(`/api/organizations/${org}/recalculate-derived-metrics`).set('Cookie', cookie)).status).toBe(401);
  });

  it('a deactivated user gets 401 on every session-reading enhanced-auth route', async () => {
    const org = await mkOrg('ea');
    const b = await mkUser('eadeact');
    await join(b.id, org, 'org_admin');
    const fresh = async () => {
      await db.update(users).set({ isActive: true }).where(eq(users.id, b.id));
      const cookie = await login(b);
      await db.update(users).set({ isActive: false }).where(eq(users.id, b.id));
      return cookie;
    };
    const calls: Array<(c: string) => request.Test> = [
      (c) => request(app).get('/api/enhanced-auth/security-events').set('Cookie', c),
      (c) => request(app).get(`/api/enhanced-auth/user-permissions/${org}`).set('Cookie', c),
      (c) => request(app).post('/api/enhanced-auth/change-password').set('Cookie', c).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD }),
      (c) => request(app).post('/api/enhanced-auth/request-email-verification').set('Cookie', c).send({}),
      (c) => request(app).post('/api/enhanced-auth/assign-role').set('Cookie', c).send({ targetUserId: b.id, newRole: 'coach', organizationId: org }),
    ];
    for (const call of calls) expect((await call(await fresh())).status).toBe(401);
  });
});

describe('access changes revoke before they write', () => {
  const roleOf = async (userId: string, orgId: string) =>
    (await db.select({ role: userOrganizations.role }).from(userOrganizations)
      .where(sql`${userOrganizations.userId} = ${userId} and ${userOrganizations.organizationId} = ${orgId}`))[0]?.role;
  const setup = async (tag: string) => {
    const org = await mkOrg(tag);
    const orgAdmin = await mkUser(`${tag}admin`);
    const b = await mkUser(`${tag}member`);
    await join(orgAdmin.id, org, 'org_admin');
    await join(b.id, org, 'athlete');
    return { org, orgAdmin, b, adminSession: await login(orgAdmin), cookie: await login(b) };
  };

  it('role change: if revoking fails nothing changes (500)', async () => {
    const { org, b, adminSession, cookie } = await setup('ordrole');
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      expect((await request(app).put(`/api/organizations/${org}/users/${b.id}/role`).set('Cookie', adminSession).send({ role: 'coach' })).status).toBe(500);
    } finally { revoke.mockRestore(); }
    expect(await roleOf(b.id, org)).toBe('athlete');
    expect((await me(cookie)).status).toBe(200);
  });

  it('role change: if the write fails after revoking, the user is only signed out', async () => {
    const { org, b, adminSession, cookie } = await setup('ordrolew');
    const write = vi.spyOn(storage, 'updateUserOrganizationRole').mockRejectedValueOnce(new Error('write failed'));
    try {
      expect((await request(app).put(`/api/organizations/${org}/users/${b.id}/role`).set('Cookie', adminSession).send({ role: 'coach' })).status).toBe(500);
    } finally { write.mockRestore(); }
    expect(await roleOf(b.id, org)).toBe('athlete');
    expect((await me(cookie)).status).toBe(401);
  });

  it('RoleManager.assignRole: if revoking fails the role is unchanged', async () => {
    const { org, orgAdmin, b } = await setup('ordrm');
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      expect((await RoleManager.assignRole(orgAdmin.id, b.id, 'coach' as any, org, '127.0.0.1')).success).toBe(false);
    } finally { revoke.mockRestore(); }
    expect(await roleOf(b.id, org)).toBe('athlete');
  });

  it('membership removal: if revoking fails the member stays (500)', async () => {
    const { org, b, adminSession, cookie } = await setup('ordrmv');
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      expect((await request(app).delete(`/api/organizations/${org}/users/${b.id}`).set('Cookie', adminSession)).status).toBe(500);
    } finally { revoke.mockRestore(); }
    expect(await roleOf(b.id, org)).toBe('athlete');
    expect((await me(cookie)).status).toBe(200);
  });

  it('membership removal: if the write fails after revoking, the user is only signed out', async () => {
    const { org, b, adminSession, cookie } = await setup('ordrmvw');
    const write = vi.spyOn(storage, 'removeUserFromOrganization').mockRejectedValueOnce(new Error('write failed'));
    try {
      expect((await request(app).delete(`/api/organizations/${org}/users/${b.id}`).set('Cookie', adminSession)).status).toBe(500);
    } finally { write.mockRestore(); }
    expect(await roleOf(b.id, org)).toBe('athlete');
    expect((await me(cookie)).status).toBe(401);
  });

  it('removing the last org admin is refused and does not sign them out', async () => {
    const org = await mkOrg('lastadmin');
    const onlyAdmin = await mkUser('lastadminonly');
    await join(onlyAdmin.id, org, 'org_admin');
    const cookie = await login(onlyAdmin);
    const res = await request(app).delete(`/api/organizations/${org}/users/${onlyAdmin.id}`).set('Cookie', await login(siteAdmin));
    expect(res.status).toBe(409);
    expect(await roleOf(onlyAdmin.id, org)).toBe('org_admin');
    expect((await me(cookie)).status).toBe(200);
  });

  it('each access change revokes again after a successful write (closes the window between revoke and write)', async () => {
    // [kind, id]: revokes by user id (revokeSessionsForUsers: each id), writes by their first argument (user or org id)
    const calls: Array<[string, string]> = [];
    const revoke = vi.spyOn(storage, 'revokeAllUserSessions').mockImplementation(async (userId: string) => { calls.push(['revoke', userId]); return 0; });
    const revokeMany = vi.spyOn(storage, 'revokeSessionsForUsers').mockImplementation(async (ids: string[]) => {
      for (const id of ids) calls.push(['revoke', id]);
      return 0;
    });
    const writes = ['updateUserOrganizationRole', 'removeUserFromOrganization', 'deactivateOrganization', 'updateUserRole'] as const;
    const spies = writes.map((name) => {
      const real = (storage[name] as (...args: any[]) => Promise<any>).bind(storage);
      return vi.spyOn(storage, name).mockImplementation((async (...args: any[]) => { calls.push(['write', args[0]]); return real(...args); }) as any);
    });
    try {
      // only the calls about this action's target (ignores stray timers such as zombie-session cleanups)
      const run = async (label: string, targets: string[], action: () => Promise<unknown>) => {
        calls.length = 0;
        await action();
        expect(calls.filter(([, id]) => targets.includes(id)).map(([kind]) => kind), label).toEqual(['revoke', 'write', 'revoke']);
      };
      const a = await setup('twicerole');
      const aAdmin = await login(a.orgAdmin);
      await run('role change', [a.b.id], () => request(app).put(`/api/organizations/${a.org}/users/${a.b.id}/role`).set('Cookie', aAdmin).send({ role: 'coach' }));
      const c = await setup('twicerm');
      await run('assignRole', [c.b.id], () => RoleManager.assignRole(c.orgAdmin.id, c.b.id, 'coach' as any, c.org, '127.0.0.1'));
      const d = await setup('twiceremove');
      const dAdmin = await login(d.orgAdmin);
      await run('membership removal', [d.b.id], () => request(app).delete(`/api/organizations/${d.org}/users/${d.b.id}`).set('Cookie', dAdmin));
      const e = await setup('twicedeact');
      const eAdmin = await login(siteAdmin);
      // the org is the write's target; the member's revokes come before and after it
      const kinds: string[] = [];
      calls.length = 0;
      await request(app).patch(`/api/organizations/${e.org}/status`).set('Cookie', eAdmin).send({ isActive: false });
      for (const [kind, id] of calls) if (id === e.org || id === e.b.id) kinds.push(kind);
      expect(kinds, 'org deactivation').toEqual(['revoke', 'write', 'revoke']);
    } finally {
      for (const spy of [revoke, revokeMany, ...spies]) spy.mockRestore();
    }
  });

  it('a failing revoke AFTER the write does not fail the request: the change and its audit row stay', async () => {
    const audited = async (action: string, resourceId: string) =>
      (await db.select().from(auditLogs).where(sql`${auditLogs.action} = ${action} and ${auditLogs.resourceId} = ${resourceId}`)).length;
    const failSecond = (name: 'revokeAllUserSessions' | 'revokeSessionsForUsers') => {
      const real = (storage[name] as (...args: any[]) => Promise<number>).bind(storage);
      return vi.spyOn(storage, name)
        .mockImplementationOnce(real as any)
        .mockRejectedValueOnce(new Error('post-write revoke failed'));
    };

    const a = await setup('postrole');
    const aAdmin = await login(a.orgAdmin);
    let spy = failSecond('revokeAllUserSessions');
    try {
      expect((await request(app).put(`/api/organizations/${a.org}/users/${a.b.id}/role`).set('Cookie', aAdmin).send({ role: 'coach' })).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
    expect(await roleOf(a.b.id, a.org)).toBe('coach');
    expect(await audited('user_role_updated', a.b.id)).toBe(1);

    const c = await setup('postrm');
    spy = failSecond('revokeAllUserSessions');
    try {
      expect((await RoleManager.assignRole(c.orgAdmin.id, c.b.id, 'coach' as any, c.org, '127.0.0.1')).success).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
    expect(await roleOf(c.b.id, c.org)).toBe('coach');

    const d = await setup('postremove');
    const dAdmin = await login(d.orgAdmin);
    spy = failSecond('revokeAllUserSessions');
    try {
      expect((await request(app).delete(`/api/organizations/${d.org}/users/${d.b.id}`).set('Cookie', dAdmin)).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
    expect(await roleOf(d.b.id, d.org)).toBeUndefined();

    // An org admin removal: the first revoke runs inside the removal's transaction, so the removed admin is
    // signed out even when the post-write revoke fails
    const f = await setup('postadmin');
    const fSecondAdmin = await mkUser('postadmin2');
    await join(fSecondAdmin.id, f.org, 'org_admin');
    const fCookie = await login(fSecondAdmin);
    const fActor = await login(f.orgAdmin);
    spy = failSecond('revokeAllUserSessions');
    try {
      expect((await request(app).delete(`/api/organizations/${f.org}/users/${fSecondAdmin.id}`).set('Cookie', fActor)).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
    expect(await roleOf(fSecondAdmin.id, f.org)).toBeUndefined();
    expect((await me(fCookie)).status).toBe(401);

    const e = await setup('postdeact');
    const eAdmin = await login(siteAdmin);
    const spyMany = failSecond('revokeSessionsForUsers');
    try {
      expect((await request(app).patch(`/api/organizations/${e.org}/status`).set('Cookie', eAdmin).send({ isActive: false })).status).toBe(200);
      expect(spyMany).toHaveBeenCalledTimes(2);
    } finally { spyMany.mockRestore(); }
    const [row] = await db.select({ isActive: organizations.isActive }).from(organizations).where(eq(organizations.id, e.org));
    expect(row.isActive).toBe(false);
    expect(await audited('organization_deactivated', e.org)).toBe(1);
  });

  it('removing one of two org admins revokes inside the removal; a concurrent second removal is refused without signing out', async () => {
    const org = await mkOrg('twoadmins');
    const a1 = await mkUser('twoadmins1');
    const a2 = await mkUser('twoadmins2');
    await join(a1.id, org, 'org_admin');
    await join(a2.id, org, 'org_admin');
    const c1 = await login(a1);
    const c2 = await login(a2);
    const actor = await login(siteAdmin);
    const [r1, r2] = await Promise.all([
      request(app).delete(`/api/organizations/${org}/users/${a1.id}`).set('Cookie', actor),
      request(app).delete(`/api/organizations/${org}/users/${a2.id}`).set('Cookie', actor),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const removed = r1.status === 200 ? { cookie: c1, id: a1.id } : { cookie: c2, id: a2.id };
    const kept = r1.status === 200 ? { cookie: c2, id: a2.id } : { cookie: c1, id: a1.id };
    expect(await roleOf(removed.id, org)).toBeUndefined();
    expect(await roleOf(kept.id, org)).toBe('org_admin');
    expect((await me(removed.cookie)).status).toBe(401);
    expect((await me(kept.cookie)).status).toBe(200);
  });

  it('organization deactivation: if revoking fails the organization stays active (500)', async () => {
    const { org, cookie } = await setup('orddeact');
    const revoke = vi.spyOn(storage, 'revokeSessionsForUsers').mockRejectedValueOnce(new Error('revoke failed'));
    try {
      expect((await request(app).patch(`/api/organizations/${org}/status`).set('Cookie', await login(siteAdmin)).send({ isActive: false })).status).toBe(500);
    } finally { revoke.mockRestore(); }
    const [row] = await db.select({ isActive: organizations.isActive }).from(organizations).where(eq(organizations.id, org));
    expect(row.isActive).toBe(true);
    expect((await me(cookie)).status).toBe(200);
  });
});

describe('routes that read the session without requireAuth run the live check', () => {
  it('COPPA data export: a deactivated admin\'s session counts as anonymous', async () => {
    const admin2 = await mkUser('expadmin', { isSiteAdmin: true });
    const athlete = await mkUser('expathlete');
    const cookie = await login(admin2);
    await db.update(users).set({ isActive: false }).where(eq(users.id, admin2.id));
    const res = await request(app).post('/api/coppa/data-export/request').set('Cookie', cookie).send({ athleteUserId: athlete.id, requestedByEmail: 'parent@example.com' });
    // the anonymous path needs a consent id and parent email
    expect(res.status).toBe(400);
  });

  it('COPPA data deletion: a deactivated admin\'s session counts as anonymous', async () => {
    const admin2 = await mkUser('deladmin', { isSiteAdmin: true });
    const athlete = await mkUser('delathlete');
    const cookie = await login(admin2);
    await db.update(users).set({ isActive: false }).where(eq(users.id, admin2.id));
    const res = await request(app).post('/api/coppa/data-deletion/request').set('Cookie', cookie).send({ athleteUserId: athlete.id, requestedByEmail: 'parent@example.com' });
    expect(res.status).toBe(401);
    expect(await db.select().from(dataDeletionRequests).where(eq(dataDeletionRequests.athleteUserId, athlete.id))).toEqual([]);
  });

  it('verify-email: a session whose password changed since login is no identity proof', async () => {
    const b = await mkUser('vemail');
    const cookie = await login(b);
    await db.update(users).set({ passwordChangedAt: new Date(Date.now() + 1000) }).where(eq(users.id, b.id));
    const { token } = await storage.createEmailVerificationToken(b.id, b.emails![0]);
    const res = await request(app).post('/api/enhanced-auth/verify-email').set('Cookie', cookie).send({ token });
    expect(res.body.success).toBe(true);
    const [row] = await db.select({ proof: emailVerificationTokens.identityProofAt }).from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.userId, b.id));
    expect(row.proof).toBeNull();
  });

  it('verify-email: a live session of the account owner is an identity proof (control)', async () => {
    const b = await mkUser('vemailok');
    const cookie = await login(b);
    const { token } = await storage.createEmailVerificationToken(b.id, b.emails![0]);
    await request(app).post('/api/enhanced-auth/verify-email').set('Cookie', cookie).send({ token });
    const [row] = await db.select({ proof: emailVerificationTokens.identityProofAt }).from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.userId, b.id));
    expect(row.proof).not.toBeNull();
  });

  it('invitation accept: a stale session of the invited account is not its signed-in owner', async () => {
    const org = await mkOrg('invstale');
    const inviter = await mkUser('invstaleadmin');
    await join(inviter.id, org, 'org_admin');
    const b = await mkUser('invstaleb');
    const invite = async () => (await storage.createInvitation({
      email: b.emails![0], firstName: 'Test', lastName: 'B', organizationId: org, role: 'athlete',
      invitedBy: inviter.id, expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    } as any)).token;
    const body = { firstName: 'Test', lastName: 'B', username: `${PREFIX}x${uid()}`, password: PASSWORD, legalAcceptedAt: new Date().toISOString(), birthDate: '1990-01-01' };

    const stale = await login(b);
    await db.update(users).set({ passwordChangedAt: new Date(Date.now() + 1000) }).where(eq(users.id, b.id));
    const refused = await request(app).post(`/api/invitations/${await invite()}/accept`).set('Cookie', stale).send(body);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(userOrganizations).where(sql`${userOrganizations.userId} = ${b.id} and ${userOrganizations.organizationId} = ${org}`)).toEqual([]);

    await db.update(users).set({ passwordChangedAt: null }).where(eq(users.id, b.id));
    const live = await login(b);
    const accepted = await request(app).post(`/api/invitations/${await invite()}/accept`).set('Cookie', live).send(body);
    expect(accepted.status).toBe(200);
  });
});

describe('verifyLiveSession and parallel requests', () => {
  it('a session rejected only for a newer password is not destroyed; an inactive one is', async () => {
    const b = await mkUser('nodestroy');
    const cookie = await login(b);
    await db.update(users).set({ passwordChangedAt: new Date(Date.now() + 1000) }).where(eq(users.id, b.id));
    expect((await authed(cookie, b.id)).status).toBe(401);
    expect(await db.select().from(sessions).where(eq(sessions.sid, sidOf(cookie)))).toHaveLength(1);

    const c = await mkUser('yesdestroy');
    const cookieC = await login(c);
    await db.update(users).set({ isActive: false }).where(eq(users.id, c.id));
    expect((await authed(cookieC, c.id)).status).toBe(401);
    expect(await db.select().from(sessions).where(eq(sessions.sid, sidOf(cookieC)))).toEqual([]);
  });
});
