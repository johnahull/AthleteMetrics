/**
 * Who may delete an athlete account: the delete removes the records of every organization, former ones included, so a caller who is
 * not a site admin must manage all of them. The checks run while the athlete's row is locked.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { and, eq, getTableName, sql } from 'drizzle-orm';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { registerRoutes } from '../../packages/api/routes';
import { WITHOUT_ORGANIZATION } from '../../packages/api/services/athlete-delete-check';
import {
  athleteNotes, eventInvitations, eventRegistrations, events, invitations, measurements, reports, reportSnapshots, teams, userOrganizations, users, userTeams, wellnessResponses, wellnessTemplates,
} from '@shared/schema';
import { testFixtures, uid } from '../helpers/fixtures';

const NEEDS_SITE_ADMIN = /only a site admin/i;

describe('deleting an athlete with records in another organization', () => {
  const app = express();
  const { mkOrg, mkUser, send, purge } = testFixtures('delother_', () => app);
  let mine: string;
  let other: string;
  let coach: any;
  let siteAdmin: any;
  let otherTeam: string;
  let otherEvent: string;
  let otherTemplate: string;

  const exists = async (id: string) => (await db.select({ id: users.id }).from(users).where(eq(users.id, id))).length === 1;
  const remove = (who: any, id: string) => send(who, 'delete', `/api/athletes/${id}`);
  const mkEvent = async (organizationId: string) =>
    (await db.insert(events).values({ name: `delother ${uid()}`, organizationId, startDate: new Date('2026-05-01'), createdBy: siteAdmin.id } as any).returning())[0].id;
  const report = async (organizationId: string, reportType: string, config: object) =>
    (await db.insert(reports).values({ name: `delother ${uid()}`, organizationId, reportType, config, createdBy: siteAdmin.id } as any).returning())[0].id;

  beforeAll(async () => {
    app.use(express.json());
    let n = 0;
    app.use((req, _res, next) => { Object.defineProperty(req, 'ip', { value: `10.0.${n >> 8}.${n++ & 255}` }); next(); }); // the delete limit is 10 per address
    await registerRoutes(app);
    mine = await mkOrg('mine');
    other = await mkOrg('other');
    coach = await mkUser('coach', { [mine]: 'coach' });
    siteAdmin = await mkUser('admin', {}, { isSiteAdmin: true });
    otherTeam = (await db.insert(teams).values({ name: `delother ${uid()}`, level: 'Club', organizationId: other } as any).returning())[0].id;
    otherEvent = await mkEvent(other);
    otherTemplate = (await db.insert(wellnessTemplates).values({ name: `delother ${uid()}`, organizationId: other, config: {}, createdBy: siteAdmin.id } as any).returning())[0].id;
  });

  afterAll(async () => {
    await purge();
  });

  // The membership in the other organization has ended in every case
  const records: Record<string, (athlete: any) => Promise<unknown>> = {
    'a wellness response': (a) => db.insert(wellnessResponses).values({ userId: a.id, userFullName: a.fullName, organizationId: other, templateId: otherTemplate, responses: {}, date: '2026-05-01', submittedAt: new Date() } as any),
    'a coaching note': (a) => db.insert(athleteNotes).values({ athleteId: a.id, organizationId: other, body: 'Good start', observedOn: '2026-05-01' } as any),
    'an ended team membership': (a) => db.insert(userTeams).values({ userId: a.id, teamId: otherTeam, joinedAt: new Date('2025-01-01'), leftAt: new Date('2025-06-01'), isActive: false } as any),
    'a result': (a) => db.insert(measurements).values({ userId: a.id, organizationId: other, submittedBy: siteAdmin.id, date: '2026-05-01', metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 16 } as any),
    'an old result that names only the team': (a) => db.insert(measurements).values({ userId: a.id, teamId: otherTeam, submittedBy: siteAdmin.id, date: '2026-05-01', metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 16 } as any),
    'a registration for an event': (a) => db.insert(eventRegistrations).values({ eventId: otherEvent, userId: a.id, userFullNameSnapshot: a.fullName, organizationIdSnapshot: mine } as any),
    'an event invitation': (a) => db.insert(eventInvitations).values({ eventId: otherEvent, userId: a.id, token: uid(), expiresAt: new Date('2030-01-01') } as any),
    'an individual report': (a) => report(other, 'individual', { athleteId: a.id }),
    'an eval report': (a) => report(other, 'eval', { athleteId: a.id }),
    'a public team report link that shows them': async (a) =>
      db.insert(reportSnapshots).values({ reportId: await report(other, 'team', {}), publicToken: uid() + uid(), expiresAt: new Date('2030-01-01'), snapshotData: { rankings: [{ athleteId: a.id }] }, createdBy: siteAdmin.id } as any),
    'an invitation for them': (a) => db.insert(invitations).values({ email: 'a@example.com', firstName: 'A', lastName: 'B', organizationId: other, role: 'athlete', playerId: a.id, token: uid(), invitedBy: siteAdmin.id, expiresAt: new Date('2030-01-01') } as any),
    'an invitation they sent': (a) => db.insert(invitations).values({ email: 'a@example.com', organizationId: other, role: 'athlete', token: uid(), invitedBy: a.id, expiresAt: new Date('2030-01-01') } as any),
  };

  it.each(Object.keys(records))('is refused for a coach when a former organization has %s', async (kind) => {
    const athlete = await mkUser('athlete', { [mine]: 'athlete' });
    await records[kind](athlete);

    const single = await remove(coach, athlete.id);
    expect(single.status).toBe(403);
    expect(single.body.message).toMatch(NEEDS_SITE_ADMIN);
    expect(await exists(athlete.id)).toBe(true);
    expect(await db.select().from(userOrganizations).where(eq(userOrganizations.userId, athlete.id))).toHaveLength(1);

    expect((await remove(siteAdmin, athlete.id)).status).toBe(200);
    expect(await exists(athlete.id)).toBe(false);
  });

  it('counts such an athlete as failed in a bulk delete, says why, and deletes the others', async () => {
    const former = await mkUser('former', { [mine]: 'athlete' });
    await records['a coaching note'](former);
    const plain = await mkUser('plain', { [mine]: 'athlete' });

    const res = await send(coach, 'post', '/api/athletes/bulk-delete', { athleteIds: [former.id, plain.id] });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: 1, failed: 1 });
    expect(res.body.message).toMatch(NEEDS_SITE_ADMIN);
    expect(await exists(former.id)).toBe(true);
    expect(await db.select().from(athleteNotes).where(eq(athleteNotes.athleteId, former.id))).toHaveLength(1);
    expect(await exists(plain.id)).toBe(false);

    const again = await send(siteAdmin, 'post', '/api/athletes/bulk-delete', { athleteIds: [former.id] });
    expect(again.body).toMatchObject({ deleted: 1, failed: 0 });
  });

  it('is allowed when the records are in organizations the caller manages, or in none', async () => {
    const athlete = await mkUser('own', { [mine]: 'athlete' });
    await db.insert(athleteNotes).values({ athleteId: athlete.id, organizationId: mine, body: 'Good start', observedOn: '2026-05-01' } as any);
    await db.insert(eventRegistrations).values({ eventId: await mkEvent(mine), userId: athlete.id, userFullNameSnapshot: athlete.fullName, organizationIdSnapshot: mine } as any);
    await db.insert(measurements).values({ userId: athlete.id, submittedBy: athlete.id, date: '2026-05-01', metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 16 } as any);
    await report(mine, 'individual', { athleteId: athlete.id });

    expect((await remove(coach, athlete.id)).status).toBe(200);
    expect(await exists(athlete.id)).toBe(false);
  });

  it('is not blocked by rows of another organization that the delete keeps', async () => {
    const athlete = await mkUser('actor', { [mine]: 'athlete' });
    const someone = await mkUser('someone', { [other]: 'athlete' });
    await db.insert(athleteNotes).values({ athleteId: someone.id, authorId: athlete.id, organizationId: other, body: 'Good start', observedOn: '2026-05-01' } as any);

    expect((await remove(coach, athlete.id)).status).toBe(200);
  });

  it('is refused for a coach when staff entered a result without an organization or team', async () => {
    const athlete = await mkUser('unplaced', { [mine]: 'athlete' });
    await db.insert(measurements).values({ userId: athlete.id, submittedBy: siteAdmin.id, date: '2026-05-01', metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 16 } as any);

    const single = await remove(coach, athlete.id);
    expect(single.status).toBe(403);
    expect(single.body.message).toMatch(NEEDS_SITE_ADMIN);
    const bulk = await send(coach, 'post', '/api/athletes/bulk-delete', { athleteIds: [athlete.id] });
    expect(bulk.body).toMatchObject({ deleted: 0, failed: 1 });
    expect(await exists(athlete.id)).toBe(true);
    expect((await remove(siteAdmin, athlete.id)).status).toBe(200);
  });

  it('does not show an internal error to the caller', async () => {
    const athlete = await mkUser('broken', { [mine]: 'athlete' });
    const failing = vi.spyOn(storage, 'deleteAthlete').mockRejectedValue(new Error('Failed query: secret'));
    const single = await remove(coach, athlete.id);
    failing.mockRestore();
    expect(single.status).toBe(500);
    expect(single.body).toEqual({ message: 'Failed to delete athlete' });

    const broken = vi.spyOn(Promise, 'allSettled').mockRejectedValue(new Error('Failed query: secret'));
    const bulk = await send(coach, 'post', '/api/athletes/bulk-delete', { athleteIds: [athlete.id] });
    broken.mockRestore();
    expect(bulk.status).toBe(500);
    expect(bulk.body).toEqual({ message: 'Failed to bulk delete athletes' });
  });

  it.each(['single', 'bulk'])('checks the authority again under the lock (%s)', async (route) => {
    const athlete = await mkUser('locked', { [mine]: 'athlete' });
    const leaving = await mkUser('leaving', { [mine]: 'coach' });
    await send(leaving, 'get', '/api/auth/me'); // logged in before the membership ends

    let request!: Promise<any>;
    await db.transaction(async (tx: any) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, athlete.id)).for('update');
      request = Promise.resolve(route === 'single' ? remove(leaving, athlete.id) : send(leaving, 'post', '/api/athletes/bulk-delete', { athleteIds: [athlete.id] }));
      await vi.waitFor(async () => {
        const [{ waiting }] = await db.execute<{ waiting: number }>(sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(waiting).toBeGreaterThan(0);
      }, { timeout: 10_000 });
      await db.delete(userOrganizations).where(and(eq(userOrganizations.userId, leaving.id), eq(userOrganizations.organizationId, mine)));
    });
    const res = await request;

    if (route === 'single') expect(res.status).toBe(403);
    else expect(res.body).toMatchObject({ deleted: 0, failed: 1 });
    expect(await exists(athlete.id)).toBe(true);
  });

  // A new table that is deleted with the athlete: give it an organization_id, add its path to athlete-delete-check.ts, or add it here if it has no organization
  it('knows the organization of every table that goes with the athlete', () => {
    expect(WITHOUT_ORGANIZATION.map((column) => `${getTableName(column.table)}.${column.name}`).sort()).toEqual([
      'account_linking_tokens.user_id', 'api_tokens.user_id', 'athlete_profiles.user_id', 'email_verification_tokens.user_id', 'goals.user_id',
      'notification_history.user_id', 'notification_preferences.user_id', 'password_reset_tokens.user_id', 'push_subscriptions.user_id', 'user_global_athlete_links.user_id',
    ]);
  });
});
