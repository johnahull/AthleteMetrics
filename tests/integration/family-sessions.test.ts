/**
 * Integration tests: the family's view of the schedule, booking and My sessions (AM-FEAT-038, PR 11).
 *
 * Rights: the athlete, or a parent with an active link and a verified email, whatever other role either account holds;
 * never the session role, and none for coaches, org admins or site admins as such. Everyone else gets 404.
 *
 * Only Date is faked, so the 2027 dates never expire. No email leaves: no provider key is set.
 *
 * Run: npm run test:integration -- tests/integration/family-sessions.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';
delete process.env.RESEND_API_KEY;

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  auditLogs, invitations, organizations, parentAthleteLinks, programEnrollments, sessionAthleteSettings, sessionBookings, sessionEmailOutbox, sessionHistory, sessionLocations,
  sessionSettings, trainingPrograms, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import type { FamilyBookings, FamilySchedule } from '@shared/family-sessions';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { EmailService } from '../../packages/api/services/email-service';
import { adoptBookings, bookAthlete, endFutureBookings, setReply } from '../../packages/api/services/session-booking-service';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

const limits = vi.hoisted(() => ({ on: false }));
vi.mock('../../packages/api/utils/rate-limit-utils', async (original) => {
  const actual = await original<typeof import('../../packages/api/utils/rate-limit-utils')>();
  return { ...actual, shouldSkipRateLimiting: (...args: Parameters<typeof actual.shouldSkipRateLimiting>) => !limits.on && actual.shouldSkipRateLimiting(...args) };
});

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'sfam_';
const PASSWORD = 'FamilyPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const ADDRESS = '1 Secret Track Rd';
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let org: string;
let otherOrg: string;
let location: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

let hash: string;
const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '1990-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: hash, isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) => db.insert(userOrganizations).values({ userId, organizationId, role } as any);
/** A youth with a parent email, unless told otherwise */
const mkAthlete = async (tag: string, extra: Record<string, unknown> = {}) => {
  const athlete = await mkUser(tag, { birthDate: '2011-05-01', parentEmail: 'parent@example.com', ...extra });
  await join(athlete.id, org, 'athlete');
  return athlete;
};
const link = (parent: any, child: any, extra: object = {}) =>
  db.insert(parentAthleteLinks).values({ parentUserId: parent.id, athleteUserId: child.id, parentEmail: `${PREFIX}${uid()}@example.com`, isActive: true, ...extra } as any);

const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const send = async (who: any, method: 'get' | 'post' | 'put', url: string, body?: object) => request(app)[method](url).set('Cookie', await as(who)).send(body);

/** Straight into the table. Default: tomorrow, 17:00 to 18:00 in Chicago (23:00Z) */
const mkSession = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Acceleration', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-05', startTime: '17:00',
    endTime: '18:00', timeZone: 'America/Chicago', spots: 4, bookingMode: 'open', status: 'published', ...over,
  } as any).returning())[0];
const HIDDEN = { bookingMode: 'coach_assigned', hidden: true };
const RUNNING = { sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:30' };
const ENDED = { sessionDate: '2027-01-04', startTime: '07:00', endTime: '08:00' };
const TODAY = { sessionDate: '2027-01-04', startTime: '17:00', endTime: '18:00' };

/** Straight into the table, as the coach */
const seat = async (session: any, athlete: any, over: object = {}) =>
  (await db.insert(sessionBookings).values({ organizationId: session.organizationId, sessionId: session.id, athleteId: athlete.id, bookedBy: u.coach.id, ...over } as any).returning())[0];
const endedAs = (endReason: string) => ({ status: 'ended', endedAt: new Date(), endReason });

const schedule = async (who: any): Promise<FamilySchedule> => {
  const res = await send(who, 'get', '/api/my/session-schedule');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const shown = async (who: any, session: any) => (await schedule(who)).sessions.find((s) => s.id === session.id);
const place = async (who: any, session: any, athlete: any) => (await shown(who, session))?.places.find((p) => p.athleteId === athlete.id);
const detail = (who: any, session: any) => send(who, 'get', `/api/my/sessions/${session.id}`);
const book = (who: any, session: any, athlete: any) => send(who, 'post', `/api/my/sessions/${session.id}/bookings`, { athleteId: athlete.id });
const cancel = (who: any, bookingId: string) => send(who, 'post', `/api/my/session-bookings/${bookingId}/cancel`, {});
const mine = async (who: any): Promise<FamilyBookings['athletes']> => {
  const res = await send(who, 'get', '/api/my/session-bookings');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.athletes;
};
const bookingsOf = (athlete: any) => db.select().from(sessionBookings).where(eq(sessionBookings.athleteId, athlete.id)).orderBy(asc(sessionBookings.bookedAt));
const emails = () => db.select().from(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds));
const settings = (values: object, organizationId = org) => db.update(sessionSettings).set(values).where(eq(sessionSettings.organizationId, organizationId));

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  hash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  // After registerRoutes: it creates the admin on a new database, and a password date in 2027 ends all its later sessions
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });

  org = await mkOrg('org');
  otherOrg = await mkOrg('a_other'); // first by name, so the session role comes from here
  for (const tag of ['coach', 'parent', 'unverified', 'ended', 'stranger', 'coachParent']) u[tag] = await mkUser(tag);
  await db.update(users).set({ isEmailVerified: false }).where(eq(users.id, u.unverified.id));
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, org, 'coach');
  await join(u.coachParent.id, otherOrg, 'coach');
  await join(u.stranger.id, otherOrg, 'athlete');
  u.ana = await mkAthlete('ana');
  u.ben = await mkAthlete('ben', { birthDate: '2013-05-01' });
  u.cleo = await mkAthlete('cleo'); // another family's
  await link(u.parent, u.ana);
  await link(u.parent, u.ben);
  await link(u.coachParent, u.ana);
  await link(u.unverified, u.ana);
  await link(u.ended, u.ana, { isActive: false });
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  for (const table of [sessionEmailOutbox, sessionHistory, sessionBookings, programEnrollments, trainingSessions, trainingPrograms, sessionLocations, sessionAthleteSettings, waiverRecords, sessionSettings]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  await db.insert(sessionSettings).values({ organizationId: org, sessionsEnabled: true, timeZone: 'America/Chicago', contactNumber: '512-555-0100' });
  location = (await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Austin', address: ADDRESS }).returning())[0].id;
});

afterAll(async () => {
  vi.useRealTimers();
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('who may see and book (B3)', () => {
  it('the athlete, a linked parent, and a parent who is a coach elsewhere', async () => {
    for (const who of [u.ana, u.parent, u.coachParent]) {
      const session = await mkSession();
      const res = await book(who, session, u.ana);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect((await bookingsOf(u.ana)).find((b) => b.sessionId === session.id)).toMatchObject({ sessionId: session.id, status: 'active', bookedBy: who.id, overrides: [] });
      expect((await db.select().from(sessionHistory).where(eq(sessionHistory.sessionId, session.id)))[0]).toMatchObject({ actorType: 'family', actorId: who.id, action: 'booked' });
    }
  });

  it('404 for an unverified parent, an ended link, a teammate, a stranger, a coach and a site admin; nothing is written', async () => {
    const session = await mkSession();
    const seated = await seat(session, u.ana);
    const other = await mkSession();
    for (const who of [u.unverified, u.ended, u.cleo, u.stranger, u.coach, u.siteadmin]) {
      const refused = await book(who, other, u.ana);
      expect(refused.status, who.lastName).toBe(404);
      expect(refused.body).toEqual({ message: 'Not found' });
      expect((await cancel(who, seated.id)).status, who.lastName).toBe(404);
    }
    expect(await bookingsOf(u.ana)).toMatchObject([{ id: seated.id, status: 'active' }]);
    for (const who of [u.unverified, u.ended, u.stranger, u.siteadmin]) {
      for (const url of ['/api/my/session-schedule', '/api/my/session-bookings', `/api/my/sessions/${session.id}`]) expect((await send(who, 'get', url)).status, `${who.lastName} ${url}`).toBe(404);
      expect((await send(who, 'get', '/api/my/session-access')).body).toEqual({ available: false });
    }
    expect((await request(app).get('/api/my/session-schedule')).status).toBe(401);
  });

  it('a parent whose link ends loses access at once', async () => {
    const parent = await mkUser('leaving');
    const child = await mkAthlete('leavingchild');
    await link(parent, child);
    const session = await mkSession();
    const id = (await book(parent, session, child)).body.id;
    await db.update(parentAthleteLinks).set({ isActive: false }).where(eq(parentAthleteLinks.parentUserId, parent.id));
    expect((await cancel(parent, id)).status).toBe(404);
    expect((await detail(parent, session)).status).toBe(404);
  });

  it('a parent sees each of their children and nobody else', async () => {
    const { athletes } = await schedule(u.parent);
    expect(athletes).toEqual([{ id: u.ana.id, name: 'Test ana', isSelf: false }, { id: u.ben.id, name: 'Test ben', isSelf: false }]);
    expect((await schedule(u.ana)).athletes).toEqual([{ id: u.ana.id, name: 'Test ana', isSelf: true }]);
  });

  it('a coach who trains books for themself under the same rules (C1)', async () => {
    const adults = await mkSession({ levels: ['adult'] });
    expect((await book(u.coach, adults, u.coach)).status).toBe(201);
    expect((await book(u.coach, await mkSession(), u.coach)).body.code).toBe('wrong_level');
  });

  it('a child of another organization, and a malformed or unknown id: 404', async () => {
    const elsewhere = await mkSession();
    for (const id of ['nope', crypto.randomUUID()]) {
      expect((await book(u.parent, { id }, u.ana)).status).toBe(404);
      expect((await cancel(u.parent, id)).status).toBe(404);
      expect((await detail(u.parent, { id })).status).toBe(404);
    }
    expect((await book(u.parent, elsewhere, { id: 'nope' })).status).toBe(400);
    // A body that is not valid does not tell that a session exists
    const draft = await mkSession({ status: 'draft' });
    for (const [who, session] of [[u.stranger, elsewhere], [u.siteadmin, elsewhere], [u.parent, draft], [u.parent, await mkSession(HIDDEN)]] as const) {
      const res = await book(who, session, { id: 'nope' });
      expect([res.status, res.body]).toEqual([404, { message: 'Not found' }]);
    }
    const outside = await mkUser('outside', { birthDate: '2011-05-01', parentEmail: 'p@example.com' });
    await join(outside.id, otherOrg, 'athlete');
    await link(u.parent, outside);
    const res = await book(u.parent, elsewhere, outside);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Not found' });
  });

  it('everything is 404 while Sessions is off or the organization is deactivated (O1)', async () => {
    const session = await mkSession();
    const { id } = await seat(session, u.ana);
    const all404 = async () => {
      for (const url of ['/api/my/session-schedule', '/api/my/session-bookings', `/api/my/sessions/${session.id}`]) expect((await send(u.parent, 'get', url)).status, url).toBe(404);
      expect((await send(u.parent, 'get', '/api/my/session-access')).body).toEqual({ available: false });
      expect((await book(u.parent, session, u.ben)).status).toBe(404);
      expect((await cancel(u.parent, id)).status).toBe(404);
    };
    expect((await send(u.parent, 'get', '/api/my/session-access')).body).toEqual({ available: true });
    await settings({ sessionsEnabled: false });
    await all404();
    await settings({ sessionsEnabled: true });
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, org));
    try {
      await all404();
    } finally {
      await db.update(organizations).set({ isActive: true }).where(eq(organizations.id, org));
    }
  });
});

describe('the schedule (V1-V3, P3, S7, B8)', () => {
  it('shows what is ahead in date order, in plain words', async () => {
    const later = await mkSession({ sessionDate: '2027-01-12' });
    const open = await mkSession({ focus: 'First steps' });
    const full = await mkSession({ startTime: '17:30', spots: 1 });
    await seat(full, u.cleo);
    const placed = await mkSession({ startTime: '17:45', bookingMode: 'coach_assigned' });
    const { sessions, organizations: orgs } = await schedule(u.parent);
    expect(sessions.map((s) => [s.id, s.availability])).toEqual([[open.id, 'open'], [full.id, 'full'], [placed.id, 'coach_placement'], [later.id, 'open']]);
    expect(sessions[0]).toMatchObject({ name: 'Acceleration', focus: 'First steps', area: 'Austin', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', address: null });
    expect(sessions[0].places).toEqual([u.ana, u.ben].map((a) => ({ athleteId: a.id, bookingId: null, canCancel: false, reply: null, canReply: false, refusal: null, needsWaiver: false })));
    expect(orgs).toMatchObject([{ id: org, contactNumber: '512-555-0100', messageFull: 'This session is full. Text us about other times.' }]);
  });

  it('an evaluation slot is by request: a family with an account cannot book it, and only the coach gives a spot back', async () => {
    const slot = await mkSession({ bookingMode: 'request', spots: 1 });
    expect(await shown(u.parent, slot)).toMatchObject({ availability: 'request' });
    expect((await place(u.parent, slot, u.ana))!.refusal).toMatchObject({ code: 'by_request' });
    const res = await book(u.parent, slot, u.ana);
    expect([res.status, res.body.code]).toEqual([409, 'by_request']);
    expect(await bookingsOf(u.ana)).toEqual([]);
    await seat(slot, u.cleo);
    expect(await shown(u.parent, slot)).toMatchObject({ availability: 'unavailable' });
    expect((await mine(u.cleo))[0].upcoming[0]).toMatchObject({ coachAssigned: true, canCancel: true });
  });

  it('hides drafts, hidden, cancelled and started sessions from a family that is not booked', async () => {
    const sessions = [
      await mkSession({ status: 'draft' }), await mkSession(HIDDEN), await mkSession({ status: 'cancelled', cancelledAt: new Date() }), await mkSession(RUNNING), await mkSession(ENDED),
    ];
    expect((await schedule(u.parent)).sessions).toEqual([]);
    for (const session of sessions.slice(0, 3)) expect((await detail(u.parent, session)).status).toBe(404);
  });

  it('S7: a hidden session shows only to the athletes on it, and a sibling is not offered', async () => {
    const hidden = await mkSession(HIDDEN);
    await seat(hidden, u.ana);
    expect((await shown(u.parent, hidden))!.places.map((p) => p.athleteId)).toEqual([u.ana.id]);
    expect(await shown(u.ana, hidden)).toMatchObject({ availability: 'coach_placement', address: ADDRESS });
    expect(await shown(u.ben, hidden)).toBeUndefined();
    expect((await detail(u.ben, hidden)).status).toBe(404);
    expect((await book(u.parent, hidden, u.ben)).status).toBe(404);
    // Taken off it, the family no longer sees it
    await db.update(sessionBookings).set(endedAs('removed_by_coach') as any).where(eq(sessionBookings.sessionId, hidden.id));
    expect(await shown(u.ana, hidden)).toBeUndefined();
  });

  it('a draft the coach already added the athlete to stays with the coach (M1), also when it is cancelled', async () => {
    const draft = await mkSession({ status: 'draft' });
    const { id } = await seat(draft, u.ana);
    const unseen = async () => {
      expect(await shown(u.ana, draft)).toBeUndefined();
      expect((await detail(u.ana, draft)).status).toBe(404);
      expect((await mine(u.ana))[0]).toMatchObject({ upcoming: [], past: [] });
    };
    await unseen();
    expect((await cancel(u.ana, id)).status).toBe(404);
    expect((await send(u.coach, 'post', `/api/sessions/${draft.id}/cancel`, {})).status).toBe(200);
    await unseen();
    for (const res of [await cancel(u.ana, id), await book(u.ana, draft, u.ana)]) expect([res.status, res.body]).toEqual([404, { message: 'Not found' }]);
  });

  it('B8: the address only once one of their athletes is booked, and not after cancelling', async () => {
    const session = await mkSession();
    await seat(session, u.cleo);
    expect((await detail(u.parent, session)).body.sessions[0].address).toBeNull();
    const { id } = (await book(u.parent, session, u.ana)).body;
    expect((await detail(u.parent, session)).body.sessions[0].address).toBe(ADDRESS);
    expect((await detail(u.ben, session)).body.sessions[0].address).toBeNull();
    await cancel(u.parent, id);
    expect((await detail(u.parent, session)).body.sessions[0].address).toBeNull();
  });

  it('B8: the map link follows the address: only while one of their athletes is booked', async () => {
    const mapUrl = 'https://maps.app.goo.gl/AbC123';
    await db.update(sessionLocations).set({ address: null, mapUrl }).where(eq(sessionLocations.id, location));
    const session = await mkSession();
    const seen = async () => (await detail(u.parent, session)).body.sessions[0];
    expect(await seen()).toMatchObject({ address: null, mapUrl: null });
    const { id } = (await book(u.parent, session, u.ana)).body;
    expect(await seen()).toMatchObject({ address: null, mapUrl });
    expect((await mine(u.parent)).flatMap((a: any) => a.upcoming)).toEqual([expect.objectContaining({ address: null, mapUrl })]);
    await cancel(u.parent, id);
    expect(await seen()).toMatchObject({ address: null, mapUrl: null });
  });

  it('V3: no answer holds another athlete, a number booked, the spots, or who is paused; the levels of the session are shown', async () => {
    const session = await mkSession({ spots: 7 });
    for (const athlete of [u.cleo, u.ana]) await seat(session, athlete);
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: u.ben.id, pausedAt: new Date() });
    expect((await detail(u.parent, session)).status).toBe(200);
    const answers = [
      await detail(u.parent, session), await send(u.parent, 'get', '/api/my/session-schedule'), await send(u.parent, 'get', '/api/my/session-bookings'),
      await book(u.parent, session, u.ben), await cancel(u.parent, (await bookingsOf(u.ana))[0].id),
    ];
    expect(answers[0].body.sessions[0].levels).toEqual(['middle_school', 'high_school']);
    for (const { body, status } of answers) {
      expect(status).toBeLessThan(500);
      const text = JSON.stringify(body);
      expect(text).not.toContain('cleo');
      expect(text).not.toContain(u.cleo.id);
      expect(text).not.toMatch(/count|spots|youth|paused|hidden|bookedBy|coachSetGroup/i);
    }
  });

  it('V2: says why an athlete cannot book, with the words booking itself uses', async () => {
    const paused = await mkAthlete('paused');
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: paused.id, pausedAt: new Date() });
    const noEmail = await mkAthlete('noemail', { parentEmail: null });
    const noConsent = await mkAthlete('noconsent', { birthDate: '2017-03-01', coppaStatus: 'pending_consent' });
    const noDob = await mkAthlete('nodob', { birthDate: null, birthYear: 1990 });
    const parent = await mkUser('reasons');
    for (const child of [paused, noEmail, noConsent, noDob, u.ana]) await link(parent, child);
    const open = await mkSession();
    const contact = 'Contact your coach.';
    for (const [session, athlete, message, code] of [
      [open, paused, contact, 'contact_coach'], [open, noEmail, contact, 'contact_coach'], [open, noConsent, contact, 'contact_coach'], [open, noDob, contact, 'contact_coach'],
      [await mkSession({ levels: ['adult'] }), u.ana, 'This session is for a different level.', 'wrong_level'],
      [await mkSession({ bookingMode: 'coach_assigned' }), u.ana, 'Your coach places athletes in this session.', 'coach_assigned'],
    ] as const) {
      expect(await place(parent, session, athlete), code).toMatchObject({ refusal: { message, code } });
      const res = await book(parent, session, athlete);
      expect([res.status, res.body]).toEqual([409, { message, code }]);
    }
    const full = await mkSession({ spots: 1 });
    await seat(full, u.cleo);
    expect(await place(u.ana, full, u.ana)).toMatchObject({ refusal: { code: 'full', message: 'This session is full.' } });
    expect(await place(u.ana, open, u.ana)).toMatchObject({ refusal: null });
  });

  it('B2: the level is taken on the session date', async () => {
    const athlete = await mkAthlete('turning19', { birthDate: '2008-01-05' }); // 19 on the default session date
    const before = await mkSession(TODAY);
    const after = await mkSession();
    expect((await place(athlete, before, athlete))!.refusal).toBeNull();
    expect((await place(athlete, after, athlete))!.refusal).toMatchObject({ code: 'wrong_level' });
    expect((await place(athlete, await mkSession({ levels: ['middle_school', 'adult'] }), athlete))!.refusal).toBeNull();
  });

  it('17 and 18 book the same high school session', async () => {
    const session = await mkSession({ levels: ['high_school'] });
    for (const [tag, birthDate] of [['17', '2009-01-06'], ['18', '2009-01-05']]) {
      const athlete = await mkAthlete(tag, { birthDate });
      expect((await book(athlete, session, athlete)).status, tag).toBe(201);
    }
  });

  it('asks for the waiver when none is on file, never for the records', async () => {
    await settings({ waiverUrl: 'https://example.com/waiver' });
    const session = await mkSession();
    await seat(session, u.ana);
    expect(await place(u.parent, session, u.ana)).toMatchObject({ needsWaiver: true });
    expect((await schedule(u.parent)).organizations[0].waiverUrl).toBe('https://example.com/waiver');
    await db.insert(waiverRecords).values({ organizationId: org, athleteId: u.ana.id, signerName: 'Pat Private', signedOn: '2026-12-01', waiverVersion: 1, copyLocation: 'Binder', signedByGuardian: true });
    const after = await detail(u.parent, session);
    expect(after.body.sessions[0].places[0]).toMatchObject({ needsWaiver: false });
    expect(JSON.stringify(after.body)).not.toContain('Private');
  });
});

describe('booking and cancelling (B6, B7, B9, B12, E1, R5)', () => {
  it('books, tells the family by email, cancels, and books again', async () => {
    const session = await mkSession();
    const first = await book(u.parent, session, u.ana);
    expect(first.body).toEqual({ id: expect.any(String) });
    expect((await emails()).map((e) => [e.kind, e.recipientEmail]).sort()).toEqual([['booked', 'parent@example.com'], ['booked', u.ana.emails[0]]].sort());
    expect(await place(u.parent, session, u.ana)).toMatchObject({ bookingId: first.body.id, canCancel: true, refusal: null });
    expect((await book(u.ana, session, u.ana)).body.code).toBe('already_booked');
    expect((await cancel(u.parent, first.body.id)).status).toBe(200);
    expect((await bookingsOf(u.ana))[0]).toMatchObject({ status: 'ended', endReason: 'cancelled_by_family', endedBy: u.parent.id });
    expect((await cancel(u.parent, first.body.id)).status).toBe(404); // already cancelled
    expect((await book(u.parent, session, u.ana)).status).toBe(201);
    expect(await bookingsOf(u.ana)).toHaveLength(2);
  });

  it('B9: two families tap the last spot: one gets it, the other is told it is full', async () => {
    const session = await mkSession({ spots: 1 });
    await as(u.cleo);
    const results = await Promise.all([book(u.parent, session, u.ana), book(u.cleo, session, u.cleo)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body).toEqual({ message: 'This session is full.', code: 'full' });
  });

  it('B7, B12: a family cancels a coach-assigned date and cannot take the spot back', async () => {
    const session = await mkSession(HIDDEN);
    const shownSession = await mkSession({ bookingMode: 'coach_assigned' });
    for (const s of [session, shownSession]) expect((await cancel(u.parent, (await seat(s, u.ana)).id)).status).toBe(200);
    expect((await book(u.parent, session, u.ana)).status).toBe(404);
    expect((await book(u.parent, shownSession, u.ana)).body.code).toBe('coach_assigned');
  });

  it('a paused athlete keeps the booking and can cancel it (C5, B6)', async () => {
    const session = await mkSession();
    const { id } = await seat(session, u.ana);
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: u.ana.id, pausedAt: new Date() });
    expect(await place(u.ana, session, u.ana)).toMatchObject({ bookingId: id, canCancel: true, refusal: null });
    expect((await cancel(u.ana, id)).status).toBe(200);
  });

  it('booking and cancelling close at the start, and at check-in', async () => {
    const running = await mkSession(RUNNING);
    const seated = await seat(running, u.ana);
    expect((await book(u.parent, running, u.ben)).body.code).toBe('started');
    expect((await cancel(u.parent, seated.id)).body.code).toBe('started');
    expect((await detail(u.parent, running)).body.sessions[0]).toMatchObject({ availability: 'started', places: [{ canCancel: false }, { refusal: { code: 'started' } }] });
    const soon = await mkSession({ sessionDate: '2027-01-04', startTime: '09:30', endTime: '10:30' });
    const here = await seat(soon, u.ana, { checkedInAt: new Date() });
    expect(await place(u.parent, soon, u.ana)).toMatchObject({ canCancel: false });
    const refused = await cancel(u.parent, here.id);
    expect(refused.body).toEqual({ code: 'checked_in', message: 'The athlete is already checked in. Contact your coach.' });
  });

  it('R5: only a cancellation on the day tells the coaches', async () => {
    await cancel(u.parent, (await seat(await mkSession(), u.ana)).id);
    expect(await emails()).toEqual([]);
    await cancel(u.parent, (await seat(await mkSession(TODAY), u.ana)).id);
    expect((await emails()).map((e) => [e.kind, e.recipientEmail])).toEqual([['family_cancelled', u.coach.emails[0]]]);
  });
});

describe('write limits', () => {
  it('a family can cancel 10 times in 15 minutes, because each one on the day emails every coach; booking has its own limit', async () => {
    const athlete = await mkAthlete('limited');
    const { id } = await seat(await mkSession(TODAY), athlete);
    await as(athlete);
    limits.on = true;
    try {
      const statuses = [];
      for (let i = 0; i < 11; i++) statuses.push((await cancel(athlete, id)).status);
      expect(statuses).toEqual([200, ...Array(9).fill(404), 429]);
      expect((await book(athlete, await mkSession(), athlete)).status).toBe(201);
    } finally {
      limits.on = false;
    }
  });
});

describe('is the athlete coming? (Yes and No)', () => {
  const START = '2027-01-05T23:00:00.000Z';
  const mkProgramDate = async (over: object = {}) => {
    const [program] = await db.insert(trainingPrograms).values({ organizationId: org, name: '8-Week', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
    return mkSession({ programId: program.id, bookingMode: 'coach_assigned', ...over });
  };
  const answer = (who: any, bookingId: string, reply: string, startsAt = START) => send(who, 'post', `/api/my/session-bookings/${bookingId}/reply`, { reply, startsAt });
  const row = async (id: string) => (await db.select().from(sessionBookings).where(eq(sessionBookings.id, id)))[0];
  const history = async (id: string) => (await db.select().from(sessionHistory).where(eq(sessionHistory.entityId, id)).orderBy(asc(sessionHistory.createdAt))).filter((h) => h.action === 'replied');
  const shownReply = async (who: any, id: string) => (await mine(who)).flatMap((a) => a.upcoming).find((b) => b.bookingId === id);
  const toCoaches = async () => (await emails()).filter((e) => e.kind === 'said_no');

  it('program date: no answer, Yes, No and back; the spot stays, and the same answer twice writes nothing', async () => {
    const session = await mkProgramDate();
    const { id } = await seat(session, u.ana);
    expect(await shownReply(u.parent, id)).toMatchObject({ programDate: true, reply: null, canReply: true, canCancel: false });
    for (const reply of ['yes', 'no', 'no', 'yes']) {
      const res = await answer(u.parent, id, reply);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ id, reply });
      expect(await row(id)).toMatchObject({ status: 'active', reply, replyStartsAt: new Date(START) });
      expect(await shownReply(u.ana, id)).toMatchObject({ reply, canReply: true });
      expect(await place(u.ana, session, u.ana)).toMatchObject({ reply, canReply: true, canCancel: false });
    }
    expect((await history(id)).map((h) => [h.actorType, h.actorId, (h.earlierValues as any).reply, (h.newValues as any).reply])).toEqual([
      ['family', u.parent.id, null, 'yes'], ['family', u.parent.id, 'yes', 'no'], ['family', u.parent.id, 'no', 'yes'],
    ]);
    // Answering is not an edit of the session: reminders look at updated_at
    expect((await db.select().from(trainingSessions).where(eq(trainingSessions.id, session.id)))[0].updatedAt).toEqual(session.updatedAt);
    expect(await emails()).toEqual([]);
  });

  it('either of two parents can answer, and the last answer counts', async () => {
    const { id } = await seat(await mkProgramDate(), u.ana);
    expect((await answer(u.parent, id, 'yes')).status).toBe(200);
    expect((await answer(u.coachParent, id, 'no')).status).toBe(200);
    expect(await row(id)).toMatchObject({ reply: 'no' });
  });

  it('single session: only Yes, or cancel; a program date cannot be cancelled by the family', async () => {
    const single = await seat(await mkSession(), u.ana);
    expect(await shownReply(u.parent, single.id)).toMatchObject({ programDate: false, canReply: true, canCancel: true });
    expect((await answer(u.parent, single.id, 'no')).body.code).toBe('cancel_instead');
    expect((await answer(u.parent, single.id, 'yes')).status).toBe(200);
    expect((await cancel(u.parent, single.id)).status).toBe(200);
    const program = await seat(await mkProgramDate(), u.ana);
    const refused = await cancel(u.parent, program.id);
    expect([refused.status, refused.body.code]).toEqual([409, 'answer_instead']);
    expect(await row(program.id)).toMatchObject({ status: 'active', reply: null });
  });

  it('refused after the start, checked in, ended, cancelled; an unknown answer is 400', async () => {
    const program = async (over: object, booking: object = {}) => seat(await mkProgramDate(over), u.ana, booking);
    const started = await program(RUNNING);
    expect((await answer(u.parent, started.id, 'yes', '2027-01-04T14:30:00.000Z')).body.code).toBe('started');
    const checkedIn = await program({}, { checkedInAt: new Date(), checkedInBy: u.coach.id });
    expect((await answer(u.parent, checkedIn.id, 'no')).body.code).toBe('checked_in');
    const ended = await program({}, endedAs('removed_by_coach'));
    expect((await answer(u.parent, ended.id, 'yes')).status).toBe(404);
    const cancelled = await program({ status: 'cancelled', cancelledAt: new Date() }, endedAs('session_cancelled'));
    expect((await answer(u.parent, cancelled.id, 'yes')).status).toBe(409);
    const open = await program({});
    expect((await answer(u.parent, open.id, 'maybe')).status).toBe(400);
    for (const b of [started, checkedIn, ended, cancelled, open]) {
      expect(await row(b.id)).toMatchObject({ reply: null });
      expect(await history(b.id)).toEqual([]);
    }
  });

  it("404 for everyone who is not the athlete or a linked parent, for a draft, and while Sessions is off", async () => {
    const { id } = await seat(await mkProgramDate(), u.ana);
    for (const who of [u.unverified, u.ended, u.cleo, u.stranger, u.coach, u.siteadmin]) expect((await answer(who, id, 'no')).status, who.lastName).toBe(404);
    const draft = await seat(await mkProgramDate({ status: 'draft' }), u.ana);
    expect((await answer(u.parent, draft.id, 'yes')).status).toBe(404);
    // The athlete of the row is checked again when it is written: a merge can move the booking
    await expect(db.transaction((tx) => setReply(tx, { bookingId: id, sessionId: draft.sessionId, athleteIds: [u.ana.id], reply: 'yes', startsAt: START, actor: { type: 'family', id: u.parent.id } }))).rejects.toMatchObject({ status: 404 });
    const { sessionId } = await row(id);
    await expect(db.transaction((tx) => setReply(tx, { bookingId: id, sessionId, athleteIds: [u.ben.id], reply: 'yes', startsAt: START, actor: { type: 'family', id: u.parent.id } }))).rejects.toMatchObject({ status: 404 });
    await settings({ sessionsEnabled: false });
    expect((await answer(u.parent, id, 'no')).status).toBe(404);
    expect(await row(id)).toMatchObject({ reply: null });
  });

  it('an answer belongs to one start time: a moved session has none, and an answer for the earlier time is refused', async () => {
    const session = await mkProgramDate();
    const { id } = await seat(session, u.ana);
    await answer(u.parent, id, 'no');
    const move = (values: object) => db.update(trainingSessions).set(values).where(eq(trainingSessions.id, session.id));
    await move({ name: 'Speed', spots: 9, endTime: '18:30' });
    expect(await shownReply(u.parent, id)).toMatchObject({ reply: 'no' });
    await move({ startTime: '16:00' });
    expect(await shownReply(u.parent, id)).toMatchObject({ reply: null });
    const stale = await answer(u.parent, id, 'yes');
    expect([stale.status, stale.body.code]).toEqual([409, 'time_changed']);
    expect((await answer(u.parent, id, 'no', '2027-01-05T22:00:00.000Z')).status).toBe(200); // the same word, for the new time
    expect(await shownReply(u.parent, id)).toMatchObject({ reply: 'no' });
    await move({ timeZone: 'America/Denver' }); // the same local time is another moment
    expect(await shownReply(u.parent, id)).toMatchObject({ reply: null });
  });

  it('a family that signs up starts as Yes; a coach, also one who enrolls later, leaves the answer open or as it is', async () => {
    const own = (await book(u.parent, await mkSession(), u.ana)).body.id;
    expect(await row(own)).toMatchObject({ reply: 'yes', replyStartsAt: new Date(START) });
    const session = await mkProgramDate();
    const placed = await db.transaction((tx) => bookAthlete(tx, { sessionId: session.id, athleteId: u.ana.id, actor: { type: 'coach', id: u.coach.id } }));
    expect(placed).toMatchObject({ reply: null, replyStartsAt: null, repliedAt: null });
    await answer(u.parent, placed.id, 'no');
    const [enrollment] = await db.insert(programEnrollments).values({ organizationId: org, programId: session.programId!, athleteId: u.ana.id, startDate: '2027-01-04', endDate: '2027-03-01' }).returning();
    await db.transaction((tx) => adoptBookings(tx, [session.id], u.ana.id, enrollment.id, u.coach.id));
    expect(await row(placed.id)).toMatchObject({ enrollmentId: enrollment.id, reply: 'no' });
  });

  it('an answer that crosses a removal: the removal wins, and nothing is written about the answer', async () => {
    const session = await mkProgramDate();
    const { id } = await seat(session, u.ana);
    let racing!: Promise<any>;
    await db.transaction(async (tx) => {
      await endFutureBookings(tx, u.ana.id, 'left_organization', { organizationId: org });
      racing = answer(u.parent, id, 'yes');
      racing.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400));
    });
    expect((await racing).status).toBe(404);
    expect(await row(id)).toMatchObject({ status: 'ended', reply: null });
    expect(await history(id)).toEqual([]);
  });

  it('a No on the day of the session tells the coaches, at most once per start time', async () => {
    const early = await seat(await mkProgramDate(), u.ana);
    await answer(u.parent, early.id, 'no');
    expect(await toCoaches()).toEqual([]);
    const today = await seat(await mkProgramDate(TODAY), u.ana);
    const at = '2027-01-04T23:00:00.000Z';
    for (const reply of ['yes', 'no', 'yes', 'no']) expect((await answer(u.parent, today.id, reply, at)).status).toBe(200);
    expect(await toCoaches()).toMatchObject([{ athleteId: u.ana.id, payload: { to: 'coach', bookingIds: [today.id] } }]);
    expect(JSON.stringify(await history(today.id))).not.toContain('ana');
  });

  it('60 answers in 15 minutes', async () => {
    const { id } = await seat(await mkProgramDate(), u.cleo);
    limits.on = true;
    try {
      for (let i = 0; i < 60; i++) expect((await answer(u.cleo, id, 'yes')).status).toBe(200);
      expect((await answer(u.cleo, id, 'no')).status).toBe(429);
    } finally {
      limits.on = false;
    }
  });

  it('V3: a family never receives how many are coming; past dates say who said No', async () => {
    const session = await mkProgramDate();
    const { id } = await seat(session, u.ana);
    await seat(session, u.cleo, { reply: 'yes', replyStartsAt: new Date(START), repliedAt: new Date() });
    for (const url of ['/api/my/session-schedule', '/api/my/session-bookings', `/api/my/sessions/${session.id}`]) {
      const text = JSON.stringify((await send(u.parent, 'get', url)).body);
      expect(text).not.toContain('replies');
      expect(text).not.toContain('cleo');
    }
    const over = await mkProgramDate(ENDED);
    await seat(over, u.ana, { reply: 'no', replyStartsAt: over.startsAt, repliedAt: new Date() });
    const [ana] = await mine(u.ana);
    expect(ana.past).toMatchObject([{ outcome: 'said_no', reply: 'no', canReply: false }]);
    expect(ana.upcoming.map((b) => b.bookingId)).toEqual([id]);
  });
});

describe('My sessions (V4, M5, A5)', () => {
  it('lists each child: what is ahead first, then what is past, newest first, with attended or not', async () => {
    const ahead = await mkSession({ sessionDate: '2027-01-12' });
    const next = await mkSession();
    const attended = await mkSession(ENDED);
    const missed = await mkSession({ ...ENDED, sessionDate: '2027-01-02' });
    const notTaken = await mkSession({ ...ENDED, sessionDate: '2027-01-03' });
    for (const s of [ahead, next, notTaken]) await seat(s, u.ana);
    await seat(attended, u.ana, { checkedInAt: new Date() });
    await seat(missed, u.ana);
    await seat(missed, u.cleo, { checkedInAt: new Date() });
    await seat(next, u.ben);
    const [ana, ben] = await mine(u.parent);
    expect(ana.upcoming.map((b) => [b.sessionId, b.outcome, b.canCancel])).toEqual([[next.id, 'upcoming', true], [ahead.id, 'upcoming', true]]);
    expect(ana.upcoming[0]).toMatchObject({ address: ADDRESS, area: 'Austin', name: 'Acceleration', startTime: '17:00' });
    expect(ana.past.map((b) => [b.sessionId, b.outcome, b.canCancel])).toEqual([[attended.id, 'attended', false], [notTaken.id, 'attendance_not_taken', false], [missed.id, 'not_checked_in', false]]);
    expect(ben).toMatchObject({ name: 'Test ben', upcoming: [{ sessionId: next.id }], past: [] });
  });

  it('M5: a cancelled session shows as cancelled to the families that were booked, without the address', async () => {
    for (const over of [{}, HIDDEN]) {
      const session = await mkSession(over);
      await seat(session, u.ana);
      expect((await send(u.coach, 'post', `/api/sessions/${session.id}/cancel`, {})).status).toBe(200);
      expect((await mine(u.parent))[0].upcoming.find((b) => b.sessionId === session.id)).toMatchObject({ outcome: 'session_cancelled', canCancel: false, address: null });
      expect(await shown(u.parent, session)).toMatchObject({ availability: 'cancelled', address: null, places: [{ athleteId: u.ana.id, bookingId: null, canCancel: false }] });
      expect((await detail(u.cleo, session)).status).toBe(404);
    }
  });

  it('a spot that ended leaves the list ahead, and is in the history once the session is over', async () => {
    const past = await mkSession(ENDED);
    const ahead = await mkSession();
    for (const session of [past, ahead]) {
      await seat(session, u.ana, { ...endedAs('removed_by_coach'), bookedAt: new Date('2027-01-01') });
      await seat(session, u.ana, { ...endedAs('cancelled_by_family'), bookedAt: new Date('2027-01-02') });
    }
    const [ana] = await mine(u.ana);
    expect(ana.upcoming).toEqual([]);
    expect(ana.past.map((b) => b.outcome)).toEqual(['cancelled_by_family']); // the last one, once per session
  });

  it('a spot that ended while the session was a draft was never announced, so it is not in the history', async () => {
    const session = await mkSession({ ...TODAY, startTime: '10:00', endTime: '10:30', status: 'draft' });
    const { id } = await seat(session, u.ana);
    expect((await send(u.coach, 'post', `/api/sessions/${session.id}/bookings/${id}/remove`, {})).status).toBe(200);
    const { body: loaded } = await send(u.coach, 'get', `/api/sessions/${session.id}`);
    const { name, focus, levels, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt } = loaded;
    const published = await send(u.coach, 'put', `/api/sessions/${session.id}`, { name, focus, levels, locationId: location, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, publish: true });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    vi.setSystemTime(new Date('2027-01-04T17:00:00Z'));
    expect((await mine(u.ana))[0].past).toEqual([]);
    // Removed after it was published: the family was told
    vi.setSystemTime(new Date(NOW));
    const again = await seat(session, u.ana);
    expect((await send(u.coach, 'post', `/api/sessions/${session.id}/bookings/${again.id}/remove`, {})).status).toBe(200);
    vi.setSystemTime(new Date('2027-01-04T17:00:00Z'));
    expect((await mine(u.ana))[0].past).toMatchObject([{ bookingId: again.id, outcome: 'no_longer_booked' }]);
  });

  it.each(['removed_by_coach', 'times_changed', 'left_organization', 'consent_revoked'])('does not say why a spot ended: %s', async (reason) => {
    await seat(await mkSession(ENDED), u.ana, endedAs(reason));
    expect((await mine(u.ana))[0].past).toMatchObject([{ outcome: 'no_longer_booked' }]);
    expect(JSON.stringify(await mine(u.ana))).not.toContain(reason);
  });

  it('history stays after the athlete left the organization (B11)', async () => {
    const child = await mkAthlete('left');
    await link(u.coachParent, child);
    await seat(await mkSession(ENDED), child, { checkedInAt: new Date() });
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, child.id));
    expect((await mine(u.coachParent)).find((a) => a.id === child.id)!.past).toMatchObject([{ outcome: 'attended' }]);
  });
});

describe('from the invitation to the first booking', () => {
  const invite = async (values: object) => {
    const raw = crypto.randomUUID();
    await db.insert(invitations).values({
      firstName: 'In', lastName: 'Vited', organizationId: org, teamIds: [], role: 'athlete', invitedBy: u.coach.id, emailSent: true,
      token: crypto.createHash('sha256').update(raw).digest('hex'), expiresAt: new Date(Date.now() + 86_400_000), ...values,
    } as any);
    return raw;
  };
  const accept = async (token: string, over: object = {}) => {
    const username = `${PREFIX}inv_${uid()}`;
    const res = await request(app).post(`/api/invitations/${token}/accept`)
      .send({ firstName: 'In', lastName: 'Vited', username, password: PASSWORD, legalAcceptedAt: new Date().toISOString(), ...over });
    const [user] = await db.select().from(users).where(eq(users.username, username));
    if (user) userIds.push(user.id);
    return { res, user };
  };

  it('acceptance 3: an invited parent accepts and books an open session for their cleared child', async () => {
    const child = await mkAthlete('invchild');
    const { res, user } = await accept(await invite({ email: `${PREFIX}${uid()}@example.com`, role: 'parent', playerId: child.id }), { birthDate: '1985-01-01' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const session = await mkSession();
    expect((await book(user, session, child)).status).toBe(201);
    expect((await detail(user, session)).body.sessions[0].address).toBe(ADDRESS);
    expect((await schedule(user)).athletes.map((a) => a.id)).toEqual([child.id]); // the parent is no athlete (C1)
  });

  it('B5, C2: an invited athlete under 13 is booked only after the parent confirms consent', async () => {
    const consent = vi.spyOn(EmailService.prototype, 'sendParentalConsentRequest').mockResolvedValue(true);
    try {
      const parentEmail = `${PREFIX}${uid()}@example.com`;
      const { res, user } = await accept(await invite({ email: `${PREFIX}${uid()}@example.com` }), { birthDate: '2016-06-01', parentEmail });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      const parent = await mkUser('consenting', { emails: [parentEmail] });
      await db.update(parentAthleteLinks).set({ parentUserId: parent.id }).where(eq(parentAthleteLinks.athleteUserId, user.id)); // as when the parent verifies the address
      const session = await mkSession();
      expect((await book(parent, session, user)).body).toEqual({ message: 'Contact your coach.', code: 'contact_coach' });
      const { consentToken } = consent.mock.calls.at(-1)![1];
      const confirmed = await request(app).post(`/api/coppa/consent/verify/${consentToken}`).send({ granted: true, aiConsentGranted: false });
      expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
      expect((await book(parent, session, user)).status).toBe(201);
    } finally {
      consent.mockRestore();
    }
  });
});
