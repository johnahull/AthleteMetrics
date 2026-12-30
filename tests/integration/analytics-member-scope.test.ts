/**
 * Organization-wide analytics are for coaches and org admins of that organization. An athlete gets only their own
 * data from the analytics chart endpoint; other members get nothing.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { storage } from '../../packages/api/storage';
import { db } from '../../packages/api/db';
import { measurements, parentAthleteLinks, userOrganizations, type Organization, type User } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestPass123!';
const ts = Date.now();

describe('analytics endpoints are scoped by the caller role', () => {
  let app: express.Express;
  let org: Organization;
  let otherOrg: Organization;
  let dual: User;
  let dualAgent: ReturnType<typeof request.agent>;
  const agents: Record<'parent' | 'guest' | 'non-member', ReturnType<typeof request.agent>> = {} as any;
  const users: User[] = [];
  let athlete: User;
  let teammate: User;
  let coachAgent: ReturnType<typeof request.agent>;
  let athleteAgent: ReturnType<typeof request.agent>;

  async function member(role: 'coach' | 'athlete' | null, key: string, orgId = org.id) {
    const user = await storage.createUser({
      birthDate: '1990-01-01',
      username: `anscope${key}${ts}`,
      password: PASSWORD,
      emails: [`anscope${key}${ts}@test.com`],
      firstName: 'Scope',
      lastName: key,
    });
    if (role) await storage.addUserToOrganization(user.id, orgId, role);
    users.push(user);
    return user;
  }

  async function agentFor(user: User) {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ username: user.username, password: PASSWORD }).expect(200);
    return agent;
  }

  const measure = (user: User, organizationId: string, submittedBy: string, metric: string, value: string, date = '2026-01-15') =>
    db.insert(measurements).values({
      userId: user.id, submittedBy, organizationId, date, age: 30,
      metric, value, units: metric === 'VERTICAL_JUMP' ? 'in' : 's', isVerified: true,
    } as any);

  const chartRequest = (athleteIds?: string[], organizationId = org.id) => ({
    analysisType: 'intra_group',
    filters: { organizationId, ...(athleteIds ? { athleteIds } : {}) },
    metrics: { primary: 'VERTICAL_JUMP' },
    timeframe: { type: 'best', period: 'all_time' },
  });

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    await registerRoutes(app);

    org = await storage.createOrganization({ name: `Analytics Scope ${ts}`, description: 'x' });
    const coach = await member('coach', 'coach');
    athlete = await member('athlete', 'athlete');
    teammate = await member('athlete', 'teammate');
    otherOrg = await storage.createOrganization({ name: `Analytics Scope Other ${ts}`, description: 'x' });
    dual = await member('athlete', 'dual');
    await storage.addUserToOrganization(dual.id, otherOrg.id, 'coach');
    const outsideAthlete = await member('athlete', 'outside', otherOrg.id);
    for (const [user, jump, dash] of [[athlete, '20.00', '5.00'], [teammate, '30.00', '4.50']] as const) {
      for (const date of ['2026-01-15', '2026-02-15']) {
        await measure(user, org.id, coach.id, 'VERTICAL_JUMP', jump, date);
        await measure(user, org.id, coach.id, 'DASH_40YD', dash, date);
      }
    }
    await measure(dual, org.id, coach.id, 'VERTICAL_JUMP', '25.00');
    await measure(outsideAthlete, otherOrg.id, dual.id, 'VERTICAL_JUMP', '35.00');
    // A parent is linked to their child, not a member; 'guest' rows cannot be made through storage
    const parent = await member(null, 'parent');
    await db.insert(parentAthleteLinks).values({ parentUserId: parent.id, parentEmail: parent.emails![0], athleteUserId: athlete.id, isActive: true });
    const guest = await member(null, 'guest');
    await db.insert(userOrganizations).values({ userId: guest.id, organizationId: org.id, role: 'guest' });
    agents.parent = await agentFor(parent);
    agents.guest = await agentFor(guest);
    agents['non-member'] = await agentFor(await member(null, 'nonmember'));
    dualAgent = await agentFor(dual);
    coachAgent = await agentFor(coach);
    athleteAgent = await agentFor(athlete);
  });

  afterAll(async () => {
    await purgeTestRows({ userIds: users.map((u) => u.id), orgIds: [org?.id, otherOrg?.id] });
  });

  const athletesIn = (body: any) => [...new Set(body.data.map((d: any) => d.athleteId))].sort();

  it('gives a coach every athlete', async () => {
    const res = await coachAgent.post('/api/analytics/dashboard').send(chartRequest()).expect(200);

    expect(athletesIn(res.body)).toEqual([athlete.id, teammate.id, dual.id].sort());
  });

  it('gives an athlete only their own data, whatever they ask for', async () => {
    const res = await athleteAgent.post('/api/analytics/dashboard').send(chartRequest([teammate.id])).expect(200);

    expect(athletesIn(res.body)).toEqual([athlete.id]);
    expect(res.body.statistics.VERTICAL_JUMP.max).toBe(20);
    expect(res.body.metricsAvailability.VERTICAL_JUMP).toBe(2); // their own two test dates
  });

  it.each(['parent', 'guest', 'non-member'] as const)('refuses a %s the chart data', async (key) => {
    await agents[key].post('/api/analytics/dashboard').send(chartRequest()).expect(403);
  });

  it('scopes a user by their role in the requested organization', async () => {
    const asAthlete = await dualAgent.post('/api/analytics/dashboard').send(chartRequest()).expect(200);
    const asCoach = await dualAgent.post('/api/analytics/dashboard').send(chartRequest(undefined, otherOrg.id)).expect(200);

    expect(athletesIn(asAthlete.body)).toEqual([dual.id]);
    expect(asCoach.body.statistics.VERTICAL_JUMP.max).toBe(35);
  });

  it('leaks no other athlete into an athlete\'s trends and multi-metric data', async () => {
    const res = await athleteAgent
      .post('/api/analytics/dashboard')
      .send({
        ...chartRequest(),
        metrics: { primary: 'VERTICAL_JUMP', additional: ['DASH_40YD'] },
        timeframe: { type: 'trends', period: 'all_time' },
      })
      .expect(200);

    for (const series of [res.body.data, res.body.trends, res.body.multiMetric]) {
      expect([...new Set(series.map((d: any) => d.athleteId))]).toEqual([athlete.id]);
    }
    const averages = res.body.trends.flatMap((t: any) => t.data.map((p: any) => [p.value, p.groupAverage]));
    for (const [value, groupAverage] of averages) expect(groupAverage).toBe(value);
  });

  it('still lets an athlete read the benchmarks for a metric', async () => {
    await athleteAgent.get(`/api/analytics/benchmarks/for-metric/VERTICAL_JUMP?organizationId=${org.id}`).expect(200);
  });

  const staffOnly = () => [
    `/api/analytics/dashboard?organizationId=${org.id}`,
    `/api/analytics/teams/stats?organizationId=${org.id}`,
    `/api/analytics/performance-trends?organizationId=${org.id}&dateFrom=2026-01-01`,
    `/api/analytics/benchmarks/aggregation?organizationId=${org.id}`,
    `/api/analytics/benchmarks/${'0'.repeat(8)}-0000-4000-8000-000000000000/progress?organizationId=${org.id}`,
    `/api/analytics/benchmarks/${'0'.repeat(8)}-0000-4000-8000-000000000000/athletes?organizationId=${org.id}`,
  ];

  it('refuses an athlete on every organization-wide read', async () => {
    for (const url of staffOnly()) {
      const res = await athleteAgent.get(url);
      expect([url, res.status]).toEqual([url, 403]);
    }
  });

  it('still lets a coach read them', async () => {
    for (const url of staffOnly().slice(0, 4)) {
      const res = await coachAgent.get(url);
      expect([url, res.status]).toEqual([url, 200]);
    }
  });
});
