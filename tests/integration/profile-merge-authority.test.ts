/** Who may merge: an org admin of every organization involved, and only a site admin when a profile is staff anywhere. */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import express, { type Express } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { measurements, userOrganizations, users } from '@shared/schema';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { testFixtures } from '../helpers/fixtures';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

let app: Express;
const fx = testFixtures('pma_', () => app);
let orgA: string;
let orgB: string;
let orgAdmin: any;
let siteAdmin: any;

const merge = (who: any, source: any, target: any, path = '', body = {}) =>
  fx.send(who, 'post', `/api/organizations/${orgA}/merge-profiles${path}`, { sourceUserId: source.id, targetUserId: target.id, ...body });
const memberships = async (...people: any[]) =>
  (await db.select({ userId: userOrganizations.userId, organizationId: userOrganizations.organizationId, role: userOrganizations.role })
    .from(userOrganizations).where(inArray(userOrganizations.userId, people.map((p) => p.id))))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const deletedAt = async (person: any) =>
  (await db.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, person.id)))[0].deletedAt;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  orgA = await fx.mkOrg('a_org');
  orgB = await fx.mkOrg('b_org');
  orgAdmin = await fx.mkUser('orgadmin', { [orgA]: 'org_admin' });
  siteAdmin = await fx.mkUser('siteadmin', {}, { isSiteAdmin: true });
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => fx.purge());

describe('merging a profile with a staff role in another organization', () => {
  it.each([
    ['source', 'coach'],
    ['source', 'org_admin'],
    ['target', 'coach'],
  ])('refuses an org admin when the %s is a %s there: preview, dry run and merge', async (side, role) => {
    const staff = await fx.mkUser('staff', { [orgA]: 'athlete', [orgB]: role });
    const athlete = await fx.mkUser('athlete', { [orgA]: 'athlete' });
    const [source, target] = side === 'source' ? [staff, athlete] : [athlete, staff];
    const before = await memberships(source, target);

    expect((await merge(orgAdmin, source, target, '/preview')).status).toBe(403);
    expect((await merge(orgAdmin, source, target, '', { dryRun: true })).status).toBe(403);
    expect((await merge(orgAdmin, source, target)).status).toBe(403);

    expect(await memberships(source, target)).toEqual(before);
    expect(await deletedAt(source)).toBeNull();
  });

  it('refuses an org admin when either account is a site admin', async () => {
    const admin = await fx.mkUser('othersiteadmin', { [orgA]: 'athlete' }, { isSiteAdmin: true });
    const athlete = await fx.mkUser('athlete', { [orgA]: 'athlete' });

    expect((await merge(orgAdmin, admin, athlete)).status).toBe(403);
    expect((await merge(orgAdmin, athlete, admin)).status).toBe(403);
    expect(await deletedAt(admin)).toBeNull();
    expect(await deletedAt(athlete)).toBeNull();
  });

  it('refuses when the staff role arrives after the first check', async () => {
    const source = await fx.mkUser('source', { [orgA]: 'athlete' });
    const target = await fx.mkUser('target', { [orgA]: 'athlete' });
    const transaction = db.transaction.bind(db);
    const spy = vi.spyOn(db, 'transaction').mockImplementationOnce(async (...args: any[]) => {
      await fx.join(source.id, orgB, 'coach');
      return (transaction as any)(...args);
    });

    expect((await merge(orgAdmin, source, target)).status).toBe(403);
    expect(spy).toHaveBeenCalled();
    expect(await db.select().from(userOrganizations)
      .where(and(eq(userOrganizations.userId, source.id), eq(userOrganizations.organizationId, orgB)))).toHaveLength(1);
    expect(await deletedAt(source)).toBeNull();
  });

  it.each(['source', 'target'])('refuses when the staff role of the %s arrives after the check inside the transaction', async (side) => {
    const source = await fx.mkUser('source', { [orgA]: 'athlete' });
    const target = await fx.mkUser('target', { [orgA]: 'athlete' });
    const promoted = side === 'source' ? source : target;
    // Runs right after the role check: first before the transaction, then inside it
    const detectConflicts = (ProfileMergeService.prototype as any).detectConflicts;
    let calls = 0;
    vi.spyOn(ProfileMergeService.prototype as any, 'detectConflicts').mockImplementation(async function (this: any, ...args: any[]) {
      if (++calls === 2) await fx.join(promoted.id, orgB, 'coach');
      return detectConflicts.apply(this, args);
    });

    expect((await merge(orgAdmin, source, target)).status).toBe(403);
    expect(calls).toBe(2);
    expect((await memberships(promoted)).map((m) => m.role).sort()).toEqual(['athlete', 'coach']);
    expect(await deletedAt(source)).toBeNull();
  });

  it('lets a site admin merge them', async () => {
    const source = await fx.mkUser('source', { [orgA]: 'athlete', [orgB]: 'coach' });
    const target = await fx.mkUser('target', { [orgA]: 'athlete' });

    expect((await merge(siteAdmin, source, target, '/preview')).status).toBe(200);
    expect((await merge(siteAdmin, source, target)).status).toBe(200);
    expect(await memberships(target)).toHaveLength(2);
  });

  it('lets an org admin merge only with authority over every organization of both profiles', async () => {
    const source = await fx.mkUser('source', { [orgA]: 'athlete', [orgB]: 'athlete' });
    const target = await fx.mkUser('target', { [orgA]: 'athlete' });
    const adminOfBoth = await fx.mkUser('adminofboth', { [orgA]: 'org_admin', [orgB]: 'org_admin' });

    for (const [from, to] of [[source, target], [target, source]]) {
      expect((await merge(orgAdmin, from, to, '/preview')).status).toBe(403);
      expect((await merge(orgAdmin, from, to)).status).toBe(403);
    }
    expect((await merge(adminOfBoth, source, target, '/preview')).status).toBe(200);
    expect((await merge(adminOfBoth, source, target)).status).toBe(200);
    expect(await memberships(source)).toEqual([]);
    expect(await memberships(target)).toHaveLength(2);
  });

  it('refuses an org admin when a row that moves belongs to another organization, and allows one without an organization', async () => {
    const source = await fx.mkUser('source', { [orgA]: 'athlete' });
    const target = await fx.mkUser('target', { [orgA]: 'athlete' });
    const [row] = await db.insert(measurements).values({
      userId: source.id, submittedBy: siteAdmin.id, organizationId: orgB, metric: 'VERTICAL_JUMP', value: '20', units: 'in', date: '2026-05-01', age: 0,
    } as any).returning({ id: measurements.id });

    expect((await merge(orgAdmin, source, target, '/preview')).status).toBe(403);
    expect((await merge(orgAdmin, source, target)).status).toBe(403);
    await db.update(measurements).set({ organizationId: null }).where(eq(measurements.id, row.id));
    expect((await merge(orgAdmin, source, target)).status).toBe(200);
  });
});
