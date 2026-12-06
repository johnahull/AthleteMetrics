/**
 * Integration tests for the batch form of GET /api/analytics/benchmark-tiers (`metrics=A,B,C`, optional
 * `organizationId`), used by the athlete dashboard standing line.
 *
 * Creates its own site_metrics rows (the CI database has only the default seed) and custom tier / average rows.
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  organizations,
  users,
  userOrganizations,
  measurements,
  customBenchmarks,
  organizationBenchmarks,
  siteMetrics,
} from '@shared/schema';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TbbPass123!';
const suffix = Date.now().toString(36).toUpperCase();
const HI = `TBB_HI_${suffix}`; // higher is better, tiers in both orgs
const LO = `TBB_LO_${suffix}`; // lower is better, tiers in the alpha org
const AV = `TBB_AV_${suffix}`; // lower is better, a single age-group Average row only

let app: Express;
let orgAlpha: any;
let orgZulu: any;
let orgOther: any;
let athlete: any;
let otherAthlete: any;
let coachBoth: any;
let coachAlpha: any;
let athleteCookie: string;
let coachBothCookie: string;
let coachAlphaCookie: string;
// Two users with a coach role in one org and an athlete role in the other: whichever org the session role comes
// from, one of them has session role 'coach' in the org where they are only an athlete
let dual: any; // coach in Alpha, athlete in Zulu
let dualZ: any; // coach in Zulu, athlete in Alpha
let dualZCookie: string;
let zuluOnly: any;
let adult: any;
let siteAdmin: any;
let orgless: any; // independent athlete, no organization
let orglessCookie: string;
let dualCookie: string;
let adultCookie: string;
let siteAdminCookie: string;

async function login(username: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
  return res.headers['set-cookie'][0];
}

async function makeUser(name: string, extra: Record<string, unknown> = {}) {
  const [u] = await db.insert(users).values({
    username: `tbb_${name}_${suffix}`.toLowerCase(),
    emails: [`tbb_${name}_${suffix}@test.com`.toLowerCase()],
    password: await bcrypt.hash(PASSWORD, 4),
    firstName: 'Tbb',
    lastName: name,
    fullName: `Tbb ${name}`,
    ...extra,
  } as any).returning();
  return u;
}

/** Custom tier group (or single rows) for one org and metric, enabled for that org. */
async function addRows(org: any, metricCode: string, rows: Array<Record<string, unknown>>, firstOrder: number) {
  const inserted = await db.insert(customBenchmarks).values(
    rows.map((r) => ({ organizationId: org.id, metricCode, name: `${metricCode} ${r.tierName}`, isActive: true, ...r })) as any,
  ).returning();
  await db.insert(organizationBenchmarks).values(
    inserted.map((b, i) => ({
      organizationId: org.id,
      benchmarkId: b.id,
      benchmarkType: 'custom',
      isEnabled: true,
      displayOrder: firstOrder + i,
    })),
  );
}

function rangeTiers(tiers: Array<[string, number, string, string]>) {
  const tierGroupId = randomUUID();
  return tiers.map(([tierName, tierOrder, minValue, maxValue]) => ({
    tierName, tierOrder, minValue, maxValue, tierGroupId, comparisonOperator: 'range', tierColor: 'blue',
  }));
}

function m(org: any, metric: string, date: string, value: string, isVerified = true) {
  return { userId: athlete.id, submittedBy: coachBoth.id, organizationId: org.id, metric, date, value, isVerified, age: 12, units: 'x' };
}

const get = (cookie: string, query: Record<string, string>) =>
  request(app).get('/api/analytics/benchmark-tiers').query(query).set('Cookie', cookie);

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  await db.insert(siteMetrics).values([
    { code: HI, label: 'TBB hi', unit: 'in', metricType: 'higher_is_better' },
    { code: LO, label: 'TBB lo', unit: 's', metricType: 'lower_is_better' },
    { code: AV, label: 'TBB av', unit: 's', metricType: 'lower_is_better' },
  ] as any);

  // Zulu is inserted (and joined) first, so only an ORDER BY makes Alpha the default
  [orgZulu] = await db.insert(organizations).values({ name: `TBB-Zulu ${suffix}`, isActive: true }).returning();
  [orgAlpha] = await db.insert(organizations).values({ name: `TBB-Alpha ${suffix}`, isActive: true }).returning();
  [orgOther] = await db.insert(organizations).values({ name: `TBB-Other ${suffix}`, isActive: true }).returning();

  // Under 14 now and 12 on the AV test date; female soccer player for the age-group Average row
  athlete = await makeUser('athlete', { birthDate: '2013-06-01', gender: 'Female', sports: ['Soccer'] });
  otherAthlete = await makeUser('other');
  coachBoth = await makeUser('coachboth');
  coachAlpha = await makeUser('coachalpha');
  // athlete-role users need a birth date, or the profile-incomplete guard answers 403 before the route
  dual = await makeUser('dual', { birthDate: '2000-01-01' });
  dualZ = await makeUser('dualz', { birthDate: '2000-01-01' });
  zuluOnly = await makeUser('zuluonly', { birthDate: '2000-01-01' });
  adult = await makeUser('adult', { birthDate: '2000-01-01' });
  siteAdmin = await makeUser('siteadmin', { isSiteAdmin: true });
  orgless = await makeUser('orgless', { birthDate: '2000-01-01' });

  await db.insert(userOrganizations).values([
    { userId: athlete.id, organizationId: orgZulu.id, role: 'athlete' },
    { userId: athlete.id, organizationId: orgAlpha.id, role: 'athlete' },
    { userId: otherAthlete.id, organizationId: orgAlpha.id, role: 'athlete' },
    { userId: coachBoth.id, organizationId: orgZulu.id, role: 'coach' },
    { userId: coachBoth.id, organizationId: orgAlpha.id, role: 'coach' },
    { userId: coachAlpha.id, organizationId: orgAlpha.id, role: 'coach' },
    { userId: dual.id, organizationId: orgAlpha.id, role: 'coach' },
    { userId: dual.id, organizationId: orgZulu.id, role: 'athlete' },
    { userId: dualZ.id, organizationId: orgZulu.id, role: 'coach' },
    { userId: dualZ.id, organizationId: orgAlpha.id, role: 'athlete' },
    { userId: zuluOnly.id, organizationId: orgZulu.id, role: 'athlete' },
    { userId: adult.id, organizationId: orgAlpha.id, role: 'athlete' },
  ]);

  await addRows(orgAlpha, HI, rangeTiers([['Elite', 1, '30', '50'], ['Good', 2, '25', '30'], ['Developing', 3, '0', '25']]), 1);
  await addRows(orgAlpha, LO, rangeTiers([['Elite', 1, '0', '4.5'], ['Good', 2, '4.5', '5.0'], ['Developing', 3, '5.0', '9']]), 10);
  await addRows(orgAlpha, AV, [{
    tierName: 'HS Average', comparisonOperator: 'lte', benchmarkValue: '3.5',
    gender: 'Female', sport: 'SOCCER', level: 'HS', ageMin: 11, ageMax: 13,
  }], 20);
  await addRows(orgZulu, HI, rangeTiers([['Pro', 1, '40', '60'], ['Club', 2, '20', '40'], ['Starter', 3, '0', '20']]), 1);

  await db.insert(measurements).values([
    m(orgAlpha, HI, '2025-01-15', '24'),
    m(orgAlpha, HI, '2025-03-15', '27.5'),
    m(orgAlpha, HI, '2025-04-01', '35', false), // unverified: ignored
    m(orgAlpha, LO, '2025-02-02', '4.8'),
    m(orgAlpha, LO, '2025-02-09', '5.1'),
    m(orgAlpha, AV, '2025-09-01', '3.4'),
    m(orgZulu, HI, '2025-05-01', '33'),
    { ...m(orgAlpha, HI, '2025-03-15', '27.5'), userId: adult.id },
  ] as any);

  athleteCookie = await login(athlete.username);
  coachBothCookie = await login(coachBoth.username);
  coachAlphaCookie = await login(coachAlpha.username);
  dualCookie = await login(dual.username);
  dualZCookie = await login(dualZ.username);
  adultCookie = await login(adult.username);
  siteAdminCookie = await login(siteAdmin.username);
  orglessCookie = await login(orgless.username);
});

afterAll(async () => {
  await purgeTestRows({
    userIds: [athlete?.id, otherAthlete?.id, coachBoth?.id, coachAlpha?.id, dual?.id, dualZ?.id, zuluOnly?.id, adult?.id, siteAdmin?.id, orgless?.id],
    orgIds: [orgAlpha?.id, orgZulu?.id, orgOther?.id],
  });
  // custom_benchmarks and organization_benchmarks cascade with the organizations; benchmarks also cascade with the metric
  await db.delete(siteMetrics).where(inArray(siteMetrics.code, [HI, LO, AV]));
});

describe('GET /api/analytics/benchmark-tiers?metrics=', () => {
  it('returns the same comparison per code as the single-metric form, plus boundary and best result', async () => {
    const batch = await get(coachBothCookie, { athleteId: athlete.id, metrics: `${HI},${LO},${HI}` });
    expect(batch.status).toBe(200);
    expect(Object.keys(batch.body.comparisons).sort()).toEqual([HI, LO].sort());

    for (const code of [HI, LO]) {
      const single = await get(coachBothCookie, { athleteId: athlete.id, metric: code });
      expect(single.status).toBe(200);
      expect(Object.keys(single.body)).toEqual(['comparison']);
      expect(batch.body.comparisons[code].comparison).toEqual(single.body.comparison);
    }

    const hi = batch.body.comparisons[HI];
    expect(hi.comparison.tierName).toBe('Good'); // 27.5 verified; the unverified 35 is ignored
    expect(hi.bestValue).toBe(27.5);
    expect(hi.bestDate).toBe('2025-03-15');
    expect(hi.nextTierBoundary).toBe(30);

    const lo = batch.body.comparisons[LO];
    expect(lo.comparison.tierName).toBe('Good');
    expect(lo.bestValue).toBe(4.8);
    expect(lo.bestDate).toBe('2025-02-02');
    expect(lo.nextTierBoundary).toBe(4.5);
  });

  it('uses the organization named first for an athlete in two organizations, and the requested one when given', async () => {
    const byDefault = await get(coachBothCookie, { athleteId: athlete.id, metrics: HI });
    expect(byDefault.status).toBe(200);
    expect(byDefault.body.comparisons[HI].comparison.tierName).toBe('Good'); // Alpha

    const zulu = await get(coachBothCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgZulu.id });
    expect(zulu.status).toBe(200);
    expect(zulu.body.comparisons[HI].comparison.tierName).toBe('Club');
    expect(zulu.body.comparisons[HI].bestValue).toBe(33);
    expect(zulu.body.comparisons[HI].nextTierBoundary).toBe(40);
  });

  it('returns averageComparison for an age-group Average row and nulls when there is no data', async () => {
    const res = await get(coachBothCookie, { athleteId: athlete.id, metrics: `${AV},FLY10_TIME` });
    expect(res.status).toBe(200);
    expect(res.body.comparisons[AV]).toMatchObject({
      comparison: null,
      nextTierBoundary: null,
      bestValue: 3.4,
      bestDate: '2025-09-01',
      averageComparison: { status: 'at_or_better', averageValue: 3.5 },
    });
    expect(res.body.comparisons.FLY10_TIME).toEqual({
      comparison: null, nextTierBoundary: null, bestValue: null, bestDate: null, averageComparison: null,
    });
  });

  it('403 when the athlete is not a member of the requested organization', async () => {
    const res = await get(athleteCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgOther.id });
    expect(res.status).toBe(403);
  });

  it('403 when the requester is not a member of the requested organization', async () => {
    const res = await get(coachAlphaCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgZulu.id });
    expect(res.status).toBe(403);
  });

  it("403 for another athlete's data", async () => {
    const res = await get(athleteCookie, { athleteId: otherAthlete.id, metrics: HI });
    expect(res.status).toBe(403);
  });

  it('400 when both metric and metrics are sent: one form per request', async () => {
    const res = await get(athleteCookie, { athleteId: athlete.id, metric: 'FLY10_TIME', metrics: 'FLY10_TIME' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/either metric or metrics/i);
  });

  it('400 above 30 codes and for an empty list', async () => {
    const codes = Array.from({ length: 31 }, (_, i) => `CODE_${i}`).join(',');
    expect((await get(athleteCookie, { athleteId: athlete.id, metrics: codes })).status).toBe(400);
    expect((await get(athleteCookie, { athleteId: athlete.id, metrics: ' , ' })).status).toBe(400);
  });

  it('400 for a repeated metrics parameter, asking for one comma-separated list', async () => {
    const res = await request(app)
      .get(`/api/analytics/benchmark-tiers?athleteId=${athlete.id}&metrics=${HI}&metrics=${LO}`)
      .set('Cookie', athleteCookie);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('metrics must be one comma-separated list of 1 to 30 metric codes');
  });

  describe('independent athlete with no organization', () => {
    it('200 with no comparison reading their own standing (both forms)', async () => {
      const single = await get(orglessCookie, { athleteId: orgless.id, metric: HI });
      expect(single.status).toBe(200);
      expect(single.body).toEqual({ comparison: null });
      const batch = await get(orglessCookie, { athleteId: orgless.id, metrics: `${HI},${LO}` });
      expect(batch.status).toBe(200);
      expect(batch.body.comparisons[HI].comparison).toBeNull();
      expect(batch.body.comparisons[LO].comparison).toBeNull();
    });

    it("403 reading another athlete's standing", async () => {
      expect((await get(orglessCookie, { athleteId: athlete.id, metrics: HI })).status).toBe(403);
      expect((await get(orglessCookie, { athleteId: athlete.id, metric: HI })).status).toBe(403);
    });

    it('403 when asking for an organization they are not a member of', async () => {
      expect((await get(orglessCookie, { athleteId: orgless.id, metric: HI, organizationId: orgAlpha.id })).status).toBe(403);
    });
  });

  describe('role in the resolved organization, not the session role', () => {
    it('403: coach elsewhere, athlete here, reading a teammate in this organization (both forms)', async () => {
      expect((await get(dualCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgZulu.id })).status).toBe(403);
      expect((await get(dualCookie, { athleteId: athlete.id, metric: HI, organizationId: orgZulu.id })).status).toBe(403);
      expect((await get(dualZCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgAlpha.id })).status).toBe(403);
      expect((await get(dualZCookie, { athleteId: athlete.id, metric: HI, organizationId: orgAlpha.id })).status).toBe(403);
    });

    it('403 by default when the only shared organization is one where the requester is an athlete', async () => {
      expect((await get(dualCookie, { athleteId: zuluOnly.id, metrics: HI })).status).toBe(403);
      expect((await get(dualCookie, { athleteId: zuluOnly.id, metric: HI })).status).toBe(403);
    });

    it('200: the same user as coach in Alpha reads an Alpha athlete', async () => {
      const res = await get(dualCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgAlpha.id });
      expect(res.status).toBe(200);
      expect(res.body.comparisons[HI].comparison.tierName).toBe('Good');
      const byDefault = await get(dualCookie, { athleteId: athlete.id, metric: HI });
      expect(byDefault.status).toBe(200);
      expect(byDefault.body.comparison.tierName).toBe('Good');

      const zulu = await get(dualZCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgZulu.id });
      expect(zulu.status).toBe(200);
      expect(zulu.body.comparisons[HI].comparison.tierName).toBe('Club');
      // Default: the first organization by name where the requester may read (Zulu, not Alpha)
      const zuluByDefault = await get(dualZCookie, { athleteId: athlete.id, metric: HI });
      expect(zuluByDefault.status).toBe(200);
      expect(zuluByDefault.body.comparison.tierName).toBe('Club');
    });

    it('200: site admin', async () => {
      const res = await get(siteAdminCookie, { athleteId: athlete.id, metrics: HI, organizationId: orgZulu.id });
      expect(res.status).toBe(200);
      expect(res.body.comparisons[HI].comparison.tierName).toBe('Club');
    });

    it('200: an athlete reading their own standing (14+ gets tiers)', async () => {
      const res = await get(adultCookie, { athleteId: adult.id, metrics: HI });
      expect(res.status).toBe(200);
      expect(res.body.comparisons[HI].comparison.tierName).toBe('Good');
      expect(res.body.comparisons[HI].nextTierBoundary).toBe(30);
    });
  });

  describe('under 14 reading their own standing', () => {
    it('gets no tier comparison or boundary, but the average, best value and date', async () => {
      const res = await get(athleteCookie, { athleteId: athlete.id, metrics: `${HI},${AV}` });
      expect(res.status).toBe(200);
      expect(res.body.comparisons[HI]).toEqual({
        comparison: null, nextTierBoundary: null, bestValue: 27.5, bestDate: '2025-03-15', averageComparison: null,
      });
      expect(res.body.comparisons[AV]).toMatchObject({
        comparison: null, nextTierBoundary: null, bestValue: 3.4, averageComparison: { status: 'at_or_better', averageValue: 3.5 },
      });
      const single = await get(athleteCookie, { athleteId: athlete.id, metric: HI });
      expect(single.body).toEqual({ comparison: null });
    });

    it('a coach viewing the same athlete still gets the tiers', async () => {
      const res = await get(coachBothCookie, { athleteId: athlete.id, metrics: HI });
      expect(res.body.comparisons[HI].comparison.tierName).toBe('Good');
      expect(res.body.comparisons[HI].nextTierBoundary).toBe(30);
    });
  });

  it('400 for a repeated metric parameter', async () => {
    const res = await request(app)
      .get(`/api/analytics/benchmark-tiers?athleteId=${athlete.id}&metric=${HI}&metric=${LO}`)
      .set('Cookie', athleteCookie);
    expect(res.status).toBe(400);
  });
});
