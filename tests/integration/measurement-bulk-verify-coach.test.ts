/**
 * Integration tests: coach review of AI-pushed measurements (AM-FEAT-036, PR 2).
 *
 * Rows an AI agent pushes are unverified with import_source = 'mcp' and trigger no athlete notification. A coach /
 * org admin reviews them: bulk verify now works for writers of each row's own organization (getOrgRole, never the
 * session role), the notification fires once when an 'mcp' row becomes verified, and ?pendingAiEntries=true lists them.
 *
 * Run: npx vitest run --config vitest.integration.config.ts tests/integration/measurement-bulk-verify-coach.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { users, organizations, teams, userTeams } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { measurements } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

const notifyNewMeasurement = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

// The batch limiter allows 10 calls per window; this file makes more
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, BATCH: 1000, HIGH_VOLUME: 1000 } };
});
vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/measurement-notification-service', () => ({ notifyNewMeasurement }));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: { sendEmailVerification: vi.fn().mockResolvedValue(true), sendInvitation: vi.fn().mockResolvedValue(true), sendWelcome: vi.fn().mockResolvedValue(true) },
  EmailService: vi.fn().mockImplementation(function () { return {}; }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'bvc_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');
const ts = Date.now();

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgBTeam: string;
let orgB: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '2008-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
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
/** An unverified row; importSource 'mcp' unless told otherwise */
const mkRow = async (organizationId: string | null, athleteId: string, extra: Record<string, unknown> = {}) =>
  (await db.insert(measurements).values({
    userId: athleteId, submittedBy: u.coach.id, isVerified: false, date: '2026-12-01', age: 18, metric: 'FLY10_TIME',
    value: '1.250', units: 's', organizationId, importSource: 'mcp', notes: `${PREFIX}row`, ...extra,
  } as any).returning())[0];
const stored = async (id: string) => (await db.select().from(measurements).where(eq(measurements.id, id)))[0];
const bulk = async (who: any, ids: string[]) =>
  request(app).post('/api/measurements/bulk-verify').set('Cookie', await as(who)).send({ measurementIds: ids });
const verifyOne = async (who: any, id: string) =>
  request(app).post(`/api/measurements/${id}/verify`).set('Cookie', await as(who));

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  // "a" sorts first: it is the session (primary) organization of `mixed`
  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'orgadmin', 'athlete', 'athlete2', 'athleteA', 'mixed', 'loner']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.athlete2.id, orgB, 'athlete');
  await join(u.athleteA.id, orgA, 'athlete');
  const [team] = await db.insert(teams).values({ name: `${PREFIX}team_${uid()}`, organizationId: orgB, level: 'College' } as any).returning();
  orgBTeam = team.id;
  await db.insert(userTeams).values({ userId: u.athlete.id, teamId: orgBTeam, isActive: true });
  await join(u.mixed.id, orgA, 'athlete'); // athlete in the primary organization ...
  await join(u.mixed.id, orgB, 'coach'); // ... coach in the second
});

beforeEach(() => notifyNewMeasurement.mockClear());

afterAll(async () => {
  await db.delete(measurements).where(inArray(measurements.userId, userIds)).catch(() => {});
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds, teamIds: [orgBTeam] });
});

describe('POST /api/measurements/bulk-verify for coaches and org admins', () => {
  it('a coach verifies rows of their own organization, recorded as the verifier', async () => {
    const a = await mkRow(orgB, u.athlete.id);
    const b = await mkRow(orgB, u.athlete.id, { metric: 'VERTICAL_JUMP', value: '30.0', units: 'in' });
    const res = await bulk(u.coach, [a.id, b.id]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ verified: 2, failed: 0 });
    for (const id of [a.id, b.id]) expect(await stored(id)).toMatchObject({ isVerified: true, verifiedBy: u.coach.id });
  });

  it('an org admin may too', async () => {
    const a = await mkRow(orgB, u.athlete.id);
    expect((await bulk(u.orgadmin, [a.id])).status).toBe(200);
    expect(await stored(a.id)).toMatchObject({ isVerified: true, verifiedBy: u.orgadmin.id });
  });

  it('rows outside the caller\'s writer organizations fail per row with one generic message; the rest still verify', async () => {
    const own = await mkRow(orgB, u.athlete.id);
    const other = await mkRow(orgA, u.athleteA.id);
    const personal = await mkRow(null, u.athlete.id);
    const missing = crypto.randomUUID();
    const res = await bulk(u.coach, [own.id, other.id, personal.id, missing]);
    expect(res.status).toBe(207);
    expect(res.body).toMatchObject({ verified: 1, failed: 3 });
    expect(new Set(res.body.errors.map((e: any) => e.message))).toEqual(new Set(['Measurement not found']));
    expect((await stored(own.id)).isVerified).toBe(true);
    for (const row of [other, personal]) expect((await stored(row.id)).isVerified).toBe(false);
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(1); // rows filtered out run no side effects
  });

  it('the role in the row\'s organization decides, not the session role', async () => {
    const inA = await mkRow(orgA, u.athleteA.id); // mixed is only an athlete here
    const inB = await mkRow(orgB, u.athlete.id); // ... and a coach here
    const res = await bulk(u.mixed, [inA.id, inB.id]);
    expect(res.status).toBe(207);
    expect((await stored(inA.id)).isVerified).toBe(false);
    expect((await stored(inB.id)).isVerified).toBe(true);
  });

  it('athletes and users with no organization get 403 and change nothing', async () => {
    const a = await mkRow(orgB, u.athlete.id);
    expect((await bulk(u.athlete, [a.id])).status).toBe(403);
    expect((await bulk(u.loner, [a.id])).status).toBe(403);
    expect((await stored(a.id)).isVerified).toBe(false);
  });

  it('a site admin still verifies across organizations', async () => {
    const x = await mkRow(orgA, u.athleteA.id);
    const y = await mkRow(orgB, u.athlete.id);
    const res = await bulk(u.siteadmin, [x.id, y.id]);
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(2);
  });

  it('validates the body: empty list, non-uuid, more than 100', async () => {
    expect((await bulk(u.coach, [])).status).toBe(400);
    expect((await bulk(u.coach, ['nope'])).status).toBe(400);
    expect((await bulk(u.coach, Array.from({ length: 101 }, () => crypto.randomUUID()))).status).toBe(400);
  });
});

describe('the athlete is told when an AI-pushed row is verified, once', () => {
  it('bulk verify of mcp rows notifies the athlete; rows from other sources do not', async () => {
    const ai = await mkRow(orgB, u.athlete.id);
    const manual = await mkRow(orgB, u.athlete.id, { importSource: null });
    await bulk(u.coach, [ai.id, manual.id]);
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(1);
    expect(notifyNewMeasurement).toHaveBeenCalledWith(expect.objectContaining({
      measurementId: ai.id, userId: u.athlete.id, submittedBy: u.coach.id, metric: 'FLY10_TIME', organizationId: orgB,
    }));
  });

  it('one bulk verify over two athletes notifies each athlete once; the submitter is whoever recorded the row', async () => {
    const other = await mkRow(orgB, u.athlete2.id, { submittedBy: u.orgadmin.id });
    const two = await mkRow(orgB, u.athlete.id);
    const again = await mkRow(orgB, u.athlete.id, { metric: 'VERTICAL_JUMP', value: '30.0', units: 'in' });
    await bulk(u.coach, [other.id, two.id, again.id]);
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(2);
    const calls = notifyNewMeasurement.mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.userId).sort()).toEqual([u.athlete.id, u.athlete2.id].sort());
    expect(calls.find((c) => c.userId === u.athlete2.id)).toMatchObject({ submittedBy: u.orgadmin.id });
  });

  it('single verify notifies once; verifying again (already verified) does not repeat it', async () => {
    const ai = await mkRow(orgB, u.athlete.id);
    expect((await verifyOne(u.coach, ai.id)).status).toBe(200);
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(1);
    expect((await verifyOne(u.orgadmin, ai.id)).status).toBe(200); // a different verifier: still no second notice
    expect((await bulk(u.coach, [ai.id])).status).toBe(200);
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(1);
  });

  it('a bulk verify sends one notification per athlete, not one per row', async () => {
    const rows = [await mkRow(orgB, u.athlete.id), await mkRow(orgB, u.athlete.id, { metric: 'VERTICAL_JUMP', value: '30.0', units: 'in' }), await mkRow(orgB, u.athlete.id, { metric: 'T_TEST', value: '9.5' })];
    await bulk(u.coach, rows.map((r) => r.id));
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(1);
  });

  it('a bulk verify mixing self-submitted and coach-submitted agent rows still notifies the athlete once', async () => {
    const own = await mkRow(orgB, u.athlete.id, { submittedBy: u.athlete.id });
    const pushed = await mkRow(orgB, u.athlete.id, { metric: 'VERTICAL_JUMP', value: '30.0', units: 'in' });
    await bulk(u.coach, [pushed.id, own.id]); // the self-submitted row is last
    expect(notifyNewMeasurement).toHaveBeenCalledTimes(1);
  });

  it('no notification when the athlete submitted the row themselves', async () => {
    const own = await mkRow(orgB, u.athlete.id, { submittedBy: u.athlete.id });
    await verifyOne(u.coach, own.id);
    expect(notifyNewMeasurement).not.toHaveBeenCalled();
  });
});

describe('GET /api/measurements?pendingAiEntries=true', () => {
  it('needs an organizationId, for site admins too', async () => {
    expect((await request(app).get('/api/measurements?pendingAiEntries=true').set('Cookie', await as(u.siteadmin))).status).toBe(400);
  });

  it('athletes and other non-writers get 403', async () => {
    await mkRow(orgB, u.athlete.id);
    const res = await request(app).get(`/api/measurements?organizationId=${orgB}&pendingAiEntries=true`).set('Cookie', await as(u.athlete));
    expect(res.status).toBe(403);
  });

  const list = async (who: any, query: string) =>
    request(app).get(`/api/measurements?${query}`).set('Cookie', await as(who));

  it('returns only unverified mcp rows of the chosen organization', async () => {
    const pending = await mkRow(orgB, u.athlete.id, { notes: `${PREFIX}pending` });
    const verifiedAi = await mkRow(orgB, u.athlete.id, { isVerified: true, verifiedBy: u.coach.id });
    const manual = await mkRow(orgB, u.athlete.id, { importSource: null });
    const otherOrg = await mkRow(orgA, u.athleteA.id);
    const res = await list(u.coach, `organizationId=${orgB}&pendingAiEntries=true`);
    expect(res.status).toBe(200);
    const ids = res.body.map((m: any) => m.id);
    expect(ids).toContain(pending.id);
    for (const row of [verifiedAi, manual, otherOrg]) expect(ids).not.toContain(row.id);
    expect(res.body.every((m: any) => m.isVerified === false && m.importSource === 'mcp')).toBe(true);
  });

  it('a coach cannot list another organization\'s pending rows', async () => {
    expect((await list(u.coach, `organizationId=${orgA}&pendingAiEntries=true`)).status).toBe(403);
  });

  it('rejects a non-boolean value', async () => {
    expect((await list(u.coach, `organizationId=${orgB}&pendingAiEntries=maybe`)).status).toBe(400);
  });
});
