/**
 * Integration tests: repeating sessions (AM-FEAT-038, S4, M3, M5): create, clashes, change, cancel and add dates.
 *
 * The email sender is mocked. Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/session-repeats.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import express, { type Express } from 'express';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import {
  auditLogs, evaluationRequests, sessionBookings, sessionEmailOutbox, sessionHistory, sessionSettings, trainingPrograms, trainingSessions,
} from '@shared/schema';
import { REPEAT_DATES_MAX } from '@shared/session-repeats';
import { emailService } from '../../packages/api/services/email-service';
import { endFutureBookings } from '../../packages/api/services/session-booking-service';
import { sendNextSessionEmail } from '../../packages/api/services/session-email-service';
import { sessionFixtures } from '../helpers/session-fixtures';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
let app: Express;
const { orgIds, userIds, mkOrg, mkUser, mkLocation, send, purge } = sessionFixtures('srep_', () => app);
let org: string;
let otherOrg: string;
let location: string;
let location2: string;
let otherLocation: string;
const u: Record<string, any> = {};

const TUE = ['2027-01-12', '2027-01-19', '2027-01-26'];
const SAT = ['2027-01-16', '2027-01-23', '2027-01-30'];
const date = (slot: number, sessionDate: string, over: object = {}) => ({ slot, sessionDate, startTime: '17:00', endTime: '18:00', locationId: location, spots: 4, ...over });
const tuesdays = () => TUE.map((d) => date(0, d));
const both = () => [...tuesdays(), ...SAT.map((d) => date(1, d, { startTime: '09:00', endTime: '10:00', spots: 8 }))];
const shared = { name: 'Acceleration', focus: null, levels: ['middle_school', 'high_school'], bookingMode: 'open', hidden: false, publish: true };
const post = (url: string, body: object, who = u.coach) => send(who, 'post', url, body);
const create = (dates: object[], over: object = {}) => post(`/api/organizations/${org}/session-repeats`, { ...shared, dates, ...over });
/** The sessions in time order */
const made = async (dates: object[] = tuesdays(), over: object = {}): Promise<any[]> => {
  const res = await create(dates, over);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const list = async (id: string): Promise<any[]> => (await send(u.coach, 'get', `/api/sessions/${id}/repeat`)).body;
/** The form as it is saved now, with the changes */
const formOf = ({ name, focus, levels, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, location: l }: any, over: object = {}) =>
  ({ name, focus, levels, locationId: l.id, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, publish: false, ...over });
const change = async (id: string, over: object = {}) => {
  const session = (await send(u.coach, 'get', `/api/sessions/${id}`)).body;
  return post(`/api/sessions/${id}/repeat/change`, formOf(session, { scope: 'later', includeChanged: false, ...over }));
};
/** Asks first, then saves what was shown */
const changed = async (id: string, over: object = {}) => {
  const asked = await change(id, over);
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  const res = await change(id, { ...over, planId: asked.body.planId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toEqual(asked.body);
  return res.body;
};
const editOne = async (session: any, over: object) => {
  const res = await send(u.coach, 'put', `/api/sessions/${session.id}`, formOf(session, over));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const book = async (sessionId: string, athlete: any) =>
  (await db.insert(sessionBookings).values({ organizationId: org, sessionId, athleteId: athlete.id, bookedBy: u.coach.id } as any).returning())[0];
const ask = async (sessionId: string) => (await db.insert(evaluationRequests).values({
  organizationId: org, sessionId, status: 'requested', athleteFirstName: 'Kim', athleteLastName: 'Lee', birthDate: '2013-01-01', parentFirstName: 'Pat', parentLastName: 'Lee', contactEmail: 'pat@example.com', confirmTokenHash: crypto.randomUUID(), confirmedAt: new Date(),
} as any).returning())[0];
const active = (sessionId: string) => db.select().from(sessionBookings).where(and(eq(sessionBookings.sessionId, sessionId), eq(sessionBookings.status, 'active')));
const sender = vi.spyOn(emailService, 'sendSessionEmail');
const deliver = async () => {
  sender.mockClear();
  while (await sendNextSessionEmail());
  return sender.mock.calls.map(([to, { subject, lines }]) => ({
    to, subject, text: lines.map((l) => (typeof l === 'string' ? l : `[${l.label}]`)).join('\n'), links: lines.filter((l) => typeof l !== 'string') as Array<{ label: string; url: string }>,
  }));
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  // After registerRoutes: it creates the admin on a new database, and a password date in 2027 ends all its later sessions
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  otherOrg = await mkOrg('a_other');
  org = await mkOrg('b_org');
  u.coach = await mkUser('coach', { [org]: 'coach' });
  u.outsider = await mkUser('outsider', { [otherOrg]: 'org_admin', [org]: 'athlete' });
  // 15 years old, and one who turns 18 on January 20
  u.ana = await mkUser('ana', { [org]: 'athlete' }, { birthDate: '2011-05-01' });
  u.bo = await mkUser('bo', { [org]: 'athlete' }, { birthDate: '2009-01-20' });
  u.cy = await mkUser('cy', { [org]: 'athlete' }, { birthDate: '2008-01-20' }); // turns 19 that day
  u.parent = await mkUser('parent');
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  vi.stubEnv('APP_URL', 'https://app.example.com');
  sender.mockReset().mockResolvedValue(true);
  for (const table of [sessionEmailOutbox, sessionHistory, evaluationRequests, sessionBookings, trainingSessions, trainingPrograms]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  await db.update(sessionSettings).set({ sessionsEnabled: true, timeZone: 'America/Chicago' }).where(inArray(sessionSettings.organizationId, orgIds));
  location = await mkLocation(org);
  location2 = await mkLocation(org, 'Round Rock');
  otherLocation = await mkLocation(otherOrg);
});

afterAll(async () => {
  vi.useRealTimers();
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await purge();
});

it('only staff of the organization, and only while Sessions is on', async () => {
  const [s] = await made();
  const dates = [date(0, '2027-02-02')];
  const calls: Array<['get' | 'post', string, object?]> = [
    ['post', `/api/organizations/${org}/session-repeats`, { ...shared, dates }], ['post', `/api/organizations/${org}/session-repeats/clashes`, { dates }],
    ['get', `/api/sessions/${s.id}/repeat`], ['post', `/api/sessions/${s.id}/repeat/change`, formOf(s, { scope: 'all', includeChanged: false })],
    ['post', `/api/sessions/${s.id}/repeat/cancel`, { sessionIds: [s.id] }], ['post', `/api/sessions/${s.id}/repeat/dates`, { dates, publish: true, lastDate: TUE[2] }],
  ];
  for (const who of [u.outsider, u.ana, u.parent]) for (const [method, url, body] of calls) expect((await send(who, method, url, body)).status, url).toBe(404);
  await db.update(sessionSettings).set({ sessionsEnabled: false }).where(eq(sessionSettings.organizationId, org));
  for (const [method, url, body] of calls) expect((await send(u.coach, method, url, body)).status, url).toBe(404);
  expect(await db.select().from(trainingSessions).where(eq(trainingSessions.organizationId, org))).toHaveLength(3);
});

describe('create (S4)', () => {
  it('makes exactly the dates that were sent, linked, each with its own time and place', async () => {
    const sessions = await made([both()[0], both()[2], both()[3]], { publish: false });
    expect(sessions.map((s) => [s.sessionDate, s.startTime, s.spots, s.repeatSlot, s.status])).toEqual([
      ['2027-01-12', '17:00', 4, 0, 'draft'], ['2027-01-16', '09:00', 8, 1, 'draft'], ['2027-01-26', '17:00', 4, 0, 'draft'],
    ]);
    expect(new Set(sessions.map((s) => s.repeatId)).size).toBe(1);
    expect((await list(sessions[1].id)).map((s) => s.id)).toEqual(sessions.map((s) => s.id));
    expect(await db.select().from(sessionHistory).where(eq(sessionHistory.organizationId, org))).toHaveLength(3);
  });

  it('writes nothing when one date is bad, and names it', async () => {
    const past = await create([...tuesdays(), date(0, '2027-01-03')]);
    expect([past.status, past.body.message]).toEqual([400, expect.stringContaining('Jan 3, 2027, 17:00')]);
    expect((await create([...tuesdays(), date(1, TUE[0], { startTime: '17:30', endTime: '18:30' })])).status).toBe(400);
    expect((await create([date(0, TUE[0], { locationId: otherLocation })])).status).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(trainingSessions).where(eq(trainingSessions.organizationId, org))).toHaveLength(0);
  });

  it('warns about a session at the same place and time, not about one that was cancelled or is elsewhere', async () => {
    const [s] = await made([date(0, TUE[0], { startTime: '17:30', endTime: '18:30' })], { name: 'Kids' });
    const clashes = async (dates: object[]) => (await post(`/api/organizations/${org}/session-repeats/clashes`, { dates })).body;
    expect(await clashes(tuesdays())).toEqual([{ sessionDate: TUE[0], startTime: '17:00', name: 'Kids', otherStartTime: '17:30', otherEndTime: '18:30' }]);
    expect(await clashes([date(0, TUE[0], { locationId: location2 }), date(0, TUE[0], { startTime: '18:30', endTime: '19:00' })])).toEqual([]);
    await post(`/api/sessions/${s.id}/cancel`, {});
    expect(await clashes(tuesdays())).toEqual([]);
  });
});

describe('change (M3)', () => {
  it('time and place go to the same weekly time from this date on; asking first writes nothing', async () => {
    const all = await made(both());
    const id = all[2].id; // Tuesday January 19
    const over = { sessionDate: '2027-01-20', startTime: '16:00', endTime: '17:00', locationId: location2 };
    expect((await change(id, over)).body).toMatchObject({
      weeklyTimeFields: ['time', 'location'], everyDayFields: [], stays: [], athletes: 0, emailed: 0,
      dates: [{ from: TUE[1], to: '2027-01-20', startTime: '16:00' }, { from: TUE[2], to: '2027-01-27', startTime: '16:00' }],
    });
    expect(await list(id)).toEqual(all);
    await changed(id, over);
    expect((await list(id)).map((s) => [s.sessionDate, s.startTime, s.location.publicArea])).toEqual([
      ['2027-01-12', '17:00', 'Austin'], ['2027-01-16', '09:00', 'Austin'], ['2027-01-20', '16:00', 'Round Rock'], ['2027-01-23', '09:00', 'Austin'],
      ['2027-01-27', '16:00', 'Round Rock'], ['2027-01-30', '09:00', 'Austin'],
    ]);
  });

  it('name, focus and who books go to every weekly time, spots only to the same one', async () => {
    const all = await made(both());
    const plan = await changed(all[2].id, { scope: 'all', name: 'Speed', bookingMode: 'coach_assigned', hidden: true, spots: 6 });
    expect([plan.weeklyTimeFields, plan.everyDayFields, plan.dates.length]).toEqual([['spots'], ['name', 'booking'], 6]);
    expect((await list(all[0].id)).map((s) => [s.name, s.bookingMode, s.hidden, s.spots])).toEqual([0, 1, 0, 1, 0, 1].map((slot) => ['Speed', 'coach_assigned', true, slot ? 8 : 6]));
    // Back to open: hidden goes with it, on every date
    await changed(all[0].id, { scope: 'all', bookingMode: 'open', hidden: false });
    expect((await list(all[0].id)).every((s) => s.bookingMode === 'open' && !s.hidden)).toBe(true);
  });

  it('a date that was changed on its own keeps that value, and can be changed too', async () => {
    const all = await made();
    await editOne(all[1], { startTime: '19:30', endTime: '20:30' });
    const over = { startTime: '16:00', endTime: '16:45', name: 'Speed' };
    const plan = await changed(all[0].id, over);
    expect(plan.stays).toEqual([{ sessionId: all[1].id, sessionDate: TUE[1], startTime: '19:30', reason: 'changed', fields: ['time'] }]);
    expect((await list(all[0].id)).map((s) => [s.startTime, s.endTime, s.name])).toEqual([['16:00', '16:45', 'Speed'], ['19:30', '20:30', 'Speed'], ['16:00', '16:45', 'Speed']]);
    // Edited from the date that differs: its own value is what the others are compared with
    expect((await change(all[1].id, { scope: 'all', startTime: '15:00', endTime: '15:30' })).body.stays.map((s: any) => s.sessionId)).toEqual([all[0].id, all[2].id]);
    await changed(all[1].id, { scope: 'all', startTime: '15:00', endTime: '15:30', includeChanged: true });
    expect((await list(all[0].id)).map((s) => s.startTime)).toEqual(['15:00', '15:00', '15:00']);
    // Again for all: nothing is in the way any more
    expect((await changed(all[2].id, { scope: 'all', startTime: '14:00', endTime: '14:30' })).stays).toEqual([]);
  });

  it('never touches a date that started, ended or was cancelled', async () => {
    const all = await made([...tuesdays(), date(0, '2027-02-02')]);
    await post(`/api/sessions/${all[2].id}/cancel`, {});
    vi.setSystemTime(new Date('2027-01-12T23:30:00Z')); // during the first
    const plan = await changed(all[1].id, { scope: 'all', spots: 9 });
    expect(plan.dates.map((d: any) => d.from)).toEqual([TUE[1], '2027-02-02']);
    expect((await list(all[0].id)).map((s) => s.spots)).toEqual([4, 9, 4, 9]);
  });

  it('a date whose new time is already over keeps its time', async () => {
    const [monday, next] = await made([date(0, '2027-01-04'), date(0, '2027-01-11')]);
    vi.setSystemTime(new Date('2027-01-04T18:00:00Z')); // Monday noon
    const plan = await changed(next.id, { scope: 'all', startTime: '10:00', endTime: '11:00' });
    expect(plan.stays).toMatchObject([{ sessionId: monday.id, reason: 'past', fields: ['time'] }]);
  });

  it('publishes the drafts to come too', async () => {
    const all = await made(both(), { publish: false });
    expect((await changed(all[2].id, { publish: true })).everyDayFields).toEqual(['publish']);
    expect((await list(all[0].id)).map((s) => s.status)).toEqual(['draft', 'draft', 'published', 'published', 'published', 'published']);
  });

  it('refuses another week, other levels, an overlap, no change, and a session that does not repeat', async () => {
    const all = await made([...tuesdays(), ...TUE.map((d) => date(1, d, { startTime: '18:00', endTime: '19:00' }))]);
    const refusal = async (over: object, id = all[0].id) => { const res = await change(id, over); return [res.status, res.body.message]; };
    expect(await refusal({ sessionDate: '2027-01-19' })).toEqual([409, expect.stringContaining('another week')]);
    expect(await refusal({ levels: ['adult'] })).toEqual([409, expect.stringContaining('one date at a time')]);
    expect(await refusal({ endTime: '18:30' })).toEqual([409, expect.stringContaining('overlap on Jan 12, 2027')]);
    expect(await refusal({})).toEqual([409, expect.stringContaining('Nothing would change')]);
    expect((await refusal({ locationId: otherLocation }))[0]).toBeGreaterThanOrEqual(400);
    const single = (await post(`/api/organizations/${org}/sessions`, { ...shared, ...(({ slot, ...d }) => d)(date(0, '2027-02-02')) })).body[0];
    expect(await refusal({ spots: 5 }, single.id)).toEqual([409, expect.stringContaining('does not repeat')]);
  });

  it('shows the new plan, and saves nothing, when an athlete was booked in between or the form is old', async () => {
    const all = await made();
    const asked = await change(all[0].id, { startTime: '16:30' });
    await book(all[1].id, u.ana);
    const res = await change(all[0].id, { startTime: '16:30', planId: asked.body.planId });
    expect(res.status).toBe(409);
    expect(res.body.plan ?? res.body.details?.plan).toMatchObject({ athletes: 1, emailed: 1 });
    expect((await list(all[0].id))[0].startTime).toBe('17:00');
    await editOne(all[0], { spots: 5 });
    expect((await change(all[0].id, { startTime: '16:30', updatedAt: all[0].updatedAt })).status).toBe(409);
  });

  it('asks again when a date changed, or another athlete is booked, after the coach chose to change it too', async () => {
    const all = await made();
    const own = await editOne(all[1], { startTime: '19:30', endTime: '20:30' });
    await book(all[2].id, u.ana);
    const over = { startTime: '16:00', endTime: '16:45', includeChanged: true };
    const save = async (planId: string) => { const res = await change(all[0].id, { ...over, planId }); return [res.status, res.body.code]; };
    const first = (await change(all[0].id, over)).body.planId;
    await editOne(own, { startTime: '20:00', endTime: '21:00' });
    expect(await save(first)).toEqual([409, 'plan_changed']);
    const second = (await change(all[0].id, over)).body.planId;
    await db.delete(sessionBookings).where(eq(sessionBookings.sessionId, all[2].id));
    await book(all[2].id, u.bo);
    expect(await save(second)).toEqual([409, 'plan_changed']);
    expect((await list(all[0].id)).map((s) => s.startTime)).toEqual(['17:00', '20:00', '17:00']);
  });

  it('a date with the new time in the old time zone is listed, and moves only when it is changed too', async () => {
    const all = await made();
    await editOne(all[1], { startTime: '16:00', endTime: '17:00' });
    await db.update(sessionSettings).set({ timeZone: 'America/Denver' }).where(eq(sessionSettings.organizationId, org));
    const over = { startTime: '16:00', endTime: '17:00' };
    expect((await change(all[0].id, over)).body.stays).toMatchObject([{ sessionId: all[1].id, reason: 'changed', fields: ['time'] }]);
    await changed(all[0].id, { ...over, includeChanged: true });
    expect((await list(all[0].id)).map((s) => [s.startTime, s.timeZone])).toEqual(TUE.map(() => ['16:00', 'America/Denver']));
  });

  it('keeps the local time over a clock change', async () => {
    const all = await made([date(0, '2027-03-09'), date(0, '2027-03-16')]);
    await changed(all[0].id, { startTime: '16:00', endTime: '17:00' });
    const rows = await db.select({ at: trainingSessions.startsAt }).from(trainingSessions).where(eq(trainingSessions.organizationId, org)).orderBy(asc(trainingSessions.startsAt));
    expect(rows.map((r) => r.at.toISOString())).toEqual(['2027-03-09T22:00:00.000Z', '2027-03-16T21:00:00.000Z']);
  });

  it('dates a family asked for keep time, place and booking; the rest changes', async () => {
    const all = await made([0, 1, 2].map((i) => date(0, TUE[i], { spots: 1 })), { bookingMode: 'request' });
    await ask(all[1].id);
    const plan = await changed(all[0].id, { startTime: '16:00', endTime: '17:05', name: 'Evaluation' });
    expect(plan.stays).toMatchObject([{ sessionId: all[1].id, reason: 'requests', fields: ['time'] }]);
    expect((await list(all[0].id)).map((s) => [s.startTime, s.name])).toEqual([['16:00', 'Evaluation'], ['17:00', 'Evaluation'], ['16:00', 'Evaluation']]);
    const other = await changed(all[0].id, { locationId: location2, bookingMode: 'open' });
    expect(other.stays).toMatchObject([{ sessionId: all[1].id, reason: 'requests', fields: ['location', 'booking'] }]);
  });

  it('is refused as a whole when a booked athlete fits none of the levels then, or attendance was taken', async () => {
    const all = await made([date(0, '2027-01-12'), date(0, '2027-01-19')]);
    await book(all[1].id, u.cy); // 18 on Tuesday, 19 on Wednesday
    const res = await change(all[0].id, { sessionDate: '2027-01-13' });
    expect([res.status, res.body.code, res.body.message]).toEqual([409, 'wrong_level', expect.stringMatching(/No longer fits the session on Jan 20, 2027 after the change: .*cy/i)]);
    expect((await change(all[0].id, { name: 'Speed' })).status).toBe(200);
    await db.update(sessionBookings).set({ checkedInAt: new Date(), checkedInBy: u.coach.id }).where(eq(sessionBookings.sessionId, all[1].id));
    expect((await change(all[0].id, { startTime: '16:00' })).body.message).toContain('Attendance was already taken for Jan 19, 2027');
  });

  it('keeps a booking a coach confirmed past the level', async () => {
    const all = await made([date(0, '2027-01-12'), date(0, '2027-01-19')]);
    const { id } = await book(all[1].id, u.cy);
    await db.update(sessionBookings).set({ overrides: ['wrong_level'] }).where(eq(sessionBookings.id, id));
    await changed(all[0].id, { sessionDate: '2027-01-13' });
    expect((await list(all[0].id)).map((s) => s.sessionDate)).toEqual(['2027-01-13', '2027-01-20']);
    expect(await active(all[1].id)).toMatchObject([{ id, overrides: ['wrong_level'] }]);
  });

  it('a new place alone does not move the time after the organization changed its time zone', async () => {
    const all = await made();
    const starts = async () => (await db.select({ at: trainingSessions.startsAt }).from(trainingSessions).where(eq(trainingSessions.organizationId, org)).orderBy(asc(trainingSessions.startsAt))).map((r) => r.at.toISOString());
    const before = await starts();
    await db.update(sessionSettings).set({ timeZone: 'America/Denver' }).where(eq(sessionSettings.organizationId, org));
    await changed(all[0].id, { locationId: location2 });
    expect(await starts()).toEqual(before);
  });
});

describe('emails', () => {
  it('one per family about all its dates, each with its own cancel link; other edits send none', async () => {
    const all = await made();
    for (const s of all) await book(s.id, u.ana);
    expect((await changed(all[0].id, { spots: 9, name: 'Speed' })).emailed).toBe(0);
    expect(await deliver()).toEqual([]);
    expect((await changed(all[1].id, { startTime: '16:00', endTime: '17:00', locationId: location2 })).emailed).toBe(1);
    const mails = await deliver();
    expect(mails.map((m) => m.to)).toEqual([u.ana.emails[0]]);
    expect(mails[0].text).toMatch(/dates of Speed have changed/);
    expect(mails[0].text).toContain('Tuesday, January 19, 4:00 PM to 5:00 PM');
    expect(mails[0].text).toContain('Tuesday, January 26, 4:00 PM to 5:00 PM');
    expect(mails[0].text).not.toContain('January 12');
    expect(new Set(mails[0].links.filter((l) => l.url.includes('/cancel-booking?token=')).map((l) => l.url)).size).toBe(2);
    expect(mails[0].links.filter((l) => l.label.endsWith('to Google Calendar'))).toHaveLength(2);
    expect(mails[0].text).toContain('delete the old entry.');
    // The next change is another email
    await changed(all[1].id, { startTime: '15:00', endTime: '16:00' });
    expect(await deliver()).toHaveLength(1);
  });

  it('publishing and moving in one change is one email; an athlete who was only on drafts is told of the booking', async () => {
    const all = await made(tuesdays(), { publish: false });
    await changed(all[0].id, { publish: true, scope: 'later', name: 'Speed' });
    const drafts = await made([date(0, '2027-02-02'), date(0, '2027-02-09')], { publish: false });
    for (const s of drafts) await book(s.id, u.ana);
    await changed(drafts[0].id, { publish: true, startTime: '16:00', endTime: '17:00' });
    const mails = await deliver();
    expect(mails.map((m) => m.subject)).toEqual([expect.stringMatching(/signed up/i)]);
    expect(mails[0].text).toContain('Tuesday, February 2, 4:00 PM');
    expect(mails[0].text).toContain('Tuesday, February 9, 4:00 PM');
    expect(mails[0].links.filter((l) => l.url.includes('/cancel-booking?token='))).toHaveLength(2);
  });

  it('names each date when they have different names, and tells of a session that is under way', async () => {
    const all = await made([date(0, '2027-01-04', { startTime: '08:30', endTime: '10:00' }), date(0, '2027-01-11', { startTime: '08:30', endTime: '10:00' })]);
    await editOne(all[1], { name: 'Testing day' });
    for (const s of all) await book(s.id, u.ana);
    expect((await changed(all[0].id, { locationId: location2 })).emailed).toBe(1);
    const [mail] = await deliver();
    expect(mail.text).toContain('Acceleration, Monday, January 4');
    expect(mail.text).toContain('Testing day, Monday, January 11');
    // Too late to cancel the one that started
    expect(mail.links.filter((l) => l.url.includes('/cancel-booking')).map((l) => l.label)).toEqual([expect.stringContaining('January 11')]);
  });

  it('one that is held says only what is still true', async () => {
    vi.setSystemTime(new Date('2027-01-05T04:00:00Z')); // 22:00: a minor's own email waits for the morning
    const all = await made();
    for (const s of all) await book(s.id, u.ana);
    await changed(all[0].id, { startTime: '16:00', endTime: '17:00' });
    expect(await deliver()).toEqual([]);
    await post(`/api/sessions/${all[1].id}/repeat/cancel`, { sessionIds: [all[1].id] });
    vi.setSystemTime(new Date('2027-01-05T14:00:00Z'));
    const mail = (await deliver()).find((m) => /changed/i.test(m.subject))!;
    expect(mail.text).toContain('January 12');
    expect(mail.text).not.toContain('January 19');
  });
});

describe('cancel several dates (M5)', () => {
  const cancel = (id: string, sessionIds: string[], note?: string) => post(`/api/sessions/${id}/repeat/cancel`, { sessionIds, ...(note && { note }) });

  it('ends the bookings, declines the requests, and sends one email per family with the line', async () => {
    const all = await made(both());
    for (const s of all.slice(0, 4)) await book(s.id, u.ana);
    await ask(all[1].id);
    const res = await cancel(all[0].id, [all[0].id, all[1].id, all[2].id], 'Track closed');
    expect([res.status, res.body]).toEqual([200, { cancelled: 3 }]);
    expect((await list(all[0].id)).map((s) => s.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'published', 'published', 'published']);
    expect(await active(all[2].id)).toEqual([]);
    expect(await active(all[3].id)).toHaveLength(1);
    expect((await db.select().from(evaluationRequests).where(eq(evaluationRequests.sessionId, all[1].id)))[0].status).toBe('declined');
    await vi.waitFor(() => expect(sender.mock.calls.map((c) => c[0])).toContain('pat@example.com'));
    const mails = (await deliver()).filter((m) => m.to === u.ana.emails[0]);
    expect(mails).toHaveLength(1);
    for (const text of ['January 12', 'January 16', 'January 19', 'Track closed']) expect(mails[0].text).toContain(text);
  });

  it('is all or nothing: a cancelled date, a started one, and an id of another repeat', async () => {
    const all = await made();
    const [other] = await made([date(0, '2027-03-02')]);
    const untouched = async () => expect((await list(all[2].id))[2].status).toBe('published');
    expect((await cancel(all[2].id, [all[2].id, other.id])).status).toBe(409);
    await untouched();
    await cancel(all[0].id, [all[0].id]);
    expect((await cancel(all[2].id, [all[0].id, all[2].id])).body.message).toContain('Jan 12, 2027 is already cancelled');
    vi.setSystemTime(new Date('2027-01-20T01:00:00Z')); // after the second
    expect((await cancel(all[2].id, [all[1].id, all[2].id])).body.message).toContain('Jan 19, 2027 has ended');
    await untouched();
    expect((await list(other.id))[0].status).toBe('published');
  });

  it('families hear nothing about drafts', async () => {
    const all = await made(tuesdays(), { publish: false });
    await editOne(all[0], { publish: true });
    for (const s of all) await book(s.id, u.ana);
    await cancel(all[0].id, all.map((s) => s.id));
    const mails = await deliver();
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toContain('January 12');
    expect(mails[0].text).not.toContain('January 19');
  });
});

describe('add dates', () => {
  const add = (id: string, dates: object[], lastDate: string, over: object = {}) => post(`/api/sessions/${id}/repeat/dates`, { dates, publish: true, lastDate, ...over });

  it('continues each weekly time, with the name and booking of the session, also after the last date was cancelled', async () => {
    const all = await made(both(), { name: 'Speed', bookingMode: 'coach_assigned', hidden: true });
    await post(`/api/sessions/${all[5].id}/cancel`, {});
    // The form numbers its rows itself: here Saturday comes first, and Thursday is new
    const res = await add(all[0].id, [date(0, '2027-02-06', { startTime: '09:00', endTime: '10:00' }), date(1, '2027-02-02'), date(2, '2027-02-04')], SAT[2]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.map((s: any) => [s.sessionDate, s.repeatSlot, s.name, s.hidden, s.repeatId])).toEqual([
      ['2027-02-02', 0, 'Speed', true, all[0].repeatId], ['2027-02-04', 2, 'Speed', true, all[0].repeatId], ['2027-02-06', 1, 'Speed', true, all[0].repeatId],
    ]);
  });

  it('makes a repeat of a single session', async () => {
    const { slot, ...single } = date(0, TUE[0]);
    const session = (await post(`/api/organizations/${org}/sessions`, { ...shared, ...single, levels: ['high_school'] })).body[0];
    expect((await add(session.id, [date(0, TUE[1])], TUE[0])).status).toBe(201);
    expect((await list(session.id)).map((s) => [s.sessionDate, s.repeatSlot, s.levels])).toEqual([[TUE[0], 0, ['high_school']], [TUE[1], 0, ['high_school']]]);
    // The form that was open before still saves
    expect((await send(u.coach, 'put', `/api/sessions/${session.id}`, formOf(session))).status).toBe(200);
  });

  it('refuses when someone added dates in between, an overlap with the repeat, and a program date', async () => {
    const all = await made();
    expect((await add(all[0].id, [date(0, '2027-02-02')], TUE[1])).body).toMatchObject({ code: 'stale' });
    expect((await add(all[0].id, [date(0, TUE[2], { startTime: '17:30', endTime: '18:30' })], TUE[2])).status).toBe(409);
    expect(await list(all[0].id)).toHaveLength(3);
    const [program] = await db.insert(trainingPrograms).values({ organizationId: org, name: 'P', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
    const { slot, ...single } = date(0, TUE[0]);
    const [row] = await db.insert(trainingSessions).values({ ...single, organizationId: org, name: 'P', levels: ['middle_school', 'high_school'], timeZone: 'America/Chicago', bookingMode: 'coach_assigned', status: 'published', programId: program.id } as any).returning();
    expect((await add(row.id, [date(0, '2027-02-02')], TUE[0])).status).toBe(409);
  });
});

describe('at the same time', () => {
  it('two coaches adding dates: the second is told to reload', async () => {
    const all = await made();
    const add = () => post(`/api/sessions/${all[0].id}/repeat/dates`, { dates: [date(0, '2027-02-02')], publish: true, lastDate: TUE[2] });
    expect((await Promise.all([add(), add()])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await list(all[0].id)).toHaveLength(4);
  });

  it('a single session made a repeat twice stays one repeat', async () => {
    const { slot, ...single } = date(0, TUE[0]);
    const session = (await post(`/api/organizations/${org}/sessions`, { ...shared, ...single })).body[0];
    const add = (d: string) => post(`/api/sessions/${session.id}/repeat/dates`, { dates: [date(0, d)], publish: true, lastDate: TUE[0] });
    expect((await Promise.all([add(TUE[1]), add(TUE[2])])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect(new Set((await db.select().from(trainingSessions).where(eq(trainingSessions.organizationId, org))).map((s) => s.repeatId)).size).toBe(1);
  });

  it('adding and changing take turns: the change covers the new date, or is asked again', async () => {
    const all = await made();
    const asked = await change(all[0].id, { spots: 9 });
    const [added, saved] = await Promise.all([
      post(`/api/sessions/${all[0].id}/repeat/dates`, { dates: [date(0, '2027-02-02')], publish: true, lastDate: TUE[2] }),
      change(all[0].id, { spots: 9, planId: asked.body.planId }),
    ]);
    expect([added.status, [200, 409].includes(saved.status)]).toEqual([201, true]);
    expect((await list(all[0].id)).map((s) => s.spots)).toEqual(saved.status === 200 ? [9, 9, 9, 4] : [4, 4, 4, 4]);
  });

  it('a cancellation and the end of a membership do not deadlock', async () => {
    const all = await made();
    for (const s of all) await book(s.id, u.ana);
    const [res] = await Promise.all([
      post(`/api/sessions/${all[0].id}/repeat/cancel`, { sessionIds: all.map((s) => s.id) }),
      db.transaction((tx) => endFutureBookings(tx, u.ana.id, 'left_organization', { organizationId: org, actorId: u.coach.id })),
    ]);
    expect(res.status).toBe(200);
    expect((await Promise.all(all.map((s) => active(s.id)))).flat()).toEqual([]);
  });
});

it(`changes ${REPEAT_DATES_MAX} dates with bookings in one go`, async () => {
  const day = (i: number) => new Date(Date.parse('2027-01-12') + i * 86_400_000).toISOString().slice(0, 10);
  const all = await made(Array.from({ length: REPEAT_DATES_MAX }, (_, i) => date(i % 14, day(i))));
  await db.insert(sessionBookings).values(all.map((s) => ({ organizationId: org, sessionId: s.id, athleteId: u.ana.id, bookedBy: u.coach.id })) as any);
  const started = performance.now();
  expect((await changed(all[0].id, { scope: 'all', name: 'Speed', locationId: location2 })).dates).toHaveLength(REPEAT_DATES_MAX);
  console.info(`${REPEAT_DATES_MAX} dates: ${Math.round(performance.now() - started)} ms`);
}, 30_000);
