/**
 * Who may read whose measurements through GET /api/measurements, /:id and /calculate-preview:
 * organization-wide rows are for coaches / org admins of the ROW's organization and site admins;
 * every other member (athlete, parent, guest) gets only their own rows. The role is the one in the
 * row's organization, never the session role.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { measurements, organizations, siteMetrics, teams, userOrganizations, users, userTeams } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

import { registerRoutes } from '../../packages/api/routes';

const PASSWORD = 'ReadScope123!';
const NOTE = `read-scope-SENTINEL-${Date.now()}`;

// Org A sorts before org B, so a dual-role user's session role is their role in org A
type Who = 'owner' | 'teammate' | 'parent' | 'guest' | 'coach' | 'orgAdmin' | 'siteAdmin' | 'coachAAthleteB' | 'athleteACoachB';
const ROLES: Record<Who, { a?: string; b?: string }> = {
  owner: { a: 'athlete', b: 'athlete' },
  teammate: { a: 'athlete' },
  parent: { a: 'parent' },
  guest: { a: 'guest' },
  coach: { a: 'coach' },
  orgAdmin: { a: 'org_admin' },
  siteAdmin: {},
  coachAAthleteB: { a: 'coach', b: 'athlete' },
  athleteACoachB: { a: 'athlete', b: 'coach' },
};
const NON_READERS: Who[] = ['teammate', 'parent', 'guest'];
const READERS: Who[] = ['coach', 'orgAdmin', 'siteAdmin'];

describe('measurement read scope', () => {
  let app: Express;
  const u = {} as Record<Who, any>;
  const cookies = {} as Record<Who, string>;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const derivedCode = `RSCOPE_${Date.now()}`;
  let orgA: string;
  let orgB: string;
  let teamId: string;
  /** rows of the owner */
  let rowA: string;
  let rowAUnverified: string;
  let rowB: string;
  /** one org A row each, for the callers' own data */
  const ownRow = {} as Record<Who, string>;

  beforeAll(async () => {
    app = express();
    app.set('trust proxy', true); // list() sends a new client IP per request
    app.use(express.json());
    await registerRoutes(app);

    const hashed = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
    [{ id: orgA }] = await db.insert(organizations).values({ name: `RScope A ${suffix}` }).returning();
    [{ id: orgB }] = await db.insert(organizations).values({ name: `RScope B ${suffix}` }).returning();
    [{ id: teamId }] = await db
      .insert(teams)
      .values({ name: `RScope Team ${suffix}`, organizationId: orgA, level: 'Club' } as any)
      .returning();

    for (const [who, role] of Object.entries(ROLES) as Array<[Who, { a?: string; b?: string }]>) {
      [u[who]] = await db
        .insert(users)
        .values({
          birthDate: '1990-01-01', // the profile gate requires a birthdate
          username: `rscope-${who}-${suffix}`,
          emails: [`rscope-${who}-${suffix}@test.com`],
          password: hashed,
          firstName: 'Scope',
          lastName: who,
          fullName: `Scope ${who}`,
          ...(who === 'siteAdmin' ? { isSiteAdmin: true } : {}),
        } as any)
        .returning();
      if (role.a) await db.insert(userOrganizations).values({ userId: u[who].id, organizationId: orgA, role: role.a } as any);
      if (role.b) await db.insert(userOrganizations).values({ userId: u[who].id, organizationId: orgB, role: role.b } as any);
    }
    await db.insert(userTeams).values({ userId: u.owner.id, teamId } as any);

    const insert = async (userId: string, organizationId: string, extra: Record<string, unknown> = {}) => {
      const [row] = await db
        .insert(measurements)
        .values({
          userId,
          submittedBy: userId,
          date: '2026-02-01',
          metric: 'VERTICAL_JUMP',
          value: '30',
          units: 'in',
          age: 18,
          isVerified: true,
          organizationId,
          ...extra,
        } as any)
        .returning({ id: measurements.id });
      return row.id;
    };
    rowA = await insert(u.owner.id, orgA, { notes: NOTE, teamId });
    rowAUnverified = await insert(u.owner.id, orgA, { notes: NOTE, isVerified: false, date: '2026-02-02' });
    rowB = await insert(u.owner.id, orgB, { notes: NOTE });
    for (const who of [...NON_READERS, 'coachAAthleteB', 'athleteACoachB'] as Who[]) {
      ownRow[who] = await insert(u[who].id, orgA);
    }

    await db.insert(siteMetrics).values({
      code: derivedCode,
      label: 'Read scope derived',
      unit: 'in',
      metricType: 'higher_is_better',
      isDerived: true,
      formula: 'vertical_jump * 2',
      dependentMetrics: ['VERTICAL_JUMP'],
    } as any);

    for (const who of Object.keys(ROLES) as Who[]) {
      const login = await request(app).post('/api/auth/login').send({ username: u[who].username, password: PASSWORD });
      expect(login.status, `login ${who}`).toBe(200);
      cookies[who] = login.headers['set-cookie'][0];
    }
  });

  afterAll(async () => {
    const ids = Object.values(u).map((x) => x.id);
    await db.delete(measurements).where(inArray(measurements.userId, ids));
    await db.delete(siteMetrics).where(eq(siteMetrics.code, derivedCode));
    await db.delete(userTeams).where(eq(userTeams.teamId, teamId));
    await db.delete(teams).where(eq(teams.id, teamId));
    await db.delete(userOrganizations).where(inArray(userOrganizations.organizationId, [orgA, orgB]));
    await db.delete(users).where(inArray(users.id, ids));
    await db.delete(organizations).where(inArray(organizations.id, [orgA, orgB]));
  });

  // The orgIds limiter allows 10 requests per IP and organization list, fewer than this file sends
  let ip = 0;
  const list = (who: Who, query: Record<string, string>) =>
    request(app)
      .get('/api/measurements')
      .query(query)
      .set('X-Forwarded-For', `10.0.0.${++ip}`)
      .set('Cookie', cookies[who]);
  const idsOf = (res: request.Response) => (res.body as Array<{ id: string }>).map((m) => m.id);

  describe.each(NON_READERS)('%s', (who) => {
    it.each([
      ['default organization', () => ({})],
      ['organizationId', () => ({ organizationId: orgA })],
      ['filterMode=org', () => ({ filterMode: 'org', organizationId: orgA })],
      ['filterMode=all with orgIds', () => ({ filterMode: 'all', orgIds: orgA })],
    ] as Array<[string, () => Record<string, string>]>)('lists only their own rows (%s)', async (_name, query) => {
      const res = await list(who, { ...query(), includeUnverified: 'true' });
      expect(res.status).toBe(200);
      expect(idsOf(res)).toEqual([ownRow[who]]);
    });

    it.each(['athleteId', 'userId', 'teamIds'])('gets nothing when asking for another athlete by %s', async (param) => {
      for (const mode of [{ organizationId: orgA }, { filterMode: 'all', orgIds: orgA }]) {
        const res = await list(who, {
          ...mode,
          includeUnverified: 'true',
          [param]: param === 'teamIds' ? teamId : u.owner.id,
        } as Record<string, string>);
        expect(res.status).toBe(200);
        expect(res.body).toEqual([]);
      }
    });

    it('reads their own row by id, but not another athlete\'s', async () => {
      const own = await request(app).get(`/api/measurements/${ownRow[who]}`).set('Cookie', cookies[who]);
      expect(own.status).toBe(200);
      const other = await request(app).get(`/api/measurements/${rowA}`).set('Cookie', cookies[who]);
      expect(other.status).toBe(403);
      expect(JSON.stringify(other.body)).not.toContain(NOTE);
    });
  });

  it('the athlete gets all their own rows across their organizations, unverified included', async () => {
    const res = await list('owner', { filterMode: 'all', orgIds: `${orgA},${orgB}`, athleteId: u.owner.id, includeUnverified: 'true' });
    expect(res.status).toBe(200);
    expect(idsOf(res).sort()).toEqual([rowA, rowAUnverified, rowB].sort());
  });

  it.each(READERS)('%s still reads every athlete of the organization', async (who) => {
    for (const mode of [{ organizationId: orgA }, { filterMode: 'all', orgIds: orgA }]) {
      const res = await list(who, { ...mode, includeUnverified: 'true' } as Record<string, string>);
      expect(res.status).toBe(200);
      expect(idsOf(res)).toEqual(expect.arrayContaining([rowA, rowAUnverified, ownRow.teammate]));
    }
    expect((await request(app).get(`/api/measurements/${rowA}`).set('Cookie', cookies[who])).status).toBe(200);
  });

  // The session role is the role in org A for both users: it must not decide about org B rows, or the reverse
  it.each([
    ['coachAAthleteB', () => rowA, () => rowB, () => orgB],
    ['athleteACoachB', () => rowB, () => rowA, () => orgA],
  ] as Array<[Who, () => string, () => string, () => string]>)(
    '%s reads other athletes only where they coach',
    async (who, visible, hidden, hiddenOrg) => {
      const all = await list(who, { filterMode: 'all', orgIds: `${orgA},${orgB}`, includeUnverified: 'true' });
      expect(idsOf(all)).toEqual(expect.arrayContaining([visible(), ownRow[who]]));
      expect(idsOf(all)).not.toContain(hidden());
      const single = await list(who, { organizationId: hiddenOrg(), athleteId: u.owner.id, includeUnverified: 'true' });
      expect(single.body).toEqual([]);
      expect((await request(app).get(`/api/measurements/${visible()}`).set('Cookie', cookies[who])).status).toBe(200);
      expect((await request(app).get(`/api/measurements/${hidden()}`).set('Cookie', cookies[who])).status).toBe(403);
    },
  );

  describe('calculate-preview', () => {
    const preview = (who: Who) =>
      request(app)
        .get('/api/measurements/calculate-preview')
        .query({ athleteId: u.owner.id, metricCode: derivedCode, date: '2026-02-01' })
        .set('Cookie', cookies[who]);

    it.each(NON_READERS)('%s cannot preview another athlete', async (who) => {
      const res = await preview(who);
      expect(res.status).toBe(403);
      expect(res.body).not.toHaveProperty('sourceMetrics');
    });

    it.each(['owner', ...READERS] as Who[])('%s can', async (who) => {
      const res = await preview(who);
      expect(res.status).toBe(200);
      expect(res.body.calculatedValue).toBe(60);
    });

    it('a coach of org A who is an athlete in org B never gets an org B source row', async () => {
      await db.update(measurements).set({ value: '40' }).where(eq(measurements.id, rowB)); // the better jump
      const res = await preview('coachAAthleteB');
      expect(res.status).toBe(200);
      expect(res.body.sourceMeasurementIds).toEqual([rowA]);
    });
  });
});
