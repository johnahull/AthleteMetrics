/**
 * Regressions: duplicate team / benchmark names answer 409 without database text, and a cancelled
 * invitation cannot be looked up.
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
import bcrypt from 'bcrypt';
import { eq } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { auditLogs, globalAthletes, invitations, organizations, pushSubscriptions, siteBenchmarks, siteMetrics, userOrganizations, users, waiverSubmissions } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { BenchmarkService } from '../../packages/api/services/benchmark-service';
import { PushNotificationService } from '../../packages/api/services/push-notification-service';
import { globalAthleteService } from '../../packages/api/services/global-athlete-service';
import { processJotformWaiver } from '../../packages/api/services/waiver-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestAdmin123!';
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const METRIC = `ERRTEST_${suffix}`;

let app: Express;
let org: any;
let admin: any;
let cookie: string;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  [org] = await db.insert(organizations).values({ name: `errfound Org ${suffix}` } as any).returning();
  [admin] = await db
    .insert(users)
    .values({
      birthDate: '1990-01-01',
      username: `errfound_${suffix}`,
      emails: [`errfound_${suffix}@test.com`],
      password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
      firstName: 'Err',
      lastName: 'Admin',
      fullName: 'Err Admin',
      isSiteAdmin: true,
    } as any)
    .returning();
  await db.insert(siteMetrics).values({ code: METRIC, label: 'Err test', unit: 's' } as any);
  const login = await request(app).post('/api/auth/login').send({ username: admin.username, password: PASSWORD });
  expect(login.status).toBe(200);
  cookie = login.headers['set-cookie'][0];
});

afterAll(async () => {
  await db.delete(siteBenchmarks).where(eq(siteBenchmarks.metricCode, METRIC));
  await db.delete(siteMetrics).where(eq(siteMetrics.code, METRIC));
  await purgeTestRows({ userIds: [admin?.id], orgIds: [org?.id] });
});

const post = (url: string, body: object) => request(app).post(url).set('Cookie', cookie).send(body);

describe('duplicate team name', () => {
  const create = (name: string) => post('/api/teams', { name, organizationId: org.id, level: 'Club' });
  const message = 'A team with this name already exists in this organization';

  it('answers 409 with a safe message on create and update', async () => {
    expect((await create('Alpha')).status).toBe(201);
    const beta = await create('Beta');
    expect(beta.status).toBe(201);

    const dupCreate = await create('Alpha');
    expect(dupCreate.status).toBe(409);
    expect(dupCreate.body).toEqual({ message, errorCode: 'DUPLICATE_TEAM_NAME' });

    const dupUpdate = await request(app).put(`/api/teams/${beta.body.id}`).set('Cookie', cookie).send({ name: 'Alpha' });
    expect(dupUpdate.status).toBe(409);
    expect(dupUpdate.body).toEqual({ message, errorCode: 'DUPLICATE_TEAM_NAME' });
  });

  it('does not return database text for another database error', async () => {
    const team = await create('Gamma');
    // PostgreSQL rejects a NUL byte in text
    const res = await request(app).put(`/api/teams/${team.body.id}`).set('Cookie', cookie).send({ name: 'a\u0000b' });
    expect(res.body).toEqual({ message: 'Failed to update team' });
    const created = await create('a\u0000b');
    expect(created.body).toEqual({ message: 'Failed to create team' });
  });
});

describe('duplicate site benchmark name', () => {
  it('answers 409 on create and rename', async () => {
    const create = (name: string) =>
      post('/api/benchmarks', { metricCode: METRIC, name, benchmarkValue: 1.5, comparisonOperator: 'lte' });
    expect((await create('Alpha')).status).toBe(201);
    const beta = await create('Beta');
    expect(beta.status).toBe(201);

    const message = 'A benchmark with this name already exists for this metric';
    const dup = await create('Alpha');
    expect(dup.status).toBe(409);
    expect(dup.body).toEqual({ message });

    const rename = await request(app).patch(`/api/benchmarks/${beta.body.id}`).set('Cookie', cookie).send({ name: 'Alpha' });
    expect(rename.status).toBe(409);
    expect(rename.body).toEqual({ message });
  });
});

describe('GET /api/invitations/:token', () => {
  it('rejects a cancelled invitation like the accept path', async () => {
    const invitation = await storage.createInvitation({
      email: `errfound_inv_${suffix}@test.com`,
      organizationId: org.id,
      role: 'athlete',
      invitedBy: admin.id,
    } as any);
    expect((await request(app).get(`/api/invitations/${invitation.token}`)).status).toBe(200);

    await db.update(invitations).set({ status: 'cancelled' }).where(eq(invitations.id, invitation.id));
    const res = await request(app).get(`/api/invitations/${invitation.token}`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'This invitation has been cancelled' });
  });
});

describe('invitation expiry', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const daysLeft = (d: Date) => Math.round((new Date(d).getTime() - Date.now()) / DAY);
  const invite = (email: string, extra: object = {}) =>
    storage.createInvitation({ email, organizationId: org.id, role: 'athlete', invitedBy: admin.id, ...extra } as any);

  it('stores the caller expiry, 7 days by default', async () => {
    const custom = await invite(`errfound_exp_${suffix}@test.com`, { expiresAt: new Date(Date.now() + 30 * DAY) });
    expect(daysLeft(custom.expiresAt)).toBe(30);
    expect(daysLeft((await invite(`errfound_def_${suffix}@test.com`)).expiresAt)).toBe(7);
  });

  it('uses INVITATION_EXPIRY_DAYS when inviting an existing athlete', async () => {
    vi.stubEnv('INVITATION_EXPIRY_DAYS', '30');
    const [athlete] = await db
      .insert(users)
      .values({
        birthDate: '1990-01-01',
        username: `errfound_ath_${suffix}`,
        emails: [`errfound_ath_${suffix}@test.com`],
        password: 'x',
        firstName: 'Err',
        lastName: 'Athlete',
        fullName: 'Err Athlete',
      } as any)
      .returning();
    try {
      await db.insert(userOrganizations).values({ userId: athlete.id, organizationId: org.id, role: 'athlete' } as any);
      const res = await post('/api/invitations', { athleteId: athlete.id, organizationId: org.id, role: 'athlete' });
      expect(res.status).toBe(201);
      const [row] = await db.select().from(invitations).where(eq(invitations.playerId, athlete.id));
      expect(daysLeft(row.expiresAt)).toBe(30);
    } finally {
      await purgeTestRows({ userIds: [athlete.id] });
    }
  });

  it('neither finds nor accepts a cancelled invitation', async () => {
    const email = `errfound_can_${suffix}@test.com`;
    const invitation = await invite(email);
    await db.update(invitations).set({ status: 'cancelled' }).where(eq(invitations.id, invitation.id));
    expect(await storage.getInvitation(invitation.token)).toBeUndefined();
    await expect(
      storage.acceptInvitation(invitation.token, {
        email, username: `errfound_can_${suffix}`, password: PASSWORD, firstName: 'Err', lastName: 'Cancelled',
      }),
    ).rejects.toThrow('Invalid or expired invitation');
  });
});

// what drizzle throws: the message is the SQL and its params, the driver error is the cause
const dbError = (code: string, constraint_name: string) =>
  new Error(`Failed query: insert ... params: already exists, not found`, {
    cause: Object.assign(new Error('driver'), { code, constraint_name }),
  });

const insertUser = async (name: string) =>
  (await db
    .insert(users)
    .values({
      birthDate: '1990-01-01',
      username: `${name}_${suffix}`,
      emails: [`${name}_${suffix}@test.com`],
      password: 'x',
      firstName: 'Err',
      lastName: name,
      fullName: `Err ${name}`,
    } as any)
    .returning())[0];

describe('benchmark database errors', () => {
  it('answers 500 without database text', async () => {
    const res = await post('/api/benchmarks', { metricCode: METRIC, name: 'a\u0000b', benchmarkValue: 1.5, comparisonOperator: 'lte' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to create benchmark' });
  });

  it.each([
    ['site_benchmarks_tier_group_order_unique', 409, 'A benchmark tier with this order already exists'],
    ['some_other_unique', 500, 'Failed to create tier group'],
  ])('unique violation of %s answers %i', async (constraint, status, message) => {
    const spy = vi.spyOn(BenchmarkService.prototype, 'createTierGroup').mockRejectedValueOnce(dbError('23505', constraint));
    const res = await post('/api/site-benchmarks/tier-group', {
      metricCode: METRIC,
      name: 'T',
      comparisonOperator: 'lte',
      tiers: [{ tierName: 'A', tierOrder: 1, benchmarkValue: 1 }, { tierName: 'B', tierOrder: 2, benchmarkValue: 2 }],
    });
    spy.mockRestore();
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ message });
  });
});

describe('tier group for a position', () => {
  const tierGroup = (extra: object) => post('/api/site-benchmarks/tier-group', {
    metricCode: METRIC,
    name: `Position ${suffix}`,
    comparisonOperator: 'lte',
    tiers: [{ tierName: 'A', tierOrder: 1, benchmarkValue: 1 }, { tierName: 'B', tierOrder: 2, benchmarkValue: 2 }],
    ...extra,
  });

  it.each([{}, { sport: ' ' }])('answers 400 without a sport (%o)', async (sport) => {
    const res = await tierGroup({ position: 'Forward', ...sport });
    expect(res.status).toBe(400);
  });

  it('saves the sport and position on every tier', async () => {
    const res = await tierGroup({ position: 'Forward', sport: 'SOCCER' });
    expect(res.status).toBe(201);
    expect(res.body.benchmarks.map((b: any) => [b.sport, b.position])).toEqual([['SOCCER', 'Forward'], ['SOCCER', 'Forward']]);
  });
});

describe('invitation errors', () => {
  it('falls back to 7 days when INVITATION_EXPIRY_DAYS is not a number', async () => {
    vi.stubEnv('INVITATION_EXPIRY_DAYS', 'abc');
    const athlete = await insertUser('errfound_nan');
    try {
      await db.insert(userOrganizations).values({ userId: athlete.id, organizationId: org.id, role: 'athlete' } as any);
      const res = await post('/api/invitations', { athleteId: athlete.id, organizationId: org.id, role: 'athlete' });
      expect(res.status).toBe(201);
      const [row] = await db.select().from(invitations).where(eq(invitations.playerId, athlete.id));
      expect(Math.round((row.expiresAt.getTime() - Date.now()) / 86_400_000)).toBe(7);
    } finally {
      vi.unstubAllEnvs();
      await purgeTestRows({ userIds: [athlete.id] });
    }
  });

  it('does not return the error text or stack when a delete fails', async () => {
    const invitation = await storage.createInvitation({
      email: `errfound_del_${suffix}@test.com`, organizationId: org.id, role: 'athlete', invitedBy: admin.id,
    } as any);
    const spy = vi.spyOn(storage, 'deleteInvitation').mockRejectedValueOnce(dbError('08006', ''));
    const res = await request(app).delete(`/api/invitations/${invitation.id}`).set('Cookie', cookie);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to delete invitation' });
  });
});

describe('unique violations are recognised by constraint_name', () => {
  it('push: an endpoint of another user is named as such', async () => {
    const [first, second] = [await insertUser('errfound_push1'), await insertUser('errfound_push2')];
    const service = new PushNotificationService(db);
    const subscription = { endpoint: `https://fcm.googleapis.com/fcm/send/${suffix}`, keys: { p256dh: 'p', auth: 'a' } };
    try {
      await service.subscribe(first.id, subscription);
      await expect(service.subscribe(second.id, subscription)).rejects.toThrow(
        'This device is already registered to a different user',
      );
    } finally {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, subscription.endpoint));
      await purgeTestRows({ userIds: [first.id, second.id] });
    }
  });

  it('waiver: a taken username gets a numeric suffix', async () => {
    const tail = String(Date.now()).slice(-6);
    const submit = (n: number) =>
      processJotformWaiver({
        submissionId: `errfound${n}_${tail}`,
        rawRequest: { athleteEmail: `wv@errfound${n}-${tail}.com`, athleteFirstName: 'Err', athleteLastName: 'Waiver' },
        fullPayload: {},
      });
    const results = [await submit(1), await submit(2)];
    try {
      expect(results.map((r) => r.status)).toEqual(['created', 'created']);
      const [second] = await db.select().from(users).where(eq(users.id, results[1].athleteUserId!));
      expect(second.username).toBe(`wv_${tail}_2`);
    } finally {
      for (const n of [1, 2]) {
        await db.delete(waiverSubmissions).where(eq(waiverSubmissions.submissionId, `errfound${n}_${tail}`));
      }
      // Migration 0196's test re-adds an audit action check that does not list this action
      await db.delete(auditLogs).where(eq(auditLogs.action, 'waiver_submission_received'));
      await purgeTestRows({ userIds: results.map((r) => r.athleteUserId) as string[] });
    }
  });

  it('global athlete: losing the create race links to the winner', async () => {
    const user = await insertUser('errfound_ga');
    const email = user.emails![0];
    const [winner] = await db
      .insert(globalAthletes)
      .values({ verifiedEmails: [email], primaryEmail: email, canonicalFirstName: 'Err', canonicalLastName: 'Ga', canonicalFullName: 'Err Ga' })
      .returning();
    const find = vi.spyOn(globalAthleteService as any, 'findByVerifiedEmail').mockResolvedValueOnce(null);
    // the unique index is in a manual migration, which this database may not have
    const insert = vi.spyOn(db, 'insert').mockImplementationOnce(() => {
      throw dbError('23505', 'global_athletes_primary_email_unique');
    });
    try {
      await globalAthleteService.linkAthleteByEmail(user.id, email);
      expect((await globalAthleteService.getUserGlobalAthleteLink(user.id))?.globalAthleteId).toBe(winner.id);
    } finally {
      find.mockRestore();
      insert.mockRestore();
      await purgeTestRows({ userIds: [user.id] });
      await db.delete(globalAthletes).where(eq(globalAthletes.id, winner.id));
    }
  });
});
