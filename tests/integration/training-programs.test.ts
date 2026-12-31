/**
 * Integration tests: programs (AM-FEAT-038, PR 9 and 10; requirements G1-G14, B5, B11, B13, M6, M9).
 *
 * The email sender is always mocked. Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/training-programs.test.ts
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
  auditLogs, emailVerificationTokens, organizations, parentalConsents, programEnrollments, sessionAthleteSettings, sessionBookings, sessionEmailOutbox, sessionHistory,
  sessionLocations, sessionSeries, sessionSettings, sessionStandingSpots, trainingPrograms, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import type { EnrollmentPlan } from '@shared/training-programs';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';
import { emailService } from '../../packages/api/services/email-service';
import { coppaService } from '../../packages/api/services/coppa-service';
import { bookAthlete, endBooking, lockMember } from '../../packages/api/services/session-booking-service';
import { sendNextSessionEmail } from '../../packages/api/services/session-email-service';
import { mergeAthleteSessionData } from '../../packages/api/services/athlete-session-data';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'pr9prog_';
const PASSWORD = 'CoachPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const PARENT = 'pr9parent@example.com';
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
let hash: string;
const orgIds: string[] = [];
const userIds: string[] = [];
let org: string;
let otherOrg: string;
let location: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const [row] = await db.insert(users).values({
    birthDate: '1990-01-01', username: `${PREFIX}${tag}_${uid()}`, firstName: `First${tag}`, lastName: `Last${tag}`, fullName: `First${tag} Last${tag}`,
    emails: [`pr9${tag}@example.com`], password: hash, isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  for (const email of row.emails ?? []) {
    await db.insert(emailVerificationTokens).values({ userId: row.id, email, token: crypto.randomUUID(), isUsed: true, expiresAt: new Date('2027-01-01') });
  }
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) => db.insert(userOrganizations).values({ userId, organizationId, role } as any);
/** 15 years old with a verified parent email, unless told otherwise */
const mkAthlete = async (tag: string, extra: Record<string, unknown> = {}, organizationId = org) => {
  const athlete = await mkUser(tag, { birthDate: '2011-05-01', parentEmail: PARENT, ...extra });
  await join(athlete.id, organizationId, 'athlete');
  return athlete;
};
/** Sessions end after a day, so everyone signs in again */
const travel = (now: string) => { vi.setSystemTime(new Date(now)); for (const id of Object.keys(cookies)) delete cookies[id]; };
const send = async (who: any, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return request(app)[method](url).set('Cookie', cookies[who.id]).send(body);
};

// Tuesday and Thursday, 17:00 to 18:00
const TUE = { dayOfWeek: 2, startTime: '17:00', endTime: '18:00', spots: 2 };
const THU = { ...TUE, dayOfWeek: 4 };
const programInput = (over: object = {}) => ({
  name: 'Founding 8-Week', weeks: 3, levels: ['middle_school', 'high_school'], shownPublicly: false, publish: true,
  weeklyTimes: [TUE, THU].map((t) => ({ ...t, locationId: location })), ...over,
});
const create = (over: object = {}, who = u.coach) => send(who, 'post', `/api/organizations/${org}/programs`, programInput(over));
const mkProgram = async (over: object = {}) => {
  const res = await create(over);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { ...res.body, tue: res.body.weeklyTimes[0]?.id, thu: res.body.weeklyTimes[1]?.id };
};
const get = async (program: any) => (await send(u.coach, 'get', `/api/programs/${program.id}`)).body;
/** The first Tuesday is January 5, the last one January 19; the end is January 25 */
const wish = (program: any, athlete: any, over: object = {}) => ({ athleteId: athlete.id, startDate: '2027-01-04', weeklyTimeIds: [program.tue], ...over });
const preview = (program: any, athlete: any, over: object = {}, who = u.coach) => send(who, 'post', `/api/programs/${program.id}/enrollments/preview`, wish(program, athlete, over));
const plan = async (program: any, athlete: any, over: object = {}): Promise<EnrollmentPlan> => {
  const res = await preview(program, athlete, over);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const save = (program: any, athlete: any, planId: string, over: object = {}, fullDates: object = {}, who = u.coach) =>
  send(who, 'post', `/api/programs/${program.id}/enrollments`, { ...wish(program, athlete, over), planId, fullDates });
const enroll = async (program: any, athlete: any, over: object = {}, fullDates: object = {}) => {
  const res = await save(program, athlete, (await plan(program, athlete, over)).planId, over, fullDates);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const list = (p: EnrollmentPlan) => p.dates.map((d) => `${d.sessionDate} ${d.status}`);
const sessionsOf = (program: any) => db.select().from(trainingSessions).where(eq(trainingSessions.programId, program.id)).orderBy(asc(trainingSessions.sessionDate));
const bookingsOf = async (athlete: any) => (await db.select({ booking: sessionBookings, date: trainingSessions.sessionDate })
  .from(sessionBookings).innerJoin(trainingSessions, eq(trainingSessions.id, sessionBookings.sessionId))
  .where(eq(sessionBookings.athleteId, athlete.id)).orderBy(asc(trainingSessions.startsAt))).map(({ booking, date }) => ({ ...booking, date }));
const activeDates = async (athlete: any) => (await bookingsOf(athlete)).filter((b) => b.status === 'active').map((b) => b.date);
const enrollmentsOf = (athlete: any) => db.select().from(programEnrollments).where(eq(programEnrollments.athleteId, athlete.id)).orderBy(asc(programEnrollments.startDate));
const spotsOf = (athlete: any) => db.select().from(sessionStandingSpots).where(eq(sessionStandingSpots.athleteId, athlete.id)).orderBy(asc(sessionStandingSpots.fromDate));
const queued = () => db.select().from(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds));
/** Time for the other request to reach the lock it waits for */
const settle = () => new Promise((r) => setTimeout(r, 400));
const nothingSaved = async (program: any, athlete: any) => {
  expect(await enrollmentsOf(athlete)).toEqual([]);
  expect(await spotsOf(athlete)).toEqual([]);
  expect((await bookingsOf(athlete)).filter((b) => b.enrollmentId)).toEqual([]);
  expect(await queued()).toEqual([]);
};
/** Another athlete takes the two spots of every Tuesday */
const fillTuesdays = async (program: any) => { for (const tag of ['f1', 'f2']) await enroll(program, await mkAthlete(tag)); await db.delete(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds)); };

const sender = vi.spyOn(emailService, 'sendSessionEmail');
const deliver = async () => {
  sender.mockClear();
  while (await sendNextSessionEmail());
  return sender.mock.calls.map(([to, { subject, lines }]) => ({
    to, subject, text: lines.map((l) => (typeof l === 'string' ? l : `[${l.label}]`)).join('\n'), links: lines.flatMap((l) => (typeof l === 'string' ? [] : [l])),
  }));
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  hash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) }); // after registerRoutes, see session-emails.test.ts
  org = await mkOrg('org');
  otherOrg = await mkOrg('other');
  for (const tag of ['coach', 'orgadmin', 'othercoach']) u[tag] = await mkUser(tag);
  await join(u.coach.id, org, 'coach');
  await join(u.orgadmin.id, org, 'org_admin');
  await join(u.othercoach.id, otherOrg, 'coach');
  u.parent = await mkUser('parent');
});

beforeEach(async () => {
  travel(NOW);
  vi.stubEnv('APP_URL', 'https://app.example.com');
  sender.mockReset().mockResolvedValue(true);
  for (const table of [
    sessionEmailOutbox, sessionHistory, sessionBookings, sessionStandingSpots, programEnrollments, trainingSessions, sessionSeries, trainingPrograms,
    sessionLocations, sessionAthleteSettings, waiverRecords, sessionSettings,
  ]) await db.delete(table).where(inArray(table.organizationId, orgIds));
  for (const organizationId of orgIds) {
    await db.insert(sessionSettings).values({ organizationId, sessionsEnabled: true, timeZone: 'America/Chicago', waiverUrl: 'https://waiver.example.com/sign' });
  }
  location = (await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Austin', address: '1 Track Rd' }).returning())[0].id;
});

afterAll(async () => {
  vi.useRealTimers();
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('programs (G1, M1, M6, M9)', () => {
  it('a coach creates one with weekly times; no dates exist until someone is enrolled', async () => {
    const program = await mkProgram({ publish: false });
    expect(program).toMatchObject({
      name: 'Founding 8-Week', weeks: 3, levels: ['middle_school', 'high_school'], shownPublicly: false, status: 'draft', enrolledCount: 0, everEnrolled: false, timeZone: 'America/Chicago',
      weeklyTimes: [{ dayOfWeek: 2, startTime: '17:00', endTime: '18:00', spots: 2, location: { publicArea: 'Austin' } }, { dayOfWeek: 4 }],
    });
    expect(await sessionsOf(program)).toEqual([]);
    expect((await send(u.orgadmin, 'get', `/api/organizations/${org}/programs`)).body).toMatchObject([{ id: program.id }]);
    expect(await db.select().from(sessionHistory).where(eq(sessionHistory.entityId, program.id))).toMatchObject([{ entityType: 'program', action: 'created', actorId: u.coach.id }]);
  });

  it('refuses a location that is retired or of another organization', async () => {
    const [foreign] = await db.insert(sessionLocations).values({ organizationId: otherOrg, publicArea: 'X', address: 'Y' }).returning();
    expect((await create({ weeklyTimes: [{ ...TUE, locationId: foreign.id }] })).status).toBe(400);
    await db.update(sessionLocations).set({ retiredAt: new Date() }).where(eq(sessionLocations.id, location));
    expect((await create()).status).toBe(400);
  });

  it('everything can change until the first enrollment; then length, levels and weekly times are fixed', async () => {
    const program = await mkProgram({ publish: false });
    const put = async (over: object) => send(u.coach, 'put', `/api/programs/${program.id}`, { ...programInput({ publish: false, ...over }), updatedAt: (await get(program)).updatedAt });
    const edited = await put({ name: 'Speed', weeks: 2, levels: ['adult'], weeklyTimes: [{ ...TUE, dayOfWeek: 1, locationId: location }], publish: true });
    expect(edited.body).toMatchObject({ name: 'Speed', weeks: 2, levels: ['adult'], status: 'published', weeklyTimes: [{ dayOfWeek: 1 }] });
    expect((await put({})).body).toMatchObject({ weeks: 3, status: 'published' });

    const changed = await get(program);
    await enroll({ ...program, tue: changed.weeklyTimes[0].id }, await mkAthlete('first'));
    for (const over of [{ weeks: 4 }, { levels: ['adult'] }, { weeklyTimes: [{ ...TUE, locationId: location }] }]) expect((await put(over)).status, JSON.stringify(over)).toBe(409);
    expect((await put({ name: 'Renamed' })).body).toMatchObject({ name: 'Renamed', everEnrolled: true, weeklyTimes: changed.weeklyTimes });
  });

  it('a new name or public mark reaches the dates to come, but not a date the coach renamed or one that ended', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('shown'));
    const [first, second] = await sessionsOf(program);
    await db.update(trainingSessions).set({ name: 'Special day' }).where(eq(trainingSessions.id, second.id));
    travel('2027-01-06T15:00:00Z');
    const { updatedAt } = await get(program);
    expect((await send(u.coach, 'put', `/api/programs/${program.id}`, { ...programInput({ name: 'New name', shownPublicly: true, publish: false }), updatedAt })).status).toBe(200);
    expect((await sessionsOf(program)).map((s) => [s.name, s.hidden])).toEqual([['Founding 8-Week', true], ['Special day', false], ['New name', false]]);
    expect(first.hidden).toBe(true);
  });

  it('refuses a save over someone else\'s change', async () => {
    const program = await mkProgram();
    const res = await send(u.coach, 'put', `/api/programs/${program.id}`, { ...programInput(), updatedAt: '2026-01-01T00:00:00.000Z' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('stale');
  });

  it('M6: deleted only when nobody was ever enrolled; otherwise retired, which takes no new athletes and keeps the dates', async () => {
    const empty = await mkProgram();
    expect((await send(u.coach, 'delete', `/api/programs/${empty.id}`)).status).toBe(200);
    expect((await send(u.coach, 'get', `/api/programs/${empty.id}`)).status).toBe(404);

    const program = await mkProgram();
    const athlete = await mkAthlete('kept');
    await enroll(program, athlete);
    expect((await send(u.coach, 'delete', `/api/programs/${program.id}`)).status).toBe(409);
    expect((await send(u.coach, 'post', `/api/programs/${program.id}/retire`)).body.status).toBe('retired');
    expect((await send(u.coach, 'post', `/api/programs/${program.id}/retire`)).status).toBe(409);
    expect(await activeDates(athlete)).toHaveLength(3);
    expect((await preview(program, await mkAthlete('late'))).status).toBe(409);
  });

  it('a program whose only athlete was deleted has dates, so it is not deleted either', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('erased');
    await enroll(program, athlete);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, athlete.id));
    await db.delete(users).where(eq(users.id, athlete.id));
    expect((await send(u.coach, 'delete', `/api/programs/${program.id}`)).status).toBe(409);
  });

  it('a draft takes no enrollment (G3) and is not retired', async () => {
    const program = await mkProgram({ publish: false });
    expect((await preview(program, await mkAthlete('early'))).status).toBe(409);
    expect((await send(u.coach, 'post', `/api/programs/${program.id}/retire`)).status).toBe(409);
  });
});

describe('access', () => {
  it('coaches of the program\'s organization only, and only with Sessions on', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('nosy');
    await enroll(program, athlete);
    const { planId } = await plan(program, await mkAthlete('next'));
    const calls = (who: any) => [
      send(who, 'get', `/api/organizations/${org}/programs`), create({}, who), send(who, 'get', `/api/programs/${program.id}`),
      send(who, 'put', `/api/programs/${program.id}`, {}), send(who, 'delete', `/api/programs/${program.id}`), send(who, 'post', `/api/programs/${program.id}/retire`),
      preview(program, athlete, {}, who), save(program, athlete, planId, {}, {}, who),
    ];
    for (const who of [u.othercoach, athlete]) {
      await send(who, 'get', '/api/auth/me'); // signs in once
      for (const res of await Promise.all(calls(who))) expect(res.status).toBe(404);
    }
    await db.update(sessionSettings).set({ sessionsEnabled: false }).where(eq(sessionSettings.organizationId, org));
    for (const res of await Promise.all(calls(u.coach))) expect(res.status).toBe(404);
  });
});

describe('enroll (G2, G3, G11, G12)', () => {
  it('places the athlete on every date from the start up to, not including, start plus N weeks', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('mid');
    const over = { startDate: '2027-01-06', weeklyTimeIds: [program.tue, program.thu] }; // a Wednesday
    const p = await plan(program, athlete, over);
    expect(p).toMatchObject({ endDate: '2027-01-27', warnings: [], otherPrograms: [], missingWaiver: true });
    expect(list(p)).toEqual(['2027-01-07', '2027-01-12', '2027-01-14', '2027-01-19', '2027-01-21', '2027-01-26'].map((d) => `${d} book`));
    expect(await sessionsOf(program)).toEqual([]); // a preview writes nothing

    const id = await enroll(program, athlete, over);
    expect(await activeDates(athlete)).toEqual(p.dates.map((d) => d.sessionDate));
    expect((await bookingsOf(athlete)).every((b) => b.enrollmentId === id && b.bookedBy === u.coach.id)).toBe(true);
    for (const s of await sessionsOf(program)) {
      expect(s).toMatchObject({ name: 'Founding 8-Week', levels: ['middle_school', 'high_school'], status: 'published', bookingMode: 'coach_assigned', hidden: true, spots: 2, timeZone: 'America/Chicago' });
    }
    expect((await spotsOf(athlete)).map((s) => [s.seriesId, s.fromDate, s.toDate]).sort()).toEqual([[program.tue, '2027-01-06', null], [program.thu, '2027-01-06', null]].sort());
    expect(await get(program)).toMatchObject({
      enrolledCount: 1, everEnrolled: true,
      enrollments: [{ athleteId: athlete.id, name: 'Firstmid Lastmid', startDate: '2027-01-06', endDate: '2027-01-27', endedOn: null, current: true }],
    });
    expect((await get(program)).enrollments[0].weeklyTimes).toEqual([program.tue, program.thu].map((id) => ({ id, from: null, until: null })));
  });

  it('a second athlete uses the same dates and adds the missing ones', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('one'));
    await enroll(program, await mkAthlete('two'), { startDate: '2027-01-11' });
    expect((await sessionsOf(program)).map((s) => s.sessionDate)).toEqual(['2027-01-05', '2027-01-12', '2027-01-19', '2027-01-26']);
  });

  it('two coaches enroll at the same moment: each date exists once', async () => {
    const program = await mkProgram();
    const pair = [await mkAthlete('p1'), await mkAthlete('p2')];
    const plans = await Promise.all(pair.map((a) => plan(program, a)));
    const results = await Promise.all(pair.map((a, i) => save(program, a, plans[i].planId)));
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(await sessionsOf(program)).toHaveLength(3);
  });

  it('skips and lists past and cancelled dates, and never creates a moved or cancelled one again', async () => {
    const program = await mkProgram({ weeks: 4 });
    await enroll(program, await mkAthlete('before'));
    const sessions = await sessionsOf(program);
    expect((await send(u.coach, 'post', `/api/sessions/${sessions[1].id}/cancel`, {})).status).toBe(200);
    const view = (await send(u.coach, 'get', `/api/sessions/${sessions[2].id}`)).body;
    const { name, focus, levels, startTime, endTime, spots, bookingMode, hidden, updatedAt } = view;
    expect((await send(u.coach, 'put', `/api/sessions/${view.id}`, {
      name, focus, levels, startTime, endTime, spots, bookingMode, hidden, updatedAt, locationId: location, sessionDate: '2027-01-20', publish: false,
    })).status).toBe(200);
    travel('2027-01-05T23:30:00Z'); // Tuesday 17:30, the first date has started
    const late = await mkAthlete('late');
    expect(list(await plan(program, late))).toEqual(['2027-01-05 past', '2027-01-12 cancelled', '2027-01-20 book', '2027-01-26 book']);
    await enroll(program, late);
    expect(await activeDates(late)).toEqual(['2027-01-20', '2027-01-26']);
    expect(await sessionsOf(program)).toHaveLength(4);
  });

  it('a date moved out of the period is listed as skipped, with its new date', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('first'));
    const [first, , last] = await sessionsOf(program);
    await db.update(trainingSessions).set({ sessionDate: '2027-01-27' }).where(eq(trainingSessions.id, last.id));
    await db.update(trainingSessions).set({ sessionDate: '2027-01-03' }).where(eq(trainingSessions.id, first.id));
    const athlete = await mkAthlete('second');
    const { dates } = await plan(program, athlete);
    expect(dates).toMatchObject([
      { sessionDate: '2027-01-05', startTime: '17:00', status: 'moved', movedTo: '2027-01-03' }, { sessionDate: '2027-01-12', status: 'book' },
      { sessionDate: '2027-01-19', status: 'moved', movedTo: '2027-01-27' },
    ]);
    expect(dates[1]).not.toHaveProperty('movedTo');
    await enroll(program, athlete);
    expect(await activeDates(athlete)).toEqual(['2027-01-12']);
    // The next period does not skip it: there it is a normal date
    const later = await plan(program, await mkAthlete('third'), { startDate: '2027-01-25' });
    expect(list(later)).toEqual(['2027-01-26 book', '2027-01-27 book', '2027-02-02 book', '2027-02-09 book']);
  });

  it('a date moved out of the period and then cancelled is listed as cancelled', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('first'));
    const last = (await sessionsOf(program))[2];
    await db.update(trainingSessions).set({ sessionDate: '2027-01-27' }).where(eq(trainingSessions.id, last.id));
    expect((await send(u.coach, 'post', `/api/sessions/${last.id}/cancel`, {})).status).toBe(200);
    expect(list(await plan(program, await mkAthlete('second')))).toEqual(['2027-01-05 book', '2027-01-12 book', '2027-01-19 cancelled']);
  });

  it('a start date in the past skips those dates without creating them', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('retro');
    const over = { startDate: '2026-12-28' };
    expect(list(await plan(program, athlete, over))).toEqual(['2026-12-29 past', '2027-01-05 book', '2027-01-12 book']);
    await enroll(program, athlete, over);
    expect(await sessionsOf(program)).toHaveLength(2);
    expect((await preview(program, await mkAthlete('allpast'), { startDate: '2026-11-02' })).body.code).toBe('no_dates');
  });

  it('a date the coach had already added the athlete to joins the enrollment', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('starter'));
    const athlete = await mkAthlete('trial');
    const [first] = await sessionsOf(program);
    await db.transaction((tx) => bookAthlete(tx, { sessionId: first.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } }));
    expect(list(await plan(program, athlete))[0]).toBe('2027-01-05 already_booked');
    const id = await enroll(program, athlete);
    const bookings = await bookingsOf(athlete);
    expect(bookings).toHaveLength(3);
    expect(bookings.every((b) => b.enrollmentId === id)).toBe(true);
  });

  it('refuses weekly times that are not of this program and a person who is not a member', async () => {
    const [program, other] = [await mkProgram(), await mkProgram({ name: 'Other' })];
    expect((await preview(program, await mkAthlete('mix'), { weeklyTimeIds: [other.tue] })).status).toBe(400);
    expect((await preview(program, u.othercoach)).status).toBe(404);
  });

  it('G12: a program date cannot be opened, and a family cannot book one (G7)', async () => {
    const program = await mkProgram({ shownPublicly: true });
    const athlete = await mkAthlete('family');
    await enroll(program, await mkAthlete('someone'));
    const [first] = await sessionsOf(program);
    expect(first.hidden).toBe(false);
    await expect(db.transaction((tx) => bookAthlete(tx, { sessionId: first.id, athleteId: athlete.id, actor: { type: 'family', id: athlete.id } }))).rejects.toMatchObject({ code: 'coach_assigned' });
    const s = (await send(u.coach, 'get', `/api/sessions/${first.id}`)).body;
    const { name, focus, levels, sessionDate, startTime, endTime, spots, hidden, updatedAt } = s;
    expect((await send(u.coach, 'put', `/api/sessions/${first.id}`, { name, focus, levels, sessionDate, startTime, endTime, spots, hidden, updatedAt, locationId: location, bookingMode: 'open', publish: false })).status).toBe(409);
  });
});

describe('full dates (G4)', () => {
  it('nothing is saved until each full date is resolved', async () => {
    const program = await mkProgram();
    await fillTuesdays(program);
    const athlete = await mkAthlete('third');
    const p = await plan(program, athlete);
    expect(list(p)).toEqual(['2027-01-05 full', '2027-01-12 full', '2027-01-19 full']);
    expect(p.dates[0].alternatives).toMatchObject([{ weeklyTimeId: program.thu, sessionDate: '2027-01-07', status: 'book' }]);
    const res = await save(program, athlete, p.planId, {}, { [p.dates[0].key]: 'add', [p.dates[1].key]: 'skip' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('unresolved');
    await nothingSaved(program, athlete);

    const id = await enroll(program, athlete, {}, { [p.dates[0].key]: 'add', [p.dates[1].key]: 'skip', [p.dates[2].key]: program.thu });
    const bookings = await bookingsOf(athlete);
    expect(bookings.map((b) => [b.date, b.overrides, b.enrollmentId])).toEqual([['2027-01-05', ['over_capacity'], id], ['2027-01-21', [], id]]);
    expect((await enrollmentsOf(athlete))[0].overrides).toEqual(['over_capacity']);
    expect((await spotsOf(athlete)).map((s) => s.seriesId)).toEqual([program.tue]);
  });

  it('another time must be one that was offered', async () => {
    const program = await mkProgram();
    await fillTuesdays(program);
    const athlete = await mkAthlete('wrong');
    const p = await plan(program, athlete);
    const answers = Object.fromEntries(p.dates.map((d) => [d.key, 'skip']));
    expect((await save(program, athlete, p.planId, {}, { ...answers, [p.dates[0].key]: program.tue })).status).toBe(400);
    expect((await save(program, athlete, p.planId, {}, answers)).body.code).toBe('no_dates'); // all skipped
    await nothingSaved(program, athlete);
  });

  it('a spot taken since the preview: nothing is written and the new list comes back', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('a'));
    const athlete = await mkAthlete('slow');
    const seen = await plan(program, athlete);
    const [first] = await sessionsOf(program);
    const quick = await mkAthlete('quick');
    await db.transaction((tx) => bookAthlete(tx, { sessionId: first.id, athleteId: quick.id, actor: { type: 'coach', id: u.coach.id } }));
    await db.delete(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds));
    const res = await save(program, athlete, seen.planId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('plan_changed');
    expect(list(res.body.plan)).toEqual(['2027-01-05 full', '2027-01-12 book', '2027-01-19 book']);
    await nothingSaved(program, athlete);
    expect((await save(program, athlete, res.body.plan.planId, {}, { [res.body.plan.dates[0].key]: 'add' })).status).toBe(201);
  });

  it('two enrollments race for the last spot of a date: one is saved, the other sees the new list', async () => {
    const program = await mkProgram({ weeklyTimes: [{ ...TUE, spots: 1, locationId: location }] });
    const pair = [await mkAthlete('r1'), await mkAthlete('r2')];
    const plans = await Promise.all(pair.map((a) => plan(program, a)));
    const results = await Promise.all(pair.map((a, i) => save(program, a, plans[i].planId)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('plan_changed');
  });

  it('a pause saved while the enrollment is being written: nothing is saved and the new list shows it', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('midpause');
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id });
    const { planId } = await plan(program, athlete);
    let saving!: Promise<any>;
    await db.transaction(async (tx) => {
      // The enrollment row waits for this one, after the plan was checked
      await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, org)).for('update');
      saving = save(program, athlete, planId).then((r) => r);
      await settle();
      await db.update(sessionAthleteSettings).set({ pausedAt: new Date() }).where(eq(sessionAthleteSettings.athleteId, athlete.id));
    });
    const res = await saving;
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'plan_changed', plan: { warnings: ['paused'] } });
    await nothingSaved(program, athlete);
    expect((await save(program, athlete, res.body.plan.planId)).status).toBe(201);
  });

  it('a plan made for another athlete or start date is refused', async () => {
    const program = await mkProgram();
    const { planId } = await plan(program, await mkAthlete('x1'));
    expect((await save(program, await mkAthlete('x2'), planId)).body.code).toBe('plan_changed');
  });
});

describe('who can be enrolled (G5, B13)', () => {
  it('a pause and a missing parent email are warnings; they are stored', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('paused', { parentEmail: null });
    const clear = await plan(program, athlete);
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id, pausedAt: new Date() });
    expect((await save(program, athlete, clear.planId)).body.code).toBe('plan_changed'); // the coach never saw the pause
    expect((await plan(program, athlete)).warnings).toEqual(['paused', 'no_parent_email']);
    await enroll(program, athlete);
    expect((await enrollmentsOf(athlete))[0].overrides).toEqual(['paused', 'no_parent_email']);
    expect((await bookingsOf(athlete))[0].overrides).toEqual(['paused', 'no_parent_email']);
  });

  it('under 13 without consent and an unknown age group always block', async () => {
    const program = await mkProgram();
    const child = await mkAthlete('child', { birthDate: '2017-03-01', coppaStatus: 'pending_consent' });
    const res = await preview(program, child);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('needs_consent');
    expect((await save(program, child, 'x')).body.code).toBe('needs_consent');
    expect((await preview(program, await mkAthlete('nodob', { birthDate: null, birthYear: null }))).body.code).toBe('needs_age_group');
  });

  it('dates on which the athlete fits no level are marked; the coach confirms them with the plan, and only they get the override', async () => {
    const program = await mkProgram({ levels: ['high_school'] });
    const athlete = await mkAthlete('bday1', { birthDate: '2008-01-12' }); // 19 on the second Tuesday
    const p = await plan(program, athlete);
    expect(list(p)).toEqual(['2027-01-05 book', '2027-01-12 book', '2027-01-19 book']);
    expect(p.dates.map((d) => !!d.wrongLevel)).toEqual([false, true, true]);
    expect(p.warnings).toEqual([]);
    await db.update(users).set({ birthDate: '2008-06-12' }).where(eq(users.id, athlete.id));
    expect((await save(program, athlete, p.planId)).body.code).toBe('plan_changed');
    expect((await plan(program, athlete)).dates.some((d) => d.wrongLevel)).toBe(false);
    await db.update(users).set({ birthDate: '2008-01-12' }).where(eq(users.id, athlete.id));
    await enroll(program, athlete);
    expect((await bookingsOf(athlete)).map((b) => b.overrides)).toEqual([[], ['wrong_level'], ['wrong_level']]);
    expect((await enrollmentsOf(athlete))[0].overrides).toEqual(['wrong_level']);
  });

  it('a full date of another level shows and stores both, also for the time that replaces it', async () => {
    const program = await mkProgram();
    await fillTuesdays(program);
    const athlete = await mkAthlete('grown', { birthDate: '1995-01-01' });
    const p = await plan(program, athlete);
    expect(p.dates[0]).toMatchObject({ status: 'full', wrongLevel: true, alternatives: [{ status: 'book', wrongLevel: true }] });
    await enroll(program, athlete, {}, { [p.dates[0].key]: 'add', [p.dates[1].key]: 'skip', [p.dates[2].key]: program.thu });
    expect((await bookingsOf(athlete)).map((b) => b.overrides)).toEqual([['over_capacity', 'wrong_level'], ['wrong_level']]);
  });

  it('a coach of the organization can be enrolled too, and stays enrolled when a role changes', async () => {
    const program = await mkProgram({ levels: ['adult'] });
    const athlete = await mkAthlete('promoted', { birthDate: '1995-01-01' });
    await enroll(program, athlete);
    await storage.updateUserRole(athlete.id, org, 'coach');
    expect((await enrollmentsOf(athlete))[0].endedOn).toBeNull();
    await enroll(program, u.orgadmin);
    expect(await activeDates(u.orgadmin)).toHaveLength(3);
  });

  it('a missing waiver is flagged only when there is none', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('signed');
    expect((await plan(program, athlete)).missingWaiver).toBe(true);
    await db.insert(waiverRecords).values({ organizationId: org, athleteId: athlete.id, signerName: 'Pat', signedOn: '2026-12-01', waiverVersion: 1, copyLocation: 'Binder', signedByGuardian: true });
    expect((await plan(program, athlete)).missingWaiver).toBe(false);
  });
});

describe('renewal and two programs (G13)', () => {
  it('refuses an overlap in the same program; a renewal closes the old weekly time and starts a new one', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('renews');
    await enroll(program, athlete);
    const overlap = await preview(program, athlete, { startDate: '2027-01-24' });
    expect(overlap.status).toBe(409);
    expect(overlap.body.code).toBe('overlap');
    expect(overlap.body.message).toContain('from Jan 4, 2027 until Jan 24, 2027');
    await enroll(program, athlete, { startDate: '2027-01-25' });
    expect((await spotsOf(athlete)).map((s) => [s.fromDate, s.toDate])).toEqual([['2027-01-04', '2027-01-25'], ['2027-01-25', null]]);
    expect(await activeDates(athlete)).toHaveLength(6);
    expect((await get(program)).enrolledCount).toBe(2);
  });

  it('the same athlete enrolled twice at once is saved once', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('double');
    const { planId } = await plan(program, athlete);
    const results = await Promise.all([save(program, athlete, planId), save(program, athlete, planId)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await enrollmentsOf(athlete)).toHaveLength(1);
  });

  it('warns about another program in the same weeks, and allows it', async () => {
    const [first, second] = [await mkProgram({ name: 'First' }), await mkProgram({ name: 'Second' })];
    const athlete = await mkAthlete('busy');
    await enroll(first, athlete);
    expect((await plan(second, athlete)).otherPrograms).toEqual(['First']);
    expect((await plan(second, athlete, { startDate: '2027-01-25' })).otherPrograms).toEqual([]);
    await enroll(second, athlete);
    expect(await enrollmentsOf(athlete)).toHaveLength(2);
  });
});

describe('the email (G6, G7)', () => {
  it('the map link of the location is at every date, also without an address', async () => {
    const mapUrl = 'https://maps.app.goo.gl/AbC123';
    await db.update(sessionLocations).set({ address: null, mapUrl }).where(eq(sessionLocations.id, location));
    await enroll(await mkProgram(), await mkAthlete('mapped'));
    const mail = (await deliver()).find((m) => m.to === PARENT)!;
    expect(mail.text).toContain('Tuesday, January 5, 5:00 PM to 6:00 PM (Central Time)\n[Map]\n[Answer for Tuesday, January 5, 5:00 PM]\n[Add Tuesday, January 5, 5:00 PM to Google Calendar]\nTuesday, January 12');
    expect(mail.links.filter((l) => l.label === 'Map').map((l) => l.url)).toEqual([mapUrl, mapUrl, mapUrl]);
  });

  it('above 30 dates has one link to My sessions instead of a calendar link per date', async () => {
    await enroll(await mkProgram({ weeks: 31 }), await mkAthlete('long'));
    const mail = (await deliver()).find((m) => m.to === PARENT)!;
    expect(mail.subject).toBe('Enrolled: Founding 8-Week, 31 sessions');
    expect(mail.links.filter((l) => l.label.startsWith('Answer for'))).toHaveLength(31);
    expect(mail.links.filter((l) => l.label.endsWith('to Google Calendar'))).toEqual([]);
    expect(mail.links.filter((l) => l.label === 'Add dates to your calendar')).toEqual([{ label: 'Add dates to your calendar', url: expect.stringMatching(/\/my-sessions$/) }]);
  });

  it('one to the parent and one to the athlete, with every date, address, waiver and a cancel link per date', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('mail');
    await enroll(program, athlete);
    const mails = await deliver();
    expect(mails.map((m) => m.to).sort()).toEqual(['pr9mail@example.com', PARENT]);
    const mail = mails.find((m) => m.to === PARENT)!;
    expect(mail.subject).toBe('Enrolled: Founding 8-Week, 3 sessions');
    expect(mail.text).toContain('Your athlete is enrolled in Founding 8-Week:');
    expect(mail.text).toContain('Tuesday, January 5, 5:00 PM to 6:00 PM (Central Time), 1 Track Rd\n[Answer for Tuesday, January 5, 5:00 PM]\n[Add Tuesday, January 5, 5:00 PM to Google Calendar]\nTuesday, January 12');
    expect(mail.text).toContain('Sign the waiver before training:');
    expect(mail.text).not.toContain('Firstmail');
    expect(mail.links.filter((l) => l.label.startsWith('Answer for'))).toHaveLength(3);

    expect(mail.text).not.toContain('Cancel');

    // A No for one date keeps the spot; the link cannot cancel it
    const url = new URL(mail.links.find((l) => l.label === 'Answer for Tuesday, January 12, 5:00 PM')!.url);
    expect(url.pathname).toBe('/session-reply');
    const token = url.searchParams.get('token');
    const { id: bookingId, date } = (await bookingsOf(athlete))[1];
    expect(date).toBe('2027-01-12');
    expect((await request(app).post('/api/public/session-cancel').send({ token, bookingId })).status).toBe(404);
    expect((await request(app).post('/api/public/session-cancel/reply').send({ token, bookingId, reply: 'no', startsAt: '2027-01-12T23:00:00.000Z' })).status).toBe(200);
    expect(await activeDates(athlete)).toEqual(['2027-01-05', '2027-01-12', '2027-01-19']);
    expect((await bookingsOf(athlete)).map((b) => b.reply)).toEqual([null, 'no', null]);
  });

  it('under 13: the parent only; at night the athlete copy of a minor waits until 7:00', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('kid', { birthDate: '2017-03-01', coppaStatus: 'consented' }));
    expect((await deliver()).map((m) => m.to)).toEqual([PARENT]);
    travel('2027-01-05T04:00:00Z');
    await enroll(program, await mkAthlete('teen'));
    expect((await deliver()).map((m) => m.to)).toEqual([PARENT]);
    travel('2027-01-05T13:00:00Z');
    expect((await deliver()).map((m) => m.to)).toEqual(['pr9teen@example.com']);
  });

  it('leaves out a date that was cancelled before the email went out', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('rain'));
    const [first] = await sessionsOf(program);
    await send(u.coach, 'post', `/api/sessions/${first.id}/cancel`, {});
    const mail = (await deliver()).find((m) => m.subject.startsWith('Enrolled') && m.to === PARENT)!;
    expect(mail.subject).toBe('Enrolled: Founding 8-Week, 2 sessions');
    expect(mail.text).not.toContain('January 5');
  });
});

describe('leaving and consent (B5, B11)', () => {
  const enrolled = async (tag: string, extra: object = {}) => {
    const program = await mkProgram();
    const athlete = await mkAthlete(tag, extra);
    await enroll(program, athlete);
    travel('2027-01-06T15:00:00Z'); // the first date is over
    return { program, athlete };
  };
  const expectEnded = async (athlete: any, endReason: string) => {
    expect(await enrollmentsOf(athlete)).toMatchObject([{ startDate: '2027-01-04', endDate: '2027-01-25', endedOn: '2027-01-06', endReason }]);
    expect((await spotsOf(athlete)).map((s) => s.toDate)).toEqual(['2027-01-06']);
    expect((await bookingsOf(athlete)).map((b) => b.endReason)).toEqual([null, endReason, endReason]);
    expect(await db.select().from(sessionHistory).where(and(eq(sessionHistory.athleteId, athlete.id), eq(sessionHistory.entityType, 'enrollment'), eq(sessionHistory.action, 'ended'))))
      .toMatchObject([{ newValues: { endedOn: '2027-01-06', endReason } }]);
  };

  it('leaving the organization ends enrollments and weekly times, and keeps the history', async () => {
    const { program, athlete } = await enrolled('leaver');
    await storage.removeUserFromOrganization(athlete.id, org, false, u.orgadmin.id);
    await expectEnded(athlete, 'left_organization');
    expect(await get(program)).toMatchObject({ enrolledCount: 0, enrollments: [{ endedOn: '2027-01-06', endReason: 'left_organization', current: false }] });
  });

  it('also when no future booking is left, before the start, and only in that organization', async () => {
    const { athlete } = await enrolled('canceller');
    await join(athlete.id, otherOrg, 'athlete');
    const [foreign] = await db.insert(trainingPrograms).values({ organizationId: otherOrg, name: 'Elsewhere', weeks: 9, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
    await db.insert(programEnrollments).values({ organizationId: otherOrg, programId: foreign.id, athleteId: athlete.id, startDate: '2027-01-04', endDate: '2027-03-08' });
    const later = await mkProgram({ name: 'Later' });
    await enroll(later, athlete, { startDate: '2027-02-01' });
    await db.delete(sessionBookings).where(eq(sessionBookings.athleteId, athlete.id));
    await storage.removeUserFromOrganization(athlete.id, org);
    expect((await enrollmentsOf(athlete)).map((e) => [e.organizationId === org, e.startDate, e.endedOn]).sort()).toEqual([
      [false, '2027-01-04', null], [true, '2027-01-04', '2027-01-06'], [true, '2027-02-01', '2027-02-01'],
    ]);
  });

  it('an enrollment that was complete stays complete', async () => {
    const { athlete } = await enrolled('finished');
    travel('2027-02-01T15:00:00Z');
    await storage.removeUserFromOrganization(athlete.id, org);
    expect(await enrollmentsOf(athlete)).toMatchObject([{ endedOn: null, endReason: null }]);
  });

  it('deleting the user', async () => {
    const { athlete } = await enrolled('deleted');
    await storage.deleteUser(athlete.id);
    await expectEnded(athlete, 'left_organization');
  });

  it('revoked consent; restored consent does not enroll again', async () => {
    const { athlete } = await enrolled('revoked', { birthDate: '2017-03-01', coppaStatus: 'consented' });
    await db.insert(parentalConsents).values({ athleteUserId: athlete.id, parentEmail: PARENT, tokenHash: crypto.randomUUID(), status: 'confirmed', confirmedAt: new Date(), expiresAt: new Date('2028-01-01') });
    await coppaService.revokeConsent(athlete.id, false, u.orgadmin.id);
    await expectEnded(athlete, 'consent_revoked');
    await db.update(users).set({ coppaStatus: 'consented' }).where(eq(users.id, athlete.id));
    expect((await enrollmentsOf(athlete))[0].endedOn).toBe('2027-01-06');
  });

  it('a merge moves the enrollment, and ends it when the surviving profile has no consent', async () => {
    const { athlete } = await enrolled('src');
    const kept = await mkAthlete('dst');
    await db.transaction((tx) => mergeAthleteSessionData(tx, athlete.id, kept.id));
    expect(await enrollmentsOf(kept)).toMatchObject([{ endedOn: null }]);
    const revoked = await mkAthlete('dst2', { coppaStatus: 'consent_revoked' });
    await db.transaction((tx) => mergeAthleteSessionData(tx, kept.id, revoked.id));
    await expectEnded(revoked, 'consent_revoked');
  });

  it.skipIf(!allowsUnlinkedAccounts)('an account link moves the enrollment to the surviving account', async () => {
    const { athlete } = await enrolled('imported');
    const requester = await mkUser('requester', { birthDate: '2011-05-01', parentEmail: PARENT });
    const admin = await mkUser('siteadmin', { isSiteAdmin: true });
    await db.update(users).set({ password: null }).where(eq(users.id, athlete.id));
    await db.transaction((tx) => (storage as any).linkAthleteAccounts(requester.id, athlete.id, org, admin.id, tx));
    expect(await enrollmentsOf(athlete)).toEqual([]);
    expect(await enrollmentsOf(requester)).toMatchObject([{ endedOn: null }]);
    expect((await spotsOf(requester)).map((s) => s.toDate)).toEqual([null]);
  });

  it('an athlete who leaves during the enrollment is not left enrolled', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('racer');
    const { planId } = await plan(program, athlete);
    const [saved] = await Promise.all([save(program, athlete, planId), storage.removeUserFromOrganization(athlete.id, org)]);
    expect([201, 404]).toContain(saved.status);
    expect((await enrollmentsOf(athlete)).every((e) => e.endReason === 'left_organization')).toBe(true);
    expect(await activeDates(athlete)).toEqual([]);
  });

  it('an admin who removes a member during a booking waits for it, and does not deadlock', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('starter'));
    const [session] = await sessionsOf(program);
    const second = await mkUser('admin2');
    await join(second.id, org, 'org_admin');
    const athlete = await mkAthlete('removed');
    let removal!: Promise<unknown>;
    await db.transaction(async (tx) => {
      // The order of enrollAthlete and bookAthlete: the athlete first, then rows that point to the organization
      await lockMember(tx, org, athlete.id);
      removal = storage.removeUserFromOrganization(athlete.id, org, true, second.id);
      removal.catch(() => undefined);
      await settle();
      await bookAthlete(tx, { sessionId: session.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } });
    });
    await removal;
    expect(await bookingsOf(athlete)).toMatchObject([{ status: 'ended', endReason: 'left_organization' }]);
  });

  it('two admins who remove each other at the same time leave one admin', async () => {
    const third = await mkOrg('admins');
    const admins = [await mkUser('ad1'), await mkUser('ad2')];
    for (const a of admins) await join(a.id, third, 'org_admin');
    const results = await Promise.allSettled(admins.map((a) => storage.removeUserFromOrganization(a.id, third, true)));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await db.select().from(userOrganizations).where(eq(userOrganizations.organizationId, third))).toHaveLength(1);
  });

  it('after leaving, the athlete can be enrolled again the same day', async () => {
    const { program, athlete } = await enrolled('returns');
    await storage.removeUserFromOrganization(athlete.id, org);
    await join(athlete.id, org, 'athlete');
    await enroll(program, athlete, { startDate: '2027-01-06' });
    expect(await activeDates(athlete)).toEqual(['2027-01-05', '2027-01-12', '2027-01-19', '2027-01-26']);
  });
});

// PR 10: changes, make-ups, removal

const post = (program: any, path: string, body: object, who = u.coach) => send(who, 'post', `/api/programs/${program.id}/${path}`, body);
const ok = async (call: Promise<any>) => {
  const res = await call;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
};
const clearMail = () => db.delete(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds));
const cancel = (session: any) => ok(send(u.coach, 'post', `/api/sessions/${session.id}/cancel`, {}));
/** Before families answered Yes or No they could cancel a program date; those rows exist and still count */
const familyCancels = (booking: any) => db.update(sessionBookings).set({ status: 'ended', endedAt: new Date(), endReason: 'cancelled_by_family' }).where(eq(sessionBookings.id, booking.id));
const coachRemoves = (booking: any) => ok(send(u.coach, 'post', `/api/sessions/${booking.sessionId}/bookings/${booking.id}/remove`, {}));
const outcomes = async (athlete: any) => (await bookingsOf(athlete)).map((b) => `${b.date} ${b.endReason ?? 'active'}`);

const moveTime = async (program: any, id: string, fromWeek: string, weeklyTime: object | null) => {
  const body = { fromWeek, weeklyTime: weeklyTime && { ...weeklyTime, locationId: location } };
  const p = await ok(post(program, `weekly-times/${id}`, body));
  await ok(post(program, `weekly-times/${id}`, { ...body, planId: p.planId }));
  return p;
};

describe('remove from a program (G10)', () => {
  const remove = (program: any, id: string, fromDate: string, who = u.coach) => post(program, `enrollments/${id}/remove`, { fromDate }, who);

  it('ends the dates from the chosen day, make-ups included; keeps history and open sessions; one email', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('out');
    const id = await enroll(program, athlete);
    const [, second] = await sessionsOf(program);
    await cancel(second);
    const makeup = { sessionId: second.id, sessionDate: '2027-01-28', startTime: '17:00', endTime: '18:00', locationId: location, spots: 2 };
    await ok(post(program, 'make-ups', { ...makeup, planId: (await ok(post(program, 'make-ups', makeup))).planId }));
    const [open] = await db.insert(trainingSessions).values({
      organizationId: org, name: 'Open', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-20', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago', spots: 5, bookingMode: 'open', status: 'published',
    }).returning();
    await db.transaction((tx) => bookAthlete(tx, { sessionId: open.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } }));
    await clearMail();
    travel('2027-01-06T15:00:00Z');

    await ok(remove(program, id, '2027-01-10'));
    expect(await outcomes(athlete)).toEqual(['2027-01-05 active', '2027-01-12 session_cancelled', '2027-01-19 removed_by_coach', '2027-01-20 active', '2027-01-28 removed_by_coach']);
    expect(await enrollmentsOf(athlete)).toMatchObject([{ startDate: '2027-01-04', endDate: '2027-01-25', endedOn: '2027-01-10', endReason: 'removed_by_coach' }]);
    expect((await spotsOf(athlete)).map((s) => s.toDate)).toEqual(['2027-01-10']);
    expect(await db.select().from(sessionHistory).where(and(eq(sessionHistory.entityId, id), eq(sessionHistory.action, 'ended')))).toMatchObject([{ actorId: u.coach.id, newValues: { endedOn: '2027-01-10', endReason: 'removed_by_coach' } }]);
    const mails = (await deliver()).filter((m) => m.to === PARENT);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain('Your athlete is no longer signed up:');
    expect(mails[0].text).toContain('January 19');
    expect(mails[0].text).toContain('January 28');
    expect(mails[0].text).not.toContain('January 20');
  });

  it('a mistaken enrollment: removed before the start, and enrolled again on the same dates', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('mistake');
    const id = await enroll(program, athlete, { startDate: '2027-01-11' });
    await ok(remove(program, id, '2027-01-04'));
    expect(await enrollmentsOf(athlete)).toMatchObject([{ startDate: '2027-01-11', endedOn: '2027-01-11' }]);
    expect(await activeDates(athlete)).toEqual([]);
    await enroll(program, athlete, { startDate: '2027-01-11' });
    expect(await activeDates(athlete)).toEqual(['2027-01-12', '2027-01-19', '2027-01-26']);
  });

  it('a date the family cancelled and the coach restored is removed too; a renewal stays', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('restored');
    const id = await enroll(program, athlete);
    await enroll(program, athlete, { startDate: '2027-01-25' });
    const second = (await bookingsOf(athlete))[1];
    await familyCancels(second);
    await ok(send(u.coach, 'post', `/api/sessions/${second.sessionId}/bookings`, { athleteId: athlete.id, accept: [] }));
    await ok(remove(program, id, '2027-01-04'));
    expect(await activeDates(athlete)).toEqual(['2027-01-26', '2027-02-02', '2027-02-09']);
  });

  it('refuses a past day, a day after the end, an enrollment of another program and an athlete who is over', async () => {
    const [program, other] = [await mkProgram(), await mkProgram({ name: 'Other' })];
    const id = await enroll(program, await mkAthlete('refused'));
    travel('2027-01-06T15:00:00Z');
    expect((await remove(program, id, '2027-01-05')).status).toBe(400);
    expect((await remove(program, id, '2027-01-25')).status).toBe(409);
    expect((await remove(other, id, '2027-01-10')).status).toBe(404);
    await ok(remove(program, id, '2027-01-06'));
    expect((await remove(program, id, '2027-01-06')).status).toBe(409);
  });

  it('a date that a weekly time change moved before the start goes too, from the requested day', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('early');
    const id = await enroll(program, athlete, { startDate: '2027-01-14', weeklyTimeIds: [program.thu] });
    await moveTime(program, program.thu, '2027-01-11', { ...TUE, startTime: '07:00', endTime: '08:00' });
    expect(await activeDates(athlete)).toEqual(['2027-01-12', '2027-01-19', '2027-01-26']);
    await ok(remove(program, id, '2027-01-04'));
    expect(await activeDates(athlete)).toEqual([]);
    expect((await enrollmentsOf(athlete))[0].endedOn).toBe('2027-01-14');
  });

  it('a make-up of an earlier enrollment that is over by that day goes too; one that still runs keeps its dates', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('earlier');
    await enroll(program, athlete);
    const id = await enroll(program, athlete, { startDate: '2027-01-25' });
    const [first] = await sessionsOf(program);
    await cancel(first);
    const makeup = { sessionId: first.id, sessionDate: '2027-02-04', startTime: '17:00', endTime: '18:00', locationId: location, spots: 2 };
    await ok(post(program, 'make-ups', { ...makeup, planId: (await ok(post(program, 'make-ups', makeup))).planId }));
    const restored = (await bookingsOf(athlete)).find((b) => b.date === '2027-01-12')!;
    await familyCancels(restored);
    await ok(send(u.coach, 'post', `/api/sessions/${restored.sessionId}/bookings`, { athleteId: athlete.id, accept: [] }));

    await ok(remove(program, id, '2027-01-04')); // the first enrollment runs until January 25
    expect(await activeDates(athlete)).toEqual(['2027-01-12', '2027-01-19', '2027-02-04']);
    const again = await enroll(program, athlete, { startDate: '2027-01-25' });
    await ok(remove(program, again, '2027-01-28'));
    expect(await activeDates(athlete)).toEqual(['2027-01-12', '2027-01-19', '2027-01-26']);
  });

  it('a booking saved during the removal does not survive it', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('during');
    const id = await enroll(program, athlete);
    await enroll(program, await mkAthlete('host'), { weeklyTimeIds: [program.thu] });
    const thursday = (await sessionsOf(program)).find((s) => s.sessionDate === '2027-01-14')!;
    let removal!: Promise<any>;
    await db.transaction(async (tx) => {
      await bookAthlete(tx, { sessionId: thursday.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } });
      removal = ok(remove(program, id, '2027-01-04'));
      removal.catch(() => undefined);
      await settle();
    });
    await removal;
    expect(await activeDates(athlete)).toEqual([]);
  });

  it('a removal while the athlete leaves the organization does not deadlock', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('both');
    const id = await enroll(program, athlete);
    const [res] = await Promise.all([remove(program, id, '2027-01-04'), storage.removeUserFromOrganization(athlete.id, org)]);
    expect([200, 404, 409]).toContain(res.status);
    expect(await activeDates(athlete)).toEqual([]);
    expect((await enrollmentsOf(athlete))[0].endedOn).toBe('2027-01-04');
  });
});

describe("change an athlete's weekly times (G8)", () => {
  const times = (program: any, id: string, body: object) => post(program, `enrollments/${id}/weekly-times`, body);
  const timesPlan = (program: any, id: string, body: object) => ok(post(program, `enrollments/${id}/weekly-times/preview`, body));
  const change = async (program: any, id: string, body: object, fullDates: object = {}) => {
    const p = await timesPlan(program, id, body);
    await ok(times(program, id, { ...body, planId: p.planId, fullDates }));
    return p;
  };

  it('moves the dates from the chosen day; past dates and the end stay; one email with the new dates', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('switch');
    const id = await enroll(program, athlete);
    await clearMail();
    travel('2027-01-06T15:00:00Z');
    const p = await change(program, id, { fromDate: '2027-01-11', weeklyTimeIds: [program.thu] });
    expect(list(p)).toEqual(['2027-01-14 book', '2027-01-21 book']);
    expect(p.removed.map((d: any) => d.sessionDate)).toEqual(['2027-01-12', '2027-01-19']);
    expect(await outcomes(athlete)).toEqual(['2027-01-05 active', '2027-01-12 times_changed', '2027-01-14 active', '2027-01-19 times_changed', '2027-01-21 active']);
    expect((await bookingsOf(athlete)).every((b) => b.enrollmentId === id)).toBe(true);
    expect(await enrollmentsOf(athlete)).toMatchObject([{ endDate: '2027-01-25', endedOn: null }]);
    expect((await get(program)).enrollments[0].weeklyTimes).toEqual([{ id: program.tue, from: null, until: '2027-01-11' }, { id: program.thu, from: '2027-01-11', until: null }]);
    const mails = (await deliver()).filter((m) => m.to === PARENT);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe('New dates: Founding 8-Week, 2 sessions');
    expect(mails[0].text).toContain('January 14');
    expect(mails[0].text).not.toContain('January 12');
    expect(mails[0].links.filter((l) => l.label.startsWith('Answer for'))).toHaveLength(2);
    expect(mails[0].links.filter((l) => l.label.endsWith('to Google Calendar'))).toHaveLength(2);
    expect(mails[0].text).toContain('delete the old entry.');
  });

  it('a kept time is not touched: cancelled, removed and skipped dates stay that way', async () => {
    const program = await mkProgram({ weeks: 4 });
    for (const tag of ['x1', 'x2']) await enroll(program, await mkAthlete(tag), { startDate: '2026-12-21' }); // full on January 5 and 12
    const athlete = await mkAthlete('keeps');
    const { dates } = await plan(program, athlete);
    const id = await enroll(program, athlete, {}, { [dates[0].key]: 'skip', [dates[1].key]: 'add' });
    const rows = await bookingsOf(athlete);
    await familyCancels(rows[0]);
    await coachRemoves(rows[1]);
    const p = await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [program.tue, program.thu] });
    expect(list(p)).toEqual(['2027-01-07 book', '2027-01-12 cancelled_by_family', '2027-01-14 book', '2027-01-19 removed_by_coach', '2027-01-21 book', '2027-01-26 already_booked', '2027-01-28 book']);
    expect(await activeDates(athlete)).toEqual(['2027-01-07', '2027-01-14', '2027-01-21', '2027-01-26', '2027-01-28']);
  });

  it('back to an earlier time: dates that only moved come back, a family cancellation does not', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('back');
    const id = await enroll(program, athlete);
    await familyCancels((await bookingsOf(athlete))[1]);
    await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [program.thu] });
    await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [program.tue] });
    expect(await activeDates(athlete)).toEqual(['2027-01-05', '2027-01-19']);
    expect((await get(program)).enrollments[0].weeklyTimes).toEqual([{ id: program.tue, from: null, until: null }]);
  });

  it('make-ups stay, and a date that stood in for a full one goes with the time it replaced', async () => {
    const program = await mkProgram({ weeklyTimes: [TUE, THU, { ...TUE, dayOfWeek: 5 }].map((t) => ({ ...t, locationId: location })) });
    const fri = program.weeklyTimes[2].id;
    await fillTuesdays(program);
    const athlete = await mkAthlete('standin');
    const { dates } = await plan(program, athlete);
    const id = await enroll(program, athlete, {}, { [dates[0].key]: program.thu, [dates[1].key]: 'add', [dates[2].key]: 'add' });
    const second = (await sessionsOf(program)).find((s) => s.sessionDate === '2027-01-12')!;
    await cancel(second);
    const makeup = { sessionId: second.id, sessionDate: '2027-01-13', startTime: '17:00', endTime: '18:00', locationId: location, spots: 5 };
    await ok(post(program, 'make-ups', { ...makeup, planId: (await ok(post(program, 'make-ups', makeup))).planId }));
    await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [fri] });
    expect(await activeDates(athlete)).toEqual(['2027-01-08', '2027-01-13', '2027-01-15', '2027-01-22']);
  });

  it('G4 and G5: a full date needs an answer, a pause is shown, and a changed list saves nothing', async () => {
    const program = await mkProgram();
    await fillTuesdays(program);
    const athlete = await mkAthlete('strict');
    const id = await enroll(program, athlete, { weeklyTimeIds: [program.thu] });
    await clearMail();
    const body = { fromDate: '2027-01-11', weeklyTimeIds: [program.tue] };
    const p = await timesPlan(program, id, body);
    expect(list(p)).toEqual(['2027-01-12 full', '2027-01-19 full']);
    expect((await times(program, id, { ...body, planId: p.planId, fullDates: {} })).body.code).toBe('unresolved');
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id, pausedAt: new Date() });
    const answers = Object.fromEntries(p.dates.map((d: any) => [d.key, 'add']));
    const res = await times(program, id, { ...body, planId: p.planId, fullDates: answers });
    expect(res.body).toMatchObject({ code: 'plan_changed', plan: { warnings: ['paused'] } });
    expect(await activeDates(athlete)).toEqual(['2027-01-07', '2027-01-14', '2027-01-21']);
    expect(await queued()).toEqual([]);
    await ok(times(program, id, { ...body, planId: res.body.plan.planId, fullDates: answers }));
    expect(await activeDates(athlete)).toEqual(['2027-01-07', '2027-01-12', '2027-01-19']);
    expect((await enrollmentsOf(athlete))[0].overrides.sort()).toEqual(['over_capacity', 'paused']);
  });

  it('marks the new dates on which the athlete fits no level; only they get the override', async () => {
    const program = await mkProgram({ levels: ['high_school'] });
    const athlete = await mkAthlete('bday2', { birthDate: '2008-01-20' }); // 19 before the last Thursday
    const id = await enroll(program, athlete);
    const p = await change(program, id, { fromDate: '2027-01-11', weeklyTimeIds: [program.thu] });
    expect(p.dates.map((d: any) => [d.sessionDate, !!d.wrongLevel])).toEqual([['2027-01-14', false], ['2027-01-21', true]]);
    expect((await bookingsOf(athlete)).filter((b) => b.status === 'active').map((b) => [b.date, b.overrides])).toEqual([['2027-01-05', []], ['2027-01-14', []], ['2027-01-21', ['wrong_level']]]);
    expect((await enrollmentsOf(athlete))[0].overrides).toEqual(['wrong_level']);
  });

  it('works for a joined enrollment that is longer than the program', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('long');
    const id = await enroll(program, athlete);
    await db.update(programEnrollments).set({ endDate: '2027-02-08' }).where(eq(programEnrollments.id, id));
    expect(list(await timesPlan(program, id, { fromDate: '2027-01-18', weeklyTimeIds: [program.thu] }))).toEqual(['2027-01-21', '2027-01-28', '2027-02-04'].map((d) => `${d} book`));
  });

  it('a renewal keeps its own weekly times', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('renewed');
    const id = await enroll(program, athlete);
    await enroll(program, athlete, { startDate: '2027-01-25', weeklyTimeIds: [program.thu] });
    await change(program, id, { fromDate: '2027-01-11', weeklyTimeIds: [program.thu] });
    expect(await activeDates(athlete)).toEqual(['2027-01-05', '2027-01-14', '2027-01-21', '2027-01-28', '2027-02-04', '2027-02-11']);
  });

  it('dates that a weekly time change moved out of the period belong to the time the athlete has', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('outside');
    const FRI = { ...TUE, dayOfWeek: 5 };
    // Wednesday January 13 to Tuesday February 2: the time becomes Monday from the first week, and Friday in the last
    const id = await enroll(program, athlete, { startDate: '2027-01-13', weeklyTimeIds: [program.thu] });
    await moveTime(program, program.thu, '2027-01-11', { ...TUE, dayOfWeek: 1 });
    expect(await activeDates(athlete)).toEqual(['2027-01-11', '2027-01-18', '2027-01-25']);
    const p = await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [program.tue] });
    expect(p.removed.map((d: any) => d.sessionDate)).toEqual(['2027-01-11', '2027-01-18', '2027-01-25']);
    expect(await activeDates(athlete)).toEqual(['2027-01-19', '2027-01-26', '2027-02-02']);

    await moveTime(program, program.tue, '2027-02-01', FRI);
    expect(await activeDates(athlete)).toEqual(['2027-01-19', '2027-01-26', '2027-02-05']);
    expect((await post(program, `enrollments/${id}/weekly-times/preview`, { fromDate: '2027-01-04', weeklyTimeIds: [program.tue] })).body.code).toBe('no_change');
    await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [program.thu] });
    expect(await activeDates(athlete)).toEqual(['2027-01-18', '2027-01-25', '2027-02-01']);
  });

  it('a change in the middle of a week: a date that was not theirs before is booked on the way back', async () => {
    const program = await mkProgram({ weeklyTimes: [TUE, { ...TUE, dayOfWeek: 5 }].map((t) => ({ ...t, locationId: location })) });
    const [tue, fri] = program.weeklyTimes.map((t: any) => t.id);
    const athlete = await mkAthlete('midweek');
    const id = await enroll(program, athlete, { weeklyTimeIds: [fri] });
    await change(program, id, { fromDate: '2027-01-13', weeklyTimeIds: [tue] });
    expect(await activeDates(athlete)).toEqual(['2027-01-08', '2027-01-19']);
    await change(program, id, { fromDate: '2027-01-14', weeklyTimeIds: [fri] });
    expect(await activeDates(athlete)).toEqual(['2027-01-08', '2027-01-15', '2027-01-22']);
  });

  it('a weekly time can be dropped when no date of the others can be booked', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('drops');
    const id = await enroll(program, athlete, { weeklyTimeIds: [program.tue, program.thu] });
    for (const s of (await sessionsOf(program)).filter((s) => s.seriesId === program.thu)) await cancel(s);
    await change(program, id, { fromDate: '2027-01-04', weeklyTimeIds: [program.thu] });
    expect(await activeDates(athlete)).toEqual([]);

    // Also when each new date is full and skipped
    const other = await mkProgram({ name: 'Full' });
    await fillTuesdays(other);
    const skips = await mkAthlete('skips');
    const second = await enroll(other, skips, { weeklyTimeIds: [other.thu] });
    const p = await timesPlan(other, second, { fromDate: '2027-01-04', weeklyTimeIds: [other.tue] });
    await change(other, second, { fromDate: '2027-01-04', weeklyTimeIds: [other.tue] }, Object.fromEntries(p.dates.map((d: any) => [d.key, 'skip'])));
    expect(await activeDates(skips)).toEqual([]);
  });
});

describe('make-up dates (G9)', () => {
  const makeupInput = (sessionId: string, over: object = {}) => ({ sessionId, sessionDate: '2027-01-28', startTime: '09:00', endTime: '10:00', locationId: location, spots: 2, ...over });
  const cancelledFirst = async (tags: string[]) => {
    const program = await mkProgram();
    const athletes = [];
    for (const tag of tags) { const a = await mkAthlete(tag); await enroll(program, a); athletes.push(a); }
    const [first] = await sessionsOf(program);
    return { program, athletes, first };
  };

  it('places who was booked on the cancelled date, also after their end date, and emails them; nothing extends by itself', async () => {
    const { program, athletes: [here, away], first } = await cancelledFirst(['here', 'away']);
    await familyCancels((await bookingsOf(away))[0]);
    await cancel(first);
    expect(await activeDates(here)).toEqual(['2027-01-12', '2027-01-19']);
    expect((await get(program)).cancelledDates).toMatchObject([{ sessionId: first.id, sessionDate: '2027-01-05', spots: 2 }]);
    await clearMail();

    const p = await ok(post(program, 'make-ups', makeupInput(first.id)));
    expect(p).toMatchObject({ placed: [{ name: 'Firsthere Lasthere', warnings: [] }], notPlaced: [] });
    expect(await sessionsOf(program)).toHaveLength(3); // the preview wrote nothing
    expect(await queued()).toEqual([]);

    await ok(post(program, 'make-ups', makeupInput(first.id, { planId: p.planId })));
    const made = (await sessionsOf(program)).at(-1)!;
    expect(made).toMatchObject({ sessionDate: '2027-01-28', makeupForSessionId: first.id, seriesId: null, bookingMode: 'coach_assigned', hidden: true, status: 'published', name: 'Founding 8-Week' });
    expect((await bookingsOf(here)).at(-1)).toMatchObject({ date: '2027-01-28', status: 'active', enrollmentId: (await enrollmentsOf(here))[0].id });
    expect(await activeDates(away)).toEqual(['2027-01-12', '2027-01-19']);
    expect((await get(program)).cancelledDates).toEqual([]);
    const mails = (await deliver()).filter((m) => m.to === PARENT);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain('Thursday, January 28, 9:00 AM to 10:00 AM');

    expect((await post(program, 'make-ups', makeupInput(first.id))).status).toBe(409); // one per date
    await cancel(made); // rained out again
    await ok(post(program, 'make-ups', makeupInput(made.id, { sessionDate: '2027-01-29' })));
  });

  it('names who is not placed: removed from the program, or without consent; another level by then is a warning', async () => {
    const { program, athletes: [stays, removed], first } = await cancelledFirst(['stays', 'removed']);
    const birthday = await mkAthlete('older', { birthDate: '2008-01-20' });
    const d = await plan(program, birthday);
    await enroll(program, birthday, {}, Object.fromEntries(d.dates.filter((x) => x.status === 'full').map((x) => [x.key, 'add'])));
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: stays.id, pausedAt: new Date() });
    await cancel(first);
    await ok(post(program, `enrollments/${(await enrollmentsOf(removed))[0].id}/remove`, { fromDate: '2027-01-04' }));
    const p = await ok(post(program, 'make-ups', makeupInput(first.id)));
    expect(p.placed).toEqual(expect.arrayContaining([
      { name: 'Firststays Laststays', warnings: ['paused'] }, { name: 'Firstolder Lastolder', warnings: expect.arrayContaining(['wrong_level']) },
    ]));
    expect(p.placed).toHaveLength(2);
    expect(p.notPlaced.map((n: any) => n.name)).toEqual(['Firstremoved Lastremoved']);
    await ok(post(program, 'make-ups', makeupInput(first.id, { planId: p.planId })));
    expect((await bookingsOf(birthday)).at(-1)).toMatchObject({ date: '2027-01-28', status: 'active', overrides: expect.arrayContaining(['wrong_level']) });
    expect(p.notPlaced.every((n: any) => n.reason)).toBe(true);
  });

  it('places an athlete who was removed and enrolled again', async () => {
    const { program, athletes: [back, later], first } = await cancelledFirst(['back', 'later']);
    await cancel(first);
    for (const [athlete, startDate] of [[back, '2027-01-04'], [later, '2027-01-11']] as const) {
      await ok(post(program, `enrollments/${(await enrollmentsOf(athlete))[0].id}/remove`, { fromDate: '2027-01-04' }));
      await enroll(program, athlete, { startDate });
    }
    const input = makeupInput(first.id, { sessionDate: '2027-01-14' });
    const p = await ok(post(program, 'make-ups', input));
    expect(p.notPlaced).toEqual([]);
    await ok(post(program, 'make-ups', { ...input, planId: p.planId }));
    for (const athlete of [back, later]) {
      const running = (await enrollmentsOf(athlete)).find((e) => !e.endedOn)!;
      expect((await bookingsOf(athlete)).find((b) => b.date === '2027-01-14')).toMatchObject({ status: 'active', enrollmentId: running.id });
    }
  });

  it('refuses a date that is not cancelled, is of another program, or lies in the past, and a stale list', async () => {
    const { program, athletes: [a], first } = await cancelledFirst(['picky']);
    expect((await post(program, 'make-ups', makeupInput(first.id))).status).toBe(409);
    await cancel(first);
    expect((await post(await mkProgram({ name: 'Other' }), 'make-ups', makeupInput(first.id))).status).toBe(404);
    expect((await post(program, 'make-ups', makeupInput(first.id, { sessionDate: '2027-01-01' }))).status).toBe(400);
    const p = await ok(post(program, 'make-ups', makeupInput(first.id)));
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: a.id, pausedAt: new Date() });
    const res = await post(program, 'make-ups', makeupInput(first.id, { planId: p.planId }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'plan_changed', plan: { placed: [{ warnings: ['paused'] }] } });
    expect(await sessionsOf(program)).toHaveLength(3);
  });
});

describe('change or end a weekly time (G14)', () => {
  const url = (id: string) => `weekly-times/${id}`;
  const WED = { ...TUE, dayOfWeek: 3, startTime: '18:00', endTime: '19:00' };
  const newest = async (program: any) => (await get(program)).weeklyTimes.find((t: any) => t.startsOn && !t.endsOn);

  it('moves the dates of enrolled athletes from the chosen week; cancelled and removed weeks stay; one email', async () => {
    const program = await mkProgram({ weeks: 5 });
    const athlete = await mkAthlete('moved');
    const other = await mkAthlete('untouched');
    await enroll(program, athlete);
    await enroll(program, other, { weeklyTimeIds: [program.thu] });
    const rows = await bookingsOf(athlete);
    await familyCancels(rows[2]);
    await coachRemoves(rows[3]);
    for (const { id, sessionId } of [rows[0], rows[1]]) {
      const { startsAt } = (await sessionsOf(program)).find((s) => s.id === sessionId)!;
      await db.update(sessionBookings).set({ reply: 'yes', replyStartsAt: startsAt, repliedAt: new Date() }).where(eq(sessionBookings.id, id));
    }
    await clearMail();
    travel('2027-01-06T15:00:00Z');
    const body = { fromWeek: '2027-01-13', weeklyTime: { ...WED, locationId: location } }; // any day of the week of January 11
    const p = await ok(post(program, url(program.tue), body));
    expect(p).toMatchObject({ athletes: 1, stays: [], notMoved: [], dates: [{ from: '2027-01-12', to: '2027-01-13' }, { from: '2027-01-19', to: '2027-01-20' }, { from: '2027-01-26', to: '2027-01-27' }, { from: '2027-02-02', to: '2027-02-03' }] });
    expect(await queued()).toEqual([]);
    expect((await sessionsOf(program)).some((s) => s.sessionDate === '2027-01-13')).toBe(false);

    await ok(post(program, url(program.tue), { ...body, planId: p.planId }));
    expect(await outcomes(athlete)).toEqual(['2027-01-05 active', '2027-01-13 active', '2027-01-20 cancelled_by_family', '2027-01-27 removed_by_coach', '2027-02-03 active']);
    // The answer for the time that moved does not count any more
    const week = async (date: string) => (await ok(send(u.coach, 'get', `/api/organizations/${org}/sessions?week=${date}`))).sessions.find((s: any) => s.startTime === (date === '2027-01-05' ? '17:00' : '18:00')).replies;
    expect([await week('2027-01-05'), await week('2027-01-13')]).toEqual([{ yes: 1, no: 0, none: 0 }, { yes: 0, no: 0, none: 1 }]);
    expect(await activeDates(other)).toHaveLength(5);
    const wed = await newest(program);
    expect(wed).toMatchObject({ dayOfWeek: 3, startTime: '18:00', startsOn: '2027-01-11', endsOn: null, groupId: program.tue });
    expect((await get(program)).enrollments.find((e: any) => e.athleteId === athlete.id).weeklyTimes).toEqual([{ id: program.tue, from: null, until: '2027-01-11' }, { id: wed.id, from: '2027-01-11', until: null }]);
    const mails = await deliver();
    expect(mails.map((m) => m.to).sort()).toEqual(['pr9moved@example.com', PARENT]);
    expect(mails[0].text).toContain('Wednesday, January 13, 6:00 PM');
    expect(mails[0].text).not.toContain('January 20');
  });

  it('a new athlete gets the time in force each week, and moved or cancelled weeks are not created again', async () => {
    const program = await mkProgram({ weeks: 4 });
    await enroll(program, await mkAthlete('first'));
    await cancel((await sessionsOf(program))[2]);
    await moveTime(program, program.tue, '2027-01-11', WED);
    const athlete = await mkAthlete('late');
    const wed = await newest(program);
    for (const id of [program.tue, wed.id]) {
      expect(list(await plan(program, athlete, { weeklyTimeIds: [id] }))).toEqual(['2027-01-05 book', '2027-01-13 book', '2027-01-19 cancelled', '2027-01-27 book']);
    }
    await enroll(program, athlete);
    expect(await sessionsOf(program)).toHaveLength(4);
    expect((await spotsOf(athlete)).map((s) => [s.seriesId, s.fromDate, s.toDate])).toEqual([[program.tue, '2027-01-04', '2027-01-11'], [wed.id, '2027-01-11', null]]);
  });

  it('a date the coach moved alone stays where it is; a second change from an earlier week replaces the first', async () => {
    const program = await mkProgram({ weeks: 4 });
    const athlete = await mkAthlete('twice');
    await enroll(program, athlete);
    const third = (await sessionsOf(program))[2];
    await db.update(trainingSessions).set({ sessionDate: '2027-01-22' }).where(eq(trainingSessions.id, third.id));
    await moveTime(program, program.tue, '2027-01-18', WED);
    const p = await moveTime(program, program.tue, '2027-01-11', { ...TUE, dayOfWeek: 1 });
    expect(p.stays).toEqual(['2027-01-22']);
    expect(await activeDates(athlete)).toEqual(['2027-01-05', '2027-01-11', '2027-01-22', '2027-01-25']);
    const { weeklyTimes, enrollments } = await get(program);
    expect(weeklyTimes.filter((t: any) => t.groupId === program.tue).map((t: any) => [t.dayOfWeek, t.startsOn, t.endsOn])).toEqual(expect.arrayContaining([[2, null, '2027-01-11'], [1, '2027-01-11', null]]));
    expect(weeklyTimes).toHaveLength(3);
    expect(enrollments[0].weeklyTimes).toHaveLength(2);
  });

  it('only other spots: no date moves, no email, nobody is removed', async () => {
    const program = await mkProgram();
    for (const tag of ['s1', 's2']) await enroll(program, await mkAthlete(tag));
    await clearMail();
    await moveTime(program, program.tue, '2027-01-11', { ...TUE, spots: 1 });
    expect((await sessionsOf(program)).map((s) => s.spots)).toEqual([2, 1, 1]);
    expect(await queued()).toEqual([]);
  });

  it('a date on which the athlete no longer fits is not booked, and the coach is told; one the coach added past the level stays', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('bday', { birthDate: '2008-01-20' }); // 19 on a Wednesday; Tuesday the 19th still counts
    const adult = await mkAthlete('past', { birthDate: '1995-01-01' });
    for (const a of [athlete, adult]) await enroll(program, a);
    const p = await moveTime(program, program.tue, '2027-01-18', WED);
    expect(p.notMoved).toEqual([{ name: 'Firstbday Lastbday', sessionDate: '2027-01-20' }]);
    expect(await outcomes(athlete)).toEqual(['2027-01-05 active', '2027-01-12 active', '2027-01-20 times_changed']);
    expect(await outcomes(adult)).toEqual(['2027-01-05 active', '2027-01-12 active', '2027-01-20 active']);
  });

  it('ending it cancels its dates from that week with one email; new athletes get none, and no make-up is asked for', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('ends');
    await enroll(program, athlete);
    await clearMail();
    const p = await moveTime(program, program.tue, '2027-01-11', null);
    expect(p.dates).toEqual([{ from: '2027-01-12', to: null }, { from: '2027-01-19', to: null }]);
    expect(await outcomes(athlete)).toEqual(['2027-01-05 active', '2027-01-12 session_cancelled', '2027-01-19 session_cancelled']);
    const mails = (await deliver()).filter((m) => m.to === PARENT);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe('Cancelled: 2 sessions');
    expect(mails[0].text).toContain('These sessions are cancelled:');
    expect(mails[0].links.map((l) => l.label)).toEqual(['See other sessions']);
    const late = await mkAthlete('after');
    expect(list(await plan(program, late))).toEqual(['2027-01-05 book']);
    expect((await preview(program, late, { startDate: '2027-01-11' })).body.code).toBe('no_dates');
    expect((await get(program)).cancelledDates).toEqual([]);
    expect((await post(program, url(program.tue), { fromWeek: '2027-01-11', weeklyTime: null })).status).toBe(409);
  });

  it('a date the coach had cancelled before the weekly time ended can still get a make-up', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('rain'));
    const rained = (await sessionsOf(program))[2];
    await cancel(rained);
    travel('2027-01-05T15:00:00Z');
    await moveTime(program, program.tue, '2027-01-11', null);
    expect((await get(program)).cancelledDates.map((d: any) => d.sessionId)).toEqual([rained.id]);
  });

  it('refuses a past week, a week whose date started, an overlap, the same time, and a program nobody was in', async () => {
    const program = await mkProgram();
    const call = (id: string, fromWeek: string, weeklyTime: object | null, p = program) => post(p, url(id), { fromWeek, weeklyTime: weeklyTime && { ...weeklyTime, locationId: location } });
    expect((await call(program.tue, '2027-01-11', WED)).status).toBe(409); // Edit is enough
    await enroll(program, await mkAthlete('one'));
    travel('2027-01-06T15:00:00Z');
    expect((await call(program.tue, '2027-01-03', WED)).status).toBe(400);
    expect((await call(program.tue, '2027-01-06', { ...WED, dayOfWeek: 5 })).status).toBe(409);
    expect((await call(program.tue, '2027-01-11', { ...THU, startTime: '17:30', endTime: '18:30' })).status).toBe(409);
    expect((await call(program.tue, '2027-01-11', TUE)).status).toBe(400);
    expect((await call(program.tue, '2027-01-11', WED, await mkProgram({ name: 'Other' }))).status).toBe(404);
  });

  it('after a change the name can still be edited, without the weekly times', async () => {
    const program = await mkProgram();
    await enroll(program, await mkAthlete('named'));
    await moveTime(program, program.tue, '2027-01-11', { ...TUE, startTime: '17:30', endTime: '18:30' });
    const { weeklyTimes: _, ...input } = programInput({ name: 'Renamed', publish: false }) as any;
    const saved = await ok(send(u.coach, 'put', `/api/programs/${program.id}`, { ...input, updatedAt: (await get(program)).updatedAt }));
    expect(saved).toMatchObject({ name: 'Renamed' });
  });

  // The athlete leaves just before, during and just after each change
  it.each(['times', 'make-up', 'weekly time'])('leaving the organization during a change (%s) neither deadlocks nor leaves a date behind', async (kind) => {
    for (const delay of [-10, 0, 10]) {
      const program = await mkProgram();
      const athlete = await mkAthlete(`leaves${uid()}`);
      const id = await enroll(program, athlete);
      const [first] = await sessionsOf(program);
      if (kind === 'make-up') await cancel(first);
      const [path, body] = kind === 'times' ? [`enrollments/${id}/weekly-times`, { fromDate: '2027-01-04', weeklyTimeIds: [program.thu] }]
        : kind === 'make-up' ? ['make-ups', { sessionId: first.id, sessionDate: '2027-01-28', startTime: '09:00', endTime: '10:00', locationId: location, spots: 2 }]
          : [url(program.tue), { fromWeek: '2027-01-11', weeklyTime: { ...WED, locationId: location } }];
      const { planId } = await ok(post(program, kind === 'times' ? `${path}/preview` : path, body));
      const after = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
      const [res] = await Promise.all([
        after(-delay).then(() => post(program, path, { ...body, planId, ...(kind === 'times' && { fullDates: {} }) })),
        after(delay).then(() => storage.removeUserFromOrganization(athlete.id, org)),
      ]);
      expect([200, 404, 409], JSON.stringify(res.body)).toContain(res.status);
      expect(await activeDates(athlete)).toEqual([]);
      expect((await enrollmentsOf(athlete))[0].endedOn).toBe('2027-01-04');
      expect((await spotsOf(athlete)).every((spot) => spot.toDate !== null && spot.toDate <= spot.fromDate)).toBe(true);
    }
  }, 60_000);

  it('the weekly times stay locked when the only enrolled athlete was erased: the dates remain', async () => {
    const program = await mkProgram();
    const athlete = await mkAthlete('gone');
    await enroll(program, athlete);
    await moveTime(program, program.tue, '2027-01-11', WED);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, athlete.id));
    await db.delete(users).where(eq(users.id, athlete.id));
    const view = await get(program);
    expect(await db.select().from(programEnrollments).where(eq(programEnrollments.programId, program.id))).toEqual([]);
    expect(view).toMatchObject({ everEnrolled: true, enrollments: [] }); // the form hides the weekly times
    const input = { ...programInput({ publish: false }), updatedAt: view.updatedAt };
    expect((await send(u.coach, 'put', `/api/programs/${program.id}`, input)).status).toBe(409);
    expect((await get(program)).weeklyTimes).toEqual(view.weeklyTimes);
    expect(await sessionsOf(program)).toHaveLength(3);
  });

  it('a change during an enrollment, and while an athlete leaves, neither deadlocks nor leaves a date behind', async () => {
    const program = await mkProgram();
    const leaver = await mkAthlete('goes');
    await enroll(program, leaver);
    const joiner = await mkAthlete('comes');
    const { planId } = await plan(program, joiner);
    const body = { fromWeek: '2027-01-11', weeklyTime: { ...WED, locationId: location } };
    const p = await ok(post(program, url(program.tue), body));
    const results = await Promise.all([post(program, url(program.tue), { ...body, planId: p.planId }), save(program, joiner, planId), storage.removeUserFromOrganization(leaver.id, org).then(() => ({ status: 200 }))]);
    for (const r of results) expect([200, 201, 409]).toContain(r.status);
    expect(await activeDates(leaver)).toEqual([]);
    expect((await sessionsOf(program)).filter((s) => s.sessionDate > '2027-01-10')).toHaveLength(2);
  });
});

it('the new routes are for coaches of this organization only', async () => {
  const program = await mkProgram();
  const athlete = await mkAthlete('stranger');
  const id = await enroll(program, athlete);
  for (const who of [u.othercoach, athlete]) {
    for (const path of [`enrollments/${id}/remove`, `enrollments/${id}/weekly-times/preview`, `enrollments/${id}/weekly-times`, 'make-ups', `weekly-times/${program.tue}`]) {
      expect((await post(program, path, {}, who)).status, path).toBe(404);
    }
  }
  expect((await post(program, `enrollments/${id}/remove`, {})).status).toBe(400);
});
