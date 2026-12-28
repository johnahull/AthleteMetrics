/**
 * Integration tests: a database error in a path that touches billing rows (AM-FEAT-039) reaches neither the answer nor the
 * log. Its message holds the query and its parameters: Stripe IDs, addresses.
 *
 * Run: npm run test:run -- tests/integration/deletion-errors.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { inspect } from 'util';
import express from 'express';
import type { Response } from 'supertest';
import { DrizzleQueryError, eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { membershipRequests, organizations } from '@shared/schema';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn(), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';
import { storage } from '../../packages/api/storage';
import { sessionFixtures } from '../helpers/session-fixtures';

let app: express.Express;
const fx = sessionFixtures('derr_', () => app);
type User = Awaited<ReturnType<typeof fx.mkUser>>;
let org: string;
let siteAdmin: User;
let coach: User;
let athlete: User;
let log: ReturnType<typeof vi.spyOn>;

const failure = () => new DrizzleQueryError('update "billing_subscriptions" set', ['sub_SECRET', 'parent@example.com'], Object.assign(new Error('deadlock detected'), { code: '40P01' }));

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  org = await fx.mkOrg('org');
  siteAdmin = await fx.mkUser('site', {}, { isSiteAdmin: true });
  coach = await fx.mkUser('coach', { [org]: 'org_admin' });
  athlete = await fx.mkUser('athlete', { [org]: 'athlete' });
});
beforeEach(() => { log = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => fx.purge());

const expectNoLeak = (res: Response) => {
  expect(JSON.stringify(res.body)).not.toMatch(/sub_SECRET|billing_subscriptions|deadlock/);
  const logged = inspect(log.mock.calls, { depth: 10 });
  expect(logged).not.toMatch(/sub_SECRET|parent@example\.com|billing_subscriptions/);
  expect(logged).toContain('40P01');
};

describe('a database error', () => {
  it('in DELETE /api/athletes/:id', async () => {
    vi.spyOn(storage, 'deleteAthlete').mockRejectedValue(failure());
    const res = await fx.send(coach, 'delete', `/api/athletes/${athlete.id}`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to delete athlete' });
    expectNoLeak(res);
  });

  it.each(['org admin', 'site admin'])('in POST /api/athletes/bulk-delete by an %s', async (who) => {
    const remove = vi.spyOn(storage, 'deleteAthlete').mockRejectedValue(failure());
    const caller = who === 'site admin' ? siteAdmin : coach;
    const res = await fx.send(caller, 'post', '/api/athletes/bulk-delete', { athleteIds: [athlete.id] });
    expect(res.body).toMatchObject({ deleted: 0, failed: 1 });
    expect(remove).toHaveBeenCalledWith(athlete.id, undefined, caller.id);
    expectNoLeak(res);
  });

  it('in DELETE /api/users/:id', async () => {
    vi.spyOn(storage, 'deleteUser').mockRejectedValue(failure());
    const res = await fx.send(siteAdmin, 'delete', `/api/users/${athlete.id}`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Failed to delete user' });
    expectNoLeak(res);
  });

  it('in the approval of a membership request', async () => {
    const asks = await fx.mkUser('asks');
    const [{ id }] = await db.insert(membershipRequests).values({ userId: asks.id, organizationId: org }).returning();
    vi.spyOn(storage, 'approveMembershipRequest').mockRejectedValue(failure());
    const res = await fx.send(coach, 'post', `/api/membership-requests/${id}/approve`, {});
    expect(res.status).toBe(500);
    expectNoLeak(res);
  });

  it('in a profile merge', async () => {
    const other = await fx.mkUser('other', { [org]: 'athlete' });
    await fx.send(coach, 'get', '/api/auth/me'); // signs in before the database fails
    vi.spyOn(db, 'transaction').mockRejectedValue(failure());
    const res = await fx.send(coach, 'post', `/api/organizations/${org}/merge-profiles`, { sourceUserId: athlete.id, targetUserId: other.id });
    expect(res.status).toBe(500);
    expectNoLeak(res);
  });

  it('in the deletion of an organization', async () => {
    vi.spyOn(storage, 'deleteOrganization').mockRejectedValue(failure());
    const [{ name }] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, org));
    const res = await fx.send(siteAdmin, 'delete', `/api/organizations/${org}`, { confirmationName: name });
    expect(res.status).toBe(500);
    expectNoLeak(res);
  });
});

it('DELETE /api/users/:id still says why a refusal was refused', async () => {
  const res = await fx.send(siteAdmin, 'delete', `/api/users/${siteAdmin.id}`);
  expect(res.body).toEqual({ message: 'Cannot delete your own account' });
  expect((await fx.send(coach, 'delete', `/api/users/${athlete.id}`)).status).toBe(403);
});
