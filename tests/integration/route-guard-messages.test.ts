/**
 * Exact refusals (status and message) of the guards that several routes share: team loader, membership request staff
 * check, pending parent link request, COPPA org admin check and the peer filter query parameter.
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
import { eq, inArray } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

// Lift the team mutation limiter so the whole file fits in one window
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, MUTATION: 1000 } };
});

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import { membershipRequests, organizations, teams, userOrganizations, users } from '@shared/schema';
import { parentLinkRequests } from '@shared/schema/tables/coppa';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PASSWORD = 'TestCoach123!';
const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const PREFIX = 'rguard';
const MISSING = '00000000-0000-4000-8000-000000000000';

let app: Express;
let orgA: any;
let orgB: any;
let team: any;
let joinRequest: any;
const people: Record<string, any> = {};
const cookies: Record<string, string> = {};
const links: Record<string, any> = {};

type Method = 'get' | 'put' | 'post' | 'patch' | 'delete';
async function call(who: string, method: Method, url: string, body?: unknown): Promise<[number, string]> {
  const res = await request(app)[method](url).set('Cookie', cookies[who]).send(body as any);
  return [res.status, res.body.message];
}

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);

  [orgA] = await db.insert(organizations).values({ name: `${PREFIX} A ${suffix}`, isActive: true }).returning();
  [orgB] = await db.insert(organizations).values({ name: `${PREFIX} B ${suffix}`, isActive: true }).returning();
  const password = await bcrypt.hash(PASSWORD, 4);
  for (const who of ['coach', 'athlete', 'outsider', 'orgAdmin', 'siteAdmin', 'requester']) {
    const username = `${PREFIX}_${who}_${suffix}`;
    [people[who]] = await db.insert(users).values({
      birthDate: '1990-01-01', username, emails: [`${username}@test.com`], password,
      firstName: who, lastName: 'Guard', fullName: `${who} Guard`, isSiteAdmin: who === 'siteAdmin', isEmailVerified: true,
    } as any).returning();
  }
  await db.insert(userOrganizations).values([
    { userId: people.coach.id, organizationId: orgA.id, role: 'coach' },
    { userId: people.athlete.id, organizationId: orgA.id, role: 'athlete' },
    { userId: people.orgAdmin.id, organizationId: orgA.id, role: 'org_admin' },
    { userId: people.outsider.id, organizationId: orgB.id, role: 'org_admin' },
  ] as any);
  [team] = await db.insert(teams).values({ name: `${PREFIX} ${suffix}`, organizationId: orgA.id, level: 'Club' } as any).returning();
  [joinRequest] = await db.insert(membershipRequests).values({
    userId: people.requester.id, organizationId: orgA.id, status: 'pending', discoveryMethod: 'directory',
    expiresAt: new Date(Date.now() + 86400000),
  } as any).returning();

  const link = async (extra: Record<string, unknown>) => (await db.insert(parentLinkRequests).values({
    parentUserId: people.requester.id, athleteUserId: people.athlete.id, organizationId: orgA.id, status: 'pending',
    expiresAt: new Date(Date.now() + 86400000), ...extra,
  } as any).returning())[0];
  links.open = await link({});
  links.denied = await link({ status: 'denied' });
  links.expired = await link({ expiresAt: new Date(Date.now() - 1000) });
  links.noOrg = await link({ organizationId: null });

  for (const who of ['coach', 'athlete', 'outsider', 'orgAdmin', 'siteAdmin']) {
    const res = await request(app).post('/api/auth/login').send({ username: people[who].username, password: PASSWORD });
    expect(res.status).toBe(200);
    cookies[who] = res.headers['set-cookie'][0];
  }
}, 60000);

afterAll(async () => {
  await db.delete(parentLinkRequests).where(eq(parentLinkRequests.parentUserId, people.requester.id));
  await db.delete(membershipRequests).where(eq(membershipRequests.userId, people.requester.id));
  await purgeTestRows({
    orgIds: [orgA.id, orgB.id],
    userIds: Object.values(people).map((p) => p.id),
  });
});

describe('teams', () => {
  const writes = (): Array<[Method, string, unknown?]> => [
    ['put', '', { name: 'x' }],
    ['post', '/archive', {}],
    ['post', '/unarchive', {}],
    ['post', '/members', { userId: MISSING }],
    ['delete', `/members/${MISSING}`],
    ['patch', `/members/${MISSING}`, {}],
    ['post', '/add-athletes', { athleteIds: [MISSING] }],
    ['post', '/remove-athletes', { athleteIds: [MISSING] }],
  ];

  it('answers 404 for an unknown team and 403 to an outsider and to a role that is too low', async () => {
    for (const [method, path, body] of writes()) {
      expect(await call('coach', method, `/api/teams/${MISSING}${path}`, body)).toEqual([404, 'Team not found']);
      expect(await call('outsider', method, `/api/teams/${team.id}${path}`, body)).toEqual([403, 'Access denied - team belongs to different organization']);
      expect(await call('athlete', method, `/api/teams/${team.id}${path}`, body)).toEqual([403, "Access denied - you must be an org admin or coach of this team's organization"]);
    }
  });

  it('lets only an org admin delete, and any member read', async () => {
    expect(await call('coach', 'delete', `/api/teams/${team.id}`)).toEqual([403, "Access denied - you must be an org admin of this team's organization"]);
    for (const path of ['', '/members']) {
      expect((await call('athlete', 'get', `/api/teams/${team.id}${path}`))[0]).toBe(200);
      expect(await call('outsider', 'get', `/api/teams/${team.id}${path}`)).toEqual([403, 'Access denied - team belongs to different organization']);
      expect(await call('siteAdmin', 'get', `/api/teams/${MISSING}${path}`)).toEqual([404, 'Team not found']);
    }
  });
});

describe('membership requests', () => {
  it('refuses a non-member and an athlete, each with its own message', async () => {
    const routes: Array<[Method, string, string]> = [
      ['get', `/api/membership-requests/organization/${orgA.id}`, 'view membership requests'],
      ['post', `/api/membership-requests/${joinRequest.id}/approve`, 'approve membership requests'],
      ['post', `/api/membership-requests/${joinRequest.id}/reject`, 'reject membership requests'],
      ['get', `/api/organizations/${orgA.id}/unlinked-athletes`, 'view unlinked athletes'],
    ];
    for (const [method, url, action] of routes) {
      const body = method === 'post' ? {} : undefined;
      expect(await call('outsider', method, url, body)).toEqual([403, 'Not a member of this organization']);
      expect(await call('athlete', method, url, body)).toEqual([403, `Insufficient permissions to ${action}`]);
    }
    for (const who of ['coach', 'orgAdmin', 'siteAdmin']) {
      expect((await call(who, 'get', routes[0][1]))[0]).toBe(200);
    }
  });

  it('keeps linking an athlete and the join settings for org admins', async () => {
    expect(await call('coach', 'post', `/api/membership-requests/${joinRequest.id}/approve`, { linkToAthleteId: MISSING }))
      .toEqual([403, 'Only organization admins can link a request to an existing athlete']);
    for (const who of ['orgAdmin', 'siteAdmin']) {
      expect((await call(who, 'post', `/api/membership-requests/${joinRequest.id}/approve`, { linkToAthleteId: MISSING }))[0]).toBe(400);
    }
    for (const who of ['coach', 'outsider']) {
      expect(await call(who, 'post', `/api/organizations/${orgA.id}/regenerate-join-code`, {})).toEqual([403, 'Only organization admins can manage join codes']);
      expect(await call(who, 'patch', `/api/organizations/${orgA.id}/membership-settings`, {})).toEqual([403, 'Only organization admins can update membership settings']);
    }
    expect(await call('orgAdmin', 'patch', `/api/organizations/${orgA.id}/membership-settings`, {})).toEqual([400, 'No valid settings provided']);
  });
});

describe('parent link decisions', () => {
  it('refuses a request that is unknown, decided, expired, without an organization or of another organization', async () => {
    for (const action of ['approve', 'deny']) {
      const decide = (who: string, id: string) => call(who, 'post', `/api/coach/parent-link-requests/${id}/${action}`, {});
      expect(await decide('coach', MISSING)).toEqual([404, 'Link request not found']);
      expect(await decide('coach', links.denied.id)).toEqual([400, 'Request is no longer pending']);
      expect(await decide('coach', links.expired.id)).toEqual([400, 'Request has expired']);
      expect(await decide('coach', links.noOrg.id)).toEqual([403, 'Only site admins can process requests for athletes without an organization']);
      expect(await decide('outsider', links.open.id)).toEqual([403, 'You do not have access to this organization']);
      expect(await decide('athlete', links.open.id)).toEqual([403, 'Insufficient permissions for this action']);
    }
    const rows = await db.select({ status: parentLinkRequests.status }).from(parentLinkRequests)
      .where(inArray(parentLinkRequests.id, [links.open.id, links.noOrg.id, links.expired.id]));
    expect(rows.map((r) => r.status)).toEqual(['pending', 'pending', 'pending']);
  });
});

describe('COPPA status', () => {
  it('is for an org admin who shares an organization with the athlete', async () => {
    const url = `/api/coppa/status/${people.athlete.id}`;
    for (const who of ['coach', 'outsider', 'athlete']) {
      expect(await call(who, 'get', url)).toEqual([403, 'Insufficient permissions']);
    }
    for (const who of ['orgAdmin', 'siteAdmin']) expect((await call(who, 'get', url))[0]).toBe(200);
  });
});

describe('peer filters', () => {
  it('refuses filters that are not JSON or not in the schema', async () => {
    for (const url of ['/api/peer-distributions/VERTICAL_JUMP?', `/api/athletes/${people.athlete.id}/peer-percentiles?metrics=VERTICAL_JUMP&`]) {
      expect(await call('athlete', 'get', `${url}filters=nope`)).toEqual([400, 'Invalid filters JSON']);
      expect(await call('athlete', 'get', `${url}filters=${encodeURIComponent('{"extra":1}')}`)).toEqual([400, 'Invalid filters format']);
      expect((await call('athlete', 'get', url))[0]).toBe(200);
    }
  });
});
