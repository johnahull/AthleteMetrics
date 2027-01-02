/**
 * Integration tests: the coach answers evaluation requests (AM-FEAT-038, evaluation requests part B).
 *
 * No account and no booking before the request is marked paid. An approved request takes the place until its deadline,
 * checked by time and not by the job. Only a coach or org admin of the ROW's organization, or a site admin; everyone
 * else gets 404. No email is sent: the senders are spies.
 *
 * Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/evaluation-approval.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'https://app.example.com'; // Vite sets BASE_URL to "/"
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
import { and, asc, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  emailVerificationTokens, evaluationRequests, invitations, organizations, parentAthleteLinks, sessionAthleteSettings, sessionBookings, sessionEmailOutbox, sessionHistory,
  evaluationRefundChecks, eventRegistrations, events, measurements, parentalConsents, sessionLocations, sessionSettings, sprintFvProfiles, trainingSessions, userOrganizations, users,
  waiverRecords, wellnessResponses,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { bookAthlete } from '../../packages/api/services/session-booking-service';
import { exportAthleteSessionData } from '../../packages/api/services/athlete-session-data';
import { cleanUpEvaluationRequests } from '../../packages/api/services/evaluation-request-service';
import { sendNextSessionEmail } from '../../packages/api/services/session-email-service';
import { coppaService } from '../../packages/api/services/coppa-service';
import { EmailService, emailService } from '../../packages/api/services/email-service';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'evapp_';
const PASSWORD = 'CoachPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const HOUR = 60 * 60 * 1000;
const uid = () => crypto.randomBytes(4).toString('hex');
const slug = `evapp-${uid()}`;

let app: Express;
let hash: string;
let org: string;
let otherOrg: string;
let location: string;
const orgIds: string[] = [];
const userIds: string[] = [];
const u: Record<string, any> = {};
const cookies: Record<string, { cookie: string; at: number }> = {};
const sender = vi.spyOn(emailService, 'sendSessionEmail');
const parentInvite = vi.spyOn(emailService, 'sendParentInvitation');
const athleteInvite = vi.spyOn(emailService, 'sendInvitation');
const consentEmail = vi.spyOn(EmailService.prototype, 'sendParentalConsentRequest');
const sendConsent = (r: any, who = u.coach) => send(who, 'post', reqUrl(r, 'send-consent'), {});
const consentGiven = async (r: any) => {
  const [athlete] = await athleteOf(r);
  expect((await coppaService.confirmConsent({ consentId: athlete.parentConsentId!, aiConsentGranted: false })).success).toBe(true);
};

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
const verify = (user: any) => db.insert(emailVerificationTokens).values({ userId: user.id, email: user.emails[0], token: uid() + uid(), isUsed: true, expiresAt: new Date() });

const as = async (who: any) => {
  // A login ends after some hours, and the tests move the clock
  if (Math.abs(Date.now() - (cookies[who.id]?.at ?? 0)) > HOUR) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = { cookie: res.headers['set-cookie'][0] as string, at: Date.now() };
  }
  return cookies[who.id].cookie;
};
const send = async (who: any, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => request(app)[method](url).set('Cookie', await as(who)).send(body);

/** Default: tomorrow, 17:00 to 18:05 in Chicago (starts 32 hours from now) */
const mkSlot = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Evaluation', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:05',
    timeZone: 'America/Chicago', spots: 1, bookingMode: 'request', status: 'published', ...over,
  } as any).returning())[0];
const FAR = { sessionDate: '2027-01-20' };
/** A confirmed request, straight into the table */
const ask = async (slot: any, over: Record<string, unknown> = {}) =>
  (await db.insert(evaluationRequests).values({
    organizationId: slot.organizationId, sessionId: slot.id, status: 'requested', confirmedAt: new Date(), createdAt: new Date(), parentFirstName: 'Pat', parentLastName: 'Lee',
    contactEmail: 'pat@example.com', contactPhone: '512-555-0100', athleteFirstName: 'Sam', athleteLastName: `Eval${uid()}`, birthDate: '2011-03-01', sport: 'Soccer',
    injuryAnswer: 'yes', confirmTokenHash: uid() + uid(), ...over,
  } as any).returning())[0];
const UNDER_13 = { birthDate: '2016-03-01' };
const ADULT = { birthDate: '1995-03-01', parentFirstName: null, parentLastName: null };

const reqUrl = (r: any, action: string) => `/api/evaluation-requests/${r.id}/${action}`;
const approve = (r: any, who = u.coach) => send(who, 'post', reqUrl(r, 'approve'), {});
const decline = (r: any, who = u.coach) => send(who, 'post', reqUrl(r, 'decline'), {});
const complete = (r: any, over: object = {}, who = u.coach) => send(who, 'post', reqUrl(r, 'complete'), { payment: 'paid', athleteId: null, ...over });
const bookNow = (r: any, who = u.coach, body: object = {}) => send(who, 'post', reqUrl(r, 'book'), body);
const list = async (who = u.coach, organizationId = org) => send(who, 'get', `/api/organizations/${organizationId}/evaluation-requests`);
const shown = async (r: any, who = u.coach) => (await list(who)).body.requests.find((x: any) => x.id === r.id);
/** A request the coach has just approved; the emails about it are gone */
const approved = async (slot: any, over: Record<string, unknown> = {}) => {
  const r = await ask(slot, over);
  const res = await approve(r);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await vi.waitFor(() => expect(sender).toHaveBeenCalled());
  sender.mockClear();
  return r;
};
const row = async (r: any) => (await db.select().from(evaluationRequests).where(eq(evaluationRequests.id, r.id)))[0];
const athleteOf = async (r: any) => (await db.select().from(users).where(eq(users.lastName, r.athleteLastName)));
const bookings = (slot: any) => db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, slot.id)).orderBy(asc(sessionBookings.bookedAt));
const availability = async (slot: any) =>
  (await request(app).get(`/api/public/schedules/${slug}`)).body.sessions.find((s: any) => s.id === slot.id)?.availability;
const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));
const settings = (values: object) => db.update(sessionSettings).set(values).where(eq(sessionSettings.organizationId, org));
const mails = () => sender.mock.calls.map(([to, { subject, lines }]) => ({
  to, subject, text: lines.map((l) => (typeof l === 'string' ? l : `[${l.label}]`)).join('\n'),
  links: Object.fromEntries(lines.flatMap((l) => (typeof l === 'string' ? [] : [[l.label, l.url]]))),
}));
const sent = (n: number) => vi.waitFor(() => expect(sender).toHaveBeenCalledTimes(n), { timeout: 5000 });
const sendQueued = async () => { while (await sendNextSessionEmail()); };

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  hash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  app = express();
  app.use(express.json());
  await registerRoutes(app);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  otherOrg = await mkOrg('a_other'); // first by name, so it sets the session role
  org = await mkOrg('b_org');
  u.coach = await mkUser('coach');
  await join(u.coach.id, otherOrg, 'athlete');
  await join(u.coach.id, org, 'coach');
  u.admin = await mkUser('admin');
  await join(u.admin.id, org, 'org_admin');
  u.otherCoach = await mkUser('othercoach');
  await join(u.otherCoach.id, otherOrg, 'coach');
  await join(u.otherCoach.id, org, 'athlete');
  u.site = await mkUser('site', { isSiteAdmin: true });
  await verify(u.coach);
  for (const who of [u.coach, u.admin, u.otherCoach, u.site]) await as(who);
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  for (const spy of [sender, parentInvite, athleteInvite, consentEmail]) spy.mockReset().mockResolvedValue(true);
  for (const table of [evaluationRefundChecks, evaluationRequests, sessionEmailOutbox, sessionBookings, sessionHistory, sessionAthleteSettings, waiverRecords, trainingSessions, sessionLocations, sessionSettings, invitations]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  await db.insert(sessionSettings).values([org, otherOrg].map((organizationId) => ({
    organizationId, sessionsEnabled: true, timeZone: 'America/Chicago', ...(organizationId === org && {
      publicPageEnabled: true, publicSlug: slug, messageAfterApproval: 'You are in.\nPay to keep the time.', paymentUrl: 'https://pay.example.com/1', waiverUrl: 'https://waiver.example.com/1',
    }),
  })));
  location = (await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Austin', address: '1 Track Rd' }).returning())[0].id;
});

afterAll(async () => {
  vi.useRealTimers();
  // The accounts made by "mark paid" have a username of their own
  const made = await db.select({ id: users.id }).from(users).where(like(users.lastName, 'Eval%'));
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds: [...userIds, ...made.map((m) => m.id)], orgIds });
});

describe('who may answer', () => {
  const everything = async (who: any, r: any) => [await list(who), await approve(r, who), await decline(r, who), await complete(r, {}, who), await bookNow(r, who)];

  it('404 for everyone but a coach or admin of the organization of the request, and while Sessions is off', async () => {
    const r = await ask(await mkSlot());
    for (const res of await everything(u.otherCoach, r)) expect([res.status, res.body]).toEqual([404, { message: 'Not found' }]);
    await settings({ sessionsEnabled: false });
    for (const res of await everything(u.coach, r)) expect(res.status).toBe(404);
    await settings({ sessionsEnabled: true });
    expect((await request(app).get(`/api/organizations/${org}/evaluation-requests`)).status).toBe(401);
    for (const id of ['nope', crypto.randomUUID()]) expect((await approve({ id })).status).toBe(404);
    expect((await row(r)).status).toBe('requested');
  });

  it('a coach whose first organization has them as an athlete, an org admin and a site admin can', async () => {
    for (const who of [u.coach, u.admin, u.site]) expect((await approve(await ask(await mkSlot()), who)).status).toBe(200);
  });

  it('the injury answer is only for the coaches and admins of the organization, not for a site admin', async () => {
    const r = await ask(await mkSlot());
    expect((await shown(r)).injuryAnswer).toBe('yes');
    expect((await shown(r, u.admin)).injuryAnswer).toBe('yes');
    expect((await shown(r, u.site)).injuryAnswer).toBeNull();
  });
});

describe('the list', () => {
  it('has the confirmed requests of this organization, by session, and nothing of an unconfirmed one', async () => {
    const [late, early] = [await mkSlot(FAR), await mkSlot()];
    const [a, b] = [await ask(late), await ask(early)];
    await ask(early, { status: 'unconfirmed', confirmedAt: null, athleteFirstName: 'Nobody' });
    const elsewhere = await db.insert(sessionLocations).values({ organizationId: otherOrg, publicArea: 'Dallas', address: 'x' }).returning();
    await ask(await mkSlot({ organizationId: otherOrg, locationId: elsewhere[0].id }));
    const res = await list();
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.requests.map((r: any) => r.id)).toEqual([b.id, a.id]);
    expect(res.body.requests[0]).toEqual({
      id: b.id, sessionId: early.id, sessionName: 'Evaluation', sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:05', timeZone: 'America/Chicago',
      status: 'requested', confirmedAt: new Date(NOW).toISOString(), holdUntil: null, payment: null, athleteId: null, consent: null,
      athleteName: `Sam ${b.athleteLastName}`, birthDate: '2011-03-01', sport: 'Soccer', parentName: 'Pat Lee', contactEmail: 'pat@example.com', contactPhone: '512-555-0100',
      injuryAnswer: 'yes', matches: [],
    });
  });

  it('suggests members who look like the same athlete, never a sibling or someone of another organization', async () => {
    const lastName = `Eval${uid()}`;
    const base = { firstName: 'Sam', lastName, fullName: `Sam ${lastName}`, birthDate: '2011-03-01', parentEmail: null };
    const member = async (extra: object, organizationId = org) => { const x = await mkUser('match', { ...base, ...extra }); await join(x.id, organizationId, 'athlete'); return x.id; };
    const same = await member({ birthDate: null, firstName: 'sam' });
    const nickname = await member({ firstName: 'Samuel' });
    const byEmail = await member({ lastName: 'Other', birthDate: null, parentEmail: 'Pat@example.com' });
    await member({ firstName: 'Kim', birthDate: '2009-01-01', parentEmail: 'pat@example.com' });
    await member({ lastName: 'Different', birthDate: null });
    await member({}, otherOrg);
    const r = await ask(await mkSlot(), { athleteLastName: lastName });
    expect((await shown(r)).matches.map((m: any) => m.athleteId).sort()).toEqual([same, nickname, byEmail].sort());
  });

  it('the coach sees on the session how many families wait', async () => {
    const slot = await mkSlot(FAR);
    await ask(slot);
    await ask(slot, { status: 'unconfirmed', confirmedAt: null });
    await ask(slot, { status: 'declined', closedAt: new Date() });
    const count = async () => (await send(u.coach, 'get', `/api/sessions/${slot.id}`)).body.waitingRequests;
    expect(await count()).toBe(1);
    await ask(slot, { status: 'awaiting_payment', holdUntil: new Date(Date.now() + HOUR) });
    expect(await count()).toBe(2);
    later(HOUR);
    expect(await count()).toBe(1);
  });
});

describe('the email about a new request', () => {
  const confirmNew = async (slot: any) => {
    const token = crypto.randomBytes(32).toString('hex');
    await ask(slot, { status: 'unconfirmed', confirmedAt: null, confirmTokenHash: crypto.createHash('sha256').update(token).digest('hex') });
    const confirm = () => request(app).post('/api/public/evaluation-requests/confirm').send({ token });
    expect((await confirm()).status).toBe(200);
    return confirm;
  };

  it('goes once to the coaches with a verified address, without the athlete, the family or the injury answer', async () => {
    const again = await confirmNew(await mkSlot());
    await again();
    await sent(2); // the family and one coach: the admin has not verified the address
    const mail = mails().find((m) => m.to === u.coach.emails[0])!;
    expect(mail.text).toContain('Tuesday, January 5, 5:00 PM to 6:05 PM (Central Time)');
    expect(mail.links['See the requests']).toBe('https://app.example.com/sessions/requests');
    expect(JSON.stringify(mail)).not.toMatch(/Sam|Eval[0-9a-f]{8}|Pat|pat@|injur|Soccer|2011/i);
    expect(mails().map((m) => m.to)).not.toContain(u.admin.emails[0]);
  });
});

describe('approve', () => {
  it('takes the place, makes no account and no booking, and emails the message, the links and the deadline', async () => {
    const before = (await db.select({ id: users.id }).from(users)).length;
    const slot = await mkSlot(FAR);
    const r = await ask(slot);
    expect(await availability(slot)).toBe('request');
    expect((await approve(r)).status).toBe(200);
    expect(await row(r)).toMatchObject({ status: 'awaiting_payment', holdUntil: new Date(Date.parse(NOW) + 72 * HOUR), athleteId: null, closedAt: null });
    expect(await availability(slot)).toBe('unavailable');
    expect((await db.select({ id: users.id }).from(users)).length).toBe(before);
    expect(await bookings(slot)).toEqual([]);
    await sent(1);
    const [mail] = mails();
    expect(mail.to).toBe('pat@example.com');
    expect(mail.text).toContain('You are in.\nPay to keep the time.');
    expect(mail.text).toContain('Thursday, January 7 at 9:00 AM Central Time');
    expect(mail.links).toEqual({ 'Pay for the evaluation': 'https://pay.example.com/1', 'Sign the waiver': 'https://waiver.example.com/1' });
    expect(JSON.stringify(mail)).not.toMatch(/Sam|injur|Track Rd/i);
    const history = await db.select().from(sessionHistory).where(eq(sessionHistory.sessionId, slot.id));
    expect(history).toMatchObject([{ entityType: 'session', action: 'request_approved', actorId: u.coach.id, newValues: { requestId: r.id } }]);
  });

  it('holds the place for the hours the organization chose, and tells the coach how many; parental consent keeps its 72', async () => {
    await settings({ evaluationHoldHours: 24 });
    const r = await ask(await mkSlot(FAR), UNDER_13);
    expect((await list()).body.holdHours).toBe(24);
    expect((await approve(r)).status).toBe(200);
    expect((await row(r)).holdUntil).toEqual(new Date(Date.parse(NOW) + 24 * HOUR));
    await sent(1);
    expect(mails()[0].text).toContain('Tuesday, January 5 at 9:00 AM Central Time');
    await settings({ evaluationHoldHours: 168 }); // only for later approvals
    expect((await row(r)).holdUntil).toEqual(new Date(Date.parse(NOW) + 24 * HOUR));
    expect((await complete(r)).body.status).toBe('awaiting_consent');
    expect((await row(r)).holdUntil).toEqual(new Date(Date.now() + 72 * HOUR));
  });

  it('never holds the place past the start of the session', async () => {
    const slot = await mkSlot();
    const r = await approved(slot);
    expect((await row(r)).holdUntil).toEqual(slot.startsAt);
  });

  it('declines the other requests for the slot and sends those families to the public page', async () => {
    const slot = await mkSlot();
    const [chosen, other, elsewhere] = [await ask(slot), await ask(slot, { contactEmail: 'two@example.com' }), await ask(await mkSlot({ startTime: '19:00', endTime: '20:05' }))];
    expect((await approve(chosen)).status).toBe(200);
    await sent(2);
    expect([(await row(chosen)).status, (await row(other)).status, (await row(elsewhere)).status]).toEqual(['awaiting_payment', 'declined', 'requested']);
    const mail = mails().find((m) => m.to === 'two@example.com')!;
    expect(mail.links['See other times']).toBe(`https://app.example.com/schedule/${slug}`);
    expect(JSON.stringify(mail)).not.toMatch(/Sam|pay\.example/);
  });

  it('with two spots the others are declined once both are taken', async () => {
    const slot = await mkSlot({ spots: 2 });
    const [a, b, c] = [await ask(slot), await ask(slot), await ask(slot)];
    await approve(a);
    expect((await row(c)).status).toBe('requested');
    await approve(b);
    expect((await row(c)).status).toBe('declined');
    await sent(3); // so none arrives in the next test
  });

  it('two approvals of one slot at once: one wins', async () => {
    const slot = await mkSlot();
    const both = [await ask(slot), await ask(slot, { contactEmail: 'two@example.com' })];
    expect((await Promise.all(both.map((r) => approve(r)))).map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Promise.all(both.map(row))).map((r) => r.status).sort()).toEqual(['awaiting_payment', 'declined']);
    await sent(2);
  });

  it('refuses a slot that a coach filled, one that started, and a request that was answered', async () => {
    const slot = await mkSlot();
    const r = await ask(slot);
    await db.insert(sessionBookings).values({ organizationId: org, sessionId: slot.id, athleteId: u.coach.id });
    expect((await approve(r)).body.code).toBe('full');
    await db.delete(sessionBookings).where(eq(sessionBookings.sessionId, slot.id));
    expect((await approve(r)).status).toBe(200);
    expect([(await approve(r)).status, (await approve(r)).body.code]).toEqual([409, 'answered']);
    const started = await ask(await mkSlot());
    later(33 * HOUR);
    expect((await approve(started)).body.code).toBe('answered');
  });

  it('works without a message, payment link or waiver link', async () => {
    await settings({ messageAfterApproval: null, paymentUrl: null, waiverUrl: null });
    await approve(await ask(await mkSlot()));
    await sent(1);
    expect(mails()[0].links).toEqual({});
  });
});

describe('the place is taken everywhere until the deadline, by time and not by the job', () => {
  it('on the public page, for a family, for a coach who adds an athlete, for a new request and for another approval', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot);
    const [waiting] = [await ask(slot, { contactEmail: 'two@example.com' })];
    const seen = async () => (await send(u.kid, 'get', '/api/my/session-schedule')).body.sessions?.find((s: any) => s.id === slot.id)?.availability;
    const add = () => db.transaction((tx) => bookAthlete(tx, { sessionId: slot.id, athleteId: u.kid.id, actor: { type: 'coach', id: u.coach.id } }));
    const submit = () => request(app).post('/api/public/evaluation-requests').send({
      sessionId: slot.id, relation: 'parent', parentFirstName: 'A', parentLastName: 'B', contactEmail: `n${uid()}@example.com`, contactPhone: '512-555-0100',
      athleteFirstName: 'C', athleteLastName: 'D', birthDate: '2012-03-01', sport: 'Soccer', injuryAnswer: 'no',
    });
    u.kid = await mkUser('kid', { birthDate: '2011-05-01', parentEmail: 'x@example.com' });
    await join(u.kid.id, org, 'athlete');

    later(72 * HOUR - 1000);
    expect([await availability(slot), await seen()]).toEqual(['unavailable', 'unavailable']);
    await expect(add()).rejects.toMatchObject({ code: 'needs_confirmation', details: { warnings: ['over_capacity'] } });
    expect((await submit()).body.code).toBe('unavailable');
    expect((await approve(waiting)).body.code).toBe('full');

    later(1000);
    expect([await availability(slot), await seen()]).toEqual(['request', 'request']);
    expect((await submit()).status).toBe(202);
    expect((await shown(r)).status).toBe('awaiting_payment');
    expect((await approve(waiting)).status).toBe(200);
    expect((await complete(r)).body.code).toBe('full');
    expect(await athleteOf(r)).toEqual([]);
    await sent(2); // the confirm link of the new request, and the approval
  });
});

describe('decline', () => {
  it('closes the request, frees an approved place, and emails the family', async () => {
    const slot = await mkSlot();
    const r = await approved(slot);
    expect((await decline(r)).status).toBe(200);
    expect(await row(r)).toMatchObject({ status: 'declined', closedAt: expect.any(Date), holdUntil: null });
    expect(await availability(slot)).toBe('request');
    await sent(1);
    expect(mails()[0]).toMatchObject({ to: 'pat@example.com', links: { 'See other times': `https://app.example.com/schedule/${slug}` } });
    expect((await decline(r)).body.code).toBe('answered');
  });
});

describe('mark paid', () => {
  it('makes a paused athlete with the parent email and link, books, and invites the parent after that', async () => {
    const slot = await mkSlot();
    const r = await approved(slot);
    const res = await complete(r);
    expect([res.status, res.body]).toEqual([200, { status: 'booked', emailed: true }]);
    const [athlete, ...more] = await athleteOf(r);
    expect(more).toEqual([]);
    expect(athlete).toMatchObject({
      firstName: 'Sam', birthDate: '2011-03-01', birthYear: 2011, parentEmail: 'pat@example.com', isMinor: true, coppaStatus: 'not_applicable', isActive: false, password: 'INVITATION_PENDING', sports: ['Soccer'],
    });
    expect(athlete.emails).toEqual([expect.stringMatching(/@temp\.local$/)]);
    expect(await db.select().from(userOrganizations).where(eq(userOrganizations.userId, athlete.id))).toMatchObject([{ organizationId: org, role: 'athlete' }]);
    expect(await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, athlete.id)))
      .toMatchObject([{ parentEmail: 'pat@example.com', parentUserId: null, organizationId: org, isActive: true }]);
    expect(await db.select().from(sessionAthleteSettings).where(eq(sessionAthleteSettings.athleteId, athlete.id))).toMatchObject([{ pausedAt: expect.any(Date), pausedBy: u.coach.id }]);
    expect(await bookings(slot)).toMatchObject([{ athleteId: athlete.id, status: 'active', bookedBy: u.coach.id, overrides: ['paused'], reply: 'yes', replyStartsAt: slot.startsAt }]);
    expect(await row(r)).toMatchObject({ status: 'booked', payment: 'paid', athleteId: athlete.id, holdUntil: null });

    const [invitation, ...others] = await db.select().from(invitations).where(eq(invitations.organizationId, org));
    expect(others).toEqual([]);
    expect(invitation).toMatchObject({ email: 'pat@example.com', role: 'parent', playerId: athlete.id, invitedBy: u.coach.id, emailSent: true });
    expect(parentInvite).toHaveBeenCalledTimes(1);
    expect(parentInvite.mock.calls[0]).toEqual(['pat@example.com', expect.objectContaining({ parentName: 'Pat Lee', invitationLink: expect.stringMatching(/^https:\/\/app\.example\.com\/accept-invitation\?token=[0-9a-f-]{36}$/) })]);
    expect(parentInvite.mock.calls[0][1].invitationLink).not.toContain(invitation.token); // stored as a hash
  });

  it('the booking email with time and place reaches the family: the confirmed request proves the address', async () => {
    await complete(await approved(await mkSlot()));
    await sendQueued();
    expect(mails()).toMatchObject([{ to: 'pat@example.com', subject: expect.stringContaining('Signed up') }]);
    expect(mails()[0].text).toContain('1 Track Rd');
    expect(mails()[0].links['Sign the waiver']).toBe('https://waiver.example.com/1');
  });

  it('the proof counts for this athlete and this address only', async () => {
    const r = await approved(await mkSlot());
    await complete(r);
    const [athlete] = await athleteOf(r);
    await db.update(users).set({ parentEmail: 'someone-else@example.com' }).where(eq(users.id, athlete.id));
    await sendQueued();
    expect(sender).not.toHaveBeenCalled();
  });

  it('a data export has the earlier requests of the same family, and never one from an address that only the profile claims', async () => {
    const own = async (over: Record<string, unknown>) => {
      const r = await approved(await mkSlot(over.parentFirstName === null ? { levels: ['adult'] } : {}), over);
      await complete(r);
      return (await row(r)).athleteId!;
    };
    const exported = async (id: string) => (await exportAthleteSessionData([id])).evaluationRequests.map((r) => r.id).sort();
    const earlier = await ask(await mkSlot(), { status: 'declined', closedAt: new Date() });
    const child = await own({});
    expect(await exported(child)).toEqual([earlier.id, (await db.select().from(evaluationRequests).where(eq(evaluationRequests.athleteId, child)))[0].id].sort());

    const stranger = await ask(await mkSlot(), { contactEmail: 'stranger@example.com', ...ADULT, status: 'declined', closedAt: new Date() });
    const adult = await own({ ...ADULT, contactEmail: 'me@example.com' });
    await db.update(users).set({ emails: ['me@example.com', 'stranger@example.com'], parentEmail: 'stranger@example.com' }).where(eq(users.id, adult));
    expect(await exported(adult)).not.toContain(stranger.id);
    expect(await exported(adult)).toHaveLength(1);
  });

  it('an adult gets the account and the invitation themself', async () => {
    const r = await approved(await mkSlot({ levels: ['adult'] }), ADULT);
    expect((await complete(r, { payment: 'waived' })).body).toEqual({ status: 'booked', emailed: true });
    const [athlete] = await athleteOf(r);
    expect(athlete).toMatchObject({ emails: ['pat@example.com'], parentEmail: null, isMinor: false, phoneNumbers: ['512-555-0100'] });
    expect(await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, athlete.id))).toEqual([]);
    expect(await db.select().from(invitations).where(eq(invitations.organizationId, org))).toMatchObject([{ role: 'athlete', playerId: athlete.id, email: 'pat@example.com' }]);
    expect(athleteInvite).toHaveBeenCalledTimes(1);
    expect(parentInvite).not.toHaveBeenCalled();
    expect((await row(r)).payment).toBe('waived');
    await sendQueued();
    expect(mails()).toMatchObject([{ to: 'pat@example.com', subject: expect.stringContaining('Signed up') }]);
  });

  it('the new athlete is paused, so approval does not open training', async () => {
    const r = await approved(await mkSlot());
    await complete(r);
    const [athlete] = await athleteOf(r);
    const training = await mkSlot({ bookingMode: 'open', spots: 5, name: 'Training' });
    await expect(db.transaction((tx) => bookAthlete(tx, { sessionId: training.id, athleteId: athlete.id, actor: { type: 'family', id: athlete.id } }))).rejects.toMatchObject({ code: 'contact_coach' });
  });

  it('writes nothing when a step fails, and sends nothing', async () => {
    const r = await approved(await mkSlot());
    const failing = vi.spyOn(storage, 'addUserToOrganization').mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await complete(r)).status).toBe(500);
    failing.mockRestore();
    expect(await athleteOf(r)).toEqual([]);
    expect(await row(r)).toMatchObject({ status: 'awaiting_payment', payment: null, athleteId: null });
    expect(parentInvite).not.toHaveBeenCalled();
    expect((await complete(r)).status).toBe(200);
  });

  it('pressed twice at once: one athlete, one booking', async () => {
    const slot = await mkSlot();
    const r = await approved(slot);
    expect((await Promise.all([complete(r), complete(r)])).map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await athleteOf(r)).toHaveLength(1);
    expect(await bookings(slot)).toHaveLength(1);
  });

  it('booked stays booked when the invitation email fails, and says so', async () => {
    parentInvite.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const r = await approved(await mkSlot());
    expect((await complete(r)).body).toEqual({ status: 'booked', emailed: false });
    expect((await row(r)).status).toBe('booked');
  });

  it('refuses a request that is not approved, and bad input', async () => {
    const r = await ask(await mkSlot());
    expect((await complete(r)).body.code).toBe('answered');
    for (const body of [{ payment: 'stripe' }, { athleteId: 'x' }, { athleteId: undefined }, { extra: 1 }]) expect((await complete(r, body)).status).toBe(400);
  });
});

describe('an existing athlete, chosen by the coach', () => {
  const existing = async (extra: object = {}) => {
    const athlete = await mkUser('existing', { birthDate: '2011-03-01', parentEmail: 'real-parent@example.com', ...extra });
    await join(athlete.id, org, 'athlete');
    return athlete;
  };

  it('is only booked: no new account, invitation, link or change to the profile', async () => {
    const athlete = await existing();
    const slot = await mkSlot();
    const r = await approved(slot, { contactEmail: 'stranger@example.com' });
    const before = (await db.select({ id: users.id }).from(users)).length;
    const res = await complete(r, { athleteId: athlete.id });
    expect([res.status, res.body]).toEqual([200, { status: 'booked', emailed: null }]);
    expect((await db.select().from(users).where(eq(users.id, athlete.id)))[0]).toEqual(athlete);
    expect((await db.select({ id: users.id }).from(users)).length).toBe(before);
    expect(await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, athlete.id))).toEqual([]);
    expect(await db.select().from(invitations).where(eq(invitations.organizationId, org))).toEqual([]);
    expect(await db.select().from(sessionAthleteSettings).where(eq(sessionAthleteSettings.athleteId, athlete.id))).toEqual([]);
    expect(await bookings(slot)).toMatchObject([{ athleteId: athlete.id, overrides: [] }]);
    await sendQueued();
    expect(sender).not.toHaveBeenCalled(); // the address of the request proves nothing about the parent on file
  });

  it('asks the coach about a pause first, and refuses someone of another organization or without consent; another level needs a confirmation', async () => {
    const paused = await existing();
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: paused.id, pausedAt: new Date() });
    const r = await approved(await mkSlot());
    const warned = await complete(r, { athleteId: paused.id });
    expect([warned.status, warned.body.code, warned.body.warnings]).toEqual([409, 'needs_confirmation', ['paused']]);
    expect(await row(r)).toMatchObject({ status: 'awaiting_payment', athleteId: null });
    const outsider = await mkUser('outsider', { birthDate: '2011-03-01' });
    expect((await complete(r, { athleteId: outsider.id })).status).toBe(404);
    expect((await complete(r, { athleteId: (await existing({ birthDate: '1990-01-01' })).id })).body).toMatchObject({ code: 'needs_confirmation', warnings: ['wrong_level'] });
    expect((await complete(r, { athleteId: (await existing(UNDER_13)).id })).body.code).toBe('needs_consent');
    expect(consentEmail).not.toHaveBeenCalled();
    expect((await complete(r, { athleteId: paused.id, accept: ['paused'] })).body.status).toBe('booked');
  });
});

describe('under 13', () => {
  it('waits for parental consent, then one click books and invites the parent', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot, UNDER_13);
    later(HOUR);
    const paidAt = Date.now();
    expect((await complete(r)).body).toEqual({ status: 'awaiting_consent', emailed: true });
    const [athlete] = await athleteOf(r);
    expect(athlete).toMatchObject({ coppaStatus: 'pending_consent', isMinor: true, parentEmail: 'pat@example.com' });
    expect(consentEmail).toHaveBeenCalledTimes(1);
    expect(parentInvite).not.toHaveBeenCalled();
    expect(await bookings(slot)).toEqual([]);
    expect(await row(r)).toMatchObject({ status: 'awaiting_consent', payment: 'paid', athleteId: athlete.id, holdUntil: new Date(paidAt + 72 * HOUR) });
    expect(await availability(slot)).toBe('unavailable');
    expect((await shown(r)).consent).toBe('waiting');

    const early = await bookNow(r);
    expect([early.status, early.body.code]).toEqual([409, 'needs_consent']);
    expect((await row(r)).status).toBe('awaiting_consent');
    expect(await bookings(slot)).toEqual([]);

    await consentGiven(r);
    expect((await shown(r)).consent).toBe('confirmed');
    expect((await bookNow(r)).body).toEqual({ status: 'booked', emailed: true });
    expect(await bookings(slot)).toMatchObject([{ athleteId: athlete.id, status: 'active' }]);
    expect(await row(r)).toMatchObject({ status: 'booked', holdUntil: null });
    expect(await db.select().from(invitations).where(eq(invitations.organizationId, org))).toMatchObject([{ role: 'parent', playerId: athlete.id }]);
    expect((await bookNow(r)).body.code).toBe('answered');
  });

  it('says when the parent refused, and the place is free after 72 hours', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot, UNDER_13);
    await complete(r);
    const [athlete] = await athleteOf(r);
    await coppaService.denyConsent(athlete.parentConsentId!);
    expect((await shown(r)).consent).toBe('refused');
    expect((await bookNow(r)).body.code).toBe('needs_consent');
    later(72 * HOUR);
    expect(await availability(slot)).toBe('request');
    expect((await bookNow(r)).body.code).toBe('needs_consent');
    await cleanUpEvaluationRequests();
    expect(await row(r)).toBeUndefined(); // with the account, see the cleanup job
  });

  it('tells the coach when the consent email did not go out, and sends it again when asked', async () => {
    consentEmail.mockResolvedValue(false);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await approved(await mkSlot(), UNDER_13);
    const again = (who = u.coach) => sendConsent(r, who);
    expect((await again()).body.code).toBe('answered');
    expect((await complete(r)).body).toEqual({ status: 'awaiting_consent', emailed: false });
    errors.mockRestore();
    consentEmail.mockClear().mockResolvedValue(true);
    expect((await again(u.otherCoach)).status).toBe(404);
    expect(consentEmail).not.toHaveBeenCalled();
    const { holdUntil } = await row(r);
    expect((await again()).body).toEqual({ status: 'awaiting_consent', emailed: true });
    expect(consentEmail.mock.calls.map(([to]) => to)).toEqual(['pat@example.com']);
    expect((await row(r)).holdUntil).toEqual(holdUntil);
    const [athlete] = await athleteOf(r);
    await coppaService.denyConsent(athlete.parentConsentId!);
    expect((await again()).body.code).toBe('consent_answered'); // a refusal is an answer
    expect(consentEmail).toHaveBeenCalledTimes(1);
  });

  it('sends it again only 10 minutes after the last one, also when pressed twice at once', async () => {
    const r = await approved(await mkSlot(), UNDER_13);
    await complete(r);
    later(10 * 60 * 1000 - 1000);
    const early = await sendConsent(r);
    expect([early.status, early.body.code]).toEqual([409, 'too_soon']);
    later(1000);
    expect((await Promise.all([sendConsent(r), sendConsent(r)])).map((x) => x.status).sort()).toEqual([200, 409]);
    expect(consentEmail).toHaveBeenCalledTimes(2);
  });

  it('never sends it to another address than the parent email on file now', async () => {
    const r = await approved(await mkSlot(), UNDER_13);
    await complete(r);
    const [{ id, parentConsentId }] = await athleteOf(r);
    await db.update(users).set({ parentEmail: 'corrected@example.com' }).where(eq(users.id, id));
    later(HOUR);
    expect((await sendConsent(r)).body.code).toBe('other_parent_email');
    expect((await athleteOf(r))[0]).toMatchObject({ parentEmail: 'corrected@example.com', parentConsentId });
    expect(consentEmail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['confirms', 'consented', (id: string) => coppaService.confirmConsent({ consentId: id, aiConsentGranted: false })],
    ['refuses', 'consent_revoked', (id: string) => coppaService.denyConsent(id)],
  ] as const)('a parent who %s while the email is sent again keeps that answer', async (_, coppaStatus, answer) => {
    const r = await approved(await mkSlot(), UNDER_13);
    await complete(r);
    const consentId = (await athleteOf(r))[0].parentConsentId!;
    later(HOUR);
    // The answer arrives after the coach's request was checked and before the new consent is stored
    const initiate = coppaService.initiateConsent.bind(coppaService);
    const slow = vi.spyOn(coppaService, 'initiateConsent').mockImplementationOnce(async (params) => {
      expect((await answer(consentId)).success).toBe(true);
      return initiate(params);
    });
    const res = await sendConsent(r);
    slow.mockRestore();
    expect([res.status, res.body.code]).toEqual([409, 'consent_answered']);
    const [athlete] = await athleteOf(r);
    expect(athlete).toMatchObject({ coppaStatus, parentConsentId: consentId });
    expect((await db.select().from(parentalConsents).where(eq(parentalConsents.athleteUserId, athlete.id))).map((c) => c.id)).toEqual([consentId]);
    expect(consentEmail).toHaveBeenCalledTimes(1);
  });

  it('sending it again is rate limited like the other consent emails', async () => {
    const env = { NODE_ENV: process.env.NODE_ENV, BYPASS_GENERAL_RATE_LIMIT: process.env.BYPASS_GENERAL_RATE_LIMIT };
    const r = await approved(await mkSlot(), UNDER_13);
    const cookie = await as(u.coach);
    app.set('trust proxy', 1);
    Object.assign(process.env, { NODE_ENV: 'development', BYPASS_GENERAL_RATE_LIMIT: 'false' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await request(app).post(reqUrl(r, 'send-consent')).set('Cookie', cookie).set('X-Forwarded-For', '203.0.113.9').send({})).status);
      expect(codes).toEqual([409, 409, 409, 409, 409, 429]);
    } finally {
      Object.assign(process.env, env);
      app.set('trust proxy', false);
    }
  });
});

describe('after the 72 hours, while the place is free and the session has not started', () => {
  it('a family that paid can still be booked', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot);
    later(73 * HOUR);
    await cleanUpEvaluationRequests();
    expect((await complete(r)).body).toEqual({ status: 'booked', emailed: true });
    expect(await bookings(slot)).toHaveLength(1);
  });

  it('a member too, but never over capacity', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot);
    later(73 * HOUR);
    const [first, second] = [await mkUser('late', { birthDate: '2011-03-01', parentEmail: 'x@example.com' }), await mkUser('late2', { birthDate: '2011-03-01', parentEmail: 'x@example.com' })];
    for (const x of [first, second]) await join(x.id, org, 'athlete');
    await db.insert(sessionBookings).values({ organizationId: org, sessionId: slot.id, athleteId: second.id });
    expect((await complete(r, { athleteId: first.id })).body.code).toBe('full');
    expect(await row(r)).toMatchObject({ status: 'awaiting_payment', payment: null });
    await db.delete(sessionBookings).where(eq(sessionBookings.sessionId, slot.id));
    expect((await complete(r, { athleteId: first.id })).body.status).toBe('booked');
  });

  it('two late families for one place at once: one wins', async () => {
    const slot = await mkSlot(FAR);
    const a = await approved(slot);
    later(73 * HOUR);
    const b = await approved(slot, { contactEmail: 'two@example.com' });
    later(73 * HOUR);
    expect((await Promise.all([complete(a), complete(b)])).map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await bookings(slot)).toHaveLength(1);
  });

  it('under 13: paying late holds the place again, and late consent still books', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot, UNDER_13);
    later(73 * HOUR);
    expect((await complete(r)).body.status).toBe('awaiting_consent');
    expect(await availability(slot)).toBe('unavailable');
    later(73 * HOUR);
    await cleanUpEvaluationRequests();
    expect(await availability(slot)).toBe('request');
    await consentGiven(r);
    expect((await shown(r)).consent).toBe('confirmed');
    expect((await bookNow(r)).body.status).toBe('booked');
  });

  describe('when the coach made it another level in the meantime', () => {
    const makeAdult = async (slot: any) => {
      const { name, focus, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt } = (await send(u.coach, 'get', `/api/sessions/${slot.id}`)).body;
      const res = await send(u.coach, 'put', `/api/sessions/${slot.id}`, { name, focus, levels: ['adult'], locationId: location, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, publish: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    const asked = (res: any) => expect([res.status, res.body.code, res.body.warnings]).toEqual([409, 'needs_confirmation', expect.arrayContaining(['wrong_level'])]);

    it('marking it paid asks about the level first, writes nothing, and books once the coach accepts', async () => {
      const slot = await mkSlot(FAR);
      const r = await approved(slot);
      later(73 * HOUR);
      await makeAdult(slot);
      asked(await complete(r));
      expect([await athleteOf(r), await bookings(slot)]).toEqual([[], []]);
      expect(await row(r)).toMatchObject({ status: 'awaiting_payment', payment: null });
      expect(parentInvite).not.toHaveBeenCalled();
      expect((await complete(r, { accept: ['wrong_level'] })).body).toEqual({ status: 'booked', emailed: true });
      expect((await bookings(slot))[0].overrides).toContain('wrong_level');
    });

    it('under 13: asks before the account is made and the parent is asked for consent, and not again while the place is held', async () => {
      const slot = await mkSlot(FAR);
      const r = await approved(slot, UNDER_13);
      later(73 * HOUR);
      await makeAdult(slot);
      asked(await complete(r));
      expect(await athleteOf(r)).toEqual([]);
      expect(consentEmail).not.toHaveBeenCalled();
      expect((await complete(r, { accept: ['wrong_level'] })).body.status).toBe('awaiting_consent');
      await consentGiven(r);
      expect((await bookNow(r)).body.status).toBe('booked');
    });

    it('booking after late consent asks too', async () => {
      const slot = await mkSlot(FAR);
      const r = await approved(slot, UNDER_13);
      await complete(r);
      later(73 * HOUR);
      await makeAdult(slot);
      await consentGiven(r);
      asked(await bookNow(r));
      expect((await row(r)).status).toBe('awaiting_consent');
      expect(await bookings(slot)).toEqual([]);
      expect((await bookNow(r, u.coach, { accept: ['nope'] })).status).toBe(400);
      expect((await bookNow(r, u.coach, { accept: ['wrong_level'] })).body.status).toBe('booked');
      expect((await bookings(slot))[0].overrides).toContain('wrong_level');
    });

    it('asks as well when a birth date corrected during the hold moves the athlete out of the level', async () => {
      const slot = await mkSlot({ ...FAR, levels: ['middle_school'] });
      const r = await approved(slot, { birthDate: '2014-02-01' }); // 12: consent first
      await complete(r);
      await consentGiven(r);
      const [athlete] = await athleteOf(r);
      await db.update(users).set({ birthDate: '2012-01-01' }).where(eq(users.id, athlete.id)); // 15: high school
      asked(await bookNow(r));
      expect((await bookNow(r, u.coach, { accept: ['wrong_level'] })).body.status).toBe('booked');
    });
  });

  it('late consent does not book a full session', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot, UNDER_13);
    await complete(r);
    later(73 * HOUR);
    await approved(slot, { contactEmail: 'two@example.com' });
    await consentGiven(r);
    expect((await bookNow(r)).body.code).toBe('full');
    expect((await row(r)).status).toBe('awaiting_consent');
  });

  it('nothing after the start, and the coach can still decline before it', async () => {
    const [soon, far] = [await mkSlot(), await mkSlot(FAR)];
    const [started, late] = [await approved(soon), await approved(far)];
    later(73 * HOUR);
    expect((await complete(started)).body.code).toBe('answered');
    expect((await shown(started)).status).toBe('expired');
    expect((await decline(late)).status).toBe(200);
    expect((await row(late)).status).toBe('declined');
    await sent(1);
  });
});

describe('a new address of the location', () => {
  const save = (over: object) => send(u.coach, 'put', `/api/session-locations/${location}`, { publicArea: 'Austin', address: '1 Track Rd', mapUrl: null, ...over });

  it('is told to the families who are approved and not booked yet, without the address; once', async () => {
    const [far, mid] = [await mkSlot({ ...FAR, spots: 3 }), await mkSlot({ sessionDate: '2027-01-12' })];
    const held = await approved(far, { contactEmail: 'held@example.com' });
    const consent = await approved(mid, { ...UNDER_13, contactEmail: 'consent@example.com' });
    await complete(consent);
    await ask(far, { contactEmail: 'waiting@example.com' });
    await complete(await approved(far, { contactEmail: 'booked@example.com' }));
    await sendQueued();
    sender.mockClear();

    expect((await save({ publicArea: 'North Austin' })).status).toBe(200);
    expect((await save({ address: '2 Gate Rd' })).status).toBe(200);
    await sent(2);
    expect(mails().map((m) => m.to).sort()).toEqual(['consent@example.com', 'held@example.com']);
    const mail = mails().find((m) => m.to === 'held@example.com')!;
    expect(mail.text).toContain('Wednesday, January 20');
    expect(JSON.stringify(mail)).not.toMatch(/Gate Rd|Track Rd|Sam/);
    await sendQueued();
    expect(mails().filter((m) => m.to === 'booked@example.com')).toHaveLength(1);

    sender.mockClear();
    await decline(held);
    await sent(1);
    later(73 * HOUR); // the hold of the other one is over
    sender.mockClear();
    expect((await save({ address: '3 Gate Rd' })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sender).not.toHaveBeenCalled();
  });
});

describe('check-in to an evaluation', () => {
  it('needs the waiver, also when the organization does not require one for training', async () => {
    const slot = await mkSlot({ sessionDate: '2027-01-04', startTime: '09:30', endTime: '10:35' });
    const training = await mkSlot({ sessionDate: '2027-01-04', startTime: '09:30', endTime: '10:35', bookingMode: 'open', name: 'Training' });
    const kid = await mkUser('checkin', { birthDate: '2011-05-01', parentEmail: 'x@example.com' });
    await join(kid.id, org, 'athlete');
    const seat = async (s: any) => (await db.insert(sessionBookings).values({ organizationId: org, sessionId: s.id, athleteId: kid.id }).returning())[0].id;
    const checkIn = async (s: any, id: string) => send(u.coach, 'put', `/api/sessions/${s.id}/bookings/${id}/check-in`, { checkedIn: true });
    const [evaluation, other] = [await seat(slot), await seat(training)];
    const res = await checkIn(slot, evaluation);
    expect([res.status, res.body.code]).toEqual([409, 'no_waiver']);
    expect((await send(u.coach, 'get', `/api/sessions/${slot.id}/roster`)).body.waiverRequired).toBe(true);
    expect((await send(u.coach, 'get', `/api/sessions/${training.id}/roster`)).body.waiverRequired).toBe(false);
    expect((await checkIn(training, other)).status).toBe(200);
    await db.insert(waiverRecords).values({ organizationId: org, athleteId: kid.id, signerName: 'Pat', signedOn: '2027-01-02', waiverVersion: 1, copyLocation: 'Drive', signedByGuardian: true });
    expect((await checkIn(slot, evaluation)).status).toBe(200);
  });
});

describe('the coach changes a session with an approved request', () => {
  const edit = async (slot: any, over: object) => {
    const { id, organizationId, location: l, ...v } = (await send(u.coach, 'get', `/api/sessions/${slot.id}`)).body;
    const { name, focus, levels, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt } = v;
    return send(u.coach, 'put', `/api/sessions/${id}`, { name, focus, levels, locationId: l.id, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, publish: false, ...over });
  };

  it('no move, other booking mode or deletion until its deadline', async () => {
    const slot = await mkSlot(FAR);
    await approved(slot);
    const all = async () => [await edit(slot, { startTime: '16:00' }), await edit(slot, { bookingMode: 'open' }), await send(u.coach, 'delete', `/api/sessions/${slot.id}`)];
    for (const res of await all()) expect([res.status, res.body.code]).toEqual([409, 'has_requests']);
    later(72 * HOUR);
    expect((await edit(slot, { startTime: '16:00' })).status).toBe(200);
  });

  it('cancelling declines and emails the approved and the waiting ones; one marked paid gets the email of its booking', async () => {
    const slot = await mkSlot({ spots: 3 });
    const paid = await approved(slot, { contactEmail: 'paid@example.com' });
    await complete(paid);
    const held = await approved(slot, { contactEmail: 'held@example.com' });
    const waiting = await ask(slot, { contactEmail: 'waiting@example.com' });
    await sendQueued();
    sender.mockClear();
    expect((await send(u.coach, 'post', `/api/sessions/${slot.id}/cancel`, { note: 'Rain' })).status).toBe(200);
    await sent(2);
    await sendQueued();
    expect(mails().map((m) => [m.to, m.text.includes('From the coach: Rain')]).sort()).toEqual([['held@example.com', true], ['paid@example.com', true], ['waiting@example.com', true]]);
    expect([(await row(held)), (await row(waiting)), (await row(paid))].map((r) => [r.status, r.holdUntil])).toEqual([['declined', null], ['declined', null], ['booked', null]]);
  });
});

describe('the cleanup job', () => {
  it('expires an approved request at the start of the session', async () => {
    const slot = await mkSlot(FAR);
    const r = await approved(slot);
    vi.setSystemTime(new Date(slot.startsAt.getTime() - 1000));
    await cleanUpEvaluationRequests();
    expect((await row(r)).status).toBe('awaiting_payment');
    later(1000);
    await cleanUpEvaluationRequests();
    expect(await row(r)).toMatchObject({ status: 'expired', holdUntil: null, closedAt: new Date() });
  });

  it('30 days after the session it clears the contact fields and the injury answer of a booked request, and keeps the booking', async () => {
    const slot = await mkSlot();
    const r = await approved(slot);
    await complete(r);
    vi.setSystemTime(new Date(slot.startsAt.getTime() + 30 * 24 * HOUR - 1000));
    await cleanUpEvaluationRequests();
    expect(await row(r)).toMatchObject({ contactEmail: 'pat@example.com', injuryAnswer: 'yes' });
    later(1000);
    await cleanUpEvaluationRequests();
    expect(await row(r)).toMatchObject({ status: 'booked', contactEmail: null, contactPhone: null, parentFirstName: null, parentLastName: null, injuryAnswer: null, athleteId: expect.any(String) });
    expect(await bookings(slot)).toMatchObject([{ status: 'active' }]);
    expect((await db.select().from(users).where(eq(users.id, (await row(r)).athleteId!)))[0].parentEmail).toBe('pat@example.com');
    expect(await shown(r)).toBeUndefined();
  });

  describe('deletes the account that "mark paid" made for a child under 13 when nobody gave consent', () => {
    const waiting = async (slot: any = undefined) => {
      const r = await approved(slot ?? await mkSlot(FAR), UNDER_13);
      expect((await complete(r)).body.status).toBe('awaiting_consent');
      return { r, id: (await row(r)).athleteId! };
    };
    const exists = async (id: string) => (await db.select().from(users).where(eq(users.id, id))).length === 1;

    it('after the coach declined, with everything that was made for it', async () => {
      const { r, id } = await waiting();
      await cleanUpEvaluationRequests();
      expect(await exists(id)).toBe(true);
      await decline(r);
      await cleanUpEvaluationRequests();
      expect(await exists(id)).toBe(false);
      expect(await row(r)).toBeUndefined();
      for (const [table, column] of [[parentAthleteLinks, parentAthleteLinks.athleteUserId], [parentalConsents, parentalConsents.athleteUserId], [userOrganizations, userOrganizations.userId], [sessionAthleteSettings, sessionAthleteSettings.athleteId]] as const) {
        expect(await db.select().from(table as any).where(eq(column as any, id))).toEqual([]);
      }
    });

    it('after the session was cancelled, or deleted once the hold was over', async () => {
      const [cancelled, gone] = [await mkSlot(FAR), await mkSlot(FAR)];
      const [a, b] = [await waiting(cancelled), await waiting(gone)];
      expect((await send(u.coach, 'post', `/api/sessions/${cancelled.id}/cancel`, {})).status).toBe(200);
      later(73 * HOUR);
      expect((await send(u.coach, 'delete', `/api/sessions/${gone.id}`)).status).toBe(200);
      await cleanUpEvaluationRequests();
      expect([await exists(a.id), await exists(b.id)]).toEqual([false, false]);
    });

    it('without an answer: at the start of the session, or when the consent link no longer works', async () => {
      const [far, late] = [await mkSlot(FAR), await mkSlot({ sessionDate: '2027-03-20' })];
      const [a, b] = [await waiting(far), await waiting(late)];
      vi.setSystemTime(new Date(far.startsAt.getTime() - 1000));
      await cleanUpEvaluationRequests();
      expect([await exists(a.id), await exists(b.id)]).toEqual([true, true]);
      later(1000);
      await cleanUpEvaluationRequests();
      expect([await exists(a.id), await exists(b.id)]).toEqual([false, true]);
      later(31 * 24 * HOUR);
      await cleanUpEvaluationRequests();
      expect(await exists(b.id)).toBe(false);
    });

    describe('and keeps what the coach needs for a refund', () => {
      const kept = () => db.select().from(evaluationRefundChecks).where(inArray(evaluationRefundChecks.organizationId, orgIds));
      const dismiss = (id: string, who = u.coach) => send(who, 'delete', `/api/evaluation-refunds/${id}`);

      it('the parent email and the date it was marked paid; nothing about the child', async () => {
        const { r, id } = await waiting();
        await db.update(users).set({ parentEmail: 'corrected@example.com' }).where(eq(users.id, id)); // the family paid from the address of the request
        await decline(r);
        await cleanUpEvaluationRequests();
        await cleanUpEvaluationRequests();
        expect(await kept()).toEqual([{ id: expect.any(String), organizationId: org, contactEmail: 'pat@example.com', payment: 'paid', markedAt: expect.any(Date) }]);
        const [{ id: check, markedAt }] = await kept();
        for (const who of [u.coach, u.admin]) {
          expect((await list(who)).body.refunds).toEqual([{ id: check, contactEmail: 'pat@example.com', payment: 'paid', markedAt: markedAt.toISOString() }]);
        }
      });

      it('also when the session, and the request with it, was deleted first', async () => {
        const slot = await mkSlot(FAR);
        const r = await approved(slot, UNDER_13);
        await complete(r);
        later(73 * HOUR);
        expect((await send(u.coach, 'delete', `/api/sessions/${slot.id}`)).status).toBe(200);
        await cleanUpEvaluationRequests();
        expect(await kept()).toMatchObject([{ contactEmail: 'pat@example.com', payment: 'paid' }]);
      });

      it('nothing when the payment was waived: there is no money to give back', async () => {
        const r = await approved(await mkSlot(FAR), UNDER_13);
        await complete(r, { payment: 'waived' });
        const id = (await row(r)).athleteId!;
        await decline(r);
        await cleanUpEvaluationRequests();
        expect([await exists(id), await kept()]).toEqual([false, []]);
      });

      it('for 180 days after it was marked paid', async () => {
        const add = async (days: number) => (await db.insert(evaluationRefundChecks)
          .values({ organizationId: org, contactEmail: 'pat@example.com', payment: 'paid', markedAt: new Date(Date.now() - days * 24 * HOUR) }).returning())[0].id;
        await add(180);
        const recent = await add(179);
        await cleanUpEvaluationRequests();
        expect((await kept()).map((k) => k.id)).toEqual([recent]);
      });

      it('nothing when the account stays, or the deletion fails', async () => {
        const { r, id } = await waiting();
        await decline(r);
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        const failing = vi.spyOn(storage, 'revokeAllUserSessions').mockRejectedValueOnce(new Error('down'));
        await cleanUpEvaluationRequests();
        failing.mockRestore();
        expect([await exists(id), await kept()]).toEqual([true, []]);
        await db.insert(measurements).values({ userId: id, submittedBy: u.coach.id, organizationId: org, date: '2027-01-04', metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 10 } as any);
        await cleanUpEvaluationRequests();
        expect([await exists(id), await kept()]).toEqual([true, []]);
      });

      it('a coach or admin of that organization dismisses it; everyone else gets 404', async () => {
        const add = async (organizationId: string) =>
          (await db.insert(evaluationRefundChecks).values({ organizationId, contactEmail: 'pat@example.com', payment: 'paid', markedAt: new Date() }).returning())[0].id;
        const [mine, second, theirs] = [await add(org), await add(org), await add(otherOrg)];
        expect((await dismiss(mine, u.otherCoach)).status).toBe(404);
        expect((await dismiss(theirs)).status).toBe(404);
        expect((await dismiss(crypto.randomUUID())).status).toBe(404);
        expect((await request(app).delete(`/api/evaluation-refunds/${mine}`)).status).toBe(401);
        expect(await kept()).toHaveLength(3);
        expect((await dismiss(mine)).status).toBe(200);
        expect((await dismiss(mine)).status).toBe(404);
        expect((await dismiss(second, u.admin)).status).toBe(200);
        expect((await kept()).map((k) => k.id)).toEqual([theirs]);
      });
    });

    it('never one with consent, with other data, or that is booked', async () => {
      const [consented, measured, booked] = [await waiting(), await waiting(), await waiting()];
      for (const { r } of [consented, booked]) await consentGiven(r);
      expect((await bookNow(booked.r)).body.status).toBe('booked');
      await coppaService.revokeConsent(booked.id, false, u.admin.id);
      await db.insert(measurements).values({ userId: measured.id, submittedBy: u.coach.id, organizationId: org, date: '2027-01-04', metric: 'VERTICAL_JUMP', value: '20', units: 'in', age: 10 } as any);
      for (const { r } of [consented, measured]) await decline(r);
      await cleanUpEvaluationRequests();
      expect(await Promise.all([consented, measured, booked].map((x) => exists(x.id)))).toEqual([true, true, true]);
    });

    it('never one with data in a table that has no foreign key to users', async () => {
      const [registered, sprinted, answered] = [await waiting(), await waiting(), await waiting()];
      const [event] = await db.insert(events).values({ organizationId: org, name: 'Combine', startDate: new Date('2027-02-01') } as any).returning({ id: events.id });
      await db.insert(eventRegistrations).values({ eventId: event.id, userId: registered.id, userFullNameSnapshot: 'Sam Lee' });
      await db.insert(sprintFvProfiles).values({ userId: sprinted.id, submittedBy: u.coach.id, organizationId: org, date: '2027-01-04', bodyMassKg: '40', distanceUnit: 'yards', splitTimesJson: {}, sourceMeasurementIds: [] } as any);
      await db.insert(wellnessResponses).values({ organizationId: org, templateId: 'none', userId: answered.id, userFullName: 'Sam Lee', submittedAt: new Date(), date: '2027-01-04', responses: {} } as any);
      try {
        for (const { r } of [registered, sprinted, answered]) await decline(r);
        await cleanUpEvaluationRequests();
        expect(await Promise.all([registered, sprinted, answered].map((x) => exists(x.id)))).toEqual([true, true, true]);
      } finally {
        await db.delete(events).where(eq(events.id, event.id));
        await db.delete(sprintFvProfiles).where(eq(sprintFvProfiles.userId, sprinted.id));
        await db.delete(wellnessResponses).where(eq(wellnessResponses.userId, answered.id));
      }
    });

    it('never an account that this flow did not make, also when a merge moved the request to it', async () => {
      const { r, id } = await waiting();
      const added = await mkUser('added', { ...UNDER_13, username: `athlete_pending_${crypto.randomUUID()}`, password: 'INVITATION_PENDING', isActive: false, coppaStatus: 'pending_consent' });
      await join(added.id, org, 'athlete');
      await db.update(evaluationRequests).set({ athleteId: added.id }).where(eq(evaluationRequests.id, r.id));
      await decline(r);
      await cleanUpEvaluationRequests();
      expect([await exists(added.id), await exists(id)]).toEqual([true, false]);
    });

    it('keeps the account when the parent gives consent while the job runs', async () => {
      const { r, id } = await waiting();
      await decline(r);
      const consentId = (await athleteOf(r))[0].parentConsentId!;
      const remove = storage.deleteAthlete.bind(storage);
      const slow = vi.spyOn(storage, 'deleteAthlete').mockImplementation(async (...args) => {
        if (args[0] === id) await coppaService.confirmConsent({ consentId, aiConsentGranted: false });
        return remove(...args);
      });
      await cleanUpEvaluationRequests();
      expect(slow.mock.calls.map(([deleted]) => deleted)).toContain(id);
      slow.mockRestore();
      expect(await exists(id)).toBe(true);
    });
  });
});
