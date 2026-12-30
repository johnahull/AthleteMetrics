/**
 * Exact answers (status and message) to bad filters on the analytics, benchmark analytics and dashboard trend routes,
 * which share their query parsing.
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

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

// Lift the analytics limiter so the whole file fits in one window
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, ANALYTICS: 1000 } };
});

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import { customBenchmarks, organizationBenchmarks, organizations, teams, userOrganizations, users, userTeams } from '@shared/schema';
import { eq } from 'drizzle-orm';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestCoach123!';
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const PREFIX = 'afilter';
const MISSING = '00000000-0000-4000-8000-000000000000';

let app: Express;
let orgA: any;
let orgB: any;
let teamA: any;
let teamB: any;
let benchmark: any;
const people: Record<string, any> = {};
const cookies: Record<string, string> = {};

const get = (who: string, url: string, query: Record<string, string> = {}) =>
  request(app).get(url).query(query).set('Cookie', cookies[who]);
async function answer(who: string, url: string, query: Record<string, string> = {}): Promise<[number, string]> {
  const res = await get(who, url, query);
  return [res.status, res.body.message];
}

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);

  [orgA] = await db.insert(organizations).values({ name: `${PREFIX} A ${suffix}`, isActive: true }).returning();
  [orgB] = await db.insert(organizations).values({ name: `${PREFIX} B ${suffix}`, isActive: true }).returning();
  const password = await bcrypt.hash(PASSWORD, 4);
  for (const who of ['coach', 'athlete', 'other', 'nobody', 'siteAdmin']) {
    const username = `${PREFIX}_${who}_${suffix}`;
    [people[who]] = await db.insert(users).values({
      birthDate: '1990-01-01', username, emails: [`${username}@test.com`], password,
      firstName: who, lastName: 'Filter', fullName: `${who} Filter`, isSiteAdmin: who === 'siteAdmin', isEmailVerified: true,
    } as any).returning();
  }
  await db.insert(userOrganizations).values([
    { userId: people.coach.id, organizationId: orgA.id, role: 'coach' },
    { userId: people.athlete.id, organizationId: orgA.id, role: 'athlete' },
    { userId: people.other.id, organizationId: orgB.id, role: 'athlete' },
  ] as any);
  [teamA] = await db.insert(teams).values({ name: `${PREFIX} A ${suffix}`, organizationId: orgA.id, level: 'Club' } as any).returning();
  [teamB] = await db.insert(teams).values({ name: `${PREFIX} B ${suffix}`, organizationId: orgB.id, level: 'Club' } as any).returning();
  await db.insert(userTeams).values([
    { userId: people.athlete.id, teamId: teamA.id, isActive: true },
    { userId: people.other.id, teamId: teamB.id, isActive: true },
  ] as any);
  [benchmark] = await db.insert(customBenchmarks).values({
    organizationId: orgA.id, name: `${PREFIX} ${suffix}`, metricCode: 'VERTICAL_JUMP', operator: 'gte', value: '20',
    unit: 'in', createdBy: people.coach.id,
  } as any).returning();
  await db.insert(organizationBenchmarks).values({ organizationId: orgA.id, benchmarkId: benchmark.id, benchmarkType: 'custom', isEnabled: true } as any);

  for (const who of Object.keys(people)) {
    const res = await request(app).post('/api/auth/login').send({ username: people[who].username, password: PASSWORD });
    expect(res.status).toBe(200);
    cookies[who] = res.headers['set-cookie'][0];
  }
}, 60000);

afterAll(async () => {
  await db.delete(organizationBenchmarks).where(eq(organizationBenchmarks.organizationId, orgA.id));
  await db.delete(customBenchmarks).where(eq(customBenchmarks.organizationId, orgA.id));
  await purgeTestRows({ orgIds: [orgA.id, orgB.id], userIds: Object.values(people).map((p) => p.id) });
});

const M = { metric: 'VERTICAL_JUMP' };
const BENCH = '/api/analytics/benchmarks';

describe('organization of the request', () => {
  const routes = (): Array<[string, Record<string, string>]> => [
    ['/api/analytics/teams/stats', {}],
    ['/api/analytics/performance-trends', { dateFrom: '2026-01-01' }],
    ['/api/analytics/leaderboard', M],
    ['/api/analytics/most-improved', M],
    ['/api/analytics/at-risk', {}],
    [`${BENCH}/aggregation`, {}],
    [`${BENCH}/for-metric/VERTICAL_JUMP`, {}],
    [`${BENCH}/${benchmark.id}/progress`, {}],
    [`${BENCH}/${benchmark.id}/athletes`, { status: 'met' }],
  ];

  it('is the first one of the caller when none is named, and required otherwise', async () => {
    for (const [url, query] of routes()) {
      expect([url, (await get('coach', url, query)).status]).toEqual([url, 200]);
      expect(await answer('nobody', url, query)).toEqual([400, 'organizationId is required - no organization membership']);
      expect(await answer('siteAdmin', url, query)).toEqual([400, 'organizationId is required']);
      expect((await answer('coach', url, { ...query, organizationId: orgB.id }))[0]).toBe(403);
    }
  });
});

describe('team and athlete filter', () => {
  it.each([
    ['/api/analytics/dashboard', {}],
    ['/api/analytics/performance-trends', { dateFrom: '2026-01-01' }],
  ] as Array<[string, Record<string, string>]>)('%s', async (url, query) => {
    const ask = (extra: Record<string, string>) => answer('coach', url, { ...query, ...extra });
    expect(await ask({ teamId: 'x' })).toEqual([400, 'Invalid teamId format']);
    expect(await ask({ teamId: teamA.id, athleteId: 'x' })).toEqual([400, 'Invalid athleteId format']);
    expect(await ask({ athleteId: people.athlete.id })).toEqual([400, 'athleteId requires teamId to be specified']);
    expect(await ask({ teamId: teamA.id, athleteId: people.other.id })).toEqual([403, 'Access denied - athlete does not belong to organization']);
    expect((await ask({ teamId: teamA.id, athleteId: people.athlete.id }))[0]).toBe(200);
  });

  it('needs an organization for an athlete on the site admin dashboard', async () => {
    expect(await answer('siteAdmin', '/api/analytics/dashboard', { teamId: teamA.id, athleteId: people.athlete.id }))
      .toEqual([400, 'organizationId is required when filtering by athleteId']);
  });

  it('dashboard trends', async () => {
    const ask = (extra: Record<string, string>) => answer('coach', '/api/dashboard/trends', { organizationId: orgA.id, ...extra });
    expect(await ask({ organizationId: 'x' })).toEqual([400, 'Invalid organizationId format']);
    expect(await ask({ teamId: 'x' })).toEqual([400, 'Invalid teamId format']);
    expect(await ask({ athleteId: 'x' })).toEqual([400, 'Invalid athleteId format']);
    expect(await ask({ athleteId: people.other.id })).toEqual([403, 'Access denied - athlete does not belong to organization']);
    expect((await ask({ athleteId: people.athlete.id }))[0]).toBe(200);
  });
});

describe('rankings', () => {
  it.each(['leaderboard', 'most-improved'])('%s', async (name) => {
    const ask = (query: Record<string, string>) => answer('coach', `/api/analytics/${name}`, query);
    expect(await ask({})).toEqual([400, 'metric parameter is required']);
    for (const limit of ['0', '101', 'x']) {
      expect(await ask({ ...M, limit, teamId: 'x' })).toEqual([400, 'limit must be a number between 1 and 100']);
    }
    expect(await ask({ ...M, teamId: 'x', timeframe: 'x' })).toEqual([400, 'Invalid teamId format']);
    expect(await ask({ ...M, timeframe: 'x' })).toEqual([400, 'Invalid timeframe. Must be one of: 7d, 30d, 90d, 180d, 1y, ytd, all, custom']);
    expect(await ask({ ...M, timeframe: 'custom', dateFrom: '2026-01-01' })).toEqual([400, 'dateFrom and dateTo are required when timeframe=custom']);
    expect(await ask({ ...M, timeframe: 'custom', dateFrom: '2026-01-01', dateTo: 'x' })).toEqual([400, 'Invalid date format. Use ISO 8601 date format (YYYY-MM-DD)']);
    for (const ok of [{ timeframe: 'all' }, { timeframe: '30d' }, { limit: '100' }, { timeframe: 'custom', dateFrom: '2026-01-02', dateTo: '2026-01-01' }]) {
      expect((await ask({ ...M, ...ok } as Record<string, string>))[0]).toBe(200);
    }
  });

  it('at-risk', async () => {
    expect(await answer('coach', '/api/analytics/at-risk', { teamId: 'x' })).toEqual([400, 'Invalid teamId format']);
  });
});

describe('benchmark cohorts', () => {
  const routes = (): Array<[string, Record<string, string>]> => [
    [`${BENCH}/aggregation`, {}],
    [`${BENCH}/${benchmark.id}/progress`, {}],
    [`${BENCH}/${benchmark.id}/athletes`, { status: 'met' }],
  ];

  it('checks teams and genders', async () => {
    for (const [url, query] of routes()) {
      const ask = (extra: Record<string, string>) => answer('coach', url, { ...query, ...extra });
      expect(await ask({ teamIds: `${teamA.id},x`, genders: 'x' })).toEqual([400, 'Invalid team IDs format. All IDs must be valid UUIDs.']);
      expect(await ask({ teamIds: Array(51).fill(MISSING).join(',') })).toEqual([400, 'Too many team IDs. Maximum allowed is 50.']);
      expect((await ask({ teamIds: teamB.id }))[0]).toBe(403);
      expect((await get('siteAdmin', url, { ...query, organizationId: orgA.id, teamIds: teamB.id })).status).toBe(200);
      expect(await ask({ genders: 'x', birthYearFrom: 'x' })).toEqual([400, expect.stringMatching(/^Invalid gender values\. Must be one of: /)]);
      expect((await ask({ genders: 'Male, x', teamIds: ` ${teamA.id} ,` }))[0]).toBe(200);
      expect((await ask({ teamIds: `${teamA.id},${teamA.id}` }))[0]).toBe(200);
    }
  });

  it('checks birth years', async () => {
    const year = new Date().getFullYear();
    for (const [url, query] of [routes()[0], routes()[2]]) {
      const ask = (extra: Record<string, string>) => answer('coach', url, { ...query, ...extra });
      expect(await ask({ birthYearFrom: 'x' })).toEqual([400, 'birthYearFrom must be a valid number']);
      expect(await ask({ birthYearFrom: '1', birthYearTo: 'x' })).toEqual([400, 'birthYearTo must be a valid number']);
      for (const extra of [{ birthYearFrom: '1800' }, { birthYearTo: '3000' }]) {
        expect(await ask(extra as Record<string, string>)).toEqual([400, `Birth year must be between ${year - 100} and ${year + 10}`]);
      }
      expect(await ask({ birthYearFrom: '2010', birthYearTo: '2009' })).toEqual([400, 'birthYearFrom must be less than or equal to birthYearTo']);
      expect((await ask({ birthYearFrom: '2009', birthYearTo: '2010' }))[0]).toBe(200);
    }
  });
});
