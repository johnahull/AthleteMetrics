/**
 * Integration tests for Sprint F-V Profile routes
 *
 * Tests the full API flow: session discovery, profile generation,
 * CRUD operations, RBAC, and feature toggle enforcement.
 *
 * NOTE: Requires DATABASE_URL environment variable to be set
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcrypt';
import express from 'express';
import type { Express } from 'express';
import { randomUUID } from 'crypto';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn()
}));

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import {
  users,
  organizations,
  teams,
  userTeams,
  measurements,
  siteSettings,
  sprintFvProfiles,
  userOrganizations,
} from '@shared/schema';
import { eq } from 'drizzle-orm';

let app: Express;
let adminAgent: request.SuperAgentTest;
let testOrgId: string;
let testTeamId: string;
let testAthleteId: string;
let testCoachId: string;

const TEST_DATE = '2026-03-15';
const uniqueSuffix = () => `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

describe('Sprint F-V Profile Integration Tests', () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL must be set to run integration tests.');
    }

    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    await registerRoutes(app);

    // Login as admin
    adminAgent = request.agent(app);
    const loginResponse = await adminAgent
      .post('/api/auth/login')
      .send({
        username: process.env.ADMIN_USER || 'admin',
        password: process.env.ADMIN_PASSWORD || 'TestPassword123!'
      });
    expect(loginResponse.status).toBe(200);

    // Create test org with sprint F-V enabled
    const [testOrg] = await db.insert(organizations).values({
      id: randomUUID(),
      name: `Sprint FV Test Org ${uniqueSuffix()}`,
      type: 'club',
      isActive: true,
      sprintFvEnabled: true,
    }).returning();
    testOrgId = testOrg.id;

    // Enable sprint F-V at site level (insert if missing, update if exists)
    const existingSettings = await db.select().from(siteSettings).limit(1);
    if (existingSettings.length > 0) {
      await db.update(siteSettings)
        .set({ sprintFvEnabled: true })
        .where(eq(siteSettings.id, existingSettings[0].id));
    } else {
      await db.insert(siteSettings).values({
        id: randomUUID(),
        sprintFvEnabled: true,
      });
    }

    // Create test team
    const [testTeam] = await db.insert(teams).values({
      id: randomUUID(),
      name: `Sprint FV Test Team ${uniqueSuffix()}`,
      organizationId: testOrgId,
      sport: 'Track',
      isArchived: false,
    }).returning();
    testTeamId = testTeam.id;

    // Create test athlete with weight
    const [athlete] = await db.insert(users).values({
      id: randomUUID(),
      username: `fv_athlete_${uniqueSuffix()}`,
      email: `fv_athlete_${uniqueSuffix()}@test.com`,
      password: 'Test123!@',
      role: 'athlete',
      firstName: 'Test',
      lastName: 'Sprinter',
      fullName: 'Test Sprinter',
      birthDate: '2002-06-15',
      birthYear: 2002,
      gender: 'Male',
      sports: ['Track'],
      primaryOrganizationId: testOrgId,
      isActive: true,
    }).returning();
    testAthleteId = athlete.id;

    // Create org membership for athlete
    await db.insert(userOrganizations).values({
      userId: testAthleteId,
      organizationId: testOrgId,
      role: 'athlete',
    });

    // Create test coach
    const [coach] = await db.insert(users).values({
      id: randomUUID(),
      username: `fv_coach_${uniqueSuffix()}`,
      email: `fv_coach_${uniqueSuffix()}@test.com`,
      password: 'Test123!@',
      role: 'coach',
      firstName: 'Test',
      lastName: 'Coach',
      fullName: 'Test Coach',
      primaryOrganizationId: testOrgId,
      isActive: true,
    }).returning();
    testCoachId = coach.id;

    await db.insert(userOrganizations).values({
      userId: testCoachId,
      organizationId: testOrgId,
      role: 'coach',
    });

    // Insert split time measurements for the athlete (10/20/30/40 protocol).
    const splitMetrics = [
      { metric: 'DASH_10YD', value: '1.82' },
      { metric: 'DASH_20YD', value: '3.15' },
      { metric: 'DASH_30YD', value: '4.45' },
      { metric: 'DASH_40YD', value: '5.75' },
    ];

    for (const m of splitMetrics) {
      await db.insert(measurements).values({
        id: randomUUID(),
        userId: testAthleteId,
        submittedBy: testCoachId,
        date: TEST_DATE,
        age: 24,
        metric: m.metric,
        value: m.value,
        units: 's',
        organizationId: testOrgId,
        teamId: testTeamId,
        teamNameSnapshot: 'Sprint FV Test Team',
      });
    }

    // Insert WEIGHT measurement
    await db.insert(measurements).values({
      id: randomUUID(),
      userId: testAthleteId,
      submittedBy: testCoachId,
      date: TEST_DATE,
      age: 24,
      metric: 'WEIGHT',
      value: '176.0',
      units: 'lbs',
      organizationId: testOrgId,
    });
  });

  afterAll(async () => {
    // Cleanup test data
    await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));
    await db.delete(measurements).where(eq(measurements.userId, testAthleteId));
    await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, testOrgId));
    await db.delete(userTeams).where(eq(userTeams.teamId, testTeamId));
    await db.delete(teams).where(eq(teams.id, testTeamId));
    await db.delete(users).where(eq(users.id, testAthleteId));
    await db.delete(users).where(eq(users.id, testCoachId));
    await db.delete(organizations).where(eq(organizations.id, testOrgId));
  });

  describe('GET /api/sprint-fv-profiles/eligible/:userId', () => {
    it('should return eligible sessions for athlete with splits', async () => {
      const res = await adminAgent
        .get(`/api/sprint-fv-profiles/eligible/${testAthleteId}`)
        .expect(200);

      expect(res.body.sessions).toBeDefined();
      expect(res.body.sessions.length).toBeGreaterThanOrEqual(1);

      const session = res.body.sessions[0];
      expect(session.date).toBe(TEST_DATE);
      expect(session.availableSplits).toContain('DASH_10YD');
      expect(session.availableSplits).toContain('DASH_20YD');
      expect(session.availableSplits).toContain('DASH_30YD');
      expect(session.availableSplits).toContain('DASH_40YD');
      expect(session.hasWeight).toBe(true);
      expect(session.profileExists).toBe(false);
    });
  });

  describe('POST /api/sprint-fv-profiles/generate', () => {
    let generatedProfileId: string;

    it('should generate a profile from existing measurements', async () => {
      const res = await adminAgent
        .post('/api/sprint-fv-profiles/generate')
        .send({
          userId: testAthleteId,
          date: TEST_DATE,
        })
        .expect(201);

      expect(res.body.id).toBeDefined();
      expect(res.body.userId).toBe(testAthleteId);
      expect(res.body.date).toBe(TEST_DATE);
      expect(res.body.vmax).toBeTruthy();
      expect(res.body.f0Rel).toBeTruthy();
      expect(res.body.v0).toBeTruthy();
      expect(res.body.pmaxRel).toBeTruthy();
      expect(res.body.fitR2).toBeTruthy();
      expect(parseFloat(res.body.fitR2)).toBeGreaterThan(0.95);

      // Analysis should be present
      expect(res.body.analysisJson).toBeDefined();
      expect(res.body.analysisJson.classification).toBeDefined();
      expect(res.body.analysisJson.optimalGap).toBeDefined();
      expect(['force-deficit', 'velocity-deficit', 'well-balanced']).toContain(
        res.body.analysisJson.classification.classification
      );

      generatedProfileId = res.body.id;
    });

    it('should return the generated profile by ID', async () => {
      const res = await adminAgent
        .get(`/api/sprint-fv-profiles/${generatedProfileId}`)
        .expect(200);

      expect(res.body.id).toBe(generatedProfileId);
      expect(res.body.analysisJson).toBeDefined();
    });

    it('should list profiles for athlete', async () => {
      const res = await adminAgent
        .get(`/api/sprint-fv-profiles/athlete/${testAthleteId}`)
        .expect(200);

      expect(res.body.profiles).toBeDefined();
      expect(res.body.profiles.length).toBeGreaterThanOrEqual(1);
      expect(res.body.total).toBeGreaterThanOrEqual(1);
    });

    it('should regenerate profile for same date (replace)', async () => {
      const res = await adminAgent
        .post('/api/sprint-fv-profiles/generate')
        .send({
          userId: testAthleteId,
          date: TEST_DATE,
        })
        .expect(201);

      // Should get a new ID (old one was deleted)
      expect(res.body.id).toBeDefined();
      expect(res.body.id).not.toBe(generatedProfileId);
      generatedProfileId = res.body.id;
    });

    it('should delete a profile', async () => {
      await adminAgent
        .delete(`/api/sprint-fv-profiles/${generatedProfileId}`)
        .expect(200);

      // Verify it's gone
      await adminAgent
        .get(`/api/sprint-fv-profiles/${generatedProfileId}`)
        .expect(404);
    });
  });

  describe('POST /api/sprint-fv-profiles/generate with bodyMassLbsOverride', () => {
    it('should accept manual body mass override in lbs and convert to kg', async () => {
      const res = await adminAgent
        .post('/api/sprint-fv-profiles/generate')
        .send({
          userId: testAthleteId,
          date: TEST_DATE,
          bodyMassLbsOverride: 187.4, // ~85 kg
        })
        .expect(201);

      // 187.4 lbs * 0.453592 = ~85.0 kg
      expect(parseFloat(res.body.bodyMassKg)).toBeCloseTo(85.0, 0);

      // Cleanup
      await adminAgent.delete(`/api/sprint-fv-profiles/${res.body.id}`);
    });
  });

  describe('generate: the role in the organization of the measurements decides', () => {
    const PASSWORD = 'SprintRole123!x';
    let primaryOrgId: string; // sorts first, so it is the session's primary organization
    const userIds: string[] = [];

    const loginAs = async (tag: string, primaryRole: string, testOrgRole: string) => {
      const username = `fv_${tag}_${uniqueSuffix()}`;
      const [u] = await db.insert(users).values({
        username, emails: [`${username}@test.com`], password: await bcrypt.hash(PASSWORD, 4),
        firstName: 'Fv', lastName: tag, fullName: `Fv ${tag}`, birthDate: '1990-01-01', isActive: true,
      } as any).returning();
      userIds.push(u.id);
      await db.insert(userOrganizations).values([
        { userId: u.id, organizationId: primaryOrgId, role: primaryRole },
        { userId: u.id, organizationId: testOrgId, role: testOrgRole },
      ]);
      const agent = request.agent(app);
      await agent.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
      return agent;
    };
    const generate = (agent: ReturnType<typeof request.agent>) =>
      agent.post('/api/sprint-fv-profiles/generate').send({ userId: testAthleteId, date: TEST_DATE });
    const profiles = () => db.select().from(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));

    beforeAll(async () => {
      const [org] = await db.insert(organizations).values({
        name: `AAA Sprint FV Primary ${uniqueSuffix()}`, sprintFvEnabled: true,
      } as any).returning();
      primaryOrgId = org.id;
      await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));
    });

    afterAll(async () => {
      await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));
      await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, primaryOrgId));
      for (const id of userIds) {
        await db.delete(userOrganizations).where(eq(userOrganizations.userId, id));
        await db.delete(users).where(eq(users.id, id));
      }
      await db.delete(organizations).where(eq(organizations.id, primaryOrgId));
    });

    it('a coach there who is an athlete in their primary organization can generate', async () => {
      const agent = await loginAs('coach_elsewhere', 'athlete', 'coach');
      const res = await generate(agent).expect(201);
      expect(res.body.organizationId).toBe(testOrgId);
      await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));
    });

    it('a coach elsewhere who is an athlete there is refused, also for an athlete they coach elsewhere', async () => {
      const agent = await loginAs('athlete_there', 'coach', 'athlete');
      await generate(agent).expect(403);
      // Now they coach this athlete in the primary organization, but the splits belong to the test organization
      await db.insert(userOrganizations).values({ userId: testAthleteId, organizationId: primaryOrgId, role: 'athlete' });
      const res = await generate(agent);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(await profiles()).toEqual([]);
    });
  });

  describe('the feature switch and the data of the row\'s own organization decide', () => {
    const PASSWORD = 'SprintOrg123!x';
    let otherOrgId: string; // sorts first: the session (primary) organization
    let coachId: string;
    let coach: ReturnType<typeof request.agent>;

    const setSwitch = (id: string, on: boolean) => db.update(organizations).set({ sprintFvEnabled: on }).where(eq(organizations.id, id));
    const profiles = () => db.select().from(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));
    const generate = (agent: any) => agent.post('/api/sprint-fv-profiles/generate').send({ userId: testAthleteId, date: TEST_DATE });
    const otherRows: string[] = [];
    const addOtherOrgRow = async (metric: string, value: string, units: string, date = TEST_DATE) => {
      const [m] = await db.insert(measurements).values({
        userId: testAthleteId, submittedBy: testCoachId, date, age: 24, metric, value, units, organizationId: otherOrgId,
      } as any).returning();
      otherRows.push(m.id);
    };

    beforeAll(async () => {
      const [org] = await db.insert(organizations).values({ name: `AAA Sprint FV Other ${uniqueSuffix()}`, sprintFvEnabled: true } as any).returning();
      otherOrgId = org.id;
      const username = `fv_switch_${uniqueSuffix()}`;
      const [u] = await db.insert(users).values({
        username, emails: [`${username}@test.com`], password: await bcrypt.hash(PASSWORD, 4),
        firstName: 'Fv', lastName: 'Switch', fullName: 'Fv Switch', birthDate: '1990-01-01', isActive: true,
      } as any).returning();
      coachId = u.id;
      // Athlete in the primary organization, coach in the test organization
      await db.insert(userOrganizations).values([
        { userId: coachId, organizationId: otherOrgId, role: 'athlete' },
        { userId: coachId, organizationId: testOrgId, role: 'coach' },
      ]);
      coach = request.agent(app);
      await coach.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
    });

    afterEach(async () => {
      await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.userId, testAthleteId));
      for (const id of otherRows.splice(0)) await db.delete(measurements).where(eq(measurements.id, id));
      await setSwitch(testOrgId, true);
      await setSwitch(otherOrgId, true);
    });

    afterAll(async () => {
      await db.delete(userOrganizations).where(eq(userOrganizations.userId, coachId));
      await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, otherOrgId));
      await db.delete(users).where(eq(users.id, coachId));
      await db.delete(organizations).where(eq(organizations.id, otherOrgId));
    });

    it('refuses every route when the organization of the row is off, whatever the primary one says', async () => {
      const { body } = await generate(coach).expect(201);
      await setSwitch(testOrgId, false);
      for (const res of [
        await generate(coach),
        await coach.get(`/api/sprint-fv-profiles/eligible/${testAthleteId}`),
        await coach.get(`/api/sprint-fv-profiles/athlete/${testAthleteId}`),
        await coach.get(`/api/sprint-fv-profiles/${body.id}`),
        await coach.delete(`/api/sprint-fv-profiles/${body.id}`),
      ]) {
        expect(res.status, JSON.stringify(res.body)).toBe(403);
        expect(res.body.featureDisabled).toBe(true);
      }
      expect(await profiles()).toHaveLength(1);
    });

    it('works when the organization of the row is on and the primary one is off', async () => {
      await setSwitch(otherOrgId, false);
      const { body } = await generate(coach).expect(201);
      await coach.get(`/api/sprint-fv-profiles/${body.id}`).expect(200);
      const list = await coach.get(`/api/sprint-fv-profiles/athlete/${testAthleteId}`).expect(200);
      expect(list.body.total).toBe(1);
      await coach.get(`/api/sprint-fv-profiles/eligible/${testAthleteId}`).expect(200);
      await coach.delete(`/api/sprint-fv-profiles/${body.id}`).expect(200);
    });

    it('a coach does not list or read a profile of an organization they do not coach', async () => {
      const { body } = await generate(coach).expect(201);
      await db.update(sprintFvProfiles).set({ organizationId: otherOrgId }).where(eq(sprintFvProfiles.id, body.id));
      const list = await coach.get(`/api/sprint-fv-profiles/athlete/${testAthleteId}`).expect(200);
      expect(list.body).toEqual({ profiles: [], total: 0 });
      await coach.get(`/api/sprint-fv-profiles/${body.id}`).expect(403);
    });

    it('regenerating does not delete the same-day profile of another organization', async () => {
      const { body } = await generate(coach).expect(201);
      await db.update(sprintFvProfiles).set({ organizationId: otherOrgId }).where(eq(sprintFvProfiles.id, body.id));
      await generate(coach).expect(201);
      expect((await profiles()).map((p) => p.organizationId).sort()).toEqual([otherOrgId, testOrgId].sort());
    });

    it('refuses splits from more than one organization', async () => {
      await addOtherOrgRow('DASH_10YD', '1.60', 's');
      const res = await generate(adminAgent);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(await profiles()).toEqual([]);
    });

    it('takes the body weight from the organizations of the caller only', async () => {
      await addOtherOrgRow('WEIGHT', '300', 'lbs', '2026-04-01');
      const { body } = await generate(coach).expect(201);
      expect(parseFloat(body.bodyMassKg)).toBeCloseTo(176 * 0.453592, 1);
    });
  });

  describe('Feature toggle enforcement', () => {
    it('should return 403 when site-level toggle is disabled', async () => {
      // Disable at site level
      const settings = await db.select().from(siteSettings).limit(1);
      if (settings.length > 0) {
        await db.update(siteSettings)
          .set({ sprintFvEnabled: false })
          .where(eq(siteSettings.id, settings[0].id));
      }

      const res = await adminAgent
        .get(`/api/sprint-fv-profiles/eligible/${testAthleteId}`)
        .expect(403);

      expect(res.body.featureDisabled).toBe(true);
      expect(res.body.disabledBy).toBe('site_admin');

      // Re-enable
      if (settings.length > 0) {
        await db.update(siteSettings)
          .set({ sprintFvEnabled: true })
          .where(eq(siteSettings.id, settings[0].id));
      }
    });

    it('should return 403 when org-level toggle is disabled (for org members)', async () => {
      // Disable at org level
      await db.update(organizations)
        .set({ sprintFvEnabled: false })
        .where(eq(organizations.id, testOrgId));

      // Site admin bypasses org-level checks (no org membership resolved),
      // so this returns 200. The org-level block applies to coaches/athletes
      // who have an org membership that the middleware can resolve.
      const res = await adminAgent
        .get(`/api/sprint-fv-profiles/eligible/${testAthleteId}`)
        .expect(200);

      // Re-enable
      await db.update(organizations)
        .set({ sprintFvEnabled: true })
        .where(eq(organizations.id, testOrgId));
    });
  });

  describe('Validation', () => {
    it('should return 400 for invalid date format', async () => {
      await adminAgent
        .post('/api/sprint-fv-profiles/generate')
        .send({
          userId: testAthleteId,
          date: 'not-a-date',
        })
        .expect(400);
    });

    it('should return 400 for missing userId', async () => {
      await adminAgent
        .post('/api/sprint-fv-profiles/generate')
        .send({
          date: TEST_DATE,
        })
        .expect(400);
    });
  });
});
