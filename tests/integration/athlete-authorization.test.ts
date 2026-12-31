/**
 * Security regression tests for athlete management authorization.
 *
 * Guards against two authorization gaps:
 *  1. DELETE /api/athletes/:id and PATCH /api/athletes/:id/status used
 *     requireAthleteAccessPermission, whose self-access branch let an athlete
 *     delete their own account or re-activate themselves after an admin
 *     deactivated them.
 *  2. POST /api/athletes/bulk-delete and /bulk-invite checked org membership
 *     only (no role), so any athlete-role member could delete/invite teammates.
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { storage } from '../../packages/api/storage';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import type { Organization, User, Team } from '@shared/schema';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';
import { isAthleteOnlyAccount } from '../../packages/api/middleware/athlete-permissions';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { db } from '../../packages/api/db';
import { parentAthleteLinks } from '@shared/schema';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

const PASSWORD = 'TestPass123!';

describe('Athlete management authorization', () => {
  let org: Organization;
  let team: Team;
  let orgAdmin: User;
  let coach: User;
  let app: express.Express;
  const trackedUserIds: string[] = [];

  let seq = 0;
  async function makeUser(role: 'org_admin' | 'coach' | 'athlete'): Promise<User> {
    const uniq = `${Date.now()}${seq++}`;
    const user = await storage.createUser({
      birthDate: '1990-01-01', // the profile gate requires a birthdate
      username: `wave1${role.replace('_', '')}${uniq}`,
      password: PASSWORD,
      emails: [`wave1${role.replace('_', '')}${uniq}@test.com`],
      firstName: 'Test',
      lastName: role,
    });
    await storage.addUserToOrganization(user.id, org.id, role);
    trackedUserIds.push(user.id);
    return user;
  }

  async function agentFor(user: User) {
    const agent = request.agent(app);
    await agent
      .post('/api/auth/login')
      .send({ username: user.username, password: PASSWORD })
      .expect(200);
    return agent;
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set.');
    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    await registerRoutes(app);

    org = await storage.createOrganization({
      name: `Wave1 Athlete Auth Org ${Date.now()}`,
      description: 'athlete authorization tests',
    });
    team = await storage.createTeam({
      name: `Wave1 Auth Team ${Date.now()}`,
      level: 'Club',
      organizationId: org.id,
    });
    orgAdmin = await makeUser('org_admin');
    coach = await makeUser('coach');
  });

  afterAll(async () => {
    await purgeTestRows({ userIds: trackedUserIds, orgIds: [org?.id] });
  });

  it('forbids an athlete from deleting their own account', async () => {
    const athlete = await makeUser('athlete');
    const agent = await agentFor(athlete);

    const res = await agent.delete(`/api/athletes/${athlete.id}`);

    expect(res.status).toBe(403);
    expect(await storage.getUser(athlete.id)).toBeTruthy();
  });

  it('forbids an athlete from re-activating themselves via status toggle', async () => {
    const athlete = await makeUser('athlete');
    // Log in while active (a deactivated user cannot authenticate), then the
    // admin deactivates them; the athlete's existing session must not be able
    // to reverse it. The per-request check now ends that session outright.
    const agent = await agentFor(athlete);
    await storage.updateUser(athlete.id, { isActive: false });

    const res = await agent
      .patch(`/api/athletes/${athlete.id}/status`)
      .send({ isActive: true });

    expect(res.status).toBe(401);
    const after = await storage.getUser(athlete.id);
    expect(after?.isActive).toBe(false);
  });

  it('forbids an athlete from bulk-deleting a teammate', async () => {
    const attacker = await makeUser('athlete');
    const victim = await makeUser('athlete');
    const agent = await agentFor(attacker);

    const res = await agent
      .post('/api/athletes/bulk-delete')
      .send({ athleteIds: [victim.id] });

    expect(res.status).toBe(403);
    expect(await storage.getUser(victim.id)).toBeTruthy();
  });

  it('forbids an athlete from bulk-inviting teammates', async () => {
    const attacker = await makeUser('athlete');
    const target = await makeUser('athlete');
    const agent = await agentFor(attacker);

    const res = await agent
      .post('/api/athletes/bulk-invite')
      .send({ athleteIds: [target.id], organizationId: org.id });

    expect(res.status).toBe(403);
  });

  it('still allows an org admin to delete an athlete', async () => {
    const athlete = await makeUser('athlete');
    const agent = await agentFor(orgAdmin);

    const res = await agent.delete(`/api/athletes/${athlete.id}`);

    expect(res.status).toBe(200);
    expect(await storage.getUser(athlete.id)).toBeFalsy();
  });

  it('still allows a coach to bulk-delete an athlete in the org', async () => {
    const athlete = await makeUser('athlete');
    // bulk-delete scopes each athlete by their team's organization, so the
    // athlete must be on a team in the org for the coach to reach them.
    await storage.addUserToTeam(athlete.id, team.id);
    const agent = await agentFor(coach);

    const res = await agent
      .post('/api/athletes/bulk-delete')
      .send({ athleteIds: [athlete.id] });

    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(1);
  });

  // Deleting a coach used to remove every measurement that coach had entered for other people.
  it("keeps other athletes' measurements when the person who entered them is deleted", async () => {
    const enterer = await makeUser('coach');
    const athlete = await makeUser('athlete');
    const row = await new MeasurementService().createMeasurement(
      { userId: athlete.id, date: '2026-01-15', metric: 'VERTICAL_JUMP', value: 24 },
      enterer.id,
      'coach',
      undefined,
      { authorizedOrganizationId: org.id },
    );

    await storage.deleteAthlete(enterer.id);

    expect(await storage.getMeasurement(row.id)).toBeTruthy();
  });

  it('refuses to delete a coach through the athlete delete route', async () => {
    const target = await makeUser('coach');
    const agent = await agentFor(orgAdmin);

    const res = await agent.delete(`/api/athletes/${target.id}`);

    expect(res.status).toBe(403);
    expect(await storage.getUser(target.id)).toBeTruthy();
  });

  it('skips a coach in bulk delete but still deletes the athlete beside them', async () => {
    const target = await makeUser('coach');
    const athlete = await makeUser('athlete');
    const agent = await agentFor(orgAdmin);

    const res = await agent
      .post('/api/athletes/bulk-delete')
      .send({ athleteIds: [target.id, athlete.id] });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: 1, failed: 1 });
    expect(await storage.getUser(target.id)).toBeTruthy();
  });

  it('does not treat an id without an account as an athlete account', async () => {
    expect(await isAthleteOnlyAccount(randomUUID())).toBe(false);
  });

  // Site admins skip the management middleware, so the account check is the only thing in their way.
  describe('delete routes as a site admin', () => {
    async function siteAdminAgent() {
      const admin = await makeUser('athlete');
      await storage.updateUser(admin.id, { isSiteAdmin: true });
      return agentFor(admin);
    }

    it('refuses a coach, in single and bulk delete', async () => {
      const target = await makeUser('coach');
      const agent = await siteAdminAgent();

      expect((await agent.delete(`/api/athletes/${target.id}`)).status).toBe(403);
      const bulk = await agent.post('/api/athletes/bulk-delete').send({ athleteIds: [target.id] });
      expect(bulk.body).toMatchObject({ deleted: 0, failed: 1 });
      expect(await storage.getUser(target.id)).toBeTruthy();
    });

    it('refuses a parent, who has no organization membership', async () => {
      const child = await makeUser('athlete');
      const parent = await makeUser('athlete');
      await storage.removeUserFromOrganization(parent.id, org.id);
      await db.insert(parentAthleteLinks).values({
        parentEmail: 'parent@test.com', parentUserId: parent.id, athleteUserId: child.id,
      });
      const agent = await siteAdminAgent();

      const res = await agent.delete(`/api/athletes/${parent.id}`);

      await db.delete(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, child.id));
      expect(res.status).toBe(403);
      expect(await storage.getUser(parent.id)).toBeTruthy();
    });

    it('still deletes an athlete with no organization', async () => {
      const athlete = await makeUser('athlete');
      await storage.removeUserFromOrganization(athlete.id, org.id);
      const agent = await siteAdminAgent();

      const res = await agent.delete(`/api/athletes/${athlete.id}`);

      expect(res.status).toBe(200);
      expect(await storage.getUser(athlete.id)).toBeFalsy();
    });
  });
});
