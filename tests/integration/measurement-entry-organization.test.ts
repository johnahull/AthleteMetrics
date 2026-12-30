/**
 * A result staff enter carries the organization they are working in (body.organizationId), also when the athlete
 * is on teams of several organizations and no team is picked.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterEach, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { db } from '../../packages/api/db';
import { measurements, organizations, teams, userOrganizations, userTeams, users } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn(), serveStatic: vi.fn() }));
import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'entryorg_';
const PASSWORD = 'EntryOrg123!';
const id = () => crypto.randomBytes(5).toString('hex');

describe('organization the writer is working in', () => {
  let app: Express;
  let orgA: string, orgB: string, teamB: string;
  let athlete: string, outsider: string;
  const cookies: Record<string, string> = {};

  const makeUser = async (extra: Partial<typeof users.$inferInsert> = {}) => {
    const name = `${PREFIX}${id()}`;
    const [user] = await db.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
      firstName: 'E', lastName: 'O', fullName: 'E O', birthDate: '2008-01-01', ...extra,
    }).returning();
    return user;
  };
  const login = async (username: string) => {
    const res = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'][0];
  };

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    const orgs = await db.insert(organizations)
      .values([{ name: `${PREFIX}A${id()}` }, { name: `${PREFIX}B${id()}` }]).returning();
    [orgA, orgB] = orgs.map((o) => o.id);
    const made = await db.insert(teams).values([
      { name: `A${id()}`, organizationId: orgA, level: 'College' },
      { name: `B${id()}`, organizationId: orgB, level: 'College' },
    ]).returning();
    teamB = made[1].id;
    athlete = (await makeUser()).id;
    outsider = (await makeUser()).id;
    const coach = await makeUser();
    const admin = await makeUser({ isSiteAdmin: true });
    await db.insert(userOrganizations).values([
      { userId: athlete, organizationId: orgA, role: 'athlete' },
      { userId: athlete, organizationId: orgB, role: 'athlete' },
      { userId: outsider, organizationId: orgB, role: 'athlete' },
      { userId: coach.id, organizationId: orgA, role: 'coach' },
    ]);
    const joinedAt = new Date('2020-01-01');
    await db.insert(userTeams).values([
      ...made.map((t) => ({ userId: athlete, teamId: t.id, joinedAt, isActive: true })),
      { userId: outsider, teamId: teamB, joinedAt, isActive: true },
    ]);
    cookies.coach = await login(coach.username);
    cookies.admin = await login(admin.username);
  });

  const rows = (userId = athlete) => db.select().from(measurements).where(eq(measurements.userId, userId));
  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athlete));
    await db.delete(measurements).where(eq(measurements.userId, outsider));
  });
  afterAll(async () => {
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgA, orgB] });
  });

  const body = (extra: object = {}) => ({ userId: athlete, metric: 'VERTICAL_JUMP', value: 30, date: '2026-03-10', ...extra });
  const post = (who: string, path: string, data: object) =>
    request(app).post(path).set('Cookie', cookies[who]).send(data);

  describe.each(['admin', 'coach'])('%s', (who) => {
    it('single entry', async () => {
      const res = await post(who, '/api/measurements', body({ organizationId: orgA }));
      expect(res.status, res.text).toBe(201);
      expect(await rows()).toMatchObject([{ organizationId: orgA }]);
    });

    it('batch entry', async () => {
      const res = await post(who, '/api/measurements/batch', { organizationId: orgA, measurements: [body()] });
      expect(res.status, res.text).toBe(201);
      expect(await rows()).toMatchObject([{ organizationId: orgA }]);
    });
  });

  it('run entry', async () => {
    const res = await post('admin', '/api/measurements/runs', {
      organizationId: orgA, athleteId: athlete, date: '2026-03-10', runId: crypto.randomUUID(),
      drillMetric: 'DASH_40YD', finalTime: 5, splits: [],
    });
    expect(res.status, res.text).toBe(201);
    expect(await rows()).toMatchObject([{ organizationId: orgA }]);
  });

  it('a picked team decides over the current organization', async () => {
    const res = await post('admin', '/api/measurements', body({ organizationId: orgA, teamId: teamB }));
    expect(res.status, res.text).toBe(201);
    expect(await rows()).toMatchObject([{ organizationId: orgB, teamId: teamB }]);
  });

  it('ignores an organization the athlete does not belong to', async () => {
    const res = await post('admin', '/api/measurements', body({ userId: outsider, organizationId: orgA }));
    expect(res.status, res.text).toBe(201);
    expect(await rows(outsider)).toMatchObject([{ organizationId: orgB }]);
  });

  it('does not let a coach write into an organization they do not coach', async () => {
    const res = await post('coach', '/api/measurements', body({ organizationId: orgB }));
    expect(res.status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });
});
