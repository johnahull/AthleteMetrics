/**
 * Organization analytics count only the measurements recorded in that organization (measurements.organization_id),
 * not everything its athletes did elsewhere. A row without an organization belongs to no organization view.
 * An athlete's view of their own data stays cross-organization.
 *
 * Two athletes of organization A; `shared` is also in organization B, with faster times there and a still faster
 * personal row without an organization. The metric is created here (the CI database has no seeded metrics).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.BYPASS_ANALYTICS_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { inArray } from 'drizzle-orm';

// The session is faked: skip the per-request user re-check (auth/live-session.ts)
vi.mock('../../packages/api/auth/live-session', () => ({ verifyLiveSession: async () => true }));

import { db } from '../../packages/api/db';
import { customBenchmarks, measurements, organizationBenchmarks, organizationMetrics, organizations, siteMetrics, teams, userOrganizations, users, userTeams } from '@shared/schema';
import { AnalyticsService } from '../../packages/api/services/analytics-service';
import { BenchmarkAnalyticsService } from '../../packages/api/services/benchmark-analytics-service';
import { registerAnalyticsRoutes } from '../../packages/api/routes/analytics-routes';
import { registerBenchmarkRoutes } from '../../packages/api/routes/benchmark-routes';
import { registerDashboardTrendsRoutes } from '../../packages/api/routes/dashboard-trends';
import { purgeTestRows } from '../helpers/purge-test-rows';

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const METRIC = `ORGSCOPE_${suffix}`.toUpperCase();
const DECLINE = `ORGSCOPE_D_${suffix}`.toUpperCase();
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

describe('organization analytics count only the organization\'s own rows', () => {
  const service = new AnalyticsService();
  let orgA: string;
  let orgB: string;
  let teamA: string;
  let shared: string;
  let onlyA: string;
  let coach: string;
  let mixed: string; // coach in A, athlete in B
  let coachBoth: string;
  let siteAdmin: string;
  let sessionUser: any = null;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: sessionUser } as any;
    next();
  });
  registerAnalyticsRoutes(app);
  registerDashboardTrendsRoutes(app);
  registerBenchmarkRoutes(app);

  const addRow = (userId: string, organizationId: string | null, value: number, date: string, metric = METRIC, teamId: string | null = null, isVerified = true) =>
    db.insert(measurements).values({
      userId, submittedBy: userId, organizationId, teamId, date, age: 17, metric, value: value.toFixed(2), units: 's', isVerified,
    } as any);

  const advanced = async (userId: string, body: Record<string, unknown>) => {
    sessionUser = { id: userId, isSiteAdmin: false };
    const res = await request(app).post('/api/analytics/dashboard').send({
      filters: { organizationId: orgA },
      metrics: { primary: METRIC, additional: [] },
      timeframe: { type: 'best', period: 'all_time' },
      ...body,
    });
    expect(res.status).toBe(200);
    const best = Object.fromEntries(res.body.data.map((d: any) => [d.athleteId, d.value]));
    return { best, available: res.body.metricsAvailability[METRIC] };
  };

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await db.insert(siteMetrics).values([METRIC, DECLINE].map((code) => (
      { code, label: code, unit: 's', metricType: 'lower_is_better' }
    )) as any);
    const orgs = await db.insert(organizations).values([{ name: `OrgScope A ${suffix}` }, { name: `OrgScope B ${suffix}` }]).returning();
    [orgA, orgB] = orgs.map((o) => o.id);
    const [tA, tB] = await db.insert(teams).values([
      { organizationId: orgA, name: `OrgScope TA ${suffix}` }, { organizationId: orgB, name: `OrgScope TB ${suffix}` },
    ]).returning();
    teamA = tA.id;
    await db.insert(organizationMetrics).values({ organizationId: orgA, metricCode: METRIC, isEnabled: true } as any);
    const people = await db.insert(users).values(['shared', 'onlya', 'coach', 'mixed', 'coachboth', 'siteadmin'].map((name) => ({
      username: `orgscope_${name}_${suffix}`, emails: [`orgscope_${name}_${suffix}@test.com`],
      firstName: 'Scope', lastName: name, fullName: `Scope ${name}`, birthDate: '2008-01-01', birthYear: 2008,
    })) as any).returning();
    [shared, onlyA, coach, mixed, coachBoth, siteAdmin] = people.map((u) => u.id);
    await db.insert(userOrganizations).values([
      { userId: shared, organizationId: orgA, role: 'athlete' }, { userId: shared, organizationId: orgB, role: 'athlete' },
      { userId: onlyA, organizationId: orgA, role: 'athlete' }, { userId: coach, organizationId: orgA, role: 'coach' },
      { userId: mixed, organizationId: orgA, role: 'coach' }, { userId: mixed, organizationId: orgB, role: 'athlete' },
      { userId: coachBoth, organizationId: orgA, role: 'coach' }, { userId: coachBoth, organizationId: orgB, role: 'coach' },
    ]);
    await db.insert(userTeams).values([
      { userId: shared, teamId: teamA }, { userId: shared, teamId: tB.id }, { userId: onlyA, teamId: teamA },
    ]);

    await addRow(shared, orgA, 5.0, daysAgo(20), METRIC, teamA);
    await addRow(shared, orgA, 4.8, daysAgo(18), METRIC, teamA);
    await addRow(shared, orgB, 4.0, daysAgo(5), METRIC, tB.id);
    await addRow(shared, null, 3.5, daysAgo(2), METRIC, teamA); // no organization, although it names A's team
    await addRow(shared, orgA, 3.0, daysAgo(17), METRIC, teamA, false); // not verified
    await addRow(onlyA, orgA, 4.5, daysAgo(3), METRIC, teamA);
    // A decline that happened only in B
    for (const [i, value] of [5, 5, 5, 7, 7, 7].entries()) await addRow(shared, orgB, value, daysAgo(50 - i), DECLINE);
  });

  afterAll(async () => {
    await db.delete(organizationBenchmarks).where(inArray(organizationBenchmarks.organizationId, [orgA, orgB]));
    await db.delete(customBenchmarks).where(inArray(customBenchmarks.organizationId, [orgA, orgB]));
    await purgeTestRows({ userIds: [shared, onlyA, coach, mixed, coachBoth, siteAdmin], orgIds: [orgA, orgB] });
    await db.delete(siteMetrics).where(inArray(siteMetrics.code, [METRIC, DECLINE]));
  });

  it('dashboard best comes from the organization\'s rows', async () => {
    const stats: any = await service.getDashboardStats(orgA);
    expect(stats[`best${METRIC}Last30Days`]).toEqual({ value: 4.5, userName: 'Scope onlya' });
    const own: any = await service.getDashboardStats(orgA, { teamId: teamA, athleteId: shared });
    expect(own[`best${METRIC}Last30Days`].value).toBe(4.8);
  });

  it('weekly performance trends use the organization\'s rows', async () => {
    const trends = await service.getPerformanceTrends(orgA, new Date(daysAgo(60)), [METRIC]);
    expect(Math.min(...trends.metrics[METRIC].filter((v): v is number => v !== null))).toBe(4.5);
  });

  it('leaderboard ranks the organization\'s rows, and the personal best is the best there', async () => {
    const { rankings } = await service.getLeaderboard(orgA, METRIC);
    expect(rankings.map((r) => [r.athleteId, r.value, r.isPersonalBest])).toEqual([[onlyA, 4.5, true], [shared, 4.8, true]]);
  });

  it('most improved compares the organization\'s rows only', async () => {
    const { improvements } = await service.getMostImproved(orgA, METRIC);
    expect(improvements).toHaveLength(1);
    expect(improvements[0]).toMatchObject({ athleteId: shared, previousValue: 5, currentValue: 4.8, measurementCount: 2, hasPersonalBest: true });
    expect(improvements[0].teamId).toBe(teamA);
  });

  it('at-risk ignores a decline elsewhere, and tests elsewhere do not count as activity', async () => {
    const inA = await service.getAtRiskAthletes(orgA);
    expect(inA.declining).toEqual([]);
    expect(inA.inactive.map((i) => [i.athleteId, i.lastMeasurementDate])).toEqual([[shared, daysAgo(18)]]);
    expect(inA.inactive[0].teamId).toBe(teamA);
    const inB = await service.getAtRiskAthletes(orgB);
    expect(inB.declining.map((d) => d.metric)).toEqual([DECLINE]);
    expect(inB.inactive).toEqual([]);
  });

  it('dashboard trends count the organization\'s rows', async () => {
    sessionUser = { id: coach, isSiteAdmin: false };
    const res = await request(app).get('/api/dashboard/trends').query({ organizationId: orgA });
    expect(res.status).toBe(200);
    expect(res.body.measurements).toMatchObject({ current: 3, previous: 0, total: 3 });
  });

  it('team stats leave out a row of the team without an organization', async () => {
    const [stats] = await service.getTeamStats(orgA);
    expect(stats.latestTest).toBe(daysAgo(3));
  });

  it('chart data and metric counts use the organization\'s rows, once each for a member of two organizations', async () => {
    const group = await advanced(coach, { analysisType: 'intra_group' });
    expect(group).toEqual({ best: { [shared]: 4.8, [onlyA]: 4.5 }, available: 3 });
    // A coach looking at one athlete gets the organization's view too
    const single = await advanced(coach, { analysisType: 'individual', athleteId: shared });
    expect(single.best[shared]).toBe(4.8);
  });

  it('an athlete\'s own individual analysis stays cross-organization, and holds only their own rows', async () => {
    const own = await advanced(shared, { analysisType: 'individual', athleteId: shared });
    expect(own).toEqual({ best: { [shared]: 3.5 }, available: 4 });
    // Naming another athlete does not open that athlete's rows
    const other = await advanced(onlyA, { analysisType: 'individual', athleteId: shared });
    expect(other.best).toEqual({ [onlyA]: 4.5 });
  });

  it('benchmark analytics use the organization\'s rows', async () => {
    const benchmarks = new BenchmarkAnalyticsService();
    const addBenchmark = async (metricCode: string, benchmarkValue: string) => {
      const [{ id }] = await db.insert(customBenchmarks).values({
        organizationId: orgA, name: `OrgScope ${metricCode}`, metricCode, benchmarkValue, comparisonOperator: 'lte',
      }).returning();
      await db.insert(organizationBenchmarks).values({ organizationId: orgA, benchmarkId: id, benchmarkType: 'custom', isEnabled: true });
      return id;
    };
    // `shared` beats 4.2 only in B and without an organization, and has the decline metric only in B
    const target = await addBenchmark(METRIC, '4.2');
    const elsewhere = await addBenchmark(DECLINE, '10');

    const aggregation = await benchmarks.getTeamBenchmarkAggregation(orgA);
    expect(aggregation.find((b) => b.benchmarkId === target)).toMatchObject({ applicableAthletes: 2, athletesMet: 0, athletesNoData: 0 });
    expect(aggregation.find((b) => b.benchmarkId === elsewhere)).toMatchObject({ athletesMet: 0, athletesNoData: 2 });

    const status = async (id: string, which: 'met' | 'unmet' | 'no_data') =>
      (await benchmarks.getAthletesByBenchmarkStatus(orgA, id, which)).sort();
    expect(await status(target, 'met')).toEqual([]);
    expect(await status(target, 'unmet')).toEqual([shared, onlyA].sort());
    expect(await status(elsewhere, 'no_data')).toEqual([shared, onlyA].sort());

    const { snapshots } = await benchmarks.getBenchmarkProgressOverTime(orgA, target, { interval: 'day' });
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.map((s) => s.athletesMet).filter(Boolean)).toEqual([]);
  });

  it.each(['athletes', 'users'])('%s stats count the organizations where the caller coaches the athlete; the athlete and a site admin see all', async (path) => {
    const count = async (id: string, extra: Record<string, unknown> = {}) => {
      sessionUser = { id, isSiteAdmin: false, ...extra };
      const res = await request(app).get(`/api/analytics/${path}/${shared}/stats`);
      expect(res.status).toBe(200);
      return res.body.measurementCount;
    };
    // `shared` has 2 verified rows in A, 7 in B and 1 without an organization
    expect(await count(coach)).toBe(2);
    expect(await count(mixed, { role: 'org_admin' })).toBe(2); // the session role does not count
    expect(await count(coachBoth)).toBe(9);
    expect(await count(shared)).toBe(10);
    expect(await count(siteAdmin, { isSiteAdmin: true })).toBe(10);

    sessionUser = { id: onlyA, isSiteAdmin: false, role: 'coach' };
    expect((await request(app).get(`/api/analytics/${path}/${shared}/stats`)).status).toBe(403);
  });

  it('benchmark status uses the organization\'s rows, except for the athlete themself', async () => {
    const [{ id }] = await db.insert(customBenchmarks).values({
      organizationId: orgA, name: `OrgScope status ${suffix}`, metricCode: METRIC, benchmarkValue: '4.2', comparisonOperator: 'lte',
    }).returning();
    await db.insert(organizationBenchmarks).values({ organizationId: orgA, benchmarkId: id, benchmarkType: 'custom', isEnabled: true });
    const status = async (userId: string, isSiteAdmin = false) => {
      sessionUser = { id: userId, isSiteAdmin };
      const res = await request(app).get(`/api/organizations/${orgA}/athletes/${shared}/benchmark-status`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const { athleteValue, isMet } = res.body.find((b: any) => b.benchmarkId === id);
      return { athleteValue, isMet };
    };
    expect(await status(coach)).toEqual({ athleteValue: 4.8, isMet: false });
    expect(await status(siteAdmin, true)).toEqual({ athleteValue: 4.8, isMet: false });
    expect(await status(shared)).toEqual({ athleteValue: 3.5, isMet: true });
  });
});
