/**
 * Team writes and coach-only reads use the caller's role in the organization the data belongs to, never the session
 * role (the role in the caller's FIRST organization, alphabetically by name).
 *
 *   - coachAathleteB (coach in A, athlete in B): must NOT act as a coach in B (team writes, athlete stats, goals,
 *     achievements, LLM export, leaderboard, most-improved, at-risk, dashboard trends, benchmark status, sprint F-V);
 *   - athleteAcoachB (athlete in A, coach in B): must be allowed to do coach work in B;
 *   - a plain coach / org admin of B and a site admin: unchanged.
 *
 * The org names start with "Aaa" and "Bbb" so organization A is always the "first" one.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';
process.env.BYPASS_ANALYTICS_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { db } from '../../packages/api/db';
import { goals, measurements, organizations, siteMetrics, siteSettings, sprintFvProfiles, teams, userOrganizations, users, userTeams } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

// Lift the team mutation and analytics limiters so the whole file fits in one window
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, MUTATION: 1000 } };
});

import { registerRoutes } from '../../packages/api/routes';
import { storage } from '../../packages/api/storage';

const PASSWORD = 'OrgRole3a123!';

describe('team writes and coach reads use the role in the data\'s organization', () => {
  let app: Express;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tag = suffix.replace(/[^a-z0-9]/gi, '');
  const METRIC = `ORGROLE3A_${tag}`.toUpperCase();
  let metricCreated = false;
  let orgA: string;
  let orgB: string;
  let teamB: string;
  const extraTeams: string[] = [];
  let aB: any, coachB: any, adminB: any, siteAdmin: any, coachAathleteB: any, athleteAcoachB: any;
  // parentB: a parent member of B; aNoTeamB: an athlete of B on no team; aAB: an athlete of both A and B;
  // coachC: a coach of C, where aB is only on an INACTIVE team
  let parentB: any, aNoTeamB: any, aAB: any, coachC: any;
  // coachAB: a coach of both A and B; aAonly: an athlete of A only
  let coachAB: any, aAonly: any;
  let orgC: string;
  let teamC: string;
  let goalB: string;
  let sprintSettings: { id: string; sprintFvEnabled: boolean | null } | null = null;
  let sprintSettingsInserted: string | null = null;
  const cookies: Record<string, string> = {};

  const mk = async (name: string, hashed: string, extra: Record<string, unknown> = {}) =>
    (
      await db
        .insert(users)
        .values({
          username: `orgrole3a-${name}-${suffix}`,
          emails: [`orgrole3a-${name}-${suffix}@test.com`],
          password: hashed,
          firstName: 'Orgrole',
          lastName: `${name}${tag}`,
          fullName: `Orgrole ${name}`,
          birthDate: '2008-01-01',
          birthYear: 2008,
          ...extra,
        } as any)
        .returning()
    )[0];

  const newTeamB = async () => {
    const [t] = await db
      .insert(teams)
      .values({ name: `BBB Extra ${extraTeams.length} ${suffix}`, organizationId: orgB, level: 'Club' } as any)
      .returning();
    extraTeams.push(t.id);
    return t.id as string;
  };

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);

    const inserted = await db
      .insert(siteMetrics)
      .values({ code: METRIC, label: METRIC, unit: 'in', metricType: 'higher_is_better', displayOrder: 990 } as any)
      .onConflictDoNothing()
      .returning({ code: siteMetrics.code });
    metricCreated = inserted.length > 0;

    const [a] = await db.insert(organizations).values({ name: `Aaa Org ${suffix}`, sprintFvEnabled: true } as any).returning();
    const [b] = await db.insert(organizations).values({ name: `Bbb Org ${suffix}`, sprintFvEnabled: true } as any).returning();
    orgA = a.id;
    orgB = b.id;
    const [tb] = await db.insert(teams).values({ name: `BBB Team ${suffix}`, organizationId: orgB, level: 'College' } as any).returning();
    teamB = tb.id;
    const [c] = await db.insert(organizations).values({ name: `Ccc Org ${suffix}` } as any).returning();
    orgC = c.id;
    const [tc] = await db.insert(teams).values({ name: `CCC Team ${suffix}`, organizationId: orgC, level: 'Club' } as any).returning();
    teamC = tc.id;

    const hashed = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
    [aB, coachB, adminB, coachAathleteB, athleteAcoachB] = await Promise.all(
      ['aB', 'coachB', 'adminB', 'coachAathleteB', 'athleteAcoachB'].map((n) => mk(n, hashed)),
    );
    siteAdmin = await mk('siteAdmin', hashed, { isSiteAdmin: true });
    [parentB, aNoTeamB, aAB, coachC, coachAB, aAonly] = await Promise.all(
      ['parentB', 'aNoTeamB', 'aAB', 'coachC', 'coachAB', 'aAonly'].map((n) => mk(n, hashed)),
    );
    await db.insert(userOrganizations).values([
      { userId: aB.id, organizationId: orgB, role: 'athlete' },
      { userId: coachB.id, organizationId: orgB, role: 'coach' },
      { userId: adminB.id, organizationId: orgB, role: 'org_admin' },
      { userId: coachAathleteB.id, organizationId: orgA, role: 'coach' },
      { userId: coachAathleteB.id, organizationId: orgB, role: 'athlete' },
      { userId: athleteAcoachB.id, organizationId: orgA, role: 'athlete' },
      { userId: athleteAcoachB.id, organizationId: orgB, role: 'coach' },
      { userId: parentB.id, organizationId: orgB, role: 'parent' },
      { userId: aNoTeamB.id, organizationId: orgB, role: 'athlete' },
      { userId: aAB.id, organizationId: orgA, role: 'athlete' },
      { userId: aAB.id, organizationId: orgB, role: 'athlete' },
      { userId: coachC.id, organizationId: orgC, role: 'coach' },
      { userId: coachAB.id, organizationId: orgA, role: 'coach' },
      { userId: coachAB.id, organizationId: orgB, role: 'coach' },
      { userId: aAonly.id, organizationId: orgA, role: 'athlete' },
    ] as any);
    const joinedAt = new Date('2020-01-01');
    await db.insert(userTeams).values([
      { userId: aB.id, teamId: teamB, joinedAt, isActive: true },
      { userId: coachAathleteB.id, teamId: teamB, joinedAt, isActive: true },
      { userId: aAB.id, teamId: teamB, joinedAt, isActive: true },
      { userId: aB.id, teamId: teamC, joinedAt, isActive: false, leftAt: new Date('2021-01-01') },
    ] as any);
    const [g] = await db
      .insert(goals)
      .values({
        userId: aB.id,
        metric: METRIC,
        goalType: 'target_value',
        targetValue: '35',
        baselineValue: '30',
        currentValue: '30',
        targetDate: '2099-01-01',
      } as any)
      .returning();
    goalB = g.id;

    // Sprint F-V is gated by a site setting; turn it on for this file and restore it afterwards
    const [existing] = await db.select().from(siteSettings).limit(1);
    if (existing) {
      sprintSettings = { id: existing.id, sprintFvEnabled: existing.sprintFvEnabled };
      await db.update(siteSettings).set({ sprintFvEnabled: true }).where(eq(siteSettings.id, existing.id));
    } else {
      const [row] = await db.insert(siteSettings).values({ sprintFvEnabled: true } as any).returning();
      sprintSettingsInserted = row.id;
    }

    for (const [name, u] of Object.entries({ aB, coachB, adminB, siteAdmin, coachAathleteB, athleteAcoachB, parentB, coachC, coachAB })) {
      const login = await request(app).post('/api/auth/login').send({ username: u.username, password: PASSWORD });
      expect(login.status, `${name} login`).toBe(200);
      cookies[name] = login.headers['set-cookie'][0];
    }
  });

  afterAll(async () => {
    if (sprintSettings) {
      await db.update(siteSettings).set({ sprintFvEnabled: sprintSettings.sprintFvEnabled ?? false }).where(eq(siteSettings.id, sprintSettings.id));
    } else if (sprintSettingsInserted) {
      await db.delete(siteSettings).where(eq(siteSettings.id, sprintSettingsInserted));
    }
    const userIds = [aB, coachB, adminB, siteAdmin, coachAathleteB, athleteAcoachB, parentB, aNoTeamB, aAB, coachC, coachAB, aAonly].filter(Boolean).map((u) => u.id);
    await db.delete(goals).where(inArray(goals.userId, userIds));
    await db.delete(sprintFvProfiles).where(inArray(sprintFvProfiles.userId, userIds));
    await db.delete(measurements).where(inArray(measurements.userId, userIds));
    // Teams created through the API by these tests
    const apiTeams = await db.select({ id: teams.id }).from(teams).where(inArray(teams.organizationId, [orgA, orgB, orgC]));
    const teamIds = apiTeams.map((t) => t.id);
    if (teamIds.length) await db.delete(userTeams).where(inArray(userTeams.teamId, teamIds));
    await db.delete(userOrganizations).where(inArray(userOrganizations.organizationId, [orgA, orgB, orgC]));
    if (teamIds.length) await db.delete(teams).where(inArray(teams.id, teamIds));
    await db.delete(users).where(inArray(users.id, userIds));
    await db.delete(organizations).where(inArray(organizations.id, [orgA, orgB, orgC]));
    if (metricCreated) await db.delete(siteMetrics).where(eq(siteMetrics.code, METRIC));
  });

  describe('the fixture matches the bug report', () => {
    it('gives each mixed user the role of their alphabetically first organization in the session', async () => {
      const roleOf = (r: any) => r.body?.user?.role ?? r.body?.role;
      expect(roleOf(await request(app).get('/api/auth/me').set('Cookie', cookies.coachAathleteB))).toBe('coach');
      expect(roleOf(await request(app).get('/api/auth/me').set('Cookie', cookies.athleteAcoachB))).toBe('athlete');
    });
  });

  describe('team writes (routes/team-routes.ts)', () => {
    const create = (who: string) =>
      request(app).post('/api/teams').set('Cookie', cookies[who]).send({ name: `Created by ${who} ${suffix}`, organizationId: orgB, level: 'Club' });
    const update = (who: string, id: string) => request(app).put(`/api/teams/${id}`).set('Cookie', cookies[who]).send({ name: `Renamed by ${who} ${suffix}` });
    const remove = (who: string, id: string) => request(app).delete(`/api/teams/${id}`).set('Cookie', cookies[who]);
    const archive = (who: string, id: string) => request(app).post(`/api/teams/${id}/archive`).set('Cookie', cookies[who]).send({});
    const unarchive = (who: string, id: string) => request(app).post(`/api/teams/${id}/unarchive`).set('Cookie', cookies[who]).send({});
    const addMember = (who: string, id: string) => request(app).post(`/api/teams/${id}/members`).set('Cookie', cookies[who]).send({ userId: aB.id });
    const patchMember = (who: string, id: string) =>
      request(app).patch(`/api/teams/${id}/members/${aB.id}`).set('Cookie', cookies[who]).send({ season: '2026' });
    const removeMember = (who: string, id: string) => request(app).delete(`/api/teams/${id}/members/${aB.id}`).set('Cookie', cookies[who]);

    const teamExists = async (id: string) => (await db.select({ id: teams.id }).from(teams).where(eq(teams.id, id))).length === 1;
    const activeOn = async (id: string) =>
      (await db.select().from(userTeams).where(eq(userTeams.teamId, id))).some((m) => m.userId === aB.id && m.isActive);
    const putOnTeam = async (id: string) =>
      db.insert(userTeams).values({ userId: aB.id, teamId: id, joinedAt: new Date('2020-01-01'), isActive: true } as any);

    it('coach in A / athlete in B cannot create, update, archive, unarchive or delete a team of B', async () => {
      const created = await create('coachAathleteB');
      expect(created.status, JSON.stringify(created.body)).toBe(403);

      const id = await newTeamB();
      expect((await update('coachAathleteB', id)).status).toBe(403);
      expect((await archive('coachAathleteB', id)).status).toBe(403);
      await db.update(teams).set({ isArchived: true, archivedAt: new Date() } as any).where(eq(teams.id, id));
      expect((await unarchive('coachAathleteB', id)).status).toBe(403);
      expect((await remove('coachAathleteB', id)).status).toBe(403);
      expect(await teamExists(id)).toBe(true);
    });

    it('a refused team write is recorded as an authorization failure', async () => {
      const id = await newTeamB();
      const spy = vi.spyOn(storage, 'createSecurityEvent').mockResolvedValue(undefined as any);
      try {
        expect((await update('coachAathleteB', id)).status).toBe(403);
        expect((await addMember('coachAathleteB', id)).status).toBe(403);
        expect((await remove('athleteAcoachB', id)).status).toBe(403);
        // not a member of the team's organization at all: logged as an access failure with the caller's organizations
        expect((await update('coachC', id)).status).toBe(403);
        const events = spy.mock.calls
          .map(([e]: any[]) => e)
          .filter((e: any) => e.eventType === 'authorization_failed' && e.eventData.includes('"resource":"team"'));
        expect(events).toHaveLength(4);
        const access = events.filter((e: any) => e.eventData.includes('"action":"access"'));
        expect(access).toHaveLength(1);
        expect(access[0].eventData).toContain(orgC);
      } finally {
        spy.mockRestore();
      }
    });

    it('coach in A / athlete in B cannot add, update or remove members of a team of B', async () => {
      const id = await newTeamB();
      expect((await addMember('coachAathleteB', id)).status).toBe(403);
      expect(await activeOn(id)).toBe(false);
      await putOnTeam(id);
      expect((await patchMember('coachAathleteB', id)).status).toBe(403);
      expect((await removeMember('coachAathleteB', id)).status).toBe(403);
      expect(await activeOn(id)).toBe(true);
    });

    it.each(['athleteAcoachB', 'coachB', 'siteAdmin'])('%s can create, update, archive and unarchive a team of B', async (who) => {
      const created = await create(who);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.organizationId ?? created.body.organization?.id).toBe(orgB);

      const id = await newTeamB();
      expect((await update(who, id)).status).toBe(200);
      expect((await archive(who, id)).status).toBe(200);
      expect((await unarchive(who, id)).status).toBe(200);
    });

    it.each(['athleteAcoachB', 'coachB', 'siteAdmin'])('%s can add, update and remove members of a team of B', async (who) => {
      const id = await newTeamB();
      const added = await addMember(who, id);
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      expect((await patchMember(who, id)).status).toBe(200);
      expect((await removeMember(who, id)).status).toBe(200);
      expect(await activeOn(id)).toBe(false);
    });

    it('delete needs org admin of the team\'s organization: a coach of B cannot, an org admin of B and a site admin can', async () => {
      const id = await newTeamB();
      expect((await remove('athleteAcoachB', id)).status).toBe(403);
      expect((await remove('coachB', id)).status).toBe(403);
      expect((await remove('adminB', id)).status).toBe(200);
      expect(await teamExists(id)).toBe(false);
      const id2 = await newTeamB();
      expect((await remove('siteAdmin', id2)).status).toBe(200);
    });

    it('a team created without organizationId goes to the first organization and needs a coach role there', async () => {
      // athleteAcoachB's first organization is A, where they are an athlete
      const res = await request(app).post('/api/teams').set('Cookie', cookies.athleteAcoachB).send({ name: `No org ${suffix}`, level: 'Club' });
      expect(res.status, JSON.stringify(res.body)).toBe(403);
    });
  });

  describe('athlete-scoped coach reads', () => {
    const reads: Array<[string, () => string]> = [
      ['athlete stats', () => `/api/analytics/athletes/${aB.id}/stats`],
      ['user stats', () => `/api/analytics/users/${aB.id}/stats`],
      ['goal list', () => `/api/goals?userId=${aB.id}`],
      ['one goal', () => `/api/goals/${goalB}`],
      ['achievements', () => `/api/achievements/user?userId=${aB.id}`],
      ['LLM export', () => `/api/athletes/${aB.id}/llm-export`],
      ['benchmark status', () => `/api/organizations/${orgB}/athletes/${aB.id}/benchmark-status`],
      ['sprint F-V eligible sessions', () => `/api/sprint-fv-profiles/eligible/${aB.id}`],
    ];

    it.each(reads)('coach in A / athlete in B cannot read %s of an athlete of B', async (_name, url) => {
      const res = await request(app).get(url()).set('Cookie', cookies.coachAathleteB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(403);
    });

    it.each(reads)('athlete in A / coach in B can read %s of an athlete of B', async (_name, url) => {
      const res = await request(app).get(url()).set('Cookie', cookies.athleteAcoachB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    });

    it.each(reads)('a plain coach of B can still read %s of an athlete of B', async (_name, url) => {
      const res = await request(app).get(url()).set('Cookie', cookies.coachB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    });

    it.each(reads)(
      'a site admin can still read %s',
      async (_name, url) => {
        const res = await request(app).get(url()).set('Cookie', cookies.siteAdmin);
        expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      },
    );

    it.each(reads)('an org admin of B can read %s of an athlete of B', async (_name, url) => {
      const res = await request(app).get(url()).set('Cookie', cookies.adminB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    });

    it.each(reads)('a parent member of B cannot read %s of an athlete of B', async (_name, url) => {
      const res = await request(app).get(url()).set('Cookie', cookies.parentB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(403);
    });

    it('a coach of B reads the achievements of a B member who is on no team', async () => {
      const res = await request(app).get(`/api/achievements/user?userId=${aNoTeamB.id}`).set('Cookie', cookies.coachB);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });

    it('an inactive team does not make a coach of its organization a reader of the athlete', async () => {
      for (const url of [`/api/analytics/athletes/${aB.id}/stats`, `/api/goals?userId=${aB.id}`, `/api/athletes/${aB.id}/llm-export`]) {
        const res = await request(app).get(url).set('Cookie', cookies.coachC);
        expect(res.status, `${url} ${JSON.stringify(res.body).slice(0, 200)}`).toBe(403);
      }
    });

    it('benchmark status uses the role in the organization of the route', async () => {
      const status = (org: string, who: string) =>
        request(app).get(`/api/organizations/${org}/athletes/${aAB.id}/benchmark-status`).set('Cookie', cookies[who]);
      // coach in A, athlete in B: may read the athlete's status in A, not in B
      expect((await status(orgB, 'coachAathleteB')).status).toBe(403);
      expect((await status(orgA, 'coachAathleteB')).status).toBe(200);
      // a coach of A and B cannot read B-scoped status of an athlete who is only in A (but can in A)
      const onlyA = (org: string) =>
        request(app).get(`/api/organizations/${org}/athletes/${aAonly.id}/benchmark-status`).set('Cookie', cookies.coachAB);
      expect((await onlyA(orgB)).status).toBe(403);
      expect((await onlyA(orgA)).status).toBe(200);
    });

    it('LLM export: an unknown athlete is a 403 for a coach (only site admins can tell it is missing)', async () => {
      const unknown = '00000000-0000-4000-8000-000000000001';
      expect((await request(app).get(`/api/athletes/${unknown}/llm-export`).set('Cookie', cookies.coachB)).status).toBe(403);
      expect((await request(app).get(`/api/athletes/${unknown}/llm-export`).set('Cookie', cookies.siteAdmin)).status).toBe(404);
    });

    it('LLM export still refuses the athlete themselves, and a non-coach gets 403 (not 404) for an unknown athlete', async () => {
      expect((await request(app).get(`/api/athletes/${aB.id}/llm-export`).set('Cookie', cookies.aB)).status).toBe(403);
      const unknown = '00000000-0000-4000-8000-000000000000';
      expect((await request(app).get(`/api/athletes/${unknown}/llm-export`).set('Cookie', cookies.aB)).status).toBe(403);
    });

    it('an athlete still reads their own stats, goals and achievements; the mixed user reads their own', async () => {
      for (const who of ['aB', 'coachAathleteB']) {
        const self = who === 'aB' ? aB.id : coachAathleteB.id;
        for (const url of [`/api/analytics/athletes/${self}/stats`, `/api/goals?userId=${self}`, `/api/achievements/user?userId=${self}`]) {
          const res = await request(app).get(url).set('Cookie', cookies[who]);
          expect(res.status, `${who} ${url} ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
        }
      }
    });

    it('an athlete still cannot read a teammate\'s stats or goals', async () => {
      expect((await request(app).get(`/api/analytics/athletes/${coachAathleteB.id}/stats`).set('Cookie', cookies.aB)).status).toBe(403);
      expect((await request(app).get(`/api/goals?userId=${coachAathleteB.id}`).set('Cookie', cookies.aB)).status).toBe(403);
    });

    it('a user who is an athlete in some organization can create their own goal; a coach-only user still cannot', async () => {
      const body = { metric: METRIC, goalType: 'target_value', targetValue: 40, baselineValue: 30, targetDate: '2099-06-01' };
      const mixed = await request(app).post('/api/goals').set('Cookie', cookies.coachAathleteB).send(body);
      expect(mixed.status, JSON.stringify(mixed.body)).toBe(201);
      expect(mixed.body.userId ?? mixed.body.goal?.userId).toBe(coachAathleteB.id);
      expect((await request(app).post('/api/goals').set('Cookie', cookies.coachB).send(body)).status).toBe(403);
      expect((await request(app).post('/api/goals').set('Cookie', cookies.aB).send(body)).status).toBe(201);
    });
  });

  describe('organization-scoped coach reads', () => {
    const reads: Array<[string, (org: string) => string]> = [
      ['leaderboard', (org) => `/api/analytics/leaderboard?organizationId=${org}&metric=${METRIC}`],
      ['most improved', (org) => `/api/analytics/most-improved?organizationId=${org}&metric=${METRIC}`],
      ['at risk', (org) => `/api/analytics/at-risk?organizationId=${org}`],
      ['dashboard trends', (org) => `/api/dashboard/trends?organizationId=${org}`],
    ];

    it.each(reads)('coach in A / athlete in B cannot read the %s of B', async (_name, url) => {
      const res = await request(app).get(url(orgB)).set('Cookie', cookies.coachAathleteB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(403);
    });

    it.each(reads)('athlete in A / coach in B can read the %s of B', async (_name, url) => {
      const res = await request(app).get(url(orgB)).set('Cookie', cookies.athleteAcoachB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    });

    it.each(reads)('athlete in A / coach in B still cannot read the %s of A', async (_name, url) => {
      const res = await request(app).get(url(orgA)).set('Cookie', cookies.athleteAcoachB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(403);
    });

    it.each(reads)('coach in A / athlete in B can still read the %s of A', async (_name, url) => {
      const res = await request(app).get(url(orgA)).set('Cookie', cookies.coachAathleteB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    });

    it.each(reads)('plain coach and org admin of B and a site admin can still read the %s of B', async (_name, url) => {
      for (const who of ['coachB', 'adminB', 'siteAdmin']) {
        const res = await request(app).get(url(orgB)).set('Cookie', cookies[who]);
        expect(res.status, `${who} ${JSON.stringify(res.body).slice(0, 300)}`).toBe(200);
      }
    });

    it.each(reads)('a coach of another organization gets an accurate 403 for the %s of B', async (_name, url) => {
      const res = await request(app).get(url(orgB)).set('Cookie', cookies.coachC);
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/coach or org admin required/i);
    });

    it.each(reads)('a parent member of B cannot read the %s of B', async (_name, url) => {
      expect((await request(app).get(url(orgB)).set('Cookie', cookies.parentB)).status).toBe(403);
    });

    it.each(reads)('an athlete of B still cannot read the %s of B', async (_name, url) => {
      expect((await request(app).get(url(orgB)).set('Cookie', cookies.aB)).status).toBe(403);
    });
  });

  describe('sprint F-V profiles', () => {
    const SPLITS = ['DASH_10YD', 'DASH_20YD', 'DASH_30YD', 'DASH_40YD'];
    const seedSession = async (org: string, date: string) =>
      db.insert(measurements).values(
        SPLITS.map((metric, i) => ({
          userId: aAB.id,
          submittedBy: siteAdmin.id,
          organizationId: org,
          metric,
          value: String(1.8 + i * 1.3),
          units: 's',
          date,
          age: 17,
          isVerified: true,
        })) as any,
      );
    const seedProfile = async (submittedBy: string, organizationId: string | null = orgB) =>
      (
        await db
          .insert(sprintFvProfiles)
          .values({
            userId: aAB.id,
            submittedBy,
            organizationId,
            date: '2026-02-02',
            bodyMassKg: '70',
            distanceUnit: 'yards',
            splitTimesJson: {} as any,
            sourceMeasurementIds: [],
          } as any)
          .returning()
      )[0].id as string;
    const del = (who: string, id: string) => request(app).delete(`/api/sprint-fv-profiles/${id}`).set('Cookie', cookies[who]);
    const profileExists = async (id: string) =>
      (await db.select({ id: sprintFvProfiles.id }).from(sprintFvProfiles).where(eq(sprintFvProfiles.id, id))).length === 1;

    it('eligible sessions come from the organization where the caller is a coach, not their primary organization', async () => {
      await seedSession(orgA, '2026-01-10');
      await seedSession(orgB, '2026-01-20');
      // athleteAcoachB: athlete in A (the primary organization), coach in B
      const res = await request(app).get(`/api/sprint-fv-profiles/eligible/${aAB.id}`).set('Cookie', cookies.athleteAcoachB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      expect(res.body.sessions.map((x: any) => x.date)).toEqual(['2026-01-20']);
    });

    it('delete: a coach of the profile\'s organization who submitted it may delete it, even with an athlete session role', async () => {
      const id = await seedProfile(athleteAcoachB.id);
      const res = await del('athleteAcoachB', id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await profileExists(id)).toBe(false);
    });

    it('eligible sessions for a coach of several of the athlete\'s organizations cover all of them', async () => {
      await seedSession(orgA, '2026-01-11');
      await seedSession(orgB, '2026-01-21');
      // coachAB: coach in A and B; aAB is in both
      const res = await request(app).get(`/api/sprint-fv-profiles/eligible/${aAB.id}`).set('Cookie', cookies.coachAB);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      const dates = res.body.sessions.map((x: any) => x.date);
      expect(dates).toContain('2026-01-11');
      expect(dates).toContain('2026-01-21');
    });

    it('eligible sessions for a site admin with no primary organization are not filtered by organization', async () => {
      await seedSession(orgA, '2026-01-12');
      await seedSession(orgB, '2026-01-22');
      const res = await request(app).get(`/api/sprint-fv-profiles/eligible/${aAB.id}`).set('Cookie', cookies.siteAdmin);
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      expect(res.body.sessions.map((x: any) => x.date)).toEqual(expect.arrayContaining(['2026-01-12', '2026-01-22']));
    });

    it('delete: a profile with no organization stays deletable by its submitter and a site admin only', async () => {
      const id = await seedProfile(coachB.id, null);
      expect((await del('athleteAcoachB', id)).status).toBe(404);
      expect((await del('coachB', id)).status).toBe(200);
      expect(await profileExists(id)).toBe(false);
      const id2 = await seedProfile(coachB.id, null);
      expect((await del('siteAdmin', id2)).status).toBe(200);
    });

    it('delete: a submitter who is only an athlete in the profile\'s organization may not', async () => {
      const id = await seedProfile(coachAathleteB.id);
      expect((await del('coachAathleteB', id)).status).toBe(404);
      expect(await profileExists(id)).toBe(true);
    });

    it('delete: a caller without access gets the same 404 for an existing and a missing profile', async () => {
      const id = await seedProfile(coachB.id);
      const missing = '00000000-0000-4000-8000-0000000000ff';
      for (const who of ['aB', 'parentB']) {
        const existing = await del(who, id);
        const absent = await del(who, missing);
        expect(existing.status, who).toBe(404);
        expect({ status: existing.status, body: existing.body }, who).toEqual({ status: absent.status, body: absent.body });
      }
      expect(await profileExists(id)).toBe(true);
    });

    it('delete: a coach who did not submit it may not; an org admin there and a site admin may', async () => {
      const id = await seedProfile(coachB.id);
      expect((await del('athleteAcoachB', id)).status).toBe(404);
      expect((await del('adminB', id)).status).toBe(200);
      const id2 = await seedProfile(coachB.id);
      expect((await del('siteAdmin', id2)).status).toBe(200);
    });
  });
});
