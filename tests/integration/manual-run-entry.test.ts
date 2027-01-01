/**
 * Manual run entry: POST /api/measurements/runs and POST /api/events/:eventId/runs store a hand-entered sprint the way
 * device import does (shared runId, gate split marker, worked-out flies), and top speed follows from the fly.
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { and, eq, inArray, sql } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, STANDARD: 10000, MUTATION: 10000 } };
});

import { registerRoutes } from '../../packages/api/routes';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { MeasurementValueValidationError } from '@shared/measurement-value-validation';
import { db } from '../../packages/api/db';
import {
  organizations, users, userOrganizations, teams, userTeams, measurements, events, eventRegistrations, eventMetrics, siteMetrics,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestCoach123!';
const DATE = '2026-04-10';
const tag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

let app: Express;
let orgA: any;
let orgB: any;
let teamA: any;
let coach: any;
let athlete: any;
let other: any;
let coachCookie: string;
let athleteCookie: string;
let speedBefore: typeof siteMetrics.$inferSelect | undefined;
const userIds: string[] = [];
const eventIds: string[] = [];

async function mkUser(name: string) {
  const [u] = await db.insert(users).values({
    username: `mre_${name}_${tag}`,
    emails: [`mre_${name}_${tag}@test.com`],
    password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    firstName: name, lastName: 'Mre', fullName: `${name} Mre`, birthDate: '2008-01-01',
  } as any).returning();
  userIds.push(u.id);
  return u;
}

const login = async (u: any) => {
  const res = await request(app).post('/api/auth/login').send({ username: u.username, password: PASSWORD });
  return res.headers['set-cookie'][0] as string;
};

async function mkEvent(frozen = false) {
  const [e] = await db.insert(events).values({
    name: `MRE ${tag} ${eventIds.length}`, organizationId: orgA.id,
    startDate: new Date(`${DATE}T00:00:00Z`), isFrozen: frozen, createdBy: coach.id,
  } as any).returning();
  eventIds.push(e.id);
  await db.insert(eventMetrics).values({ eventId: e.id, metricCode: 'DASH_40YD', displayOrder: 1 });
  await db.insert(eventRegistrations).values({
    eventId: e.id, userId: athlete.id, userFullNameSnapshot: athlete.fullName, status: 'checked_in',
  } as any);
  return e;
}

const rowsFor = (userId: string) => db.select().from(measurements).where(eq(measurements.userId, userId));
const meta = (r: any) => r.calculationMetadata ?? {};

const dash40 = (over: object = {}) => ({
  runId: randomUUID(), athleteId: athlete.id, date: DATE, drillMetric: 'DASH_40YD', finalTime: 5.1,
  splits: [{ distance: 10, time: 1.75 }, { distance: 20, time: 2.95 }, { distance: 30, time: 4.05 }],
  ...over,
});
const post = (url: string, body: object, cookie = coachCookie) => request(app).post(url).set('Cookie', cookie).send(body);

beforeAll(async () => {
  // Codes a CI database may not have; TOP_SPEED_MPH as migration 0195 leaves it
  await db.execute(sql`
    INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order, decimal_precision)
    VALUES
      ('DASH_40YD', '40 yd', 'Speed', 's', 'lower_is_better', false, true, 900, 3),
      ('DASH_10YD', '10 yd', 'Speed', 's', 'lower_is_better', false, true, 901, 3),
      ('DASH_20YD', '20 yd', 'Speed', 's', 'lower_is_better', false, true, 902, 3),
      ('DASH_30YD', '30 yd', 'Speed', 's', 'lower_is_better', false, true, 903, 3),
      ('FLY10_TIME', 'Fly 10', 'Speed', 's', 'lower_is_better', false, true, 904, 3),
      ('FLY10_TIME_RI10', 'Fly 10 RI10', 'Speed', 's', 'lower_is_better', false, true, 905, 3),
      ('FLY10_TIME_RI30', 'Fly 10 RI30', 'Speed', 's', 'lower_is_better', false, true, 906, 3)
    ON CONFLICT (code) DO NOTHING`);
  // The CI seed has this code without a formula: configure it here and put it back afterwards
  [speedBefore] = await db.select().from(siteMetrics).where(eq(siteMetrics.code, 'TOP_SPEED_MPH'));
  await db.execute(sql`
    INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order,
      decimal_precision, is_derived, formula, dependent_metrics, calculation_config)
    VALUES ('TOP_SPEED_MPH', 'Top speed', 'Speed', 'mph', 'higher_is_better', false, true, 907, 2, true,
      '10/fly10_time*2.045', ARRAY['FLY10_TIME', 'FLY10_TIME_RI30'],
      '{"dateMatchStrategy":"same_date","missingSourceBehavior":"skip","alternativeSources":{"FLY10_TIME":["FLY10_TIME_RI30"]}}'::jsonb)
    ON CONFLICT (code) DO UPDATE SET is_derived = true, formula = EXCLUDED.formula,
      dependent_metrics = EXCLUDED.dependent_metrics, calculation_config = EXCLUDED.calculation_config`);

  app = express();
  app.use(express.json());
  await registerRoutes(app);

  [orgA] = await db.insert(organizations).values({ name: `MRE A ${tag}` }).returning();
  [orgB] = await db.insert(organizations).values({ name: `MRE B ${tag}` }).returning();
  [teamA] = await db.insert(teams).values({ name: `MRE Team ${tag}`, organizationId: orgA.id } as any).returning();
  coach = await mkUser('coach');
  athlete = await mkUser('athlete');
  other = await mkUser('other');
  await db.insert(userOrganizations).values([
    // The coach is an athlete in org B: no rights to write rows there
    { userId: coach.id, organizationId: orgA.id, role: 'coach' },
    { userId: coach.id, organizationId: orgB.id, role: 'athlete' },
    { userId: athlete.id, organizationId: orgA.id, role: 'athlete' },
    { userId: other.id, organizationId: orgB.id, role: 'athlete' },
  ]);
  await db.insert(userTeams).values({
    userId: athlete.id, teamId: teamA.id, joinedAt: new Date('2025-01-01'), isActive: true,
  } as any);
  coachCookie = await login(coach);
  athleteCookie = await login(athlete);
});

beforeEach(async () => {
  await db.delete(measurements).where(inArray(measurements.userId, userIds));
});

afterAll(async () => {
  if (speedBefore) {
    const { isDerived, formula, dependentMetrics, calculationConfig } = speedBefore;
    await db.update(siteMetrics).set({ isDerived, formula, dependentMetrics, calculationConfig })
      .where(eq(siteMetrics.code, 'TOP_SPEED_MPH'));
  }
  await db.delete(eventRegistrations).where(inArray(eventRegistrations.eventId, eventIds));
  await db.delete(eventMetrics).where(inArray(eventMetrics.eventId, eventIds));
  await db.delete(events).where(inArray(events.id, eventIds));
  await purgeTestRows({ userIds, orgIds: [orgA.id, orgB.id] });
});

describe('POST /api/measurements/runs', () => {
  it('saves the drill and splits as one run, works out the flies and gives top speed', async () => {
    const run = dash40();
    const res = await post('/api/measurements/runs', run);
    expect(res.status).toBe(201);

    const rows = await rowsFor(athlete.id);
    const entered = rows.filter((r) => meta(r).runId === run.runId);
    expect(entered.map((r) => r.metric).sort()).toEqual(['DASH_10YD', 'DASH_20YD', 'DASH_30YD', 'DASH_40YD']);
    for (const r of entered) {
      expect(r.isVerified).toBe(true);
      expect(r.organizationId).toBe(orgA.id);
      expect(r.importSource).toBeNull();
      expect(meta(r).formula).toBe(r.metric === 'DASH_40YD' ? 'manual_run' : 'direct_import_split');
    }

    const fly = rows.find((r) => r.metric === 'FLY10_TIME')!;
    expect(Number(fly.value)).toBeCloseTo(1.1, 3);
    expect(Number(fly.flyInDistance)).toBe(20);
    expect(meta(fly).derivedFrom).toBe('DASH_40YD splits');
    expect(meta(fly).runId).not.toBe(run.runId);

    // Fastest of the 20 yd (1.10) and 30 yd (1.05) run-in flies
    const speed = rows.filter((r) => r.metric === 'TOP_SPEED_MPH');
    expect(speed).toHaveLength(1);
    expect(Number(speed[0].value)).toBeCloseTo(20.45 / 1.05, 1);
  });

  it('refuses the same run id twice', async () => {
    const run = dash40();
    expect((await post('/api/measurements/runs', run)).status).toBe(201);
    const count = (await rowsFor(athlete.id)).length;
    expect((await post('/api/measurements/runs', run)).status).toBe(409);
    expect(await rowsFor(athlete.id)).toHaveLength(count);
  });

  it('lets only a timed fly of the same organization and at least the same trust stop the worked-out one', async () => {
    const flies = async () => (await rowsFor(athlete.id)).filter((r) => r.metric === 'FLY10_TIME');
    const timed = {
      userId: athlete.id, submittedBy: athlete.id, metric: 'FLY10_TIME', value: '1.3', units: 's', age: 18, date: DATE,
    };
    // Timed in another organization, and an unverified self-entry in this one
    await db.insert(measurements).values([
      { ...timed, organizationId: orgB.id, isVerified: true },
      { ...timed, organizationId: orgA.id, isVerified: false },
    ]);

    expect((await post('/api/measurements/runs', dash40())).status).toBe(201);
    expect((await flies()).map((r) => Number(r.value)).sort()).toEqual([1.1, 1.3, 1.3]);
  });

  it('keeps one worked-out fly per day, the fastest', async () => {
    const flyTimes = async () =>
      (await rowsFor(athlete.id)).filter((r) => r.metric === 'FLY10_TIME').map((r) => Number(r.value));
    const run = (gate30: number) =>
      dash40({ splits: [{ distance: 20, time: 2.95 }, { distance: 30, time: gate30 }] });

    expect((await post('/api/measurements/runs', run(4.05))).status).toBe(201);
    expect((await post('/api/measurements/runs', run(4.15))).status).toBe(201);
    expect(await flyTimes()).toEqual([1.1]);
    expect((await post('/api/measurements/runs', run(4.0))).status).toBe(201);
    expect(await flyTimes()).toEqual([1.05]);
  });

  it('saves one run for two simultaneous submits', async () => {
    const run = dash40();
    const results = await Promise.all([post('/api/measurements/runs', run), post('/api/measurements/runs', run)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('keeps a timed fly over the worked-out one', async () => {
    const fly = { runId: randomUUID(), athleteId: athlete.id, date: DATE, drillMetric: 'FLY10_TIME', finalTime: 1.2 };
    expect((await post('/api/measurements/runs', fly)).status).toBe(201);
    expect((await post('/api/measurements/runs', dash40())).status).toBe(201);
    const flies = (await rowsFor(athlete.id)).filter((r) => r.metric === 'FLY10_TIME');
    expect(flies).toHaveLength(1);
    expect(Number(flies[0].value)).toBeCloseTo(1.2, 3);
  });

  it('gives no top speed for a 10 yd run-in', async () => {
    const run = { runId: randomUUID(), athleteId: athlete.id, date: DATE, drillMetric: 'FLY10_TIME_RI10', finalTime: 1.2 };
    expect((await post('/api/measurements/runs', run)).status).toBe(201);
    expect((await rowsFor(athlete.id)).map((r) => r.metric)).toEqual(['FLY10_TIME_RI10']);
  });

  it('saves nothing when a split is invalid', async () => {
    const res = await post('/api/measurements/runs', dash40({ splits: [{ distance: 10, time: 6 }] }));
    expect(res.status).toBe(400);
    expect(await rowsFor(athlete.id)).toHaveLength(0);
  });

  it('rolls back the rows already inserted when a later one fails', async () => {
    const real = MeasurementService.prototype.createMeasurement;
    let calls = 0;
    const spy = vi.spyOn(MeasurementService.prototype, 'createMeasurement')
      .mockImplementation(function (this: MeasurementService, ...args) {
        if (++calls === 3) throw new MeasurementValueValidationError('forced failure');
        return real.apply(this, args);
      });
    try {
      expect((await post('/api/measurements/runs', dash40())).status).toBe(400);
      expect(calls).toBe(3);
      expect(await rowsFor(athlete.id)).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('stores an athlete self-entry unverified, with top speed once a coach verifies the fly', async () => {
    const run = { runId: randomUUID(), athleteId: athlete.id, date: DATE, drillMetric: 'FLY10_TIME', finalTime: 1.1, teamId: teamA.id };
    const res = await post('/api/measurements/runs', run, athleteCookie);
    expect(res.status).toBe(201);
    let rows = await rowsFor(athlete.id);
    expect(rows.map((r) => [r.metric, r.isVerified])).toEqual([['FLY10_TIME', false]]);

    expect((await post(`/api/measurements/${rows[0].id}/verify`, {})).status).toBe(200);
    rows = await rowsFor(athlete.id);
    expect(rows.map((r) => r.metric).sort()).toEqual(['FLY10_TIME', 'TOP_SPEED_MPH']);
  });

  it('refuses writing for someone else as an athlete, and into an organization where the coach is only an athlete', async () => {
    expect((await post('/api/measurements/runs', dash40({ athleteId: coach.id, organizationId: orgA.id }), athleteCookie)).status).toBe(403);
    expect((await post('/api/measurements/runs', dash40({ athleteId: other.id, organizationId: orgB.id }))).status).toBe(403);
    // Without the field: the coach's only writer organization (A), which `other` does not belong to
    expect((await post('/api/measurements/runs', dash40({ athleteId: other.id }))).status).toBe(400);
    expect(await rowsFor(other.id)).toHaveLength(0);
  });
});

describe('POST /api/events/:eventId/runs', () => {
  it('saves to the event and adds the run metrics it did not list', async () => {
    const event = await mkEvent();
    const res = await post(`/api/events/${event.id}/runs`, dash40());
    expect(res.status).toBe(201);

    const rows = await rowsFor(athlete.id);
    expect(rows.filter((r) => r.metric !== 'TOP_SPEED_MPH').every((r) => r.eventId === event.id)).toBe(true);
    const listed = await db.select().from(eventMetrics).where(eq(eventMetrics.eventId, event.id));
    expect(listed.map((m) => m.metricCode).sort()).toEqual(
      expect.arrayContaining(
        ['DASH_10YD', 'DASH_20YD', 'DASH_30YD', 'DASH_40YD', 'FLY10_TIME', 'FLY10_TIME_RI10', 'FLY10_TIME_RI30']
      )
    );
  });

  it('refuses a frozen event, an unregistered athlete and a non-manager', async () => {
    const frozen = await mkEvent(true);
    expect((await post(`/api/events/${frozen.id}/runs`, dash40())).status).toBe(400);
    const event = await mkEvent();
    expect((await post(`/api/events/${event.id}/runs`, dash40({ athleteId: coach.id }))).status).toBe(400);
    expect((await post(`/api/events/${event.id}/runs`, dash40(), athleteCookie)).status).toBe(403);
    expect(await db.select().from(measurements).where(and(inArray(measurements.userId, userIds)))).toHaveLength(0);
  });
});
