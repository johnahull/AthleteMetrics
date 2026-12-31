/**
 * 10/5 repeat hop set: POST /api/measurements/hop-sets stores RSI_105, height and contact time under one runId.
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
import { eq, inArray, sql } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, STANDARD: 10000, MUTATION: 10000 } };
});

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, teams, userTeams, measurements } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestCoach123!';
const DATE = '2026-04-10';
const tag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

let app: Express;
let orgA: any;
let orgB: any;
let coach: any;
let athlete: any;
let other: any;
let coachCookie: string;
let athleteCookie: string;
const userIds: string[] = [];

async function mkUser(name: string) {
  const [u] = await db.insert(users).values({
    username: `hop_${name}_${tag}`,
    emails: [`hop_${name}_${tag}@test.com`],
    password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    firstName: name, lastName: 'Hop', fullName: `${name} Hop`, birthDate: '2008-01-01',
  } as any).returning();
  userIds.push(u.id);
  return u;
}

const login = async (u: any) => {
  const res = await request(app).post('/api/auth/login').send({ username: u.username, password: PASSWORD });
  return res.headers['set-cookie'][0] as string;
};
const rowsFor = (userId: string) => db.select().from(measurements).where(eq(measurements.userId, userId));
const hopSet = (over: object = {}) => ({
  setId: randomUUID(), athleteId: athlete.id, date: DATE, rsi: 1.74, height: 15.4, contactTime: 0.22, ...over,
});
const post = (body: object, cookie = coachCookie) =>
  request(app).post('/api/measurements/hop-sets').set('Cookie', cookie).send(body);

beforeAll(async () => {
  // A CI database has none of these; an existing row is left as it is
  await db.execute(sql`
    INSERT INTO site_metrics (code, label, category, unit, metric_type, is_system_default, is_active, display_order,
      decimal_precision, validation_min, validation_max)
    VALUES
      ('RSI_105', 'RSI 10/5', 'Power', 'ratio', 'higher_is_better', false, true, 910, 2, 0, 10),
      ('RSI_105_HEIGHT', 'RSI 10/5 height', 'Power', 'in', 'higher_is_better', false, true, 911, 1, 1, 40),
      ('RSI_105_GCT', 'RSI 10/5 contact', 'Power', 's', 'lower_is_better', false, true, 912, 3, 0.05, 1)
    ON CONFLICT (code) DO NOTHING`);

  app = express();
  app.use(express.json());
  await registerRoutes(app);

  [orgA] = await db.insert(organizations).values({ name: `HOP A ${tag}` }).returning();
  [orgB] = await db.insert(organizations).values({ name: `HOP B ${tag}` }).returning();
  const [teamA] = await db.insert(teams).values({ name: `HOP Team ${tag}`, organizationId: orgA.id } as any).returning();
  coach = await mkUser('coach');
  athlete = await mkUser('athlete');
  other = await mkUser('other');
  await db.insert(userOrganizations).values([
    { userId: coach.id, organizationId: orgA.id, role: 'coach' },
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
  await purgeTestRows({ userIds, orgIds: [orgA.id, orgB.id] });
});

describe('POST /api/measurements/hop-sets', () => {
  it('stores the three rows under one runId, verified, notes on the RSI row only', async () => {
    const set = hopSet({ notes: 'second try' });
    const res = await post(set);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const rows = await rowsFor(athlete.id);
    expect(rows.map((r) => [r.metric, Number(r.value)]).sort()).toEqual(
      [['RSI_105', 1.74], ['RSI_105_GCT', 0.22], ['RSI_105_HEIGHT', 15.4]]);
    expect(rows.map((r) => (r.calculationMetadata as any).runId)).toEqual([set.setId, set.setId, set.setId]);
    expect(rows.every((r) => r.isVerified && !r.isCalculated && r.organizationId === orgA.id)).toBe(true);
    expect(rows.filter((r) => r.notes).map((r) => r.metric)).toEqual(['RSI_105']);
  });

  it('takes a partial set', async () => {
    expect((await post(hopSet({ contactTime: undefined }))).status).toBe(201);
    expect((await rowsFor(athlete.id)).map((r) => r.metric).sort()).toEqual(['RSI_105', 'RSI_105_HEIGHT']);
  });

  it('refuses an RSI with no partner: that is a single measurement, not a set', async () => {
    expect((await post(hopSet({ height: undefined, contactTime: undefined }))).status).toBe(400);
    expect(await rowsFor(athlete.id)).toEqual([]);
  });

  it('answers 400, not 500, for an athlete id that is not a UUID', async () => {
    expect((await post(hopSet({ athleteId: 'not-a-uuid' }))).status).toBe(400);
  });

  it('refuses the same set twice', async () => {
    const set = hopSet();
    expect((await post(set)).status).toBe(201);
    expect((await post(set)).status).toBe(409);
    expect(await rowsFor(athlete.id)).toHaveLength(3);
  });

  it('saves nothing when contact time is typed in milliseconds', async () => {
    expect((await post(hopSet({ contactTime: 220 }))).status).toBe(400);
    expect(await rowsFor(athlete.id)).toEqual([]);
  });

  it('saves nothing when height is typed in millimetres', async () => {
    expect((await post(hopSet({ height: 391 }))).status).toBe(400);
    expect(await rowsFor(athlete.id)).toEqual([]);
  });

  it("leaves an athlete's own set unverified", async () => {
    expect((await post(hopSet(), athleteCookie)).status).toBe(201);
    expect((await rowsFor(athlete.id)).every((r) => !r.isVerified)).toBe(true);
  });

  it('refuses an athlete of another organization, and another athlete', async () => {
    const res = await post(hopSet({ athleteId: other.id }));
    expect(res.body.message).toBe('This athlete does not belong to the selected organization');
    const asAthlete = await post(hopSet({ athleteId: coach.id, organizationId: orgA.id }), athleteCookie);
    expect(asAthlete.body.message).toBe('Your role cannot create measurements in this organization');
    expect(asAthlete.status).toBe(403);
    expect(await rowsFor(other.id)).toEqual([]);
  });
});
