/**
 * Integration tests for who GET /api/events shows events to, through HTTP with a real session
 */

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, events } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';

let app: Express;
let orgA: any;
let orgB: any;
const createdUserIds: string[] = [];
const createdEventIds: string[] = [];
const cookies: Record<'athlete' | 'siteAdmin', string> = {} as any;

// Unique source IP per request so the event mutation limiter (20 per 15 minutes) never trips
let nextIp = 1;
const uniqueIp = () => `10.0.7.${nextIp++}`;

async function createUser(key: string, ts: number, hashed: string, opts: { isSiteAdmin?: boolean; orgId?: string; role?: string }) {
  const [user] = await db.insert(users).values({
    username: `evlist_${key}_${ts}`,
    emails: [`evlist_${key}_${ts}@test.com`],
    password: hashed,
    firstName: 'Event',
    lastName: key,
    fullName: `Event ${key}`,
    isSiteAdmin: opts.isSiteAdmin ?? false,
    birthDate: '1990-01-01',
  }).returning();
  createdUserIds.push(user.id);
  if (opts.orgId && opts.role) {
    await db.insert(userOrganizations).values({ userId: user.id, organizationId: opts.orgId, role: opts.role });
  }
  return user;
}

async function login(username: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').set('X-Forwarded-For', uniqueIp())
    .send({ username, password: 'TestPass123!' });
  expect(res.status).toBe(200);
  return res.headers['set-cookie'][0];
}

const list = (query: string, cookie: string) =>
  request(app).get(`/api/events${query}`).set('Cookie', cookie).set('X-Forwarded-For', uniqueIp());

// Only this file's rows: the database is shared with other test files
const names = (body: Array<{ id: string; name: string }>) =>
  body.filter((e) => createdEventIds.includes(e.id)).map((e) => e.name).sort();

beforeAll(async () => {
  app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  const ts = Date.now();
  [orgA] = await db.insert(organizations).values({ name: `Event List Org A ${ts}`, isActive: true }).returning();
  [orgB] = await db.insert(organizations).values({ name: `Event List Org B ${ts}`, isActive: true }).returning();

  const hashed = await bcrypt.hash('TestPass123!', BCRYPT_SALT_ROUNDS);
  const athlete = await createUser('athlete', ts, hashed, { orgId: orgA.id, role: 'athlete' });
  const siteAdmin = await createUser('siteadmin', ts, hashed, { isSiteAdmin: true });
  cookies.athlete = await login(athlete.username);
  cookies.siteAdmin = await login(siteAdmin.username);

  const rows = await db.insert(events).values([
    [orgA.id, 'own private', 'org_private', 'published'],
    [orgB.id, 'other private', 'org_private', 'published'],
    [orgB.id, 'other public draft', 'public', 'draft'],
    [orgB.id, 'other public', 'public', 'published'],
  ].map(([organizationId, name, visibility, status]) => ({
    organizationId, name, visibility, status, startDate: new Date('2026-05-01T00:00:00Z'),
  }))).returning();
  createdEventIds.push(...rows.map((r) => r.id));
});

afterAll(async () => {
  if (createdEventIds.length) await db.delete(events).where(inArray(events.id, createdEventIds));
  if (createdUserIds.length) {
    await db.delete(userOrganizations).where(inArray(userOrganizations.userId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await db.delete(organizations).where(inArray(organizations.id, [orgA?.id, orgB?.id].filter(Boolean)));
});

describe('GET /api/events scope', () => {
  it.each(['', '?organizationId=', '?status=draft', '?visibility=org_private'])(
    'refuses a non-site-admin without an organization (%s)',
    async (query) => {
      const res = await list(query, cookies.athlete);
      expect(res.status).toBe(400);
    },
  );

  it.each(['?visibility=public', '?visibility=public&status=draft'])(
    'gives only published public events across organizations (%s)',
    async (query) => {
      const res = await list(query, cookies.athlete);
      expect(res.status).toBe(200);
      expect(names(res.body)).toEqual(['other public']);
    },
  );

  it.each(['?organizationId=a&organizationId=b', '?organizationId[x]=y'])('rejects %s', async (query) => {
    expect((await list(query, cookies.athlete)).status).toBe(400);
  });

  it('lists the own organization and refuses another one', async () => {
    const own = await list(`?organizationId=${orgA.id}`, cookies.athlete);
    expect(names(own.body)).toEqual(['own private']);
    expect((await list(`?organizationId=${orgB.id}`, cookies.athlete)).status).toBe(403);
  });

  it('lets a site admin list every organization, drafts included', async () => {
    const res = await list('', cookies.siteAdmin);
    expect(names(res.body)).toEqual(['other private', 'other public', 'other public draft', 'own private']);
  });
});
