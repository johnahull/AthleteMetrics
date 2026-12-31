/** PUT /api/measurements/:id must not move a row to another user. */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

const PREFIX = 'reassign_';
const PASSWORD = 'Reassign123!';
const id = () => crypto.randomBytes(5).toString('hex');

describe('editing a measurement cannot change its athlete', () => {
  let app: Express;
  let orgId: string;
  let athlete: string, outsider: string;
  const cookies: Record<string, string> = {};
  const rowIds: Record<string, string> = {};

  const makeUser = async () => {
    const name = `${PREFIX}${id()}`;
    const [user] = await db.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
      firstName: 'R', lastName: 'A', fullName: 'R A', birthDate: '2008-01-01',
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
    [{ id: orgId }] = await db.insert(organizations).values({ name: `${PREFIX}${id()}` }).returning();
    const [team] = await db.insert(teams).values({ name: `T${id()}`, organizationId: orgId, level: 'College' }).returning();
    const [a, o, coach] = [await makeUser(), await makeUser(), await makeUser()];
    athlete = a.id;
    outsider = o.id;
    await db.insert(userOrganizations).values([
      { userId: athlete, organizationId: orgId, role: 'athlete' },
      { userId: coach.id, organizationId: orgId, role: 'coach' },
    ]);
    await db.insert(userTeams).values({ userId: athlete, teamId: team.id, joinedAt: new Date('2020-01-01'), isActive: true });
    cookies.coach = await login(coach.username);
    cookies.athlete = await login(a.username);
    for (const [who, submittedBy, organization] of [['coach', coach.id, orgId], ['athlete', athlete, null]] as const) {
      const [row] = await db.insert(measurements).values({
        userId: athlete, submittedBy, organizationId: organization, metric: 'VERTICAL_JUMP',
        value: '30', units: 'in', date: '2026-03-10', age: 17,
      } as any).returning();
      rowIds[who] = row.id;
    }
  });

  afterAll(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athlete));
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgId] });
  });

  it.each(['coach', 'athlete'])('%s', async (who) => {
    const res = await request(app).put(`/api/measurements/${rowIds[who]}`).set('Cookie', cookies[who])
      .send({ userId: outsider, value: 31 });
    expect(res.status, res.text).toBe(200);
    const [row] = await db.select().from(measurements).where(eq(measurements.id, rowIds[who]));
    expect(row).toMatchObject({ userId: athlete, value: '31.000' });
  });
});
