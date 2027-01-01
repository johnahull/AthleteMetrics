/**
 * A result staff enter carries the organization they are working in (body.organizationId), also when the athlete
 * is on teams of several organizations and no team is picked. Who may enter what, on every entry route.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterEach, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { db } from '../../packages/api/db';
import {
  eventMetrics, eventRegistrations, events, importBatches, measurements, organizations, siteMetrics, teams, userOrganizations, userTeams, users,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn(), serveStatic: vi.fn() }));
vi.mock('../../packages/api/constants/rate-limits', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, RATE_LIMITS: { ...actual.RATE_LIMITS, STANDARD: 10000, MUTATION: 10000, BATCH: 10000 } };
});
import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'entryorg_';
const MQ_METRIC = 'MQ_ENTRYORG';
const NOT_ACTIVE = 'That organization is not active';
const PASSWORD = 'EntryOrg123!';
const id = () => crypto.randomBytes(5).toString('hex');

type Row = { userId: string; teamId?: string };

describe('organization the writer is working in', () => {
  let app: Express;
  let orgA: string, orgB: string, orgInactive: string, teamA: string, teamB: string, teamInactive: string;
  const teamName = `${PREFIX}Same name ${id()}`;
  // Every user by name; see beforeAll for their roles
  const people: Record<string, typeof users.$inferSelect> = {};
  const cookies: Record<string, string> = {};

  const makeUser = async (name: string, extra: Partial<typeof users.$inferInsert> = {}) => {
    const username = `${PREFIX}${name}_${id()}`;
    [people[name]] = await db.insert(users).values({
      username, emails: [`${username}@test.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
      firstName: 'E', lastName: `O${id()}`, fullName: 'E O', birthDate: '2008-01-01', ...extra,
    }).returning();
  };

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    const orgs = await db.insert(organizations).values([
      { name: `${PREFIX}A${id()}` }, { name: `${PREFIX}B${id()}` }, { name: `${PREFIX}C${id()}`, isActive: false },
    ]).returning();
    [orgA, orgB, orgInactive] = orgs.map((o) => o.id);
    const made = await db.insert(teams).values([
      { name: teamName, organizationId: orgA, level: 'College' },
      { name: teamName, organizationId: orgB, level: 'College' },
      { name: teamName, organizationId: orgInactive, level: 'College' },
    ]).returning();
    [teamA, teamB, teamInactive] = made.map((t) => t.id);
    await db.insert(siteMetrics).values({
      code: MQ_METRIC, label: 'Entry org MQ', category: 'Movement Quality', unit: 'pts', metricType: 'higher_is_better',
    });

    const roles: Record<string, Array<[string, string]>> = {
      twoOrgs: [[orgA, 'athlete'], [orgB, 'athlete']], // on a team of both
      outsider: [[orgB, 'athlete']],
      teamless: [[orgA, 'athlete'], [orgInactive, 'athlete']],
      teamOnly: [], // on a team of A, no membership
      guest: [[orgA, 'guest']],
      coach: [[orgA, 'coach']],
      coachOfTwo: [[orgA, 'coach'], [orgB, 'org_admin']],
      coachOfInactive: [[orgA, 'coach'], [orgInactive, 'coach']],
      coachAthlete: [[orgA, 'coach'], [orgB, 'athlete']],
      playerCoach: [[orgA, 'coach'], [orgB, 'athlete']], // and on a team of A
      athleteOfInactive: [[orgA, 'athlete'], [orgInactive, 'athlete']], // on a team of the inactive one
      noOrg: [],
      admin: [],
      adminAthlete: [[orgA, 'athlete']], // and a site admin
    };
    for (const [name, memberships] of Object.entries(roles)) {
      await makeUser(name, { isSiteAdmin: name.startsWith('admin') });
      if (memberships.length === 0) continue;
      await db.insert(userOrganizations).values(
        memberships.map(([organizationId, role]) => ({ userId: people[name].id, organizationId, role }))
      );
    }
    const onTeam = (name: string, teamId: string) =>
      ({ userId: people[name].id, teamId, joinedAt: new Date('2020-01-01'), isActive: true });
    await db.insert(userTeams).values([
      onTeam('twoOrgs', teamA), onTeam('twoOrgs', teamB), onTeam('outsider', teamB), onTeam('teamOnly', teamA),
      onTeam('playerCoach', teamA), onTeam('athleteOfInactive', teamInactive),
    ]);
    for (const name of ['twoOrgs', 'coach', 'coachOfTwo', 'coachOfInactive', 'coachAthlete', 'playerCoach', 'athleteOfInactive', 'noOrg', 'admin', 'adminAthlete']) {
      const res = await request(app).post('/api/auth/login').send({ username: people[name].username, password: PASSWORD });
      expect(res.status, `${name}: ${res.text}`).toBe(200);
      cookies[name] = res.headers['set-cookie'][0];
    }
  });

  const rows = (name = 'twoOrgs') => db.select().from(measurements).where(eq(measurements.userId, people[name].id));
  const allRows = () => db.select().from(measurements).where(inArray(measurements.userId, Object.values(people).map((u) => u.id)));
  afterEach(async () => {
    await db.delete(measurements).where(inArray(measurements.userId, Object.values(people).map((u) => u.id)));
  });
  afterAll(async () => {
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgA, orgB, orgInactive] });
    await db.delete(siteMetrics).where(eq(siteMetrics.code, MQ_METRIC));
  });

  const setInactiveOrgActive = (isActive: boolean) =>
    db.update(organizations).set({ isActive }).where(eq(organizations.id, orgInactive));
  /** Do something while orgInactive is still active */
  const whileActive = async <T>(work: () => PromiseLike<T>): Promise<T> => {
    await setInactiveOrgActive(true);
    try {
      return await work();
    } finally {
      await setInactiveOrgActive(false);
    }
  };

  const DATE = '2026-03-10';
  const result = (row: Row) => ({ metric: 'VERTICAL_JUMP', value: 30, date: DATE, ...row });
  const post = (who: string, path: string, data: object) =>
    request(app).post(path).set('Cookie', cookies[who]).send(data);
  /** One result through each entry route */
  const enter = {
    single: (who: string, row: Row, organizationId?: string) =>
      post(who, '/api/measurements', { ...result(row), organizationId }),
    batch: (who: string, row: Row, organizationId?: string) =>
      post(who, '/api/measurements/batch', { organizationId, measurements: [result(row)] }),
    run: (who: string, { userId, teamId }: Row, organizationId?: string) =>
      post(who, '/api/measurements/runs', {
        organizationId, athleteId: userId, teamId, date: DATE, runId: crypto.randomUUID(),
        drillMetric: 'DASH_40YD', finalTime: 5, splits: [],
      }),
  };
  const routes = ['single', 'batch', 'run'] as const;

  describe.each(routes)('%s entry for an athlete', (route) => {
    const stores = async (who: string, name: string, organizationId: string | undefined, expected: object, teamId?: string) => {
      const res = await enter[route](who, { userId: people[name].id, teamId }, organizationId);
      expect(res.status, res.text).toBe(201);
      expect(await rows(name)).toMatchObject([{ isVerified: true, submittedBy: people[who].id, ...expected }]);
    };
    const refuses = async (who: string, name: string, organizationId: string | undefined, status: number, message: RegExp, teamId?: string) => {
      const res = await enter[route](who, { userId: people[name].id, teamId }, organizationId);
      expect(res.status, res.text).toBe(status);
      // The batch route reports an athlete or a team by row
      expect(res.body.errors?.[0]?.message ?? res.body.message).toMatch(message);
      expect(await allRows()).toHaveLength(0);
    };

    it.each(['admin', 'coach', 'coachOfTwo'])('%s: stores the selected organization, and its team, for an athlete of two', (who) =>
      stores(who, 'twoOrgs', orgA, { organizationId: orgA, teamId: teamA }));

    it('stores the other organization when that one is selected', () =>
      stores('coachOfTwo', 'twoOrgs', orgB, { organizationId: orgB, teamId: teamB }));

    it('needs no team', () => stores('coach', 'teamless', orgA, { organizationId: orgA, teamId: null }));

    it('accepts an athlete who belongs only through an active team', () =>
      stores('coach', 'teamOnly', orgA, { organizationId: orgA, teamId: teamA }));

    it('stores a picked team of the selected organization', () =>
      stores('admin', 'twoOrgs', orgB, { organizationId: orgB, teamId: teamB }, teamB));

    it("uses a coach's only organization when the field is missing", () =>
      stores('coach', 'twoOrgs', undefined, { organizationId: orgA }));

    it.each(['admin', 'coachOfTwo'])('%s: must name the organization', (who) =>
      refuses(who, 'twoOrgs', undefined, 400, /select an organization/i));

    it("refuses a garbled organization, also when the coach has only one", () =>
      refuses('coach', 'twoOrgs', 'not-a-uuid', 400, /organizationId is not valid/));

    it.each(['coach', 'coachAthlete'])('%s: refused in an organization they do not coach', (who) =>
      refuses(who, 'outsider', orgB, 403, /your role cannot create measurements/i));

    it('refuses an athlete', () => refuses('twoOrgs', 'teamless', orgA, 403, /your role cannot create measurements/i));

    it.each(['admin', 'coach'])('%s: refused for an athlete of another organization', (who) =>
      refuses(who, 'outsider', orgA, 400, /does not belong to the selected organization/i));

    it('refuses a guest of the organization as the athlete', () =>
      refuses('coach', 'guest', orgA, 400, /does not belong to the selected organization/i));

    it('refuses a picked team of another organization', () =>
      refuses('admin', 'twoOrgs', orgA, 400, /team is not part of the selected|teams in different organizations/i, teamB));

    it.each(['admin', 'coachOfInactive'])('%s: refused in an inactive organization', (who) =>
      refuses(who, 'teamless', orgInactive, 400, /not active/i));
  });

  describe('own result', () => {
    const self = (route: (typeof routes)[number], who: string, organizationId?: string, teamId?: string) =>
      enter[route](who, { userId: people[who].id, teamId }, organizationId);

    describe.each(['single', 'run'] as const)('%s', (route) => {
      it.each(['twoOrgs', 'noOrg', 'coachAthlete'])('%s: personal and unverified', async (who) => {
        const res = await self(route, who);
        expect(res.status, res.text).toBe(201);
        expect(await rows(who)).toMatchObject([{ organizationId: null, teamId: null, isVerified: false }]);
      });

      it('an athlete may name their team', async () => {
        const res = await self(route, 'twoOrgs', undefined, teamB);
        expect(res.status, res.text).toBe(201);
        expect(await rows()).toMatchObject([{ organizationId: orgB, teamId: teamB, isVerified: false }]);
      });

      it('refuses a team of an inactive organization', async () => {
        const res = await self(route, 'athleteOfInactive', undefined, teamInactive);
        expect(res.status, res.text).toBe(400);
        expect(res.body.message).toBe(NOT_ACTIVE);
        expect(await allRows()).toHaveLength(0);
      });

      it('control: accepts that team while the organization is active', async () => {
        const res = await whileActive(() => self(route, 'athleteOfInactive', undefined, teamInactive));
        expect(res.status, res.text).toBe(201);
        expect(await rows('athleteOfInactive')).toMatchObject([{ organizationId: orgInactive, teamId: teamInactive }]);
      });

      it.each(['coach', 'admin'])('%s: refused, also with an organization', async (who) => {
        for (const organizationId of [undefined, orgA]) {
          const res = await self(route, who, organizationId);
          expect(res.status, res.text).toBe(403);
          expect(res.body.message).toMatch(/only athletes can enter results for themselves/i);
        }
        expect(await rows(who)).toHaveLength(0);
      });
    });

    it('batch: refuses a coach who is no athlete', async () => {
      const res = await self('batch', 'coach', orgA);
      expect(res.status, res.text).toBe(400);
      expect(res.body.errors).toEqual([{ index: 0, message: 'Only athletes can enter results for themselves' }]);
      expect(await rows('coach')).toHaveLength(0);
    });

    it.each(['coachAthlete', 'playerCoach'])('batch: keeps the own row of a coach who is also an athlete personal and unverified (%s)', async (who) => {
      const res = await self('batch', who, orgA);
      expect(res.status, res.text).toBe(201);
      expect(await rows(who)).toMatchObject([{ organizationId: null, teamId: null, isVerified: false }]);
    });

    it.each([['twoOrgs', 403], ['noOrg', 400]])('batch: not for athletes (%s)', async (who, status) => {
      const res = await self('batch', who, who === 'noOrg' ? undefined : orgA);
      expect(res.status, res.text).toBe(status);
      expect(await rows(who)).toHaveLength(0);
    });
  });

  describe('batch with several rows', () => {
    const batch = (measurementRows: object[]) =>
      post('coach', '/api/measurements/batch', { organizationId: orgA, measurements: measurementRows });

    it('reports the index of the row that failed and saves the others', async () => {
      const mine = { userId: people.twoOrgs.id };
      const res = await batch([
        result(mine), { ...result(mine), metric: 'FLY10_TIME_RI10', value: 1.5, flyInDistance: 20 }, { ...result(mine), date: '2026-03-11' },
      ]);
      expect(res.body, res.text).toMatchObject({ created: 2, failed: 1, errors: [{ index: 1 }] });
      expect((await rows()).map((r) => [r.date, r.organizationId]).sort()).toEqual([[DATE, orgA], ['2026-03-11', orgA]]);
    });

    it('refuses only the row of an athlete who does not belong to the organization', async () => {
      const res = await batch([result({ userId: people.twoOrgs.id }), result({ userId: people.outsider.id })]);
      expect(res.status, res.text).toBe(207);
      expect(res.body).toMatchObject({
        created: 1, failed: 1, errors: [{ index: 1, message: 'Athlete does not belong to the selected organization' }],
      });
      expect(await allRows()).toMatchObject([{ userId: people.twoOrgs.id, organizationId: orgA }]);
    });

    it('refuses only the row with a team of another organization', async () => {
      const userId = people.twoOrgs.id;
      const res = await batch([result({ userId, teamId: teamB }), result({ userId })]);
      expect(res.status, res.text).toBe(207);
      expect(res.body).toMatchObject({
        created: 1, failed: 1, errors: [{ index: 0, message: 'Cannot assign measurements to teams in different organizations' }],
      });
      expect(await allRows()).toMatchObject([{ organizationId: orgA, teamId: teamA }]);
    });
  });

  describe('imports', () => {
    const importCsv = (who: string, organizationId?: string, name = 'twoOrgs', team = teamName) => {
      const { firstName, lastName } = people[name];
      return request(app).post('/api/import/measurements').set('Cookie', cookies[who])
        .field('options', JSON.stringify({ measurementMode: 'match_only', organizationId }))
        .attach('file', Buffer.from(
          `firstName,lastName,teamName,date,metric,value\n${firstName},${lastName},${team},${DATE},VERTICAL_JUMP,30\n`
        ), 'm.csv');
    };

    it.each(['admin', 'coachOfTwo'])('CSV by %s: a team name both organizations use goes to the selected one', async (who) => {
      for (const [organizationId, teamId] of [[orgA, teamA], [orgB, teamB]]) {
        const res = await importCsv(who, organizationId);
        expect(res.body.errors, res.text).toEqual([]);
        expect(await rows()).toMatchObject([{ organizationId, teamId }]);
        await db.delete(measurements).where(eq(measurements.userId, people.twoOrgs.id));
      }
    });

    it("CSV: uses a coach's only organization when the field is missing", async () => {
      const res = await importCsv('coach');
      expect(res.body.errors, res.text).toEqual([]);
      expect(await rows()).toMatchObject([{ organizationId: orgA, teamId: teamA }]);
    });

    it.each(['admin', 'coachOfTwo'])('CSV and photo by %s: must name the organization', async (who) => {
      const photo = await request(app).post('/api/import/photo').set('Cookie', cookies[who])
        .field('options', JSON.stringify({ measurementMode: 'match_only' }))
        .attach('file', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), 'scores.png');
      for (const res of [await importCsv(who), photo]) {
        expect(res.status, res.text).toBe(400);
        expect(res.body.message).toMatch(/select an organization/i);
      }
      expect(await rows()).toHaveLength(0);
    });

    // The import matches athletes of the selected organization only, so the importer must be one there
    it("CSV: the importer's own row without a team is personal and unverified", async () => {
      const res = await importCsv('adminAthlete', orgA, 'adminAthlete', 'No such team');
      expect(res.body.errors, res.text).toEqual([]);
      expect(await rows('adminAthlete')).toMatchObject([{ organizationId: null, teamId: null, isVerified: false }]);
    });

    it('CSV: refuses the own row of a coach who is no athlete', async () => {
      const res = await importCsv('coach', orgA, 'coach', 'No such team');
      expect(res.body.errors, res.text).toMatchObject([{ error: expect.stringMatching(/no matching athlete/i) }]);
      expect(await rows('coach')).toHaveLength(0);
    });

    it('CSV: refuses an inactive organization', async () => {
      const res = await importCsv('admin', orgInactive);
      expect(res.status, res.text).toBe(400);
      expect(res.body.message).toMatch(/not active/i);
    });
  });

  describe('device import commit', () => {
    const HEADER =
      'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed';
    const parse = (who: string, organizationId: string) => {
      const cols = new Array(HEADER.split(',').length).fill('');
      Object.assign(cols, { 0: '03/10/2026 10:00:00', 1: 'Any', 3: 'Name', 4: 'Flying', 6: 'Imperial', 7: '20', 8: '1.05', 9: '10', 26: '2.14', 27: '20' });
      return request(app).post('/api/import/device/parse').set('Cookie', cookies[who])
        .field('source', 'dashr').field('organizationId', organizationId)
        .attach('file', Buffer.from([HEADER, cols.join(',')].join('\n')), 'run.csv');
    };
    const commitParsed = (who: string, name: string, organizationId: string, parsed: request.Response) => {
      expect(parsed.status, parsed.text).toBe(200);
      return post(who, '/api/import/device/commit', {
        batchId: parsed.body.batchId, organizationId, duplicateStrategy: 'skip',
        athletes: [{ csvName: 'Any Name', matchedAthleteId: people[name].id, included: true }],
      });
    };
    const commit = async (who: string, name: string) => commitParsed(who, name, orgA, await parse(who, orgA));
    afterEach(async () => {
      await db.delete(importBatches).where(inArray(importBatches.organizationId, [orgA, orgInactive]));
    });

    it("refuses the committer's own results without an athlete role, and says why", async () => {
      const res = await commit('coach', 'coach');
      expect(await rows('coach')).toHaveLength(0);
      expect(res.status, res.text).toBeGreaterThanOrEqual(400);
      expect(res.body.message).toMatch(/only athletes can enter results for themselves/i);
    });

    it.each([['coach', 'teamOnly'], ['coachAthlete', 'coachAthlete']])('%s: accepts %s', async (who, name) => {
      const res = await commit(who, name);
      expect(res.status, res.text).toBe(200);
      const saved = await rows(name);
      expect(saved.length).toBeGreaterThan(0);
      expect(saved.every((row) => row.organizationId === orgA)).toBe(true);
    });

    it('refuses an athlete of another organization', async () => {
      const res = await commit('coach', 'outsider');
      expect(res.status, res.text).toBeGreaterThanOrEqual(400);
      expect(await rows('outsider')).toHaveLength(0);
    });

    describe.each(['admin', 'coachOfInactive'])('inactive organization, %s', (who) => {
      it('refuses to parse', async () => {
        const res = await parse(who, orgInactive);
        expect(res.status, res.text).toBe(400);
        expect(res.body.message).toBe(NOT_ACTIVE);
        expect(await db.select().from(importBatches).where(eq(importBatches.organizationId, orgInactive))).toHaveLength(0);
      });

      it('refuses to commit a file parsed before the organization was deactivated', async () => {
        const parsed = await whileActive(() => parse(who, orgInactive));
        const res = await commitParsed(who, 'athleteOfInactive', orgInactive, parsed);
        expect(res.status, res.text).toBe(400);
        expect(res.body.message).toBe(NOT_ACTIVE);
        expect(await allRows()).toHaveLength(0);
      });

      it('control: still rolls back an import committed before the organization was deactivated', async () => {
        const batchId = await whileActive(async () => {
          const parsed = await parse(who, orgInactive);
          const committed = await commitParsed(who, 'athleteOfInactive', orgInactive, parsed);
          expect(committed.status, committed.text).toBe(200);
          return parsed.body.batchId;
        });
        expect((await rows('athleteOfInactive')).length).toBeGreaterThan(0);
        const res = await post(who, `/api/import/device/batches/${batchId}/rollback`, { organizationId: orgInactive });
        expect(res.status, res.text).toBe(200);
        expect(await allRows()).toHaveLength(0);
      });
    });
  });

  describe('event results', () => {
    const mkEvent = async (organizationId: string | null) => {
      const [event] = await db.insert(events).values({
        name: `${PREFIX}event`, organizationId, startDate: new Date(`${DATE}T00:00:00Z`), createdBy: people.admin.id,
      }).returning();
      eventIds.push(event.id);
      await db.insert(eventMetrics).values(['VERTICAL_JUMP', 'DASH_40YD', MQ_METRIC].map((metricCode) => ({ eventId: event.id, metricCode })));
      await db.insert(eventRegistrations).values(['twoOrgs', 'adminAthlete', 'athleteOfInactive'].map((name) => ({
        eventId: event.id, userId: people[name].id, userFullNameSnapshot: 'E O', status: 'checked_in' as const,
      })));
      return event.id;
    };
    const eventIds: string[] = [];
    afterEach(async () => {
      if (eventIds.length) await db.delete(events).where(inArray(events.id, eventIds.splice(0)));
    });
    /** One result through each event route: single, run, bulk, Movement Quality */
    const enterAtEvent = {
      single: (who: string, eventId: string, name: string) =>
        post(who, `/api/events/${eventId}/measurements`, result({ userId: people[name].id })),
      run: (who: string, eventId: string, name: string) => post(who, `/api/events/${eventId}/runs`, {
        athleteId: people[name].id, date: DATE, runId: crypto.randomUUID(), drillMetric: 'DASH_40YD', finalTime: 5, splits: [],
      }),
      bulk: (who: string, eventId: string, name: string) =>
        post(who, `/api/events/${eventId}/measurements/bulk`, { measurements: [result({ userId: people[name].id })] }),
      mq: (who: string, eventId: string, name: string, body: object = { upserts: [{ metric: MQ_METRIC, value: 2 }], deletes: [] }) =>
        request(app).put(`/api/events/${eventId}/athletes/${people[name].id}/movement-quality`).set('Cookie', cookies[who]).send(body),
    };
    const eventRoutes = ['single', 'run', 'bulk', 'mq'] as const;

    describe.each(eventRoutes)('%s', (route) => {
      it.each([['someone else', 'twoOrgs'], ['themselves', 'adminAthlete']])(
        'an event without an organization refuses results for %s, and says why', async (_who, name) => {
          const res = await enterAtEvent[route]('adminAthlete', await mkEvent(null), name);
          expect(res.status, res.text).toBe(400);
          expect(res.body.error).toBe('This event has no organization, so results cannot be entered for it');
          expect(await allRows()).toHaveLength(0);
        });

      it.each(['admin', 'coachOfInactive'])('%s: refused at an event of an inactive organization', async (who) => {
        const res = await enterAtEvent[route](who, await mkEvent(orgInactive), 'athleteOfInactive');
        expect(res.status, res.text).toBe(400);
        expect(res.body.error).toBe(NOT_ACTIVE);
        expect(await allRows()).toHaveLength(0);
      });

      it.each(['twoOrgs', 'adminAthlete'])('control: saved at an event of an active organization (%s)', async (name) => {
        const res = await enterAtEvent[route]('adminAthlete', await mkEvent(orgA), name);
        expect(res.status, res.text).toBe(route === 'mq' ? 200 : 201);
        const saved = await rows(name);
        expect(saved.map((row) => row.metric)).toContain({ single: 'VERTICAL_JUMP', run: 'DASH_40YD', bulk: 'VERTICAL_JUMP', mq: MQ_METRIC }[route]);
        expect(saved.every((row) => row.organizationId === orgA)).toBe(true);
      });
    });

    it.each(['admin', 'coachOfInactive'])('%s: cannot correct saved results once the organization is inactive', async (who) => {
      const eventId = await mkEvent(orgInactive);
      const [jump, score] = await whileActive(async () => [
        await enterAtEvent.single(who, eventId, 'athleteOfInactive'),
        await enterAtEvent.mq(who, eventId, 'athleteOfInactive'),
      ]);
      expect([jump.status, score.status], jump.text + score.text).toEqual([201, 200]);

      const replaced = { ...result({ userId: people.athleteOfInactive.id }), value: 35, replaceMeasurementId: jump.body.id };
      const refused = [
        await post(who, `/api/events/${eventId}/measurements`, replaced),
        await post(who, `/api/events/${eventId}/measurements/bulk`, { measurements: [replaced] }),
        await enterAtEvent.mq(who, eventId, 'athleteOfInactive', { upserts: [{ metric: MQ_METRIC, value: 3 }], deletes: [] }),
        await enterAtEvent.mq(who, eventId, 'athleteOfInactive', { upserts: [], deletes: [score.body.saved[0].id] }),
      ];
      expect(refused.map((res) => [res.status, res.body.error])).toEqual(Array(4).fill([400, NOT_ACTIVE]));
      expect((await allRows()).map((row) => [row.metric, Number(row.value)]).sort()).toEqual([[MQ_METRIC, 2], ['VERTICAL_JUMP', 30]]);
    });
  });
});
