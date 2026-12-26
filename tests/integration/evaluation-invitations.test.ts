/**
 * Integration tests: a coach invites a family to an evaluation slot (AM-FEAT-038, evaluation requests part C, Q10).
 *
 * One email; no account, no booking and no held place until the family accepts with the button behind the link. Then
 * the rules of an approved request apply. Only a coach or org admin of the session's organization, or a site admin;
 * everyone else gets 404. No email is sent: the senders are spies.
 *
 * Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/evaluation-invitations.test.ts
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
  sessionLocations, sessionSettings, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { cleanUpEvaluationRequests } from '../../packages/api/services/evaluation-request-service';
import { sendNextSessionEmail } from '../../packages/api/services/session-email-service';
import { coppaService } from '../../packages/api/services/coppa-service';
import { EmailService, emailService } from '../../packages/api/services/email-service';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

// Limits are off in tests; one test turns them on
const limits = vi.hoisted(() => ({ on: false }));
vi.mock('../../packages/api/utils/rate-limit-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../packages/api/utils/rate-limit-utils')>();
  return { ...actual, shouldSkipRateLimiting: (...args: Parameters<typeof actual.shouldSkipRateLimiting>) => !limits.on && actual.shouldSkipRateLimiting(...args) };
});

// One test makes the read of the organization fail
const slots = vi.hoisted(() => ({ fail: false }));
vi.mock('../../packages/api/services/evaluation-request-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../packages/api/services/evaluation-request-service')>();
  return { ...actual, slotOf: async (id: string) => { if (slots.fail) throw new Error('down'); return actual.slotOf(id); } };
});

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'evinv_';
const PASSWORD = 'CoachPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const HOUR = 60 * 60 * 1000;
const uid = () => crypto.randomBytes(4).toString('hex');
const slug = `evinv-${uid()}`;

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

const INVITED = { status: 'invited', invitation: true, confirmedAt: null, contactPhone: null, injuryAnswer: null, sport: null };
const FAMILY = {
  relation: 'parent', parentFirstName: 'Pat', parentLastName: 'Lee', contactEmail: 'pat@example.com', athleteFirstName: 'Sam', birthDate: '2011-03-01', payment: 'link',
};
const SELF = { relation: 'self', birthDate: '1995-03-01', parentFirstName: null, parentLastName: null };
const invite = (slot: any, over: object = {}, who = u.coach) =>
  send(who, 'post', `/api/sessions/${slot.id}/evaluation-invitations`, { ...FAMILY, athleteLastName: `Eval${uid()}`, ...over });
const post = (action: string, token: string) => request(app).post(`/api/public/evaluation-invitations/${action}`).send({ token });
const lookUp = (token: string) => post('lookup', token);
const accept = (token: string) => post('accept', token);
/** The saved invitation and the token of its email, which is then gone from the spy */
const invited = async (slot: any, over: object = {}) => {
  // The athletes of earlier tests are members with this name
  const res = await invite(slot, { newAthlete: true, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const token = new URL(mails().at(-1)!.links['Accept the invitation']).searchParams.get('token')!;
  sender.mockClear();
  const [r] = await db.select().from(evaluationRequests).where(eq(evaluationRequests.confirmTokenHash, crypto.createHash('sha256').update(token).digest('hex')));
  return { r, token };
};
const reqUrl = (r: any, action: string) => `/api/evaluation-requests/${r.id}/${action}`;
const act = (r: any, action: string, body: object = {}, who = u.coach) => send(who, 'post', reqUrl(r, action), body);
const list = async (who = u.coach) => send(who, 'get', `/api/organizations/${org}/evaluation-requests`);
const shown = async (r: any) => (await list()).body.requests.find((x: any) => x.id === r.id);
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
  for (const table of [evaluationRequests, sessionEmailOutbox, sessionBookings, sessionHistory, sessionAthleteSettings, waiverRecords, trainingSessions, sessionLocations, sessionSettings, invitations]) {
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

describe('who may invite', () => {
  it('404 for everyone but a coach or admin of the organization of the session, and while Sessions is off', async () => {
    const slot = await mkSlot();
    const res = await invite(slot, {}, u.otherCoach);
    expect([res.status, res.body]).toEqual([404, { message: 'Not found' }]);
    await settings({ sessionsEnabled: false });
    expect((await invite(slot)).status).toBe(404);
    await settings({ sessionsEnabled: true });
    expect((await request(app).post(`/api/sessions/${slot.id}/evaluation-invitations`).send(FAMILY)).status).toBe(401);
    expect((await invite({ id: crypto.randomUUID() })).status).toBe(404);
    expect(sender).not.toHaveBeenCalled();
    expect(await db.select().from(evaluationRequests).where(eq(evaluationRequests.organizationId, org))).toEqual([]);
  });

  it('a coach whose first organization has them as an athlete, an org admin and a site admin can', async () => {
    for (const who of [u.coach, u.admin, u.site]) expect((await invite(await mkSlot(), { contactEmail: `${uid()}@example.com` }, who)).status).toBe(201);
  });
});

describe('invite', () => {
  it('sends one email without the athlete, and makes no account, no booking and holds no place', async () => {
    const before = (await db.select({ id: users.id }).from(users)).length;
    const slot = await mkSlot(FAR);
    const res = await invite(slot);
    expect([res.status, res.body]).toEqual([201, {}]); // the coach does not get the link
    expect(sender).toHaveBeenCalledTimes(1);
    const [mail] = mails();
    expect(mail.to).toBe('pat@example.com');
    expect(mail.text).toContain('Wednesday, January 20, 5:00 PM to 6:05 PM (Central Time)');
    expect(mail.text).toContain('Thursday, January 7 at 9:00 AM Central Time');
    expect(mail.text).toMatch(/not held/);
    expect(mail.links['Accept the invitation']).toMatch(/^https:\/\/app\.example\.com\/accept-evaluation\?token=[0-9a-f]{64}$/);
    expect(JSON.stringify(mail)).not.toMatch(/Sam|Eval[0-9a-f]{8}|Pat |2011|Track Rd|pay\.example/);
    const [r] = await db.select().from(evaluationRequests).where(eq(evaluationRequests.sessionId, slot.id));
    expect(r).toMatchObject({
      status: 'invited', invitedBy: u.coach.id, parentFirstName: 'Pat', contactEmail: 'pat@example.com', contactPhone: null, injuryAnswer: null, sport: null, payment: null, confirmedAt: null, holdUntil: null, athleteId: null,
    });
    expect(await availability(slot)).toBe('request');
    expect((await db.select({ id: users.id }).from(users)).length).toBe(before);
    expect(await bookings(slot)).toEqual([]);
    expect(await db.select().from(sessionHistory).where(eq(sessionHistory.sessionId, slot.id))).toMatchObject([{ action: 'evaluation_invited', actorId: u.coach.id, newValues: { requestId: r.id } }]);
    expect(await shown(r)).toMatchObject({ status: 'invited', confirmedAt: null, holdUntil: new Date(Date.parse(NOW) + 72 * HOUR).toISOString(), contactPhone: null, injuryAnswer: null, sport: null });
  });

  it('answers the same for an address with an account and one without', async () => {
    const slot = await mkSlot({ levels: ['adult'] });
    const known = await invite(slot, { ...SELF, contactEmail: u.otherCoach.emails[0] });
    const unknown = await invite(slot, { ...SELF, contactEmail: 'nobody@example.com' });
    expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
    expect(mails().map(({ to, links, ...m }) => m)[0]).toEqual(mails().map(({ to, links, ...m }) => m)[1]);
  });

  it('refuses the wrong age, a session that takes no evaluations, a full one, one that started, and bad input', async () => {
    const slot = await mkSlot();
    expect((await invite(slot, { birthDate: '1995-03-01' })).body.code).toBe('not_a_minor');
    expect((await invite(slot, { ...SELF, birthDate: '2011-03-01' })).body.code).toBe('needs_parent');
    for (const over of [{ bookingMode: 'open' }, { status: 'draft' }, { status: 'cancelled', cancelledAt: new Date() }]) expect((await invite(await mkSlot(over))).body.code).toBe('unavailable');
    for (const over of [{ parentFirstName: '' }, { contactEmail: 'x' }, { payment: 'paid' }, { injuryAnswer: 'yes' }]) expect((await invite(slot, over)).status).toBe(400);
    await db.insert(sessionBookings).values({ organizationId: org, sessionId: slot.id, athleteId: u.coach.id });
    expect((await invite(slot)).body.code).toBe('full');
    const late = await mkSlot();
    later(32 * HOUR);
    expect((await invite(late)).body.code).toBe('unavailable');
    expect(sender).not.toHaveBeenCalled();
  });

  it('the same athlete once per session, 3 open invitations per mailbox and 50 per organization', async () => {
    const slot = await mkSlot({ spots: 5 });
    const { r } = await invited(slot);
    const same = await invite(slot, { athleteFirstName: 'SAM', contactEmail: 'pat+again@example.com' });
    expect(same.status).toBe(201); // another address
    expect((await invite(slot, { athleteLastName: r.athleteLastName })).body.code).toBe('already_invited');
    expect((await invite(slot, { athleteFirstName: 'Kim', contactEmail: 'pat+3@example.com' })).status).toBe(201);
    expect((await invite(slot, { athleteFirstName: 'Ana', contactEmail: 'pat+4@example.com' })).body.code).toBe('too_many_invitations');
    await ask(slot, { ...INVITED, contactEmail: 'x@example.com' });
    for (let i = 0; i < 46; i++) await ask(slot, { ...INVITED, contactEmail: `x${i}@example.com` });
    expect((await invite(slot, { contactEmail: 'new@example.com' })).body.code).toBe('too_many_invitations');
    later(72 * HOUR);
    expect((await invite(await mkSlot(FAR), { contactEmail: 'new@example.com' })).status).toBe(201);
  });

  it('at most 20 in 15 minutes per coach', async () => {
    const slot = await mkSlot();
    limits.on = true;
    try {
      const seen: number[] = [];
      for (let i = 0; i < 21; i++) seen.push((await invite(slot, { contactEmail: 'x' })).status);
      expect([seen.slice(0, 20).every((s) => s === 400), seen[20]]).toEqual([true, 429]);
    } finally {
      limits.on = false;
    }
  });

  it('not again while the athlete has a place in the session, again once that place is gone', async () => {
    const slot = await mkSlot({ ...FAR, spots: 5 });
    const { r, token } = await invited(slot);
    const again = () => invite(slot, { athleteLastName: r.athleteLastName });
    expect((await accept(token)).body.status).toBe('awaiting_payment');
    await sent(2); // the coach's email comes later, and would reach the next tests
    expect((await again()).body.code).toBe('has_place');
    later(73 * HOUR); // not paid in time
    expect((await again()).status).toBe(201);

    const free = await invited(slot, { athleteFirstName: 'Kim', contactEmail: 'kim@example.com', payment: 'waived' });
    const kim = () => invite(slot, { athleteFirstName: 'Kim', contactEmail: 'kim@example.com', athleteLastName: free.r.athleteLastName, newAthlete: true });
    expect((await accept(free.token)).body.status).toBe('booked');
    await sent(1);
    expect((await kim()).body.code).toBe('has_place');
    await db.update(sessionBookings).set({ status: 'ended', endedAt: new Date(), endReason: 'removed_by_coach' } as any).where(eq(sessionBookings.sessionId, slot.id));
    expect((await kim()).status).toBe(201);
  });

  it('keeps nothing when the email did not go out, and says so', async () => {
    sender.mockResolvedValue(false);
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const slot = await mkSlot();
    expect((await invite(slot)).body.code).toBe('not_sent');
    expect(await db.select().from(evaluationRequests).where(eq(evaluationRequests.sessionId, slot.id))).toEqual([]);
  });

  it('keeps nothing when a step around the email fails, so the coach can invite again', async () => {
    const slot = await mkSlot();
    const family = { athleteLastName: 'Retry', newAthlete: true };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    slots.fail = true;
    try {
      expect((await invite(slot, family)).status).toBe(500);
    } finally {
      slots.fail = false;
      log.mockRestore();
    }
    expect(sender).not.toHaveBeenCalled();
    expect((await invite(slot, family)).status).toBe(201);
  });

  it('an athlete of another level: the coach confirms, and the family can accept', async () => {
    const slot = await mkSlot({ levels: ['middle_school'] });
    const lev = { athleteFirstName: 'Lev', contactEmail: 'lev@example.com', birthDate: '2011-03-02' }; // made a member here; later tests look for Sam
    const refused = await invite(slot, lev);
    expect([refused.status, refused.body.code]).toEqual([409, 'wrong_level']);
    expect(sender).not.toHaveBeenCalled();
    expect((await invite(slot, { ...SELF, wrongLevel: true, birthDate: '2011-03-01' })).body.code).toBe('needs_parent');
    const { r, token } = await invited(slot, { ...lev, payment: 'waived', wrongLevel: true });
    expect(await db.select().from(sessionHistory).where(eq(sessionHistory.sessionId, slot.id))).toMatchObject([{ newValues: { requestId: r.id, wrongLevel: true } }]);
    // Those emails go out after the answer: waited for, or they reach the next tests
    const coachTold = () => vi.waitFor(() => expect(mails().map((m) => m.to)).toContain(u.coach.emails[0]), { timeout: 5000 });
    expect((await accept(token)).status).toBe(200);
    expect(await bookings(slot)).toMatchObject([{ status: 'active', overrides: expect.arrayContaining(['wrong_level']) }]);
    await coachTold();

    const paid = await invited(await mkSlot({ levels: ['adult'] }), { ...lev, wrongLevel: true });
    expect((await accept(paid.token)).body.status).toBe('awaiting_payment');
    await coachTold();
    expect((await act(paid.r, 'complete', { payment: 'paid', athleteId: null })).body.status).toBe('booked');
  });

  it('with nothing to pay, asks first when a member may be the same athlete: accepting makes a new one', async () => {
    const lastName = `Eval${uid()}`;
    const member = await mkUser('twin', { firstName: 'Sam', lastName, fullName: `Sam ${lastName}`, birthDate: '2011-03-01' });
    await join(member.id, org, 'athlete');
    const slot = await mkSlot({ spots: 3 });
    const res = await invite(slot, { payment: 'waived', athleteLastName: lastName });
    expect([res.status, res.body.code, res.body.matches]).toEqual([409, 'maybe_member', [`Sam ${lastName}`]]);
    expect(await db.select().from(evaluationRequests).where(eq(evaluationRequests.sessionId, slot.id))).toEqual([]);
    expect(sender).not.toHaveBeenCalled();
    expect((await invite(slot, { payment: 'waived', athleteLastName: lastName, newAthlete: true })).status).toBe(201);
    // With a payment, the coach says who it is when it is marked paid
    expect((await invite(slot, { athleteLastName: lastName, contactEmail: 'two@example.com' })).status).toBe(201);
  });
});

describe('the link', () => {
  it('opening it changes nothing and names nobody; a request link and an invitation link do not work for each other', async () => {
    const slot = await mkSlot(FAR);
    const { r, token } = await invited(slot);
    const res = await lookUp(token);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toEqual({
      status: 'invited', payment: 'link', organization: expect.stringContaining('b_org'), session: 'Evaluation', when: 'Wednesday, January 20, 5:00 PM to 6:05 PM (Central Time)',
      until: 'Thursday, January 7 at 9:00 AM Central Time', next: null,
    });
    expect((await row(r)).status).toBe('invited');
    for (const action of ['lookup', 'confirm']) expect((await request(app).post(`/api/public/evaluation-requests/${action}`).send({ token })).status).toBe(404);
    const other = crypto.randomBytes(32).toString('hex');
    await ask(slot, { status: 'unconfirmed', confirmedAt: null, confirmTokenHash: crypto.createHash('sha256').update(other).digest('hex') });
    for (const t of [other, 'a'.repeat(64), 'x']) expect([(await lookUp(t)).status, (await accept(t)).status]).toEqual([404, 404]);
  });

  it('works for 72 hours, by time and not by the job, and never after the start', async () => {
    const [far, soon] = [await invited(await mkSlot(FAR)), await invited(await mkSlot())];
    later(32 * HOUR - 1000);
    expect((await lookUp(soon.token)).status).toBe(200);
    later(1000);
    expect((await accept(soon.token)).status).toBe(404);
    expect((await shown(soon.r)).status).toBe('expired');
    later(40 * HOUR - 1000);
    expect((await lookUp(far.token)).status).toBe(200);
    later(1000);
    expect([(await lookUp(far.token)).status, (await accept(far.token)).status]).toEqual([404, 404]);
    expect((await shown(far.r)).status).toBe('expired');
    expect((await act(far.r, 'decline')).body.code).toBe('answered');
  });

  it('the coach withdraws it without an email, and can then invite again', async () => {
    const slot = await mkSlot();
    const { r, token } = await invited(slot);
    expect((await act(r, 'decline', {}, u.otherCoach)).status).toBe(404);
    expect((await act(r, 'approve')).body.code).toBe('answered');
    expect((await act(r, 'decline')).status).toBe(200);
    expect(await shown(r)).toBeUndefined();
    expect((await act(r, 'decline')).body.code).toBe('answered');
    expect((await accept(token)).status).toBe(404);
    expect(sender).not.toHaveBeenCalled();
    expect((await invite(slot, { athleteLastName: r.athleteLastName })).status).toBe(201);
  });

  it('withdrawing or cancelling the session does not give the mailbox more emails: 3 in 72 hours', async () => {
    const slot = await mkSlot({ ...FAR, spots: 5 });
    for (let i = 0; i < 2; i++) await act((await invited(slot, { contactEmail: `pat+${i}@example.com` })).r, 'decline');
    const cancelled = await mkSlot({ ...FAR, spots: 5 });
    await invited(cancelled);
    expect((await send(u.coach, 'post', `/api/sessions/${cancelled.id}/cancel`, {})).status).toBe(200);
    expect((await invite(slot)).body.code).toBe('too_many_invitations');
    expect((await invite(slot, { contactEmail: 'other@example.com' })).status).toBe(201);
    later(72 * HOUR);
    expect((await invite(slot)).status).toBe(201);
  });

  it('an accepted invitation does not count: the family wants the emails', async () => {
    const slot = await mkSlot({ ...FAR, spots: 5 });
    for (let i = 0; i < 3; i++) {
      const { token } = await invited(slot, { athleteFirstName: `Kid${i}` });
      expect((await accept(token)).status).toBe(200);
      await sent(2);
    }
    expect((await invite(slot)).status).toBe(201);
  });

  it('the invitation of someone who is no longer a coach there books nothing', async () => {
    const helper = await mkUser('helper');
    await join(helper.id, org, 'coach');
    const membership = and(eq(userOrganizations.userId, helper.id), eq(userOrganizations.organizationId, org));
    const slot = await mkSlot({ spots: 5 });
    const token = crypto.randomBytes(32).toString('hex');
    const r = await ask(slot, { ...INVITED, athleteFirstName: `Kid${uid()}`, payment: 'waived', invitedBy: helper.id, confirmTokenHash: crypto.createHash('sha256').update(token).digest('hex') });
    expect((await lookUp(token)).status).toBe(200);
    const refused = async () => {
      for (const res of [await lookUp(token), await accept(token)]) expect([res.status, res.body.code]).toEqual([409, 'unavailable']);
      expect([(await row(r)).status, await athleteOf(r), await bookings(slot)]).toEqual(['invited', [], []]);
    };
    await db.update(userOrganizations).set({ role: 'athlete' }).where(membership);
    await refused();
    await db.delete(userOrganizations).where(membership);
    await refused();
    await join(helper.id, org, 'coach');
    await db.update(users).set({ isActive: false }).where(eq(users.id, helper.id));
    await refused();
    await db.update(evaluationRequests).set({ invitedBy: null }).where(eq(evaluationRequests.id, r.id)); // the account is deleted
    await refused();
    await db.update(evaluationRequests).set({ invitedBy: u.site.id }).where(eq(evaluationRequests.id, r.id)); // no membership needed
    expect((await accept(token)).body.status).toBe('booked');
    await sent(1);
  });
});

describe('accept, with a payment', () => {
  it('holds the place like an approval, sends the payment and waiver links, and tells the coaches; then the coach marks it paid', async () => {
    const slot = await mkSlot(FAR);
    const { r, token } = await invited(slot);
    const other = await ask(slot, { contactEmail: 'two@example.com' });
    later(HOUR);
    const res = await accept(token);
    expect([res.status, res.body]).toEqual([200, expect.objectContaining({
      status: 'awaiting_payment', until: 'Thursday, January 7 at 10:00 AM Central Time', next: { message: 'You are in.\nPay to keep the time.', url: 'https://pay.example.com/1' },
    })]);
    expect(await row(r)).toMatchObject({ status: 'awaiting_payment', confirmedAt: new Date(), holdUntil: new Date(Date.now() + 72 * HOUR), athleteId: null, payment: null });
    expect((await row(other)).status).toBe('declined');
    expect(await db.select().from(sessionHistory).where(and(eq(sessionHistory.sessionId, slot.id), eq(sessionHistory.action, 'invitation_accepted')))).toMatchObject([{ actorType: 'email_link', actorId: null }]);
    expect(await availability(slot)).toBe('unavailable');
    expect([await athleteOf(r), await bookings(slot)]).toEqual([[], []]);
    await sent(3);
    const [family, coach, declined] = ['pat@example.com', u.coach.emails[0], 'two@example.com'].map((to) => mails().find((m) => m.to === to)!);
    expect(family.links).toEqual({ 'Pay for the evaluation': 'https://pay.example.com/1', 'Sign the waiver': 'https://waiver.example.com/1' });
    expect(coach.links['See the requests']).toBe('https://app.example.com/sessions/requests');
    expect(JSON.stringify(coach)).not.toMatch(/Sam|Eval[0-9a-f]{8}|Pat|pat@|2011/);
    expect(declined.links['See other times']).toBeTruthy();

    expect((await accept(token)).body.status).toBe('awaiting_payment'); // again: the same answer, and nothing more
    expect(sender).toHaveBeenCalledTimes(3);
    expect((await act(r, 'complete', { payment: 'paid', athleteId: null })).body).toEqual({ status: 'booked', emailed: true });
    const [athlete] = await athleteOf(r);
    expect(athlete).toMatchObject({ parentEmail: 'pat@example.com', isActive: false, sports: [] });
    expect((await lookUp(token)).body).toMatchObject({ status: 'booked', until: null, next: null });
    later(74 * HOUR);
    expect((await lookUp(token)).body.status).toBe('booked');
  });

  it('after the hold the link still works, without a held time or the payment link, and the coach can still book', async () => {
    const { r, token } = await invited(await mkSlot(FAR));
    await accept(token);
    await sent(2);
    later(72 * HOUR);
    for (const res of [await lookUp(token), await accept(token)]) expect([res.status, res.body]).toEqual([200, expect.objectContaining({ status: 'awaiting_payment', until: null, next: null })]);
    expect((await act(r, 'complete', { payment: 'paid', athleteId: null })).body.status).toBe('booked');
    expect((await lookUp(token)).body.status).toBe('booked');
  });
});

describe('accept, with nothing to pay', () => {
  it('books a new, paused athlete at once and invites the parent; the address is proven', async () => {
    const slot = await mkSlot();
    const { r, token } = await invited(slot, { payment: 'waived' });
    expect((await lookUp(token)).body.payment).toBe('waived');
    expect((await accept(token)).body).toMatchObject({ status: 'booked', until: null, next: null });
    const [athlete, ...more] = await athleteOf(r);
    expect(more).toEqual([]);
    expect(athlete).toMatchObject({ parentEmail: 'pat@example.com', coppaStatus: 'not_applicable', isActive: false, phoneNumbers: null, sports: [] });
    expect(await db.select().from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, athlete.id))).toMatchObject([{ parentEmail: 'pat@example.com', parentUserId: null }]);
    expect(await db.select().from(sessionAthleteSettings).where(eq(sessionAthleteSettings.athleteId, athlete.id))).toMatchObject([{ pausedAt: expect.any(Date), pausedBy: u.coach.id }]);
    expect(await bookings(slot)).toMatchObject([{ athleteId: athlete.id, status: 'active', bookedBy: u.coach.id, overrides: ['paused'] }]);
    expect(await row(r)).toMatchObject({ status: 'booked', payment: 'waived', athleteId: athlete.id });
    await vi.waitFor(() => expect(parentInvite).toHaveBeenCalledTimes(1));
    await sent(1); // the coach
    await sendQueued();
    const booked = mails().find((m) => m.to === 'pat@example.com')!;
    expect(booked.text).toContain('1 Track Rd');
    expect(booked.links['Sign the waiver']).toBe('https://waiver.example.com/1');
  });

  it('an adult accepts for themself', async () => {
    const { r, token } = await invited(await mkSlot({ levels: ['adult'] }), { ...SELF, payment: 'waived', contactEmail: 'me@example.com' });
    expect((await accept(token)).body.status).toBe('booked');
    expect((await athleteOf(r))[0]).toMatchObject({ emails: ['me@example.com'], parentEmail: null });
    await vi.waitFor(() => expect(athleteInvite).toHaveBeenCalledTimes(1));
    await sent(1);
  });

  it('under 13: nobody is booked before parental consent, then the coach books with one click', async () => {
    const slot = await mkSlot(FAR);
    const { r, token } = await invited(slot, { payment: 'waived', birthDate: '2016-03-01' });
    expect((await accept(token)).body).toMatchObject({ status: 'awaiting_consent', next: null });
    const [athlete] = await athleteOf(r);
    expect(athlete.coppaStatus).toBe('pending_consent');
    await vi.waitFor(() => expect(consentEmail).toHaveBeenCalledTimes(1));
    await sent(1);
    expect(parentInvite).not.toHaveBeenCalled();
    expect(await bookings(slot)).toEqual([]);
    expect((await act(r, 'book')).body.code).toBe('needs_consent');
    const { parentConsentId } = (await athleteOf(r))[0];
    expect((await coppaService.confirmConsent({ consentId: parentConsentId!, aiConsentGranted: false })).success).toBe(true);
    expect((await act(r, 'book')).body.status).toBe('booked');
    expect(await bookings(slot)).toHaveLength(1);
  });

  describe('when the family said "Yes" or "Not sure" about an injury in a request of their own, the coach calls first', () => {
    /** Accepts an invitation with nothing to pay, after a request of the family in another session */
    const after = async (own: object, over: { slot?: object; invite?: object; same?: boolean } = {}) => {
      const slot = await mkSlot(over.slot);
      const { r, token } = await invited(slot, { payment: 'waived', ...over.invite });
      await ask(over.same ? slot : await mkSlot(FAR), { athleteLastName: r.athleteLastName, ...own });
      return { slot, r, res: await accept(token) };
    };

    it('in the same session or another one: nothing is booked until the coach does it', async () => {
      for (const [same, injuryAnswer] of [[true, 'yes'], [false, 'not_sure']] as const) {
        sender.mockClear();
        const { slot, r, res } = await after({ injuryAnswer }, { same });
        expect(res.body).toMatchObject({ status: 'awaiting_payment', payment: 'waived', next: null });
        expect([await athleteOf(r), await bookings(slot)]).toEqual([[], []]);
        expect(await shown(r)).toMatchObject({ status: 'awaiting_payment', payment: 'waived', injuryAnswer, contactPhone: '512-555-0100', sport: 'Soccer' });
        await sent(2);
        const [family, coach] = ['pat@example.com', u.coach.emails[0]].map((to) => mails().find((m) => m.to === to)!);
        expect(family.text).toMatch(/nothing to pay/);
        expect(coach.text).toMatch(/not booked yet/);
        for (const { subject, text } of [family, coach]) expect(subject + text).not.toMatch(/injur|doctor|call first|Sam/i); // health information stays in the app
        expect((await act(r, 'complete', { payment: 'waived', athleteId: null })).body.status).toBe('booked');
        expect(await bookings(slot)).toHaveLength(1);
        await db.delete(evaluationRequests).where(eq(evaluationRequests.organizationId, org));
      }
    });

    it('under 13, the parent is not asked for consent before that', async () => {
      const { r, res } = await after({ birthDate: '2016-03-01' }, { slot: FAR, invite: { birthDate: '2016-03-01' } });
      expect(res.body.status).toBe('awaiting_payment');
      expect(await athleteOf(r)).toEqual([]);
      await sent(2);
      expect(consentEmail).not.toHaveBeenCalled();
    });

    it('also from a declined request, or one sent from pat+soccer@', async () => {
      expect((await after({ status: 'declined', closedAt: new Date() })).res.body.status).toBe('awaiting_payment');
      await sent(2);
      sender.mockClear();
      await db.delete(evaluationRequests).where(eq(evaluationRequests.organizationId, org));
      expect((await after({ contactEmail: 'pat+soccer@example.com' })).res.body.status).toBe('awaiting_payment');
      await sent(2);
    });

    it('an older answer moves alone: the phone and sport are those of the request for this session', async () => {
      const slot = await mkSlot();
      const { r, token } = await invited(slot, { payment: 'waived' });
      const own = { athleteLastName: r.athleteLastName };
      await ask(await mkSlot(FAR), { ...own, injuryAnswer: 'yes', contactPhone: '512-555-0111', sport: 'Tennis', confirmedAt: new Date(Date.now() - HOUR) });
      await ask(slot, { ...own, injuryAnswer: null }); // not asked
      expect((await accept(token)).body.status).toBe('awaiting_payment');
      await sent(2);
      expect(await row(r)).toMatchObject({ injuryAnswer: 'yes', contactPhone: '512-555-0100', sport: 'Soccer' });
    });

    it('the last answer counts', async () => {
      const slot = await mkSlot();
      const { r, token } = await invited(slot, { payment: 'waived' });
      const own = { athleteLastName: r.athleteLastName };
      await ask(await mkSlot(FAR), { ...own, injuryAnswer: 'yes', confirmedAt: new Date(Date.now() - 2 * HOUR) });
      await ask(await mkSlot(FAR), { ...own, injuryAnswer: 'no', confirmedAt: new Date(Date.now() - HOUR) });
      await ask(await mkSlot(FAR), { ...own, injuryAnswer: null }); // not asked
      expect((await accept(token)).body.status).toBe('booked');
      await sent(1);
      expect(await row(r)).toMatchObject({ injuryAnswer: null, contactPhone: null }); // a "No" for another day is not one for this day
    });

    it.each([
      ['"No"', { injuryAnswer: 'no' }], ['not asked', { injuryAnswer: null }], ['not confirmed', { status: 'unconfirmed', confirmedAt: null }],
      ['another child', { athleteFirstName: 'Ana' }], ['another birth date', { birthDate: '2011-03-02' }], ['another family', { contactEmail: 'kim@example.com' }],
    ])('books at once otherwise: %s', async (_, own) => {
      expect((await after(own)).res.body.status).toBe('booked');
      await sent(1);
    });

    it('a request to another organization does not count, nor does that organization learn of it', async () => {
      const slot = await mkSlot();
      const { r, token } = await invited(slot, { payment: 'waived' });
      const [place] = await db.insert(sessionLocations).values({ organizationId: otherOrg, publicArea: 'Austin', address: '2 Track Rd' }).returning();
      await ask(await mkSlot({ ...FAR, organizationId: otherOrg, locationId: place.id }), { athleteLastName: r.athleteLastName });
      expect((await accept(token)).body.status).toBe('booked');
      await sent(1);
    });
  });

  it('two invitations of one child: the second makes no second account, and the coach says who it is', async () => {
    const lastName = `Eval${uid()}`;
    const [one, two] = [await mkSlot(), await mkSlot({ ...FAR, name: 'Second' })];
    const a = await invited(one, { payment: 'waived', athleteLastName: lastName });
    const b = await invited(two, { payment: 'waived', athleteLastName: lastName, contactEmail: 'mom@example.com' });
    expect((await accept(a.token)).body.status).toBe('booked');
    await sent(1);
    sender.mockClear();
    const res = await accept(b.token);
    expect([res.status, res.body]).toEqual([200, expect.objectContaining({ status: 'awaiting_payment', payment: 'waived', until: 'Thursday, January 7 at 9:00 AM Central Time', next: null })]);
    const [child, ...more] = await athleteOf(a.r);
    expect(more).toEqual([]);
    expect(await bookings(two)).toEqual([]);
    await sent(2);
    const [family, coach] = ['mom@example.com', u.coach.emails[0]].map((to) => mails().find((m) => m.to === to)!);
    expect(family.text).toMatch(/nothing to pay/);
    expect(family.text).not.toMatch(/Pay|payment/);
    expect(coach.text).toMatch(/not booked yet/);
    expect((await shown(b.r)).matches.map((m: any) => m.athleteId)).toContain(child.id);
    expect((await act(b.r, 'complete', { payment: 'waived', athleteId: child.id, accept: ['paused'] })).body).toEqual({ status: 'booked', emailed: null });
    expect(await athleteOf(a.r)).toHaveLength(1);
  });

  it('two invitations of one child accepted at once make one account', async () => {
    const lastName = `Eval${uid()}`;
    const both = [];
    for (const over of [{}, FAR]) both.push(await invited(await mkSlot(over), { payment: 'waived', athleteLastName: lastName, contactEmail: `${uid()}@example.com` }));
    const answers = await Promise.all(both.map(({ token }) => accept(token)));
    expect(answers.map((a) => a.body.status).sort()).toEqual(['awaiting_payment', 'booked']);
    expect(await athleteOf(both[0].r)).toHaveLength(1);
    await sent(3);
  });

  it('says that the email of the consent or the account did not go out, to the family and the coaches', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    consentEmail.mockResolvedValue(false);
    parentInvite.mockResolvedValue(false);
    for (const [birthDate, status] of [['2016-03-01', 'awaiting_consent'], ['2011-03-01', 'booked']]) {
      sender.mockClear();
      const { token } = await invited(await mkSlot(FAR), { payment: 'waived', birthDate });
      expect((await accept(token)).body).toMatchObject({ status, emailed: false });
      await sent(1);
      expect(mails()[0].text).toMatch(/could not be sent/);
    }
    vi.mocked(console.error).mockRestore();
    consentEmail.mockResolvedValue(true);
    const { token } = await invited(await mkSlot(FAR), { payment: 'waived', birthDate: '2016-03-01' });
    expect((await accept(token)).body.emailed).toBe(true);
    await sent(1);
    expect(mails()[0].text).not.toMatch(/could not be sent/);
  });

  it('writes nothing when a step fails', async () => {
    const { r, token } = await invited(await mkSlot(), { payment: 'waived' });
    const failing = vi.spyOn(storage, 'addUserToOrganization').mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect((await accept(token)).status).toBe(500);
    failing.mockRestore();
    expect(await athleteOf(r)).toEqual([]);
    expect(await row(r)).toMatchObject({ status: 'invited', confirmedAt: null });
    expect(sender).not.toHaveBeenCalled();
    expect((await accept(token)).status).toBe(200);
    await sent(1);
  });
});

describe('one place', () => {
  it('two families accept at once: one gets it, and the other makes no account', async () => {
    const slot = await mkSlot();
    const both = [await invited(slot, { payment: 'waived' }), await invited(slot, { payment: 'waived', contactEmail: 'two@example.com' })];
    const answers = await Promise.all(both.map(({ token }) => accept(token)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)!.body.code).toBe('unavailable');
    expect(await bookings(slot)).toHaveLength(1);
    expect((await Promise.all(both.map(({ r }) => athleteOf(r)))).flat()).toHaveLength(1);
    await sent(1);
  });

  it('pressed twice at once: one athlete, one booking, one invitation', async () => {
    const slot = await mkSlot();
    const { r, token } = await invited(slot, { payment: 'waived' });
    expect((await Promise.all([accept(token), accept(token)])).map((a) => a.body.status)).toEqual(['booked', 'booked']);
    expect([(await athleteOf(r)).length, (await bookings(slot)).length]).toEqual([1, 1]);
    await sent(1);
    expect(parentInvite).toHaveBeenCalledTimes(1);
  });

  it('an own request of the family for the same athlete goes, without a decline email', async () => {
    const slot = await mkSlot();
    const { r, token } = await invited(slot);
    const own = await ask(slot, { athleteLastName: r.athleteLastName });
    await accept(token);
    await sent(2);
    expect(await row(own)).toBeUndefined();
    expect(mails().map((m) => m.subject).join()).not.toMatch(/Your evaluation request/);
  });

  it('keeps what the family answered in their own request, and the link still works', async () => {
    const slot = await mkSlot();
    const { r, token } = await invited(slot);
    await ask(slot, { athleteLastName: r.athleteLastName, injuryAnswer: 'yes' });
    await accept(token);
    await sent(2);
    expect(await shown(r)).toMatchObject({ status: 'awaiting_payment', injuryAnswer: 'yes', contactPhone: '512-555-0100', sport: 'Soccer' });
    expect((await lookUp(token)).body.status).toBe('awaiting_payment');
    expect((await request(app).post('/api/public/evaluation-requests/lookup').send({ token })).status).toBe(404);
    expect(mails().find((m) => m.to === 'pat@example.com')!.text).toContain('You accepted the invitation');
    await act(r, 'complete', { payment: 'paid', athleteId: null });
    expect((await athleteOf(r))[0].sports).toEqual(['Soccer']);
  });

  it('an unconfirmed request is not taken over: nobody proved who typed it', async () => {
    const slot = await mkSlot();
    const { r, token } = await invited(slot);
    const own = await ask(slot, { athleteLastName: r.athleteLastName, status: 'unconfirmed', confirmedAt: null });
    await accept(token);
    await sent(2);
    expect(await row(own)).toBeUndefined();
    expect(await row(r)).toMatchObject({ injuryAnswer: null, contactPhone: null, sport: null });
  });
});

describe('the coach changes the session', () => {
  it('no move or deletion while an invitation is open; cancelling ends it without an email', async () => {
    const slot = await mkSlot(FAR);
    const { r, token } = await invited(slot);
    const { location: l, ...s } = (await send(u.coach, 'get', `/api/sessions/${slot.id}`)).body;
    const { name, focus, levels, sessionDate, endTime, spots, bookingMode, hidden, updatedAt } = s;
    const move = () => send(u.coach, 'put', `/api/sessions/${slot.id}`, { name, focus, levels, locationId: l.id, sessionDate, startTime: '16:00', endTime, spots, bookingMode, hidden, updatedAt, publish: false });
    for (const res of [await move(), await send(u.coach, 'delete', `/api/sessions/${slot.id}`)]) expect([res.status, res.body.code]).toEqual([409, 'has_requests']);
    expect(s.waitingRequests).toBe(0); // nothing for the coach to answer
    expect((await send(u.coach, 'post', `/api/sessions/${slot.id}/cancel`, {})).status).toBe(200);
    expect(await shown(r)).toBeUndefined();
    expect((await accept(token)).status).toBe(404);
    expect(sender).not.toHaveBeenCalled();
  });

  it('after acceptance, a cancelled session is not shown as booked', async () => {
    const slot = await mkSlot();
    const { token } = await invited(slot, { payment: 'waived' });
    await accept(token);
    await sent(1);
    await send(u.coach, 'post', `/api/sessions/${slot.id}/cancel`, {});
    expect((await lookUp(token)).body.code).toBe('unavailable');
  });
});

describe('the cleanup job', () => {
  it('deletes an invitation nobody accepted 7 days after its link ended, also when the session started first', async () => {
    const [far, soon] = [await invited(await mkSlot(FAR)), await invited(await mkSlot())];
    const jobAt = async (hours: number, ms: number) => {
      vi.setSystemTime(new Date(Date.parse(NOW) + hours * HOUR + ms));
      await cleanUpEvaluationRequests();
      return Promise.all([soon, far].map(async ({ r }) => (await row(r))?.status));
    };
    const WEEK = 7 * 24;
    expect(await jobAt(32 + WEEK, -1000)).toEqual(['invited', 'invited']);
    expect(await jobAt(32 + WEEK, 0)).toEqual([undefined, 'invited']);
    expect(await jobAt(72 + WEEK, -1000)).toEqual([undefined, 'invited']);
    expect(await jobAt(72 + WEEK, 0)).toEqual([undefined, undefined]);
  });

  it('deletes a withdrawn one once its link would have ended', async () => {
    const { r } = await invited(await mkSlot(FAR));
    await act(r, 'decline');
    later(72 * HOUR - 1000);
    await cleanUpEvaluationRequests();
    expect(await row(r)).toBeDefined();
    later(1000);
    await cleanUpEvaluationRequests();
    expect(await row(r)).toBeUndefined();
  });
});
