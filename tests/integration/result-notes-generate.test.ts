/**
 * Integration tests: AI drafts of result notes (AM-FEAT-033 PR 3). The provider is mocked.
 *
 * POST /api/reports/:id/result-notes/generate: writer in the REPORT's organization only, everyone else 404; eval
 * rows 400; AI off 403; minor without parental AI consent 403. Returns drafts and saves nothing.
 *
 * Run: npm run test:run -- tests/integration/result-notes-generate.test.ts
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
import { eq, inArray, like } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { reports, reportBenchmarks, measurements, siteMetrics } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: { sendReportSharedNotification: vi.fn().mockResolvedValue(true), sendEmailVerification: vi.fn().mockResolvedValue(true) },
  EmailService: vi.fn().mockImplementation(function () { return {}; }),
}));

// The AI limiter (10 per window) is not under test here and this file makes more calls than that
vi.mock('express-rate-limit', async (importOriginal) => {
  const real = await importOriginal<typeof import('express-rate-limit')>();
  const passThrough = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...real, default: passThrough, rateLimit: passThrough };
});

const generateResultNotes = vi.fn();
vi.mock('../../packages/api/services/ai-insights-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../packages/api/services/ai-insights-service')>()),
  generateResultNotes: (...args: unknown[]) => generateResultNotes(...args),
  isModelAvailable: () => ({ available: true, provider: 'test', envVar: 'TEST' }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'rsg_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
const u: Record<string, any> = {};
let adminOnly: any;
const createdMetrics: string[] = [];

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '2000-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const login = async (username: string) => {
  const res = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed (${res.status})`);
  return res.headers['set-cookie'][0] as string;
};
// FLY10_TIME 1.2 s against a 1.5 s benchmark (lower is better): well past one typical error, so the band is "ahead"
const mkReport = async (organizationId: string, reportType = 'individual', athleteId = u.athlete.id) => {
  const benchmark = 1.5;
  const [r] = await db.insert(reports).values({
    name: `${PREFIX}report_${uid()}`, organizationId, createdBy: u.coach.id, reportType,
    config: { athleteId, timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME', 'WEIGHT_LBS'] },
  } as any).returning();
  await db.insert(reportBenchmarks).values({
    reportId: r.id, metricCode: 'FLY10_TIME', name: 'Target', benchmarkValue: String(benchmark), comparisonOperator: 'lte',
  } as any);
  return r;
};
const gen = async (who: any, id: string) =>
  request(app).post(`/api/reports/${id}/result-notes/generate`).set('Cookie', await login(who.username)).send({});
const stored = async (id: string) => (await db.select().from(reports).where(eq(reports.id, id)))[0].resultNotes;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  await registerRoutes(app);

  const ts = Date.now();
  const mkOrg = async (label: string) =>
    (await db.insert(organizations).values({ name: `${PREFIX}${label}_${ts}`, isActive: true, aiEnabled: true, aiEnabledBySiteAdmin: true } as any).returning({ id: organizations.id }))[0].id;
  orgA = await mkOrg('a_org'); // sorts first: the session (primary) organization of "mixed"
  orgB = await mkOrg('b_org');
  orgIds.push(orgA, orgB);
  for (const tag of ['coach', 'orgadmin', 'athlete', 'otherCoach', 'mixed']) u[tag] = await mkUser(tag);
  u.kid = await mkUser('kid', { isMinor: true, coppaStatus: 'pending_consent', birthDate: '2018-01-01' });
  await join(u.kid.id, orgB, 'athlete');
  // Not flagged a minor, but consent is unresolved: canAccessAI is false and the route must still refuse
  u.pending = await mkUser('pending', { isMinor: false, coppaStatus: 'pending_consent' });
  await join(u.pending.id, orgB, 'athlete');
  // Default coppaStatus (not_applicable), no birth date or year: age unknown, so AI stays off
  u.noDob = await mkUser('nodob', { birthDate: null });
  await join(u.noDob.id, orgB, 'athlete');
  adminOnly = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.otherCoach.id, orgA, 'coach');
  await join(u.mixed.id, orgA, 'coach'); // coach in the primary org ...
  await join(u.mixed.id, orgB, 'athlete'); // ... but only an athlete in the report org

  // The CI database has no seeded metrics: create the ones this file needs
  const inserted = await db.insert(siteMetrics).values([
    { code: 'FLY10_TIME', label: '10-Yard Fly', unit: 's', metricType: 'lower_is_better' },
    { code: 'WEIGHT_LBS', label: 'Weight', unit: 'lbs', metricType: 'tracking' },
  ] as any).onConflictDoNothing().returning({ code: siteMetrics.code });
  createdMetrics.push(...inserted.map((m) => m.code));
  // WEIGHT_LBS has a result but no status: it must never reach the generator
  await db.insert(measurements).values([
    { metric: 'FLY10_TIME', value: '1.200', units: 's' },
    { metric: 'WEIGHT_LBS', value: '150.000', units: 'lbs' },
  ].map((m) => ({
    userId: u.athlete.id, submittedBy: u.coach.id, date: '2024-03-15', age: 24, organizationId: orgB, isVerified: true, ...m,
  })) as any);
});

afterAll(async () => {
  await db.delete(reports).where(like(reports.name, `${PREFIX}%`)).catch(() => {});
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
  if (createdMetrics.length) await db.delete(siteMetrics).where(inArray(siteMetrics.code, createdMetrics)).catch(() => {});
});

// The route shares the AI limiter (10 per window): keep this file at 9 requests
describe('POST /api/reports/:id/result-notes/generate', () => {
  it('a writer gets the drafts, only metrics with a status reach the generator, coach notes do not, and nothing is saved', async () => {
    generateResultNotes.mockReset().mockResolvedValue({ FLY10_TIME: 'Top speed is a strength we keep building.' });
    const r = await mkReport(orgB);
    await db.update(reports).set({ coachNotes: { whatISaw: 'secret', restriction: { area: 'knee' } } } as any).where(eq(reports.id, r.id));
    const res = await gen(u.coach, r.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ drafts: { FLY10_TIME: 'Top speed is a strength we keep building.' } });
    expect(generateResultNotes.mock.calls.at(-1)![2]).toEqual({ FLY10_TIME: 'ahead' });
    expect(generateResultNotes.mock.calls.at(-1)![1].coachNotes).toBeUndefined();
    expect(await stored(r.id)).toBeNull();
  });

  it('a site admin is a writer too', async () => {
    generateResultNotes.mockReset().mockResolvedValue({});
    expect((await gen(adminOnly, (await mkReport(orgB)).id)).status).toBe(200);
  });

  it('404 for the athlete, another org coach and a coach-in-primary-org who is only an athlete here; the generator is not called', async () => {
    generateResultNotes.mockReset();
    const r = await mkReport(orgB);
    for (const who of [u.athlete, u.otherCoach, u.mixed]) expect((await gen(who, r.id)).status).toBe(404);
    expect(generateResultNotes).not.toHaveBeenCalled();
  });

  it('eval rows: 404 for a non-writer, 400 for a writer', async () => {
    generateResultNotes.mockReset();
    const r = await mkReport(orgB, 'eval');
    expect((await gen(u.otherCoach, r.id)).status).toBe(404);
    expect((await gen(u.coach, r.id)).status).toBe(400);
    expect(generateResultNotes).not.toHaveBeenCalled();
  });

  it('403 when AI is off for the organization', async () => {
    generateResultNotes.mockReset();
    const r = await mkReport(orgB);
    await db.update(organizations).set({ aiEnabled: false }).where(eq(organizations.id, orgB));
    try {
      expect((await gen(u.coach, r.id)).status).toBe(403);
    } finally {
      await db.update(organizations).set({ aiEnabled: true }).where(eq(organizations.id, orgB));
    }
    expect(generateResultNotes).not.toHaveBeenCalled();
  });

  it('403 ai_consent_required for a minor without parental AI consent (fail closed)', async () => {
    generateResultNotes.mockReset();
    const r = await mkReport(orgB, 'individual', u.kid.id);
    const res = await gen(u.coach, r.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ai_consent_required');
    expect(generateResultNotes).not.toHaveBeenCalled();
  });

  it('403 ai_consent_required when canAccessAI is false even if the athlete is not flagged a minor', async () => {
    generateResultNotes.mockReset();
    const r = await mkReport(orgB, 'individual', u.pending.id);
    const res = await gen(u.coach, r.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ai_consent_required');
    expect(generateResultNotes).not.toHaveBeenCalled();
  });

  it('403 ai_consent_required for an athlete with no birth date and the default coppaStatus', async () => {
    generateResultNotes.mockReset();
    const r = await mkReport(orgB, 'individual', u.noDob.id);
    const res = await gen(u.coach, r.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ai_consent_required');
    expect(res.body.reason).toBe('minor_without_ai_consent');
    expect(generateResultNotes).not.toHaveBeenCalled();
  });

  it('a generator failure is a generic 500 and saves nothing', async () => {
    generateResultNotes.mockReset().mockRejectedValue(new Error('boom secret'));
    const r = await mkReport(orgB);
    const res = await gen(u.coach, r.id);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expect(await stored(r.id)).toBeNull();
  });
});
