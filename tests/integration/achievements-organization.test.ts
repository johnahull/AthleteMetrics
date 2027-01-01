/**
 * GET /api/achievements/user?organizationId=...: an athlete of two organizations reads their own achievements in the one
 * they choose. Without the parameter the first organization by name is used, as before.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { db } from '../../packages/api/db';
import { achievementDefinitions, organizations, userAchievements, userOrganizations, users } from '@shared/schema';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';

const PASSWORD = 'AchvOrg123!';

describe('own achievements in a chosen organization', () => {
  const tag = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  let app: Express;
  let orgIds: string[] = [];
  let definitionIds: string[] = [];
  let userIds: string[] = [];
  const cookies: Record<string, string> = {};

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);

    for (const name of ['Aaa', 'Bbb', 'Ccc']) {
      const [org] = await db.insert(organizations).values({ name: `${name} Achv ${tag}` }).returning();
      orgIds.push(org.id);
    }
    for (const n of ['A', 'B']) {
      const [definition] = await db
        .insert(achievementDefinitions)
        .values({ code: `ACHV_${n}_${tag}`, name: `Achievement ${n}`, category: 'performance' })
        .returning();
      definitionIds.push(definition.id);
    }
    const password = await bcrypt.hash(PASSWORD, 4);
    for (const who of ['athlete', 'siteAdmin']) {
      const [user] = await db
        .insert(users)
        .values({
          username: `achv-${who}-${tag}`,
          emails: [`achv-${who}-${tag}@test.com`],
          password,
          firstName: 'Achv',
          lastName: `${who}${tag}`,
          fullName: `Achv ${who}${tag}`,
          birthDate: '2000-01-01',
          isSiteAdmin: who === 'siteAdmin',
        })
        .returning();
      userIds.push(user.id);
      const login = await request(app).post('/api/auth/login').send({ username: user.username, password: PASSWORD });
      expect(login.status, JSON.stringify(login.body)).toBe(200);
      cookies[who] = login.headers['set-cookie'][0];
    }
    const [athleteId, siteAdminId] = userIds;
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgIds[0], role: 'athlete' },
      { userId: athleteId, organizationId: orgIds[1], role: 'athlete' },
      { userId: siteAdminId, organizationId: orgIds[0], role: 'org_admin' },
    ]);
    await db.insert(userAchievements).values([
      { userId: athleteId, organizationId: orgIds[0], achievementId: definitionIds[0] },
      { userId: athleteId, organizationId: orgIds[1], achievementId: definitionIds[1] },
    ]);
  });

  afterAll(async () => {
    if (userIds.length) {
      await db.delete(userAchievements).where(inArray(userAchievements.userId, userIds));
      await db.delete(userOrganizations).where(inArray(userOrganizations.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    if (definitionIds.length) await db.delete(achievementDefinitions).where(inArray(achievementDefinitions.id, definitionIds));
    if (orgIds.length) await db.delete(organizations).where(inArray(organizations.id, orgIds));
  });

  const read = (query: string, who = 'athlete') => request(app).get(`/api/achievements/user${query}`).set('Cookie', cookies[who]);
  const names = (res: request.Response) => res.body.achievements?.map((a: any) => a.achievement.name);

  it('returns the achievements of the requested organization, not of the first by name', async () => {
    const res = await read(`?organizationId=${orgIds[1]}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(names(res)).toEqual(['Achievement B']);
    expect(names(await read(`?userId=${userIds[0]}&organizationId=${orgIds[1]}`))).toEqual(['Achievement B']);
  });

  it('without the parameter still uses the first organization by name', async () => {
    expect(names(await read(''))).toEqual(['Achievement A']);
    expect(names(await read(`?userId=${userIds[0]}`))).toEqual(['Achievement A']);
  });

  it('refuses an organization the caller is not a member of, also with their own userId and for a site admin', async () => {
    expect((await read(`?organizationId=${orgIds[2]}`)).status).toBe(403);
    expect((await read(`?userId=${userIds[0]}&organizationId=${orgIds[2]}`)).status).toBe(403);
    expect((await read(`?organizationId=${orgIds[1]}`, 'siteAdmin')).status).toBe(403);
  });

  it('refuses an organizationId that is not one string', async () => {
    expect((await read(`?organizationId=${orgIds[0]}&organizationId=${orgIds[1]}`)).status).toBe(400);
    expect((await read(`?organizationId[x]=${orgIds[0]}`)).status).toBe(400);
  });

  it('the athlete can read their benchmark status in the second organization', async () => {
    const res = await request(app).get(`/api/organizations/${orgIds[1]}/athletes/${userIds[0]}/benchmark-status`).set('Cookie', cookies.athlete);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});
