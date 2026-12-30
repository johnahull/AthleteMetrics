/**
 * Integration tests: coach sessions and saved locations (AM-FEAT-038, PR 5).
 *
 * A coach or org admin of the ROW's organization (getOrgRole, never the session role) or a site admin; everyone else,
 * and everyone while Sessions is off, gets 404.
 *
 * Only Date is faked, so the 2027 dates never expire. Sessions that have ended are inserted directly.
 *
 * Run: npm run test:integration -- tests/integration/training-sessions.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  organizations, sessionBookings, sessionEmailOutbox, sessionHistory, sessionLocations, sessionSettings, trainingPrograms, trainingSessions, userOrganizations, users,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'tsess_';
const PASSWORD = 'CoachPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
let location: string;
let otherLocation: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '1990-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  await db.insert(sessionSettings).values({ organizationId: row.id, sessionsEnabled: true, timeZone: 'America/Chicago' });
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const mkLocation = async (organizationId: string) =>
  (await db.insert(sessionLocations).values({ organizationId, publicArea: 'Austin', address: '1 Track Rd' }).returning())[0].id;

const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const send = async (who: any, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) =>
  request(app)[method](url).set('Cookie', await as(who)).send(body);

const fields = (over: Record<string, unknown> = {}) => ({
  name: 'Acceleration', focus: 'First three steps', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-05',
  startTime: '17:00', endTime: '18:00', spots: 4, bookingMode: 'open', hidden: false, ...over,
});
const create = (over: Record<string, unknown> = {}, who = u.coach) =>
  send(who, 'post', `/api/organizations/${orgB}/sessions`, { ...fields(), publish: true, ...over });
const repeat = (dates: string[], times: { startTime: string; endTime: string }) => {
  const { name, focus, levels, bookingMode, hidden, locationId, spots } = fields();
  return send(u.coach, 'post', `/api/organizations/${orgB}/session-repeats`, { name, focus, levels, bookingMode, hidden, publish: true, dates: dates.map((sessionDate) => ({ slot: 0, sessionDate, ...times, locationId, spots })) });
};
/** Creates one session and returns it */
const made = async (over: Record<string, unknown> = {}) => {
  const res = await create(over);
  expect(res.status).toBe(201);
  return res.body[0];
};
const edit = (session: any, over: Record<string, unknown> = {}, who = u.coach) =>
  send(who, 'put', `/api/sessions/${session.id}`, { ...fields(), publish: false, updatedAt: session.updatedAt, ...over });
/** Straight into the table: the API refuses a session that has already ended */
const insert = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({ ...fields(), organizationId: orgB, timeZone: 'America/Chicago', status: 'published', ...over } as any).returning())[0];
const ENDED = { sessionDate: '2027-01-04', startTime: '07:00', endTime: '08:59' };
const book = async (sessionId: string, athleteId = u.athlete.id, over: Record<string, unknown> = {}) =>
  (await db.insert(sessionBookings).values({ organizationId: orgB, sessionId, athleteId, bookedBy: u.coach.id, ...over } as any).returning())[0];
const stored = async (id: string) => (await db.select().from(trainingSessions).where(eq(trainingSessions.id, id)))[0];
const history = (entityId: string) =>
  db.select().from(sessionHistory).where(eq(sessionHistory.entityId, entityId)).orderBy(asc(sessionHistory.createdAt));
const week = async (date?: string, who = u.coach) =>
  (await send(who, 'get', `/api/organizations/${orgB}/sessions${date ? `?week=${date}` : ''}`)).body;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  // After registerRoutes: on a fresh database that creates the shared admin, and a password changed in 2027 would sign it
  // out in every other test file
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });

  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'orgadmin', 'athlete', 'athlete2', 'outsider', 'mixed', 'mixedReverse']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.athlete2.id, orgB, 'athlete');
  await join(u.outsider.id, orgA, 'org_admin');
  // The session role is the role in the first organization by name (a_org), so these two prove it is not used
  await join(u.mixed.id, orgA, 'coach');
  await join(u.mixed.id, orgB, 'athlete');
  await join(u.mixedReverse.id, orgA, 'athlete');
  await join(u.mixedReverse.id, orgB, 'coach');
  otherLocation = await mkLocation(orgA);
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  await db.delete(sessionBookings).where(inArray(sessionBookings.organizationId, orgIds));
  await db.delete(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds));
  await db.delete(trainingSessions).where(inArray(trainingSessions.organizationId, orgIds));
  await db.delete(sessionHistory).where(inArray(sessionHistory.organizationId, orgIds));
  await db.delete(sessionLocations).where(eq(sessionLocations.organizationId, orgB));
  await db.update(sessionSettings).set({ sessionsEnabled: true, timeZone: 'America/Chicago' }).where(eq(sessionSettings.organizationId, orgB));
  location = await mkLocation(orgB);
});

afterAll(async () => {
  vi.useRealTimers();
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('access', () => {
  const everyRoute = async (session: any): Promise<Array<['get' | 'post' | 'put' | 'delete', string, object?]>> => [
    ['get', `/api/organizations/${orgB}/session-locations`],
    ['post', `/api/organizations/${orgB}/session-locations`, { publicArea: 'Austin', address: '2 Track Rd', mapUrl: null }],
    ['put', `/api/session-locations/${location}`, { publicArea: 'Austin', address: '2 Track Rd', mapUrl: null }],
    ['get', `/api/organizations/${orgB}/sessions`],
    ['post', `/api/organizations/${orgB}/sessions`, { ...fields(), publish: true }],
    ['get', `/api/sessions/${session.id}`],
    ['put', `/api/sessions/${session.id}`, { ...fields({ name: 'Changed' }), publish: false, updatedAt: session.updatedAt }],
    ['post', `/api/sessions/${session.id}/cancel`],
    ['delete', `/api/sessions/${session.id}`],
    ['post', `/api/session-locations/${location}/retire`],
  ];
  const counts = async () => [
    (await db.select().from(trainingSessions).where(eq(trainingSessions.organizationId, orgB))).length,
    (await db.select().from(sessionLocations).where(eq(sessionLocations.organizationId, orgB))).length,
    (await db.select().from(sessionHistory).where(eq(sessionHistory.organizationId, orgB))).length,
  ];
  const refusesAll = async (tag: string) => {
    const session = await made();
    const before = await counts();
    for (const [method, url, body] of await everyRoute(session)) {
      expect([method, url, (await send(u[tag], method, url, body)).status]).toEqual([method, url, 404]);
    }
    expect(await counts()).toEqual(before);
    expect(await stored(session.id)).toMatchObject({ name: 'Acceleration', status: 'published' });
  };

  it('401 when signed out', async () => {
    for (const [method, url, body] of await everyRoute(await made())) {
      expect((await request(app)[method](url).send(body)).status).toBe(401);
    }
  });

  it.each(['athlete', 'outsider', 'mixed'])('404 for %s on every route, and nothing is written', refusesAll);

  it.each(['coach', 'orgadmin', 'mixedReverse', 'siteadmin'])('%s can use every route', async (tag) => {
    const session = await made();
    for (const [method, url, body] of await everyRoute(session)) {
      expect([method, url, (await send(u[tag], method, url, body)).status]).toEqual([method, url, expect.toSatisfy((s: number) => s < 300)]);
    }
  });

  it('404 for everyone while Sessions is off', async () => {
    const session = await made();
    await db.update(sessionSettings).set({ sessionsEnabled: false }).where(eq(sessionSettings.organizationId, orgB));
    for (const who of [u.coach, u.siteadmin]) {
      for (const [method, url, body] of await everyRoute(session)) expect((await send(who, method, url, body)).status).toBe(404);
    }
  });

  it('404 for a row that does not exist or a malformed id', async () => {
    for (const id of [crypto.randomUUID(), 'nope', '%00']) {
      expect((await send(u.siteadmin, 'get', `/api/sessions/${id}`)).status).toBe(404);
      expect((await send(u.siteadmin, 'post', `/api/session-locations/${id}/retire`)).status).toBe(404);
    }
  });
});

describe('the organization tells its members whether Sessions is on', () => {
  it('for the menu', async () => {
    expect((await send(u.coach, 'get', `/api/organizations/${orgB}`)).body.sessionsEnabled).toBe(true);
    await db.update(sessionSettings).set({ sessionsEnabled: false }).where(eq(sessionSettings.organizationId, orgB));
    expect((await send(u.coach, 'get', `/api/organizations/${orgB}`)).body.sessionsEnabled).toBe(false);
  });
});

describe('locations (S8, M12)', () => {
  const url = () => `/api/organizations/${orgB}/session-locations`;

  it('creates, lists and edits; every change is recorded', async () => {
    const created = await send(u.coach, 'post', url(), { publicArea: ' Round Rock ', address: '9 Field Ln', mapUrl: null });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.any(String), publicArea: 'Round Rock', address: '9 Field Ln', mapUrl: null, retired: false });
    const id = created.body.id;
    const edited = await send(u.orgadmin, 'put', `/api/session-locations/${id}`, { publicArea: 'Round Rock', address: '10 Field Ln', mapUrl: null });
    expect(edited.body.address).toBe('10 Field Ln');
    expect((await send(u.coach, 'get', url())).body.map((l: any) => l.address)).toEqual(['1 Track Rd', '10 Field Ln']);
    expect(await history(id)).toMatchObject([
      { entityType: 'location', action: 'created', actorId: u.coach.id, organizationId: orgB },
      { action: 'edited', actorId: u.orgadmin.id, earlierValues: { address: '9 Field Ln' }, newValues: { address: '10 Field Ln' } },
    ]);
    expect((await send(u.coach, 'post', url(), { publicArea: 'Austin', address: '', mapUrl: null })).status).toBe(400);
  });

  it('a map link, with or without an address; at least one of the two', async () => {
    const mapUrl = 'https://maps.app.goo.gl/AbC123';
    const created = await send(u.coach, 'post', url(), { publicArea: 'Round Rock', address: null, mapUrl });
    expect([created.status, created.body]).toEqual([201, { id: expect.any(String), publicArea: 'Round Rock', address: null, mapUrl, retired: false }]);
    const save = (body: object) => send(u.coach, 'put', `/api/session-locations/${created.body.id}`, { publicArea: 'Round Rock', address: null, mapUrl: null, ...body });
    expect((await save({ address: '9 Field Ln', mapUrl })).body).toMatchObject({ address: '9 Field Ln', mapUrl });
    expect((await save({ address: '9 Field Ln' })).body).toMatchObject({ address: '9 Field Ln', mapUrl: null });
    for (const body of [{}, { mapUrl: 'javascript:alert(1)' }, { mapUrl: 'https://user:pw@maps.google.com/' }]) expect((await save(body)).status).toBe(400);
    expect((await send(u.coach, 'get', url())).body.find((l: any) => l.id === created.body.id)).toMatchObject({ address: '9 Field Ln', mapUrl: null });
    expect((await history(created.body.id))[1]).toMatchObject({ earlierValues: { address: null }, newValues: { address: '9 Field Ln' } });
  });

  it('the database refuses a location with neither', async () => {
    await expect(db.insert(sessionLocations).values({ organizationId: orgB, publicArea: 'Austin' })).rejects.toThrow();
  });

  it('a failed save never logs what was entered', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Drizzle puts the query parameters in its error message
    const failing = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('Failed query: params: 1 Secret Rd'));
    try {
      const res = await send(u.coach, 'post', url(), { publicArea: 'Austin', address: '1 Secret Rd', mapUrl: null });
      expect(res.status).toBe(500);
      expect(logged).toHaveBeenCalledWith('saving the location error:', 'Error');
    } finally {
      failing.mockRestore();
      logged.mockRestore();
    }
  });

  it('a retired location leaves the list, stays on its sessions, and cannot be chosen for another one', async () => {
    const session = await made();
    expect((await send(u.coach, 'post', `/api/session-locations/${location}/retire`)).body.retired).toBe(true);
    expect((await send(u.coach, 'get', url())).body).toEqual([]);
    expect((await week()).sessions[0].location).toEqual({ id: location, publicArea: 'Austin', address: '1 Track Rd', mapUrl: null, retired: true });

    expect((await create()).body.message).toMatch(/location/i);
    // An edit that keeps it is fine; moving another session to it is not
    expect((await edit(session, { name: 'Renamed' })).status).toBe(200);
    const other = await insert({ locationId: await mkLocation(orgB) });
    expect((await edit({ id: other.id, updatedAt: other.updatedAt.toISOString() })).status).toBe(400);
  });

  it('409 for editing or retiring a retired location; nothing more is recorded', async () => {
    await send(u.coach, 'post', `/api/session-locations/${location}/retire`);
    expect((await send(u.coach, 'post', `/api/session-locations/${location}/retire`)).status).toBe(409);
    expect((await send(u.coach, 'put', `/api/session-locations/${location}`, { publicArea: 'Austin', address: '2 Track Rd', mapUrl: null })).status).toBe(409);
    expect((await db.select().from(sessionLocations).where(eq(sessionLocations.id, location)))[0].address).toBe('1 Track Rd');
    expect((await history(location)).map((h) => h.action)).toEqual(['retired']);
  });

  it("refuses another organization's location", async () => {
    expect((await create({ locationId: otherLocation })).status).toBe(400);
    expect((await edit(await made(), { locationId: otherLocation })).status).toBe(400);
  });
});

describe('create (S1, S2, S3, S4, S6, S7, M1)', () => {
  it('saves a draft or publishes, and returns what the coach needs', async () => {
    const res = await create({ publish: false, focus: ' ' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual([{
      id: expect.any(String), organizationId: orgB, name: 'Acceleration', focus: null, levels: ['middle_school', 'high_school'],
      location: { id: location, publicArea: 'Austin', address: '1 Track Rd', mapUrl: null, retired: false },
      sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', startsAt: '2027-01-05T23:00:00.000Z', endsAt: '2027-01-06T00:00:00.000Z', spots: 4, bookingMode: 'open',
      hidden: false, status: 'draft', programId: null, repeatId: null, repeatSlot: null, bookedCount: 0, replies: { yes: 0, no: 0, none: 0 }, missingWaivers: 0, everBooked: false, waitingRequests: 0, ended: false, updatedAt: expect.any(String),
    }]);
    expect((await made()).status).toBe('published');
    expect(await stored(res.body[0].id)).toMatchObject({ createdBy: u.coach.id });
    expect(await history(res.body[0].id)).toMatchObject([{ entityType: 'session', action: 'created', actorType: 'coach', actorId: u.coach.id, sessionId: res.body[0].id }]);
  });

  it('a hidden session is always coach-assigned', async () => {
    expect((await create({ hidden: true })).status).toBe(400);
    expect(await made({ hidden: true, bookingMode: 'coach_assigned' })).toMatchObject({ hidden: true, bookingMode: 'coach_assigned' });
  });

  it('evaluation slots families request: published, never hidden', async () => {
    const res = await create({ bookingMode: 'request', spots: 1, endTime: '18:05' });
    expect([res.status, res.body.map((s: any) => [s.bookingMode, s.sessionDate])]).toEqual([201, [['request', '2027-01-05']]]);
    expect((await create({ bookingMode: 'request', hidden: true })).status).toBe(400);
    expect((await edit(await made(), { bookingMode: 'request' })).body.bookingMode).toBe('request');
  });

  it('refuses a session that has already ended', async () => {
    const res = await create(ENDED);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already ended/i);
    expect((await week()).sessions).toEqual([]);
    // One that is running now is fine
    expect((await create({ sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:30' })).status).toBe(201);
  });

  it('refuses bad input', async () => {
    expect((await create({ endTime: '16:00' })).status).toBe(400);
    expect((await create({ organizationId: orgA })).status).toBe(400);
    expect((await create({ status: 'cancelled' })).status).toBe(400);
  });
});

describe('times (S9)', () => {
  const instants = async (body: any[]) => {
    const rows = await Promise.all(body.map((s) => stored(s.id)));
    return rows.map((r) => [r.sessionDate, r.startsAt.toISOString(), r.endsAt.toISOString()]);
  };

  it('a repeat keeps the local time over the 2027-03-14 clock change', async () => {
    const early = await repeat(['2027-03-07', '2027-03-14', '2027-03-21'], { startTime: '06:00', endTime: '07:00' });
    expect(await instants(early.body)).toEqual([
      ['2027-03-07', '2027-03-07T12:00:00.000Z', '2027-03-07T13:00:00.000Z'],
      ['2027-03-14', '2027-03-14T11:00:00.000Z', '2027-03-14T12:00:00.000Z'],
      ['2027-03-21', '2027-03-21T11:00:00.000Z', '2027-03-21T12:00:00.000Z'],
    ]);
    // Before the change on the day itself: still standard time
    expect(await instants((await create({ sessionDate: '2027-03-14', startTime: '00:30', endTime: '01:30' })).body))
      .toEqual([['2027-03-14', '2027-03-14T06:30:00.000Z', '2027-03-14T07:30:00.000Z']]);
  });

  it('and over the 2027-11-07 clock change', async () => {
    const early = await repeat(['2027-10-31', '2027-11-07', '2027-11-14'], { startTime: '06:00', endTime: '07:00' });
    expect(await instants(early.body)).toEqual([
      ['2027-10-31', '2027-10-31T11:00:00.000Z', '2027-10-31T12:00:00.000Z'],
      ['2027-11-07', '2027-11-07T12:00:00.000Z', '2027-11-07T13:00:00.000Z'],
      ['2027-11-14', '2027-11-14T12:00:00.000Z', '2027-11-14T13:00:00.000Z'],
    ]);
    expect(await instants((await create({ sessionDate: '2027-11-07', startTime: '00:15', endTime: '00:45' })).body))
      .toEqual([['2027-11-07', '2027-11-07T05:15:00.000Z', '2027-11-07T05:45:00.000Z']]);
  });

  it('after the organization changes its time zone, only an edit of the date or a time uses the new one', async () => {
    const session = await made();
    await db.update(sessionSettings).set({ timeZone: 'America/New_York' }).where(eq(sessionSettings.organizationId, orgB));
    const renamed = await edit(session, { name: 'Renamed', spots: 9 });
    expect(renamed.body).toMatchObject({ name: 'Renamed', timeZone: 'America/Chicago' });
    expect((await stored(session.id)).startsAt.toISOString()).toBe('2027-01-05T23:00:00.000Z');

    let last = renamed.body;
    for (const over of [{ endTime: '18:30' }, { startTime: '16:30' }, { sessionDate: '2027-01-06' }]) {
      await db.update(trainingSessions).set({ timeZone: 'America/Chicago' }).where(eq(trainingSessions.id, session.id));
      const { sessionDate, startTime, endTime } = last;
      last = (await edit(last, { sessionDate, startTime, endTime, ...over })).body;
      expect(last).toMatchObject({ ...over, timeZone: 'America/New_York' });
    }
    expect((await stored(session.id)).startsAt.toISOString()).toBe('2027-01-06T21:30:00.000Z');
  });

  it('refuses times that the clock change turns around, and writes nothing', async () => {
    // 2:30 does not exist on that day and becomes 3:30, after the end
    const gap = { sessionDate: '2027-03-14', startTime: '02:30', endTime: '03:15' };
    const res = await repeat(['2027-03-07', '2027-03-14'], { startTime: '02:30', endTime: '03:15' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/2027-03-14/);
    expect((await week('2027-03-07')).sessions).toEqual([]);
    expect((await create({ ...gap, startTime: '02:00', endTime: '03:00' })).status).toBe(400);
    const session = await made();
    expect((await edit(session, gap)).status).toBe(400);
    expect((await stored(session.id)).sessionDate).toBe('2027-01-05');
  });
});

describe('the week (R1)', () => {
  it("defaults to this week in the organization's time zone, Monday to Sunday, in time order", async () => {
    await made({ name: 'Sunday', sessionDate: '2027-01-10' });
    await made({ name: 'Late', startTime: '19:00', endTime: '20:00' });
    await made({ name: 'Early' });
    await made({ name: 'Next week', sessionDate: '2027-01-11' });
    const body = await week();
    expect(body).toMatchObject({ timeZone: 'America/Chicago', today: '2027-01-04', weekStart: '2027-01-04' });
    expect(body.sessions.map((s: any) => s.name)).toEqual(['Early', 'Late', 'Sunday']);
    expect((await week('2027-01-17')).sessions.map((s: any) => s.name)).toEqual(['Next week']);

    // Monday 03:00 UTC is still Sunday evening in Chicago
    vi.setSystemTime(new Date('2027-01-04T03:00:00Z'));
    expect(await week()).toMatchObject({ today: '2027-01-03', weekStart: '2026-12-28', sessions: [] });
  });

  it('counts only active bookings of each session, shows cancelled ones, and leaves out other organizations', async () => {
    const [a, b] = [await made({ name: 'A' }), await made({ name: 'B' })];
    await book(a.id);
    await book(a.id, u.athlete2.id, { status: 'ended', endedAt: new Date(), endReason: 'removed_by_coach' });
    await book(b.id);
    await book(b.id, u.athlete2.id);
    await insert({ name: 'C', status: 'cancelled', cancelledAt: new Date() });
    await insert({ name: 'Other', organizationId: orgA, locationId: otherLocation });
    expect((await week()).sessions.map((s: any) => [s.name, s.bookedCount, s.everBooked, s.status])).toEqual([
      ['A', 1, true, 'published'], ['B', 2, true, 'published'], ['C', 0, false, 'cancelled'],
    ]);
  });

  it('gives up to six weeks, for the month view, and nothing past them', async () => {
    await made({ name: 'First', sessionDate: '2027-01-04' });
    await made({ name: 'Last day', sessionDate: '2027-02-14' });
    await made({ name: 'Past', sessionDate: '2027-02-15' });
    const get = (query: string) => send(u.coach, 'get', `/api/organizations/${orgB}/sessions?${query}`);
    expect((await get('week=2027-01-06&weeks=6')).body.sessions.map((s: any) => s.name)).toEqual(['First', 'Last day']);
    expect((await get('week=2027-01-06')).body.sessions.map((s: any) => s.name)).toEqual(['First']);
    for (const bad of ['0', '7', '1.5', 'x', '']) expect((await get(`weeks=${bad}`)).status, bad).toBe(400);
  });

  it('400 for a date that is not one', async () => {
    for (const bad of ['2027-02-30', 'x', '2027-01-04&week=2027-01-11']) {
      expect((await send(u.coach, 'get', `/api/organizations/${orgB}/sessions?week=${bad}`)).status).toBe(400);
    }
  });
});

describe('edit and publish (M1, M2, M3, M7-M11)', () => {
  it('another coach edits one session, and only what changed is recorded', async () => {
    const session = await made();
    const res = await edit(session, { sessionDate: '2027-01-06', spots: 5 }, u.mixedReverse);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sessionDate: '2027-01-06', spots: 5, status: 'published' });
    expect((await history(session.id))[1]).toMatchObject({
      action: 'edited', actorId: u.mixedReverse.id, earlierValues: { sessionDate: '2027-01-05', spots: 4 }, newValues: { sessionDate: '2027-01-06', spots: 5 },
    });
    expect(Object.keys((await history(session.id))[1].newValues as object).sort()).toEqual(['sessionDate', 'spots']);
  });

  it('publishes a draft; an edit never turns a published session back into a draft', async () => {
    const draft = await made({ publish: false });
    expect((await edit(draft)).body.status).toBe('draft');
    const published = await edit(await (await send(u.coach, 'get', `/api/sessions/${draft.id}`)).body, { publish: true });
    expect(published.body.status).toBe('published');
    expect((await history(draft.id)).at(-1)).toMatchObject({ action: 'published', newValues: { status: 'published' } });
    expect((await edit(published.body)).body.status).toBe('published');
  });

  it('409 when someone else saved since the form was opened', async () => {
    const session = await made();
    expect((await edit(session, { name: 'First' })).status).toBe(200);
    const res = await edit(session, { name: 'Second' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('stale');
    expect((await stored(session.id)).name).toBe('First');
  });

  it('two saves at the same moment: one wins', async () => {
    const session = await made();
    const results = await Promise.all([edit(session, { name: 'One' }), edit(session, { name: 'Two' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('M8: fewer spots than booked removes no one', async () => {
    const session = await made();
    await book(session.id);
    await book(session.id, u.athlete2.id);
    expect((await edit(session, { spots: 1 })).body).toMatchObject({ spots: 1, bookedCount: 2 });
  });

  it('M9: levels can change while everyone booked still fits, and the history has only real changes', async () => {
    const session = await made();
    const [athlete, added] = [u.athlete.id, u.athlete2.id]; // adults, so both past the level of this session
    await book(session.id, added, { overrides: ['wrong_level'] });
    const mixed = await edit(session, { levels: ['adult', 'high_school'] });
    expect(mixed.body.levels).toEqual(['high_school', 'adult']);
    await book(session.id, athlete);
    const refused = await edit(mixed.body, { levels: ['high_school'] });
    expect([refused.status, refused.body.code]).toEqual([409, 'wrong_level']);
    expect(refused.body.message).toContain('Test athlete');
    expect(refused.body.message).not.toContain('athlete2');
    // The table can hold another order
    await db.update(trainingSessions).set({ levels: ['adult', 'high_school'] }).where(eq(trainingSessions.id, session.id));
    expect((await edit(mixed.body, { levels: ['high_school', 'adult'] })).status).toBe(200);
    const [earlier, last] = (await history(session.id)).slice(-2);
    expect(earlier.newValues).toEqual({ levels: ['high_school', 'adult'] });
    expect(last.newValues).not.toHaveProperty('levels');
  });

  it('M10: open to coach-assigned keeps the bookings', async () => {
    const session = await made();
    const booking = await book(session.id);
    expect((await edit(session, { bookingMode: 'coach_assigned', hidden: true })).body).toMatchObject({ bookingMode: 'coach_assigned', hidden: true, bookedCount: 1 });
    expect((await db.select().from(sessionBookings).where(eq(sessionBookings.id, booking.id)))[0].status).toBe('active');
  });

  it('M11: an ended session cannot be edited or cancelled; one that is running can', async () => {
    const ended = await insert(ENDED);
    expect((await send(u.coach, 'get', `/api/sessions/${ended.id}`)).body.ended).toBe(true);
    const res = await edit({ id: ended.id, updatedAt: ended.updatedAt.toISOString() });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/ended/i);
    expect((await send(u.coach, 'post', `/api/sessions/${ended.id}/cancel`)).status).toBe(409);
    expect(await stored(ended.id)).toMatchObject({ status: 'published', sessionDate: '2027-01-04' });

    const running = await insert({ ...ENDED, endTime: '09:01' });
    expect((await edit({ id: running.id, updatedAt: running.updatedAt.toISOString() }, { ...ENDED, endTime: '09:30' })).status).toBe(200);
  });

  it('a session cannot be moved to a time that has passed', async () => {
    const session = await made();
    expect((await edit(session, ENDED)).status).toBe(400);
    expect((await stored(session.id)).sessionDate).toBe('2027-01-05');
  });

  it('a cancelled session cannot be edited or published', async () => {
    const session = await made();
    await send(u.coach, 'post', `/api/sessions/${session.id}/cancel`);
    const now = (await send(u.coach, 'get', `/api/sessions/${session.id}`)).body;
    expect((await edit(now, { publish: true })).status).toBe(409);
  });

  it('G12: a program date stays coach-assigned and keeps its levels', async () => {
    const [program] = await db.insert(trainingPrograms).values({ organizationId: orgB, name: '8-Week', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
    const row = await insert({ programId: program.id, bookingMode: 'coach_assigned' });
    const session = { id: row.id, updatedAt: row.updatedAt.toISOString() };
    expect((await edit(session)).status).toBe(409);
    expect((await edit(session, { bookingMode: 'coach_assigned', levels: ['adult'] })).status).toBe(409);
    expect((await edit(session, { bookingMode: 'coach_assigned', sessionDate: '2027-01-06' })).status).toBe(200);
    expect((await send(u.coach, 'delete', `/api/sessions/${row.id}`)).status).toBe(409);
    expect((await send(u.coach, 'post', `/api/sessions/${row.id}/cancel`)).status).toBe(200);
  });
});

describe('cancel and delete (M5, M6)', () => {
  it('cancelling keeps the session and ends its active bookings, with the reason and who did it', async () => {
    const session = await made();
    const active = await book(session.id);
    const earlier = await book(session.id, u.athlete2.id, { status: 'ended', endedAt: new Date(), endReason: 'cancelled_by_family' });
    const res = await send(u.orgadmin, 'post', `/api/sessions/${session.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', bookedCount: 0, everBooked: true });
    expect(await stored(session.id)).toMatchObject({ cancelledBy: u.orgadmin.id, cancelledAt: new Date(NOW) });

    const bookings = await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, session.id));
    expect(bookings.find((b) => b.id === active.id)).toMatchObject({ status: 'ended', endReason: 'session_cancelled', endedBy: u.orgadmin.id });
    expect(bookings.find((b) => b.id === earlier.id)).toMatchObject({ endReason: 'cancelled_by_family' });
    expect((await history(session.id)).at(-1)).toMatchObject({ action: 'cancelled', actorId: u.orgadmin.id, earlierValues: { status: 'published' } });
    expect(await history(active.id)).toMatchObject([{ entityType: 'booking', action: 'ended', athleteId: u.athlete.id, sessionId: session.id, newValues: { endReason: 'session_cancelled' } }]);
    expect(await history(earlier.id)).toEqual([]);

    expect((await send(u.coach, 'post', `/api/sessions/${session.id}/cancel`)).status).toBe(409);
  });

  it('deletes a session nobody was ever booked on, whatever its status; the record of it stays', async () => {
    for (const over of [{ status: 'draft' }, {}, { status: 'cancelled', cancelledAt: new Date() }, ENDED]) {
      const row = await insert(over);
      expect((await send(u.coach, 'delete', `/api/sessions/${row.id}`)).status).toBe(200);
      expect(await stored(row.id)).toBeUndefined();
      expect(await history(row.id)).toMatchObject([{ action: 'deleted', sessionId: null, actorId: u.coach.id, earlierValues: { name: 'Acceleration', sessionDate: row.sessionDate } }]);
    }
  });

  it('refuses to delete one with a booking, also when the booking ended', async () => {
    const session = await made({ publish: false });
    await book(session.id, u.athlete.id, { status: 'ended', endedAt: new Date(), endReason: 'removed_by_coach' });
    const res = await send(u.coach, 'delete', `/api/sessions/${session.id}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cancel/i);
    expect(await stored(session.id)).toBeDefined();
  });
});

it('M13: sessions do not appear among events', async () => {
  await made({ name: 'Not an event' });
  expect(JSON.stringify((await send(u.coach, 'get', `/api/events?organizationId=${orgB}`)).body)).not.toContain('Not an event');
});
