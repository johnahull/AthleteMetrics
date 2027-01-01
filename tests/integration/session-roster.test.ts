/**
 * Integration tests: bookings, roster, check-in and attendance history (AM-FEAT-038, PR 7).
 *
 * A coach or org admin of the ROW's organization (getOrgRole, never the session role) or a site admin; everyone else,
 * and everyone while Sessions is off, gets 404. The family path of the booking service has no route yet (PR 11).
 *
 * Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/session-roster.test.ts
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
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  athleteProfiles, athleteSafetyInfo, auditLogs, membershipRequests, organizations, parentalConsents, parentAthleteLinks, sessionAthleteSettings, sessionBookings, sessionHistory, sessionLocations,
  sessionEmailOutbox, sessionSettings, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';
import { bookAthlete, endBooking, endFutureBookings } from '../../packages/api/services/session-booking-service';
import { getRoster, setCheckIn } from '../../packages/api/services/session-roster-service';
import { mergeAthleteSessionData } from '../../packages/api/services/athlete-session-data';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { coppaService } from '../../packages/api/services/coppa-service';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'srost_';
const PASSWORD = 'CoachPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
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
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
/** A new athlete of orgB: a youth with a parent email unless told otherwise */
const mkAthlete = async (tag: string, extra: Record<string, unknown> = {}) => {
  const athlete = await mkUser(tag, { birthDate: '2011-05-01', parentEmail: 'parent@example.com', ...extra });
  await join(athlete.id, orgB, 'athlete');
  return athlete;
};

const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const send = async (who: any, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
  request(app)[method](url).set('Cookie', await as(who)).send(body);

/** Straight into the table. Default: tomorrow, 17:00 to 18:00 in Chicago (23:00Z) */
const mkSession = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId: orgB, name: 'Acceleration', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-05', startTime: '17:00',
    endTime: '18:00', timeZone: 'America/Chicago', spots: 4, bookingMode: 'open', status: 'published', ...over,
  } as any).returning())[0];
const RUNNING = { sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:30' };
const ENDED = { sessionDate: '2027-01-04', startTime: '07:00', endTime: '08:00' };

const add = (session: any, athlete: any, over: object = {}, who = u.coach) =>
  send(who, 'post', `/api/sessions/${session.id}/bookings`, { athleteId: athlete.id, ...over });
/** Adds the athlete and returns the booking id */
const added = async (session: any, athlete: any, over: object = {}) => {
  const res = await add(session, athlete, over);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const remove = (session: any, bookingId: string, who = u.coach) => send(who, 'post', `/api/sessions/${session.id}/bookings/${bookingId}/remove`, {});
const checkIn = (session: any, bookingId: string, checkedIn = true, who = u.coach) =>
  send(who, 'put', `/api/sessions/${session.id}/bookings/${bookingId}/check-in`, { checkedIn });
const done = (session: any, value = true, who = u.coach) => send(who, 'put', `/api/sessions/${session.id}/attendance-done`, { done: value });
const roster = async (session: any, who = u.coach) => (await send(who, 'get', `/api/sessions/${session.id}/roster`)).body;
const attendance = async (athlete: any, who = u.coach, org = orgB) => send(who, 'get', `/api/organizations/${org}/athletes/${athlete.id}/session-attendance`);
const edit = async (session: any, over: object) => {
  const { id, organizationId, location: l, ...view } = (await send(u.coach, 'get', `/api/sessions/${session.id}`)).body;
  const { name, focus, levels, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt } = view;
  return send(u.coach, 'put', `/api/sessions/${id}`, {
    name, focus, levels, locationId: l.id, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, publish: false, ...over,
  });
};
const booking = async (id: string) => (await db.select().from(sessionBookings).where(eq(sessionBookings.id, id)))[0];
const bookingsOf = (athlete: any) => db.select().from(sessionBookings).where(eq(sessionBookings.athleteId, athlete.id)).orderBy(asc(sessionBookings.bookedAt));
const history = (entityId: string) =>
  db.select().from(sessionHistory).where(eq(sessionHistory.entityId, entityId)).orderBy(asc(sessionHistory.createdAt));
const giveWaiver = (athlete: any, over: object = {}) => db.insert(waiverRecords).values({
  organizationId: orgB, athleteId: athlete.id, signerName: 'Pat Parent', signedOn: '2026-12-01', waiverVersion: 1, copyLocation: 'Binder', signedByGuardian: true, ...over,
});
const pauseAthlete = (athlete: any) => db.insert(sessionAthleteSettings).values({ organizationId: orgB, athleteId: athlete.id, pausedAt: new Date() });
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));
/** The family path, which has no route yet */
const familyBook = (session: any, athlete: any) =>
  db.transaction((tx) => bookAthlete(tx, { sessionId: session.id, athleteId: athlete.id, actor: { type: 'family', id: athlete.id } }));

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  hash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
  // After registerRoutes: on a fresh database that creates the shared admin, and a password changed in 2027 would sign it
  // out in every other test file
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });

  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'orgadmin', 'outsider', 'mixed', 'mixedReverse', 'parent']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.outsider.id, orgA, 'org_admin');
  // The session role is the role in the first organization by name (a_org), so these two prove it is not used
  await join(u.mixed.id, orgA, 'coach');
  await join(u.mixed.id, orgB, 'athlete');
  await join(u.mixedReverse.id, orgA, 'athlete');
  await join(u.mixedReverse.id, orgB, 'coach');
  u.athlete = await mkAthlete('athlete');
  u.athlete2 = await mkAthlete('athlete2');
  u.stranger = await mkUser('stranger', { birthDate: '2011-05-01', parentEmail: 'parent@example.com' });
  await join(u.stranger.id, orgA, 'athlete');
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  for (const table of [sessionEmailOutbox, sessionHistory, sessionBookings, trainingSessions, sessionLocations, sessionAthleteSettings, athleteSafetyInfo, waiverRecords, sessionSettings]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  for (const organizationId of orgIds) await db.insert(sessionSettings).values({ organizationId, sessionsEnabled: true, timeZone: 'America/Chicago' });
  location = (await db.insert(sessionLocations).values({ organizationId: orgB, publicArea: 'Austin', address: '1 Track Rd' }).returning())[0].id;
});

afterAll(async () => {
  vi.useRealTimers();
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('access', () => {
  const calls = (session: any, id: string) => [
    ['get', `/api/sessions/${session.id}/roster`],
    ['post', `/api/sessions/${session.id}/bookings`, { athleteId: u.athlete2.id }],
    ['post', `/api/sessions/${session.id}/bookings/${id}/remove`, {}],
    ['put', `/api/sessions/${session.id}/bookings/${id}/check-in`, { checkedIn: true }],
    ['put', `/api/sessions/${session.id}/attendance-done`, { done: true }],
    ['get', `/api/organizations/${orgB}/athletes/${u.athlete.id}/session-attendance`],
  ] as Array<['get' | 'post' | 'put', string, object?]>;

  it('404 for an athlete, an outsider and a coach of another organization only; nothing is written', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, u.athlete);
    for (const who of [u.athlete, u.outsider, u.mixed]) {
      for (const [method, url, body] of calls(session, id)) expect((await send(who, method, url, body)).status, `${who.lastName} ${url}`).toBe(404);
    }
    expect(await booking(id)).toMatchObject({ status: 'active', checkedInAt: null });
    expect(await bookingsOf(u.athlete2)).toEqual([]);
    expect((await request(app).get(`/api/sessions/${session.id}/roster`)).status).toBe(401);
  });

  it.each(['orgadmin', 'mixedReverse', 'siteadmin'])('works for %s', async (tag) => {
    const session = await mkSession(RUNNING);
    const id = (await add(session, u.athlete, {}, u[tag])).body.id;
    expect((await checkIn(session, id, true, u[tag])).status).toBe(200);
    expect((await roster(session, u[tag])).athletes).toHaveLength(1);
  });

  it('404 for everyone while Sessions is off, and for malformed or unknown ids', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, u.athlete);
    for (const bad of ['nope', crypto.randomUUID()]) {
      expect((await remove(session, bad)).status).toBe(404);
      expect((await checkIn(session, bad)).status).toBe(404);
      expect((await attendance({ id: bad })).status).toBe(404);
    }
    expect((await add(session, { id: 'nope' })).status).toBe(400);
    // A booking of another session
    expect((await checkIn(await mkSession(RUNNING), id)).status).toBe(404);
    await db.update(sessionSettings).set({ sessionsEnabled: false }).where(eq(sessionSettings.organizationId, orgB));
    for (const [method, url, body] of calls(session, id)) expect((await send(u.coach, method, url, body)).status).toBe(404);
  });

  it('gives 404, not 500, when Sessions is turned off after the route checked it', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, await mkAthlete('offrace'));
    const setEnabled = (sessionsEnabled: boolean) => db.update(sessionSettings).set({ sessionsEnabled }).where(eq(sessionSettings.organizationId, orgB));
    await setEnabled(false);
    try {
      await expect(getRoster(session.id, u.coach.id)).rejects.toMatchObject({ status: 404 });
      await expect(setCheckIn(session.id, id, true, u.coach.id)).rejects.toMatchObject({ status: 404 });
      expect((await booking(id)).checkedInAt).toBeNull();
    } finally {
      await setEnabled(true);
    }
  });
});

describe('a coach adds and removes an athlete (R4, B12, B13)', () => {
  it('adds to a draft, open or coach-assigned session, and records who', async () => {
    for (const over of [{ status: 'draft' }, {}, { bookingMode: 'coach_assigned', hidden: true }]) {
      const id = await added(await mkSession(over), u.athlete);
      expect(await booking(id)).toMatchObject({ status: 'active', bookedBy: u.coach.id, overrides: [] });
      expect(await history(id)).toMatchObject([{ entityType: 'booking', action: 'booked', athleteId: u.athlete.id, actorType: 'coach', actorId: u.coach.id }]);
    }
  });

  it('refuses a second active booking, a cancelled session and someone who is not a member of the organization', async () => {
    const session = await mkSession();
    await added(session, u.athlete);
    expect((await add(session, u.athlete)).body.code).toBe('already_booked');
    for (const who of [u.stranger, u.outsider, { id: crypto.randomUUID() }]) {
      const res = await add(session, who);
      expect(res.status).toBe(404);
      expect(res.body.message).toMatch(/not a member of this organization/);
    }
    expect((await add(await mkSession({ status: 'cancelled', cancelledAt: new Date() }), u.athlete)).status).toBe(409);
  });

  it.each(['coach', 'orgadmin'])('a %s who trains is booked, marked and checked in like an athlete', async (tag) => {
    const adults = await mkSession({ ...RUNNING, levels: ['adult'] });
    await db.update(sessionSettings).set({ waiverRequired: true }).where(eq(sessionSettings.organizationId, orgB));
    expect((await add(await mkSession(), u[tag])).body.warnings).toEqual(['wrong_level']);
    const id = await added(adults, u[tag]);
    expect((await roster(adults)).athletes).toMatchObject([{ athleteId: u[tag].id, flags: ['no_waiver', 'no_emergency_contact'] }]);
    expect((await checkIn(adults, id)).body.code).toBe('no_waiver');
    const { waiverVersion } = await roster(adults);
    expect((await send(u.coach, 'put', `/api/organizations/${orgB}/athletes/${u[tag].id}/waiver`, { onFile: true, waiverVersion })).status).toBe(200);
    expect((await roster(adults)).athletes[0].flags).toEqual(['no_emergency_contact']);
    expect((await checkIn(adults, id)).status).toBe(200);
    expect((await attendance(u[tag])).body.entries).toHaveLength(1);
  });

  it('says whose waiver the viewer may mark, by the rule of the waiver route', async () => {
    const adults = await mkSession({ ...RUNNING, levels: ['adult'] });
    const nodob = await mkUser('nodobcoach', { birthDate: null });
    await join(nodob.id, orgB, 'coach');
    await db.insert(sessionAthleteSettings).values({ organizationId: orgB, athleteId: nodob.id, coachSetGroup: 'adult' });
    const left = await mkAthlete('left', { birthDate: '1990-01-01' });
    for (const who of [u.coach, nodob, left]) await added(adults, who);
    await db.update(sessionAthleteSettings).set({ coachSetGroup: null }).where(eq(sessionAthleteSettings.athleteId, nodob.id));
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, left.id));
    const seen = async (who: any) => Object.fromEntries((await roster(adults, who)).athletes.map((a: any) => [a.athleteId, a.canMarkWaiver]));
    const tickAs = async (who: any, athlete: any) =>
      (await send(who, 'put', `/api/organizations/${orgB}/athletes/${athlete.id}/waiver`, { onFile: true, waiverVersion: 1 })).status;
    expect(await seen(nodob)).toEqual({ [u.coach.id]: true, [nodob.id]: false, [left.id]: false });
    expect(await tickAs(nodob, nodob)).toBe(404);
    expect(await seen(u.coach)).toEqual({ [u.coach.id]: true, [nodob.id]: true, [left.id]: false });
    expect(await tickAs(u.coach, nodob)).toBe(200);
    expect(await tickAs(u.coach, u.coach)).toBe(200);
  });

  it('consent and a missing age group block a coach or admin too', async () => {
    const child = await mkUser('youngcoach', { birthDate: '2016-05-01', coppaStatus: 'consent_revoked' });
    const nodob = await mkUser('nodobadmin', { birthDate: null });
    await join(child.id, orgB, 'coach');
    await join(nodob.id, orgB, 'org_admin');
    const session = await mkSession();
    expect((await add(session, child)).body.code).toBe('needs_consent');
    expect((await add(session, nodob)).body.code).toBe('needs_age_group');
  });

  it('warns about a full session, a pause and a missing parent email together; accepting records them', async () => {
    const session = await mkSession({ spots: 1 });
    await added(session, u.athlete2);
    const athlete = await mkAthlete('warned', { parentEmail: null });
    await pauseAthlete(athlete);
    const warnings = ['over_capacity', 'paused', 'no_parent_email'];
    const refused = await add(session, athlete);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'needs_confirmation', warnings });
    expect((await add(session, athlete, { accept: ['paused'] })).body.warnings).toEqual(warnings);
    expect(await bookingsOf(athlete)).toEqual([]);
    const id = await added(session, athlete, { accept: warnings });
    expect((await booking(id)).overrides).toEqual(warnings);
    expect((await history(id))[0].newValues).toMatchObject({ overrides: warnings });
  });

  it('accepting more than needed records only what applied', async () => {
    const id = await added(await mkSession(), u.athlete, { accept: ['over_capacity', 'paused'] });
    expect((await booking(id)).overrides).toEqual([]);
  });

  it('an adult needs no parent email; a minor whose parent email is their own does', async () => {
    const adult = await mkAthlete('adult', { birthDate: '1990-01-01', parentEmail: null });
    await added(await mkSession({ levels: ['adult'] }), adult);
    const own = await mkAthlete('own', { emails: ['kid@example.com'], parentEmail: 'Kid@example.com' });
    expect((await add(await mkSession(), own)).body.warnings).toEqual(['no_parent_email']);
  });

  it('B2: asks before adding an athlete who fits no level on the session date, and records it', async () => {
    const athlete = await mkAthlete('turning19', { birthDate: '2008-01-05' }); // 19 on the default session date
    const session = await mkSession({ levels: ['high_school'] });
    const res = await add(session, athlete, { accept: ['over_capacity', 'paused', 'no_parent_email'] });
    expect([res.status, res.body.code, res.body.warnings]).toEqual([409, 'needs_confirmation', ['wrong_level']]);
    const id = await added(session, athlete, { accept: ['wrong_level'] });
    expect((await booking(id)).overrides).toEqual(['wrong_level']);
    expect((await roster(session)).athletes).toMatchObject([{ levels: ['adult'], flags: expect.arrayContaining(['wrong_level']) }]);
    expect((await edit(session, { sessionDate: '2027-01-06' })).status).toBe(200); // the coach knew
    await added(await mkSession({ sessionDate: '2027-01-04', levels: ['high_school'] }), athlete);
    await added(await mkSession({ levels: ['middle_school', 'adult'] }), athlete);
  });

  it('B10: without a date of birth, the group the coach set counts', async () => {
    const athlete = await mkAthlete('nodob', { birthDate: null, birthYear: 1990 });
    const session = await mkSession({ levels: ['adult'] });
    expect((await add(session, athlete)).body.code).toBe('needs_age_group');
    await db.insert(sessionAthleteSettings).values({ organizationId: orgB, athleteId: athlete.id, coachSetGroup: 'adult' });
    await added(session, athlete);
    expect((await add(await mkSession(), athlete)).body.warnings).toEqual(['wrong_level']);
  });

  it('B5: under 13 needs confirmed consent, also when paused', async () => {
    const child = await mkAthlete('child', { birthDate: '2017-03-01', coppaStatus: 'pending_consent' });
    await pauseAthlete(child);
    const session = await mkSession();
    expect((await add(session, child, { accept: ['paused'] })).body.code).toBe('needs_consent');
    await db.update(users).set({ coppaStatus: 'consented' }).where(eq(users.id, child.id));
    await added(session, child, { accept: ['paused'] });
  });

  it('removing ends the booking with a reason; adding again makes a new row', async () => {
    const session = await mkSession();
    const first = await added(session, u.athlete);
    expect((await remove(session, first, u.orgadmin)).status).toBe(200);
    expect(await booking(first)).toMatchObject({ status: 'ended', endReason: 'removed_by_coach', endedBy: u.orgadmin.id });
    expect((await history(first)).map((h) => h.action)).toEqual(['booked', 'ended']);
    expect((await remove(session, first)).status).toBe(404);
    const second = await added(session, u.athlete);
    expect(second).not.toBe(first);
    expect((await booking(first)).status).toBe('ended');
  });

  it('a checked-in athlete is not removed until the check-in is undone', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, u.athlete);
    await checkIn(session, id);
    expect((await remove(session, id)).status).toBe(409);
    await checkIn(session, id, false);
    expect((await remove(session, id)).status).toBe(200);
  });
});

describe('the family path of the booking service (B1, B4, B6, B7, B9, B12)', () => {
  const refused = async (session: any, athlete: any) => {
    const error = await familyBook(session, athlete).then(() => undefined, (e) => e);
    expect(await bookingsOf(athlete).then((rows) => rows.filter((r) => r.sessionId === session.id && r.status === 'active'))).toEqual([]);
    return error;
  };

  it('books an open session and records the family', async () => {
    const row = await familyBook(await mkSession(), u.athlete);
    expect(row).toMatchObject({ bookedBy: u.athlete.id, overrides: [] });
    expect(await history(row.id)).toMatchObject([{ actorType: 'family', actorId: u.athlete.id }]);
  });

  it('refuses in plain words, and never shows a draft or hidden session', async () => {
    expect((await refused(await mkSession({ bookingMode: 'coach_assigned' }), u.athlete)).message).toBe('Your coach places athletes in this session.');
    expect((await refused(await mkSession({ levels: ['adult'] }), u.athlete)).message).toBe('This session is for a different level.');
    expect(await refused(await mkSession(RUNNING), u.athlete)).toMatchObject({ status: 409, code: 'started' });
    for (const over of [{ status: 'draft' }, { bookingMode: 'coach_assigned', hidden: true }]) {
      expect(await refused(await mkSession(over), u.athlete)).toMatchObject({ status: 404 });
    }
    const full = await mkSession({ spots: 1 });
    await added(full, u.athlete2);
    expect(await refused(full, u.athlete)).toMatchObject({ message: 'This session is full.', code: 'full' });
  });

  it('gives no reason to an athlete who is paused, has no parent email or has no consent (C4)', async () => {
    const paused = await mkAthlete('fpaused');
    await pauseAthlete(paused);
    const noEmail = await mkAthlete('fnoemail', { parentEmail: null });
    const child = await mkAthlete('fchild', { birthDate: '2017-03-01', coppaStatus: 'pending_consent' });
    for (const athlete of [paused, noEmail, child]) {
      expect(await refused(await mkSession(), athlete)).toMatchObject({ message: 'Contact your coach.', code: 'contact_coach' });
    }
  });

  it('cancels until the start and can book again', async () => {
    const session = await mkSession();
    const cancel = (bookingId: string) => db.transaction((tx) =>
      endBooking(tx, { sessionId: session.id, bookingId, reason: 'cancelled_by_family', actor: { type: 'family', id: u.athlete.id } }));
    const first = await familyBook(session, u.athlete);
    await cancel(first.id);
    expect(await booking(first.id)).toMatchObject({ endReason: 'cancelled_by_family', endedBy: u.athlete.id });
    const second = await familyBook(session, u.athlete);
    vi.setSystemTime(session.startsAt);
    await expect(cancel(second.id)).rejects.toMatchObject({ code: 'started' });
    expect((await booking(second.id)).status).toBe('active');
  });

  it('B9: two families take the last spot at once: one gets it, the other sees full', async () => {
    const session = await mkSession({ spots: 2 });
    await added(session, await mkAthlete('seated'));
    const results = await Promise.allSettled([familyBook(session, u.athlete), familyBook(session, u.athlete2)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'full' } });
    expect((await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, session.id)))).toHaveLength(2);
  });
});

describe('the roster and the week (R1, R2, R6)', () => {
  it('lists active athletes by name with what is missing, in words the screen can show', async () => {
    const session = await mkSession({ spots: 6 });
    const paused = await mkAthlete('a_paused');
    const fine = await mkAthlete('b_fine');
    await added(session, paused);
    await added(session, fine);
    await added(session, u.athlete);
    await remove(session, (await bookingsOf(u.athlete))[0].id);
    await pauseAthlete(paused);
    await giveWaiver(fine);
    await giveWaiver(paused, { voidedAt: new Date() });
    await db.insert(athleteSafetyInfo).values({ organizationId: orgB, athleteId: fine.id, emergencyContactName: 'Gran', emergencyContactPhone: '512-555-0100' });
    await db.update(sessionSettings).set({ waiverCurrentVersion: 4 }).where(eq(sessionSettings.organizationId, orgB));
    const body = await roster(session);
    expect(body.waiverVersion).toBe(4);
    expect(body.athletes.map((a: any) => [a.name, a.flags])).toEqual([
      ['Test a_paused', ['no_waiver', 'paused', 'no_emergency_contact']],
      ['Test b_fine', []],
    ]);
    expect(body).toMatchObject({ checkInOpen: false, checkInOpensAt: '2027-01-05T22:00:00.000Z', attendanceDoneAt: null, session: { bookedCount: 2, missingWaivers: 1 } });
    expect(JSON.stringify(body)).not.toMatch(/Gran|512-555/);
  });

  it('shows who is coming, in the order of the names, and counts the answers of active bookings in the week', async () => {
    const session = await mkSession({ spots: 6 });
    const answered = (reply: 'yes' | 'no', startsAt = session.startsAt) => ({ reply, replyStartsAt: startsAt, repliedAt: new Date() });
    const names = { a_no: answered('no'), b_yes: answered('yes'), c_none: {}, d_moved: answered('yes', new Date('2027-01-05T20:00:00Z')), e_gone: answered('yes') };
    for (const [tag, values] of Object.entries(names)) {
      const id = await added(session, await mkAthlete(tag));
      await db.update(sessionBookings).set({ ...values, updatedAt: new Date() }).where(eq(sessionBookings.id, id));
      if (tag === 'e_gone') expect((await remove(session, id)).status).toBe(200);
    }
    await mkSession({ name: 'Empty' });
    const body = await roster(session);
    expect(body.athletes.map((a: any) => [a.name, a.reply])).toEqual([['Test a_no', 'no'], ['Test b_yes', 'yes'], ['Test c_none', null], ['Test d_moved', null]]);
    expect(body.session).toMatchObject({ bookedCount: 4, replies: { yes: 1, no: 1, none: 2 } });
    const { sessions } = (await send(u.coach, 'get', `/api/organizations/${orgB}/sessions`)).body;
    expect(Object.fromEntries(sessions.map((s: any) => [s.name, s.replies]))).toEqual({ Acceleration: { yes: 1, no: 1, none: 2 }, Empty: { yes: 0, no: 0, none: 0 } });
  });

  it('A5: a No does not stop the check-in, and shows as "said no" only without one', async () => {
    const session = await mkSession(ENDED);
    const no = { reply: 'no' as const, replyStartsAt: session.startsAt, repliedAt: new Date() };
    for (const athlete of [u.athlete, u.athlete2]) {
      await db.update(sessionBookings).set(no).where(eq(sessionBookings.id, await added(session, athlete)));
      await giveWaiver(athlete);
    }
    expect((await checkIn(session, (await bookingsOf(u.athlete))[0].id)).status).toBe(200);
    expect((await attendance(u.athlete)).body.entries[0].outcome).toBe('attended');
    expect((await attendance(u.athlete2)).body.entries[0].outcome).toBe('said_no');
  });

  it('flags an athlete whose date of birth or consent changed after the booking', async () => {
    const session = await mkSession();
    const athlete = await mkAthlete('changed');
    await added(session, athlete);
    await db.update(users).set({ birthDate: '2005-01-01' }).where(eq(users.id, athlete.id));
    expect((await roster(session)).athletes[0].flags).toContain('wrong_level');
    await db.update(users).set({ birthDate: '2017-01-01' }).where(eq(users.id, athlete.id));
    expect((await roster(session)).athletes[0].flags).toContain('needs_consent');
  });

  it('the week counts missing waivers per session, in this organization only', async () => {
    const one = await mkSession();
    const two = await mkSession({ name: 'Speed' });
    await added(one, u.athlete);
    await added(one, u.athlete2);
    await added(two, u.athlete);
    await giveWaiver(u.athlete);
    await giveWaiver(u.athlete2, { organizationId: orgA });
    const { sessions } = (await send(u.coach, 'get', `/api/organizations/${orgB}/sessions`)).body;
    expect(Object.fromEntries(sessions.map((s: any) => [s.name, [s.bookedCount, s.missingWaivers]]))).toEqual({ Acceleration: [2, 1], Speed: [1, 0] });
  });

  it('R3: a coach sees the parent phone; a site admin without a role there does not, nor does the family', async () => {
    await db.update(users).set({ phoneNumbers: ['512-555-0177'] }).where(eq(users.id, u.parent.id));
    await db.insert(parentAthleteLinks).values({ parentUserId: u.parent.id, athleteUserId: u.athlete.id, parentEmail: 'p1@example.com', isActive: true });
    await db.insert(parentAthleteLinks).values({ parentUserId: u.mixed.id, athleteUserId: u.athlete.id, parentEmail: 'p2@example.com', isActive: false });
    const info = async (who: any) => (await send(who, 'get', `/api/athletes/${u.athlete.id}/session-info`)).body.organizations[0];
    expect((await info(u.coach)).coach.parents).toEqual([{ name: 'Test parent', phones: ['512-555-0177'] }]);
    expect((await info(u.siteadmin)).coach.parents).toBeNull();
    expect(JSON.stringify(await info(u.athlete))).not.toContain('512-555-0177');
  });

  it('the athletes to add come with their name and status', async () => {
    const { athletes } = (await send(u.coach, 'get', `/api/organizations/${orgB}/session-clearance`)).body;
    expect(athletes).toContainEqual({ athleteId: u.athlete.id, name: 'Test athlete', status: 'cleared' });
  });
});

describe('check-in and attendance (A1, A2, A4, A7, A8, M11)', () => {
  it('opens 60 minutes before the start and stays open after the end', async () => {
    const session = await mkSession({ sessionDate: '2027-01-04' }); // the same day, so the login lasts
    const id = await added(session, u.athlete);
    vi.setSystemTime(new Date('2027-01-04T21:59:59Z'));
    expect((await checkIn(session, id)).body.code).toBe('check_in_closed');
    expect((await done(session)).body.code).toBe('check_in_closed');
    vi.setSystemTime(new Date('2027-01-04T22:00:00Z'));
    expect((await checkIn(session, id)).status).toBe(200);
    expect(await booking(id)).toMatchObject({ checkedInBy: u.coach.id, checkedInAt: new Date('2027-01-04T22:00:00Z') });
    expect((await roster(session))).toMatchObject({ checkInOpen: true, athletes: [{ checkedInAt: '2027-01-04T22:00:00.000Z' }] });
  });

  it('a correction after the session keeps who and when; repeating it changes nothing', async () => {
    const session = await mkSession(ENDED);
    const id = await added(session, u.athlete);
    await checkIn(session, id);
    const first = (await booking(id)).checkedInAt;
    vi.setSystemTime(new Date('2027-01-04T16:00:00Z'));
    expect((await checkIn(session, id, true, u.orgadmin)).status).toBe(200);
    expect((await booking(id)).checkedInAt).toEqual(first);
    expect((await checkIn(session, id, false, u.orgadmin)).status).toBe(200);
    expect(await booking(id)).toMatchObject({ checkedInAt: null, checkedInBy: null, status: 'active' });
    expect((await history(id)).slice(1)).toMatchObject([
      { action: 'checked_in', actorId: u.coach.id },
      { action: 'check_in_undone', actorId: u.orgadmin.id, athleteId: u.athlete.id, earlierValues: { checkedInAt: first!.toISOString(), checkedInBy: u.coach.id } },
    ]);
  });

  it('A2, O2: a required waiver must be on file; without the requirement check-in works', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, u.athlete);
    await db.update(sessionSettings).set({ waiverRequired: true, waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 2 }).where(eq(sessionSettings.organizationId, orgB));
    await giveWaiver(u.athlete); // version 1 is no longer accepted
    const res = await checkIn(session, id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('no_waiver');
    expect((await roster(session)).waiverRequired).toBe(true);
    await giveWaiver(u.athlete, { waiverVersion: 2 });
    expect((await checkIn(session, id)).status).toBe(200);
    const other = await added(session, u.athlete2);
    await db.update(sessionSettings).set({ waiverRequired: false }).where(eq(sessionSettings.organizationId, orgB));
    expect((await checkIn(session, other)).status).toBe(200);
  });

  it('A4: a walk-up is added during or after a session, and must be a member', async () => {
    for (const over of [RUNNING, ENDED]) {
      const session = await mkSession(over);
      expect((await checkIn(session, await added(session, u.athlete))).status).toBe(200);
      expect((await add(session, u.stranger)).status).toBe(404);
    }
  });

  it('attendance can be corrected for an athlete who has left since', async () => {
    const athlete = await mkAthlete('leftlater');
    const session = await mkSession(ENDED);
    const id = await added(session, athlete);
    await storage.removeUserFromOrganization(athlete.id, orgB);
    expect((await roster(session)).athletes[0].flags).toContain('not_a_member');
    expect((await checkIn(session, id)).status).toBe(200);
  });

  it('marks attendance done and reopens it, with the earlier values', async () => {
    const session = await mkSession(ENDED);
    expect((await done(session)).status).toBe(200);
    expect((await roster(session)).attendanceDoneAt).toBe(new Date(NOW).toISOString());
    expect((await done(session)).status).toBe(200);
    expect((await done(session, false)).status).toBe(200);
    expect((await roster(session)).attendanceDoneAt).toBeNull();
    expect(await history(session.id)).toMatchObject([
      { action: 'attendance_done', actorId: u.coach.id },
      { action: 'attendance_reopened', earlierValues: { attendanceDoneAt: new Date(NOW).toISOString(), attendanceDoneBy: u.coach.id } },
    ]);
  });

  it('a cancelled session takes no attendance', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, u.athlete);
    await send(u.coach, 'post', `/api/sessions/${session.id}/cancel`, {});
    expect((await checkIn(session, id)).status).toBe(409);
    expect((await done(session)).status).toBe(409);
    expect((await remove(session, id)).status).toBe(409);
  });
});

describe('moving a booked session', () => {
  it('B2: refuses a date on which a booked athlete no longer fits: too old for high school, or not an adult yet', async () => {
    const older = await mkAthlete('birthday', { birthDate: '2008-01-20' });
    const youth = await mkSession();
    await added(youth, older);
    const res = await edit(youth, { sessionDate: '2027-01-20' });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Test birthday');
    expect((await edit(youth, { sessionDate: '2027-01-19' })).status).toBe(200);

    const athlete = await mkAthlete('adultsoon', { birthDate: '2009-01-20' });
    const adult = await mkSession({ levels: ['adult'], sessionDate: '2027-01-20' });
    const id = await added(adult, athlete);
    expect((await edit(adult, { sessionDate: '2027-01-19' })).status).toBe(409);
    await remove(adult, id); // an ended booking does not count
    expect((await edit(adult, { sessionDate: '2027-01-19' })).status).toBe(200);
  });

  it('refuses to move a session with attendance to a time when check-in is not open yet', async () => {
    const session = await mkSession(RUNNING);
    const id = await added(session, u.athlete);
    await checkIn(session, id);
    expect((await edit(session, { endTime: '09:45' })).status).toBe(200);
    expect((await edit(session, { sessionDate: '2027-01-06' })).status).toBe(409);
    await checkIn(session, id, false);
    expect((await edit(session, { sessionDate: '2027-01-06' })).status).toBe(200);
  });
});

describe('leaving ends future bookings and keeps history (B5, B11)', () => {
  const setup = async (tag: string, extra: Record<string, unknown> = {}) => {
    const athlete = await mkAthlete(tag, extra);
    const past = await added(await mkSession(ENDED), athlete);
    const future = await added(await mkSession(), athlete);
    return { athlete, past, future };
  };
  const expectEnded = async (ids: { past: string; future: string }, endReason: string, endedBy: string | null = null) => {
    expect(await booking(ids.past)).toMatchObject({ status: 'active', endReason: null });
    expect(await booking(ids.future)).toMatchObject({ status: 'ended', endReason, endedBy });
    expect((await history(ids.future)).at(-1)).toMatchObject({ action: 'ended', earlierValues: { status: 'active' }, newValues: { status: 'ended', endReason } });
  };

  it('a coach removes the athlete from the organization: only its own sessions, with who did it', async () => {
    const ids = await setup('removed');
    await join(ids.athlete.id, orgA, 'athlete');
    const [elsewhere] = await db.insert(sessionLocations).values({ organizationId: orgA, publicArea: 'Waco', address: '2 Rd' }).returning();
    const other = await mkSession({ organizationId: orgA, locationId: elsewhere.id });
    const kept = await db.transaction((tx) => bookAthlete(tx, { sessionId: other.id, athleteId: ids.athlete.id, actor: { type: 'coach', id: u.outsider.id } }));
    expect((await send(u.coach, 'delete', `/api/organizations/${orgB}/users/${ids.athlete.id}`)).status).toBeLessThan(300);
    await expectEnded(ids, 'left_organization', u.coach.id);
    expect((await booking(kept.id)).status).toBe('active');
  });

  it('the removal of an org admin or coach who trains, and deleteUser', async () => {
    const admin = await setup('admingone');
    await storage.updateUserOrganizationRole(admin.athlete.id, orgB, 'org_admin');
    await storage.removeUserFromOrganization(admin.athlete.id, orgB, true, u.orgadmin.id);
    await expectEnded(admin, 'left_organization', u.orgadmin.id);
    const coach = await setup('coachgone');
    await storage.updateUserOrganizationRole(coach.athlete.id, orgB, 'coach');
    await storage.removeUserFromOrganization(coach.athlete.id, orgB);
    await expectEnded(coach, 'left_organization');
    const deleted = await setup('deleted');
    await storage.deleteUser(deleted.athlete.id);
    await expectEnded(deleted, 'left_organization');
  });

  it('adding an athlete again as an athlete keeps the bookings', async () => {
    const ids = await setup('readded');
    await storage.addUserToOrganization(ids.athlete.id, orgB, 'athlete');
    expect((await booking(ids.future)).status).toBe('active');
  });

  const consent = (athlete: any, status: 'pending' | 'confirmed') => db.insert(parentalConsents).values({
    athleteUserId: athlete.id, organizationId: orgB, parentEmail: 'parent@example.com', status, tokenHash: uid(), expiresAt: new Date('2027-02-01'),
  } as any).returning().then((rows) => rows[0]);

  it('revoked and denied consent; revoking only the AI consent changes nothing', async () => {
    const child = { birthDate: '2017-03-01', coppaStatus: 'consented' };
    const revoked = await setup('revoked', child);
    await consent(revoked.athlete, 'confirmed');
    expect(await coppaService.revokeConsent(revoked.athlete.id, true, u.orgadmin.id)).toMatchObject({ success: true });
    expect((await booking(revoked.future)).status).toBe('active');
    expect(await coppaService.revokeConsent(revoked.athlete.id, false, u.orgadmin.id)).toMatchObject({ success: true });
    await expectEnded(revoked, 'consent_revoked');

    const denied = await setup('denied', child);
    const { id } = await consent(denied.athlete, 'pending');
    expect(await coppaService.denyConsent(id)).toMatchObject({ success: true });
    await expectEnded(denied, 'consent_revoked');
  });

  it('a merge into a profile whose consent was revoked ends the bookings it brings', async () => {
    const source = await setup('mergesource');
    const target = await mkAthlete('mergetarget', { coppaStatus: 'consent_revoked' });
    await db.transaction((tx) => mergeAthleteSessionData(tx, source.athlete.id, target.id));
    expect(await booking(source.future)).toMatchObject({ athleteId: target.id, status: 'ended', endReason: 'consent_revoked' });
    expect(await booking(source.past)).toMatchObject({ athleteId: target.id, status: 'active' });
  });

  it.each(['removal', 'deletion', 'revocation'] as const)('a booking that commits during a %s does not survive it', async (kind) => {
    const athlete = await mkAthlete(`race${kind}`, { birthDate: '2017-03-01', coppaStatus: 'consented' });
    await consent(athlete, 'confirmed');
    const session = await mkSession();
    let leaving!: Promise<unknown>;
    const row = await db.transaction(async (tx) => {
      const made = await bookAthlete(tx, { sessionId: session.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } });
      leaving = {
        removal: () => storage.removeUserFromOrganization(athlete.id, orgB),
        deletion: () => storage.deleteUser(athlete.id),
        revocation: () => coppaService.revokeConsent(athlete.id, false, u.orgadmin.id),
      }[kind]();
      await settle();
      return made;
    });
    await leaving;
    expect((await booking(row.id)).status).toBe('ended');
  });

  it('a booking that waits for someone who is leaving does not deadlock with the end of their bookings', async () => {
    const athlete = await mkAthlete('crossing');
    const session = await mkSession();
    const id = await added(session, athlete);
    let second!: Promise<any>;
    await db.transaction(async (tx) => {
      await tx.delete(userOrganizations).where(eq(userOrganizations.userId, athlete.id));
      second = add(session, athlete).then((r) => r); // holds the session, waits for the membership
      await settle();
      await endFutureBookings(tx, athlete.id, 'left_organization');
    });
    expect((await second).status).toBe(404);
    expect((await booking(id)).endReason).toBe('left_organization');
  });

  it('deleteUser waits for a safety save instead of deadlocking with it', async () => {
    const athlete = await mkAthlete('deadlock');
    await db.insert(athleteSafetyInfo).values({ organizationId: orgB, athleteId: athlete.id, emergencyContactName: 'Old' });
    let deletion!: Promise<unknown>;
    // The order of saveSafetyInfo: the user row first, then the safety row
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, athlete.id)).for('share');
      deletion = storage.deleteUser(athlete.id);
      deletion.catch(() => undefined);
      await settle();
      await tx.update(athleteSafetyInfo).set({ emergencyContactName: 'New' }).where(eq(athleteSafetyInfo.athleteId, athlete.id));
    });
    await deletion;
    expect(await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.athleteId, athlete.id))).toEqual([]);
    expect((await db.select().from(users).where(eq(users.id, athlete.id)))[0].deletedAt).not.toBeNull();
  });
});

describe('two accounts of one athlete become one', () => {
  const mkOrgASession = async (over: object = {}) => {
    const [loc] = await db.insert(sessionLocations).values({ organizationId: orgA, publicArea: 'Waco', address: '2 Rd' }).returning();
    return mkSession({ organizationId: orgA, locationId: loc.id, ...over });
  };
  const bookIn = (session: any, athlete: any) =>
    db.transaction((tx) => bookAthlete(tx, { sessionId: session.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } }));
  const merge = (source: any, target: any, actor = u.orgadmin) => new ProfileMergeService().mergeProfiles(orgB, source.id, target.id, actor.id);

  describe.skipIf(!allowsUnlinkedAccounts)('a membership request linked to an existing athlete', () => {
    const ask = async (requester: any) => (await db.insert(membershipRequests).values({ userId: requester.id, organizationId: orgB }).returning())[0].id;
    const setup = async () => {
      const existing = await mkAthlete('unlinked', { password: null });
      const requester = await mkUser('requester', { birthDate: '2011-05-01', parentEmail: 'parent@example.com' });
      return { existing, requester, approve: async (actor = u.orgadmin) => storage.approveMembershipRequest(await ask(requester), actor.id, existing.id) };
    };

    it('keeps the bookings, attendance, waiver, pause and safety info of every organization on the surviving account', async () => {
      const { existing, requester, approve } = await setup();
      const ended = await mkSession(ENDED);
      const past = await added(ended, existing);
      await checkIn(ended, past);
      const future = await added(await mkSession(), existing);
      await giveWaiver(existing);
      await pauseAthlete(existing);
      await db.insert(athleteSafetyInfo).values({ organizationId: orgB, athleteId: existing.id, emergencyContactName: 'Gran' });
      await join(existing.id, orgA, 'athlete');
      const elsewhere = await bookIn(await mkOrgASession(), existing);
      await db.insert(athleteSafetyInfo).values({ organizationId: orgA, athleteId: existing.id, emergencyContactName: 'For the other organization' });

      await approve(u.siteadmin); // the data of another organization moves too

      expect(await booking(future)).toMatchObject({ athleteId: requester.id, status: 'active', endReason: null });
      expect(await booking(past)).toMatchObject({ athleteId: requester.id, status: 'active', checkedInBy: u.coach.id });
      expect((await history(future)).every((h) => h.athleteId === requester.id)).toBe(true);
      for (const table of [waiverRecords, sessionAthleteSettings, athleteSafetyInfo]) {
        const rows = await db.select({ athleteId: table.athleteId }).from(table).where(eq(table.organizationId, orgB));
        expect(rows).toEqual([{ athleteId: requester.id }]);
      }
      expect(await booking(elsewhere.id)).toMatchObject({ athleteId: requester.id, status: 'active' });
      expect(await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.organizationId, orgA))).toMatchObject([{ athleteId: requester.id }]);
    });

    it('does not miss a booking that commits during the approval', async () => {
      const { existing, requester, approve } = await setup();
      const session = await mkSession();
      let approval!: Promise<unknown>;
      const row = await db.transaction(async (tx) => {
        const made = await bookAthlete(tx, { sessionId: session.id, athleteId: existing.id, actor: { type: 'coach', id: u.coach.id } });
        approval = approve();
        approval.catch(() => undefined);
        await settle();
        return made;
      });
      await approval;
      expect(await booking(row.id)).toMatchObject({ athleteId: requester.id, status: 'active' });
    });
  });

  it.each(['source', 'target'] as const)('a merge does not miss a booking of the %s that commits during it', async (who) => {
    const pair = { source: await mkAthlete('racesrc'), target: await mkAthlete('racedst') };
    const session = await mkSession();
    // The other profile is on the same session: a missed row would be left behind or break the one-active-booking rule
    await added(session, pair[who === 'source' ? 'target' : 'source']);
    let merging!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await bookAthlete(tx, { sessionId: session.id, athleteId: pair[who].id, actor: { type: 'coach', id: u.coach.id } });
      merging = merge(pair.source, pair.target);
      merging.catch(() => undefined);
      await settle();
    });
    await merging;
    expect(await bookingsOf(pair.source)).toEqual([]);
    expect(await bookingsOf(pair.target)).toHaveLength(1);
  });

  it.each(['merge', 'link'] as const)('a removal in progress and a %s do not deadlock', async (kind) => {
    const [source, target] = [await mkAthlete('remsrc', kind === 'link' && allowsUnlinkedAccounts ? { password: null } : {}), kind === 'merge' ? await mkAthlete('remdst') : await mkUser('remreq')];
    await join(source.id, orgA, 'athlete');
    const left = kind === 'merge' ? orgA : orgB;
    const id = kind === 'merge' ? (await bookIn(await mkOrgASession(), source)).id : await added(await mkSession(), source);
    let joining!: Promise<unknown>;
    // The order of removeUserFromOrganization: the membership first, then the bookings
    await db.transaction(async (tx) => {
      await tx.delete(userOrganizations).where(and(eq(userOrganizations.userId, source.id), eq(userOrganizations.organizationId, left)));
      joining = kind === 'merge' ? merge(source, target, u.siteadmin)
        : db.transaction((link) => (storage as any).linkAthleteAccounts(target.id, source.id, orgB, u.siteadmin.id, link));
      joining.catch(() => undefined);
      await settle();
      await endFutureBookings(tx, source.id, 'left_organization', { organizationId: left });
    });
    // The link waited, then found that the athlete is no longer in the organization
    if (kind === 'link') await expect(joining).rejects.toThrow('This request can no longer be approved');
    else await joining;
    expect(await booking(id)).toMatchObject({ athleteId: (kind === 'link' ? source : target).id, status: 'ended', endReason: 'left_organization' });
  });

  it('a merge keeps a check-in that commits during it when both profiles are on the session', async () => {
    const [source, target] = [await mkAthlete('cisrc'), await mkAthlete('cidst')];
    const session = await mkSession(RUNNING);
    const [from, kept] = [await added(session, source), await added(session, target)];
    let merging!: Promise<unknown>;
    // The order of setCheckIn: the user row for key share, then the booking
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, source.id)).for('key share');
      await tx.update(sessionBookings).set({ checkedInAt: new Date(), checkedInBy: u.coach.id }).where(eq(sessionBookings.id, from));
      merging = merge(source, target);
      merging.catch(() => undefined);
      await settle();
    });
    await merging;
    expect((await booking(kept)).checkedInBy).toBe(u.coach.id);
  });

  it.each(['source', 'target'] as const)('a merge keeps notes that are saved on the %s profile during it', async (who) => {
    const pair = { source: await mkAthlete('notesrc'), target: await mkAthlete('notedst') };
    for (const athlete of Object.values(pair)) await db.insert(athleteProfiles).values({ userId: athlete.id, coachNotes: 'Old' } as any);
    let merging!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.update(athleteProfiles).set({ coachNotes: 'New' }).where(eq(athleteProfiles.userId, pair[who].id));
      merging = merge(pair.source, pair.target);
      merging.catch(() => undefined);
      await settle();
    });
    await merging;
    const [profile] = await db.select().from(athleteProfiles).where(eq(athleteProfiles.userId, pair.target.id));
    expect(profile.coachNotes).toBe(who === 'source' ? 'Old\n\n---\n\nNew' : 'New\n\n---\n\nOld');
  });

  it('two merges into one profile at the same time keep the emails and bookings of both', async () => {
    const [first, second, target] = [await mkAthlete('two1'), await mkAthlete('two2'), await mkAthlete('two3')];
    await added(await mkSession(), first);
    await added(await mkSession(), second);
    await Promise.all([merge(first, target), merge(second, target)]);
    const [after] = await db.select().from(users).where(eq(users.id, target.id));
    expect([...after.emails!].sort()).toEqual([...first.emails, ...second.emails, ...target.emails].sort());
    expect(await bookingsOf(target)).toHaveLength(2);
  });

  it('a merge keeps the future bookings it brings to an organization where the target is a coach', async () => {
    const [source, target] = [await mkAthlete('coachsrc'), await mkAthlete('coachdst')];
    await join(source.id, orgA, 'athlete');
    await join(target.id, orgA, 'coach');
    const future = await bookIn(await mkOrgASession(), source);
    await merge(source, target, u.siteadmin); // only a site admin may merge a profile that is staff somewhere
    expect(await booking(future.id)).toMatchObject({ athleteId: target.id, status: 'active' });
  });

  it('a merge brings the membership along, so bookings elsewhere stay', async () => {
    const [source, target] = [await mkAthlete('movesrc'), await mkAthlete('movedst')];
    await join(source.id, orgA, 'athlete');
    const future = await bookIn(await mkOrgASession(), source);
    await merge(source, target, u.siteadmin);
    expect(await booking(future.id)).toMatchObject({ athleteId: target.id, status: 'active' });
  });
});

describe('a role change', () => {
  it.each([
    ['updateUserRole', 'coach'], ['updateUserRole', 'org_admin'], ['updateUserOrganizationRole', 'coach'], ['updateUserOrganizationRole', 'org_admin'],
  ] as const)('%s to %s keeps the bookings, and check-in and removal work', async (method, role) => {
    const athlete = await mkAthlete('promoted');
    const [now, later] = [await mkSession(RUNNING), await mkSession()];
    const [today, future] = [await added(now, athlete), await added(later, athlete)];
    await storage[method](athlete.id, orgB, role);
    expect(await booking(future)).toMatchObject({ status: 'active', endReason: null });
    expect((await roster(later)).athletes).toMatchObject([{ athleteId: athlete.id, flags: ['no_waiver', 'no_emergency_contact'] }]);
    expect((await checkIn(now, today)).status).toBe(200);
    expect((await remove(later, future)).status).toBe(200);
  });

  it('never shows the person without a membership', async () => {
    const athlete = await mkAthlete('atomic');
    const roles = async () => (await db.select({ role: userOrganizations.role }).from(userOrganizations)
      .where(and(eq(userOrganizations.userId, athlete.id), eq(userOrganizations.organizationId, orgB)))).map((r) => r.role);
    let change!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // The new membership row needs a key share lock on the organization, so the change stops between its two writes
      await tx.select().from(organizations).where(eq(organizations.id, orgB)).for('update');
      change = storage.updateUserOrganizationRole(athlete.id, orgB, 'coach');
      await settle();
      expect(await roles()).toEqual(['athlete']);
    });
    await change;
    expect(await roles()).toEqual(['coach']);
  });

  it('a person with two roles in the organization is listed once', async () => {
    const athlete = await mkAthlete('tworoles');
    await join(athlete.id, orgB, 'coach');
    const session = await mkSession();
    await added(session, athlete);
    expect((await roster(session)).athletes).toHaveLength(1);
    expect((await send(u.coach, 'get', `/api/sessions/${session.id}`)).body.missingWaivers).toBe(1);
    const { athletes } = (await send(u.coach, 'get', `/api/organizations/${orgB}/session-clearance`)).body;
    expect(athletes.filter((a: any) => a.athleteId === athlete.id)).toHaveLength(1);
    expect((await send(u.coach, 'get', `/api/athletes/${athlete.id}/session-info`)).body.organizations).toHaveLength(1);
  });
});

describe('attendance history (A5, A6, A7)', () => {
  it('tells attended, not checked in, not taken, cancelled and removed apart, newest first', async () => {
    const at = (hour: number, over: object = {}) => mkSession({ sessionDate: '2027-01-03', startTime: `${String(hour).padStart(2, '0')}:00`, endTime: `${String(hour).padStart(2, '0')}:30`, name: `S${hour}`, ...over });
    const attended = await at(1);
    await checkIn(attended, await added(attended, u.athlete));
    const missed = await at(2);
    await added(missed, u.athlete);
    await checkIn(missed, await added(missed, u.athlete2));
    await added(await at(3), u.athlete); // nobody checked in
    const doneNobody = await at(4);
    await added(doneNobody, u.athlete);
    await done(doneNobody);
    const taken = await at(5);
    await remove(taken, await added(taken, u.athlete));
    const rained = await mkSession({ name: 'Rain' });
    await added(rained, u.athlete);
    await send(u.orgadmin, 'post', `/api/sessions/${rained.id}/cancel`, {});
    const later = await mkSession({ name: 'Later', sessionDate: '2027-01-06' });
    await added(later, u.athlete);
    const family = await mkSession({ name: 'Family', sessionDate: '2027-01-07' });
    const own = await familyBook(family, u.athlete);
    await db.transaction((tx) => endBooking(tx, { sessionId: family.id, bookingId: own.id, reason: 'cancelled_by_family', actor: { type: 'family', id: u.athlete.id } }));

    const { entries } = (await attendance(u.athlete)).body;
    expect(entries.map((e: any) => [e.sessionName, e.outcome])).toEqual([
      ['Family', 'cancelled_by_family'], ['Later', 'upcoming'], ['Rain', 'session_cancelled'], ['S5', 'removed_by_coach'],
      ['S4', 'not_checked_in'], ['S3', 'attendance_not_taken'], ['S2', 'not_checked_in'], ['S1', 'attended'],
    ]);
    expect(entries[0]).toMatchObject({ endedAt: new Date(NOW).toISOString(), endedByName: 'Test athlete', bookedByName: 'Test athlete' });
    expect(entries[2]).toMatchObject({ endedByName: 'Test orgadmin' });
    expect(entries[7]).toMatchObject({ checkedInByName: 'Test coach', location: 'Austin' });
  });

  it('stays readable after the athlete left, for this organization only', async () => {
    const athlete = await mkAthlete('gone');
    await added(await mkSession(ENDED), athlete);
    await storage.removeUserFromOrganization(athlete.id, orgB);
    expect((await attendance(athlete)).body.entries).toHaveLength(1);
    expect((await attendance(athlete, u.outsider, orgA)).status).toBe(404);
    expect((await attendance(u.stranger)).status).toBe(404);
    expect((await attendance(u.athlete2)).body.entries).toEqual([]);
  });
});
