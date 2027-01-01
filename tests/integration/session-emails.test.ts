/**
 * Integration tests: session emails and the cancel link (AM-FEAT-038, PR 8; requirements E1-E7, E9, E10, F3, M1, M7, R5).
 *
 * The sender is always mocked. Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/session-emails.test.ts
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
import { addDays } from '@shared/training-sessions';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  athleteSafetyInfo, auditLogs, emailVerificationTokens, evaluationRequests, invitations, organizations, parentalConsents, parentAthleteLinks, sessionAthleteSettings, sessionBookings, sessionCancelTokens, sessionEmailOutbox, sessionHistory,
  sessionLocations, sessionSettings, trainingPrograms, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { emailService } from '../../packages/api/services/email-service';
import { bookAthlete, endBooking, endFutureBookings, setReply } from '../../packages/api/services/session-booking-service';
import { queueReminderEmails, queueWeeklyEmails, sendNextSessionEmail } from '../../packages/api/services/session-email-service';
import { deleteAthleteSessionData, exportAthleteSessionData } from '../../packages/api/services/athlete-session-data';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
const limits = vi.hoisted(() => ({ on: false }));
vi.mock('../../packages/api/utils/rate-limit-utils', async (original) => ({ ...(await original<object>()), shouldSkipRateLimiting: () => !limits.on }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'smail_';
const PASSWORD = 'CoachPassword1!';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const NIGHT = '2027-01-05T04:00:00Z'; // the same Monday, 22:00
const SEVEN = '2027-01-05T13:00:00.000Z'; // Tuesday, 7:00
const PARENT = 'parent@example.com';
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
/** What redeeming the emailed link leaves behind */
const prove = (userId: string, email: string) =>
  db.insert(emailVerificationTokens).values({ userId, email, token: crypto.randomUUID(), isUsed: true, expiresAt: new Date('2027-01-01') });
/** Every address is verified, unless told otherwise */
const mkUser = async (tag: string, { proven = true, ...extra }: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '1990-01-01', username: `${PREFIX}${tag}_${id}`, firstName: `First${tag}`, lastName: `Last${tag}`, fullName: `First${tag} Last${tag}`,
    emails: [`${tag}@example.com`], password: hash, isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  if (proven) for (const email of row.emails ?? []) await prove(row.id, email);
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) => db.insert(userOrganizations).values({ userId, organizationId, role } as any);
/** 15 years old with a parent email, unless told otherwise */
const mkAthlete = async (tag: string, extra: Record<string, unknown> = {}) => {
  const athlete = await mkUser(tag, { birthDate: '2011-05-01', parentEmail: PARENT, ...extra });
  await join(athlete.id, org, 'athlete');
  return athlete;
};
const send = async (who: any, method: 'get' | 'post' | 'put', url: string, body?: object) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return request(app)[method](url).set('Cookie', cookies[who.id]).send(body);
};

/** Default: Thursday January 7, 17:00 to 18:00 in Chicago (23:00Z), so never within 12 hours of NOW or NIGHT */
const mkSession = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Acceleration', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-07', startTime: '17:00',
    endTime: '18:00', timeZone: 'America/Chicago', spots: 9, bookingMode: 'open', status: 'published', ...over,
  } as any).returning())[0];
const add = async (session: any, athlete: any, over: object = {}) => {
  const res = await send(u.coach, 'post', `/api/sessions/${session.id}/bookings`, { athleteId: athlete.id, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const cancel = (session: any, body: object = {}) => send(u.coach, 'post', `/api/sessions/${session.id}/cancel`, body);
const edit = async (session: any, over: object) => {
  const { name, focus, levels, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, location: l } =
    (await send(u.coach, 'get', `/api/sessions/${session.id}`)).body;
  const res = await send(u.coach, 'put', `/api/sessions/${session.id}`, {
    name, focus, levels, locationId: l.id, sessionDate, startTime, endTime, spots, bookingMode, hidden, updatedAt, publish: false, ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const setSettings = (values: Partial<typeof sessionSettings.$inferInsert>) => db.update(sessionSettings).set(values).where(eq(sessionSettings.organizationId, org));

const queued = async () => db.select().from(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds)).orderBy(asc(sessionEmailOutbox.createdAt));
const clearQueue = () => db.delete(sessionEmailOutbox).where(inArray(sessionEmailOutbox.organizationId, orgIds));
const sender = vi.spyOn(emailService, 'sendSessionEmail');
interface Mail { to: string; subject: string; text: string; links: Record<string, string>; key: string; replyTo?: string; from?: string }
/** Sends everything that is due, and returns what went out during this call */
const deliver = async (): Promise<Mail[]> => {
  sender.mockClear();
  while (await sendNextSessionEmail());
  return sender.mock.calls.map(([to, { subject, lines, replyTo, organizationName }, key]) => ({
    to, subject, key, replyTo, from: organizationName,
    text: lines.map((l) => (typeof l === 'string' ? l : `[${l.label}]`)).join('\n'),
    links: Object.fromEntries(lines.flatMap((l) => (typeof l === 'string' ? [] : [[l.label, l.url]]))),
  }));
};
const to = (mails: Mail[]) => mails.map((m) => m.to).sort();
const GOOGLE = 'Add to Google Calendar';
const OLD_ENTRY = 'If you added an earlier time or place to your calendar, delete the old entry.';
const calendarLabels = (mail: Mail) => Object.keys(mail.links).filter((label) => label.endsWith('to Google Calendar'));
const inCalendar = (mail: Mail, label = GOOGLE) => Object.fromEntries(new URL(mail.links[label]).searchParams);
/** The cancel link of a new booking's email to the parent */
const tokenFor = async (session: any, athlete: any) => {
  await clearQueue();
  await add(session, athlete);
  const url = (await deliver()).find((m) => m.to === (athlete.parentEmail ?? athlete.emails[0]))!.links['Cancel here'];
  return new URL(url).searchParams.get('token')!;
};
const lookUp = (token: unknown) => request(app).post('/api/public/session-cancel/lookup').send({ token });
/** The one booking of a link that is not a weekly one */
const bookingOfLink = async (token: unknown) => typeof token !== 'string' ? undefined
  : (await db.select({ id: sessionCancelTokens.bookingId }).from(sessionCancelTokens).where(eq(sessionCancelTokens.tokenHash, crypto.createHash('sha256').update(token).digest('hex'))))[0]?.id;
const useLink = async (token: unknown, bookingId?: string) => request(app).post('/api/public/session-cancel').send({ token, bookingId: bookingId ?? await bookingOfLink(token) ?? crypto.randomUUID() });
const answerLink = (token: unknown, bookingId: string, reply: string, startsAt: string) => request(app).post('/api/public/session-cancel/reply').send({ token, bookingId, reply, startsAt });
const bookingsOf = (athlete: any) => db.select().from(sessionBookings).where(eq(sessionBookings.athleteId, athlete.id)).orderBy(asc(sessionBookings.bookedAt));

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  hash = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
  app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  await registerRoutes(app);
  // After registerRoutes: it creates the admin on a new database, and a password date in 2027 ends all its later sessions
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  org = await mkOrg('org');
  otherOrg = await mkOrg('other');
  for (const tag of ['coach', 'orgadmin', 'othercoach']) u[tag] = await mkUser(tag);
  await join(u.coach.id, org, 'coach');
  await join(u.orgadmin.id, org, 'org_admin');
  await join(u.othercoach.id, otherOrg, 'coach');
  u.parent = await mkUser('parent');
  u.teen = await mkAthlete('teen');
  u.adult = await mkAthlete('adult', { birthDate: '1995-01-01' }); // the parent email is still on file
});

beforeEach(async () => {
  vi.setSystemTime(new Date(NOW));
  vi.stubEnv('APP_URL', 'https://app.example.com');
  limits.on = false;
  sender.mockReset().mockResolvedValue(true);
  for (const table of [sessionEmailOutbox, sessionHistory, sessionBookings, trainingSessions, sessionLocations, sessionAthleteSettings, athleteSafetyInfo, waiverRecords, sessionSettings]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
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

describe('confirmation (E1, E3)', () => {
  it('goes to the parent and the athlete, with session, time, address, waiver and cancel link; sent once', async () => {
    await add(await mkSession(), u.teen);
    const mails = await deliver();
    expect(to(mails)).toEqual([PARENT, 'teen@example.com']);
    const parent = mails.find((m) => m.to === PARENT)!;
    expect(parent.text).toContain('Your athlete is signed up:\nAcceleration\nThursday, January 7, 5:00 PM to 6:00 PM (Central Time)\n1 Track Rd');
    expect(parent.links['Sign the waiver']).toBe('https://waiver.example.com/sign');
    expect(parent.links['Cancel here']).toMatch(/^https:\/\/app\.example\.com\/cancel-booking\?token=[0-9a-f]{64}$/);
    expect(mails.find((m) => m.to === 'teen@example.com')!.text).toContain('You are signed up:');
    const [{ name }] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, org));
    for (const mail of mails) expect(mail).toMatchObject({ from: name, replyTo: undefined });
    expect(await deliver()).toEqual([]);
    expect((await queued()).every((m) => m.sentAt && !m.gaveUpAt && !m.lastError && m.attempts === 1)).toBe(true);
  });

  it('asks for the waiver only when none is on file', async () => {
    await db.insert(waiverRecords).values({
      organizationId: org, athleteId: u.teen.id, signerName: 'Pat', signedOn: '2026-12-01', waiverVersion: 1, copyLocation: 'Binder', signedByGuardian: true,
    });
    await add(await mkSession(), u.teen);
    for (const mail of await deliver()) expect(mail.text).not.toMatch(/waiver/i);
  });

  it('M1: an athlete added to a draft is told when it is published, once, with the new time', async () => {
    const session = await mkSession({ status: 'draft' });
    await add(session, u.teen);
    expect(await queued()).toEqual([]);
    await edit(session, { spots: 5 });
    expect(await queued()).toEqual([]);
    await edit(session, { publish: true, startTime: '16:00' });
    const mails = await deliver();
    expect(mails).toHaveLength(2);
    for (const mail of mails) expect(mail.text).toMatch(/signed up:\n[\s\S]*4:00 PM to 6:00 PM/);
  });

  it('a walk-up added after the start gets no email', async () => {
    await add(await mkSession({ sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:30' }), u.teen);
    expect(await queued()).toEqual([]);
  });

  it('nothing is queued when the change is rolled back', async () => {
    const session = await mkSession();
    await expect(db.transaction(async (tx) => {
      await bookAthlete(tx, { sessionId: session.id, athleteId: u.teen.id, actor: { type: 'coach', id: u.coach.id } });
      throw new Error('later step failed');
    })).rejects.toThrow('later step failed');
    expect(await queued()).toEqual([]);
  });
});

const LEVELS = { youth: ['middle_school', 'high_school'], adult: ['adult'] };
describe('who gets it (E2, E5)', () => {
  it.each<[string, object, keyof typeof LEVELS, string[]]>([
    ['an adult: never the parent', { birthDate: '1995-01-01' }, 'adult', ['who@example.com']],
    ['under 13: the parent only', { birthDate: '2017-03-01', coppaStatus: 'consented' }, 'youth', [PARENT]],
    ["a minor whose parent email is the athlete's own: one copy, to the parent", { parentEmail: 'WHO@example.com' }, 'youth', ['WHO@example.com']],
    ['under 13 with only that address: the parent', { birthDate: '2017-03-01', coppaStatus: 'consented', parentEmail: 'who@example.com' }, 'youth', ['who@example.com']],
    ["a parent email that is the athlete's second address: both", { emails: ['who@example.com', PARENT] }, 'youth', [PARENT, 'who@example.com']],
    ['invented addresses are skipped', { emails: ['who@temp.local', 'real@example.com'], parentEmail: 'p@placeholder.com' }, 'youth', ['real@example.com']],
    ['only invented addresses: nobody', { emails: ['who@temp.local'], parentEmail: 'p@ocr-import.local' }, 'youth', []],
    ['a minor without an own address', { emails: [] }, 'youth', [PARENT]],
  ])('%s', async (_name, extra, group, expected) => {
    await add(await mkSession({ levels: LEVELS[group] }), await mkAthlete('who', extra), { accept: ['no_parent_email'] });
    expect(to(await deliver())).toEqual(expected);
  });

  it('without a date of birth: 13 must be proven by the birth year, and the group set by the coach decides adult', async () => {
    const teen = await mkAthlete('byyear', { birthDate: null, birthYear: 2011 });
    const child = await mkAthlete('unproven', { birthDate: null, birthYear: null, coppaStatus: 'consented' });
    const grown = await mkAthlete('grown', { birthDate: null, birthYear: null });
    for (const [athlete, coachSetGroup] of [[teen, 'youth'], [child, 'youth'], [grown, 'adult']] as const) {
      await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id, coachSetGroup });
      await add(await mkSession({ levels: LEVELS[coachSetGroup] }), athlete);
    }
    expect(to(await deliver())).toEqual(['byyear@example.com', 'grown@example.com', PARENT, PARENT]);
  });

  it.each<[string, object, string[]]>([
    ['birth year', { birthYear: 2012 }, ['grouped@example.com']],
    ['minor flag', { birthYear: 1995, isMinor: true }, ['grouped@example.com']],
    ['birth year that does not prove 13', { birthYear: 2015, coppaStatus: 'consented' }, []],
  ])('the group adult set by a coach does not make a known minor an adult: %s', async (_name, known, own) => {
    const athlete = await mkAthlete('grouped', { birthDate: null, ...known });
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id, coachSetGroup: 'adult' });
    const session = await mkSession({ levels: ['adult'], sessionDate: '2027-01-06' });
    vi.setSystemTime(new Date(NIGHT));
    await add(session, athlete);
    expect(to(await deliver())).toEqual([PARENT]);
    vi.setSystemTime(new Date(SEVEN));
    expect(to(await deliver())).toEqual(own);
    vi.setSystemTime(new Date('2027-01-05T15:00:00Z')); // 9:00 the day before
    await db.update(trainingSessions).set({ updatedAt: new Date(NIGHT) }).where(eq(trainingSessions.id, session.id));
    await queueReminderEmails();
    expect(to(await deliver())).toEqual([...own, PARENT]);
    await cancel(session);
    expect(to(await deliver())).toEqual([...own, PARENT]);
  });
});

describe('only verified addresses', () => {
  /** Books, then cancels the session; the addresses of the emails that went out */
  const mailedTo = async (athlete: any, group: keyof typeof LEVELS = 'youth') => {
    const session = await mkSession({ levels: LEVELS[group] });
    await add(session, athlete, { accept: ['no_parent_email'] });
    const booked = to(await deliver());
    await cancel(session);
    expect(to(await deliver()), 'cancellation').toEqual(booked);
    return booked;
  };
  const adult = { birthDate: '1995-01-01' };

  it('nobody else gets anything, whatever the account says: athlete, parent and coaches', async () => {
    expect(await mailedTo(await mkAthlete('unproven', { ...adult, proven: false }), 'adult')).toEqual([]);
    const teen = await mkAthlete('unproven', { proven: false, parentEmail: 'unproven_parent@example.com' });
    expect(await mailedTo(teen)).toEqual([]);
    expect((await queued()).every((m) => m.gaveUpAt && !m.sentAt)).toBe(true);

    const newCoach = await mkUser('newcoach', { proven: false });
    await join(newCoach.id, org, 'coach');
    try {
      await clearQueue();
      await useLink(await tokenFor(await mkSession({ sessionDate: '2027-01-04' }), u.teen));
      expect(to(await deliver())).toEqual(['coach@example.com', 'orgadmin@example.com', PARENT, 'teen@example.com']);
    } finally {
      await db.delete(userOrganizations).where(eq(userOrganizations.userId, newCoach.id));
    }
  });

  it('verification does not carry over to a new address; verifying that one does it', async () => {
    const athlete = await mkAthlete('changed', adult);
    expect(await mailedTo(athlete, 'adult')).toEqual(['changed@example.com']);
    await storage.updateUser(athlete.id, { emails: ['new@example.com'] });
    expect((await storage.getUser(athlete.id))!.isEmailVerified).toBe(false);
    const { token } = await storage.createEmailVerificationToken(athlete.id, 'new@example.com');
    expect(await mailedTo(athlete, 'adult')).toEqual([]); // sent, not redeemed
    expect((await storage.verifyEmailToken(token)).success).toBe(true);
    expect(await mailedTo(athlete, 'adult')).toEqual(['new@example.com']);
  });

  it('is checked when the email is sent, not when it is queued', async () => {
    const athlete = await mkAthlete('later', { ...adult, proven: false });
    await add(await mkSession({ levels: ['adult'] }), athlete);
    await prove(athlete.id, 'Later@Example.com');
    expect(to(await deliver())).toEqual(['later@example.com']);
  });

  it('a verified second address is used when the first is not', async () => {
    const athlete = await mkAthlete('two', { ...adult, proven: false, emails: ['two@example.com', 'second@example.com'] });
    await prove(athlete.id, 'second@example.com');
    expect(await mailedTo(athlete, 'adult')).toEqual(['second@example.com']);
  });

  it("another account's proof does not verify the athlete's own address", async () => {
    const athlete = await mkAthlete('borrowed', { ...adult, proven: false, emails: [PARENT] });
    expect(await mailedTo(athlete, 'adult')).toEqual([]);
  });

  it('the address of a Google or Apple account counts, until it is another one', async () => {
    const athlete = await mkAthlete('oauth', { ...adult, proven: false, oauthEmail: 'OAuth@example.com', oauthEmailVerified: true });
    expect(await mailedTo(athlete, 'adult')).toEqual(['oauth@example.com']);
    await storage.updateUser(athlete.id, { emails: ['other@example.com'] });
    expect(await mailedTo(athlete, 'adult')).toEqual([]);
  });

  it('a parent address: by the consent the parent confirmed for this child, not by a denial or a consent for another child', async () => {
    const consent = (athleteUserId: string, parentEmail: string, confirmedAt: Date | null) =>
      db.insert(parentalConsents).values({
        athleteUserId, parentEmail, tokenHash: crypto.randomUUID(), status: confirmedAt ? 'confirmed' : 'revoked', confirmedAt, revokedAt: confirmedAt ? null : new Date(), expiresAt: new Date('2028-01-01'),
      });
    const child = await mkAthlete('consented', { emails: [], parentEmail: 'Consent@example.com' });
    const sibling = await mkAthlete('sibling', { emails: [], parentEmail: 'consent@example.com' });
    await consent(sibling.id, 'consent@example.com', null);
    await consent(child.id, 'consent@example.com', new Date());
    expect(await mailedTo(child)).toEqual(['Consent@example.com']);
    expect(await mailedTo(sibling)).toEqual([]);
    await db.update(users).set({ parentEmail: 'typo@example.com' }).where(eq(users.id, child.id));
    expect(await mailedTo(child)).toEqual([]);
  });

  it('a parent address: by an account that verified it and still has it', async () => {
    const parent = await mkUser('mum');
    const child = await mkAthlete('child', { emails: [], parentEmail: 'mum@example.com' });
    expect(await mailedTo(child)).toEqual(['mum@example.com']);
    await storage.updateUser(parent.id, { emails: ['mum2@example.com'] });
    expect(await mailedTo(child)).toEqual([]);
  });

  it('an accepted invitation is no proof: the account can be verified for another address', async () => {
    const forger = await mkUser('forger', { proven: false, emails: ['victim@example.com', 'forger@example.com'] });
    await prove(forger.id, 'forger@example.com');
    const child = await mkAthlete('invitedchild', { emails: [], parentEmail: 'victim@example.com' });
    await db.insert(invitations).values({
      email: 'victim@example.com', organizationId: org, role: 'parent', playerId: child.id, token: crypto.randomUUID(), isUsed: true, emailSent: true, acceptedBy: forger.id,
      acceptedAt: new Date(), expiresAt: new Date('2028-01-01'),
    });
    expect(await mailedTo(child)).toEqual([]);
  });
});

describe('asking for a verification email', () => {
  const ask = (who: any, email?: string) => send(who, 'post', '/api/enhanced-auth/request-email-verification', { email });
  const mail = vi.spyOn(emailService, 'sendEmailVerification');
  const limited = async (run: () => Promise<void>) => {
    mail.mockReset().mockResolvedValue(true);
    limits.on = true;
    try { await run(); } finally { limits.on = false; }
  };

  it('5 per hour for one account, whatever the address', async () => {
    const who = await mkUser('asker', { emails: ['asker1@example.com', 'asker2@example.com'] });
    const other = await mkUser('asker3');
    await ask(who); // signs in before the limits are on
    await ask(other);
    await limited(async () => {
      for (let i = 0; i < 5; i++) expect((await ask(who, `asker${1 + (i % 2)}@example.com`)).status).toBe(200);
      expect((await ask(who, 'asker2@example.com')).status).toBe(429);
      expect((await ask(other)).status).toBe(200);
      expect(mail).toHaveBeenCalledTimes(6);
    });
  });

  it('5 per hour to one address, from however many accounts', async () => {
    const accounts = await Promise.all(['a', 'b', 'c'].map((n) => mkUser(`flood${n}`, { emails: [n === 'a' ? 'Stranger@example.com' : 'stranger@example.com'] })));
    for (const account of accounts) await ask(account);
    await limited(async () => {
      const statuses: number[] = [];
      for (const account of accounts) for (let i = 0; i < 2; i++) statuses.push((await ask(account)).status);
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
      expect(mail).toHaveBeenCalledTimes(5);
    });
  });
});

describe('coaches who train', () => {
  it('a role change keeps the booking and sends nothing; the next email about it still goes out', async () => {
    const athlete = await mkAthlete('promoted', { birthDate: '1995-01-01' });
    const session = await mkSession({ levels: ['adult'] });
    const bookingId = await add(session, athlete);
    await deliver();
    await storage.updateUserRole(athlete.id, org, 'coach');
    await storage.addUserToOrganization(athlete.id, org, 'org_admin');
    expect((await db.select().from(sessionBookings).where(eq(sessionBookings.id, bookingId)))[0].status).toBe('active');
    expect(await deliver()).toEqual([]);
    await cancel(session);
    expect(to(await deliver())).toEqual(['promoted@example.com']);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, athlete.id));
  });

  it('a person with two staff roles gets one notice of a cancelled booking', async () => {
    const both = await mkUser('both');
    await join(both.id, org, 'coach');
    await join(both.id, org, 'org_admin');
    await useLink(await tokenFor(await mkSession({ sessionDate: '2027-01-04' }), u.teen));
    expect(to(await deliver()).filter((email) => email === 'both@example.com')).toHaveLength(1);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, both.id));
  });
});

describe('night (E7)', () => {
  it("the parent copy is not held when the athlete has the same address", async () => {
    vi.setSystemTime(new Date(NIGHT));
    await add(await mkSession(), await mkAthlete('shared', { parentEmail: 'shared@example.com' }), { accept: ['no_parent_email'] });
    const [mail, ...rest] = await deliver();
    expect(mail).toMatchObject({ to: 'shared@example.com', text: expect.stringContaining('Your athlete is signed up:') });
    expect(rest).toEqual([]);
  });

  it("holds only the athlete's copy until 7:00 in the organization's zone", async () => {
    vi.setSystemTime(new Date(NIGHT));
    await add(await mkSession(), u.teen);
    await add(await mkSession({ levels: ['adult'] }), u.adult);
    expect(to(await deliver())).toEqual(['adult@example.com', PARENT]);
    expect((await queued()).find((m) => m.recipientEmail === 'teen@example.com')!.sendAt.toISOString()).toBe(SEVEN);
    vi.setSystemTime(new Date(Date.parse(SEVEN) - 1000));
    expect(await deliver()).toEqual([]);
    vi.setSystemTime(new Date(SEVEN));
    expect(to(await deliver())).toEqual(['teen@example.com']);
  });

  it('a minor with no parent email gets it at 7:00', async () => {
    vi.setSystemTime(new Date(NIGHT));
    await add(await mkSession(), await mkAthlete('alone', { parentEmail: null }), { accept: ['no_parent_email'] });
    expect(await deliver()).toEqual([]);
    vi.setSystemTime(new Date(SEVEN));
    expect(to(await deliver())).toEqual(['alone@example.com']);
  });

  it('a change or cancellation of a session within 12 hours is sent at once; a move away from tomorrow morning too', async () => {
    const early = { sessionDate: '2027-01-05', startTime: '08:00', endTime: '09:00' };
    const [moved, off, far] = [await mkSession(early), await mkSession(early), await mkSession()];
    for (const session of [moved, off, far]) await add(session, u.teen);
    await clearQueue();
    vi.setSystemTime(new Date(NIGHT));
    await edit(moved, { sessionDate: '2027-01-08' });
    await cancel(off);
    await cancel(far);
    const mails = await deliver();
    expect(mails.filter((m) => m.to === 'teen@example.com').map((m) => m.subject).sort()).toEqual(['Cancelled: Acceleration, Jan 5', 'Changed: Acceleration, Jan 8']);
    expect(mails.filter((m) => m.to === PARENT)).toHaveLength(3);
  });

  it('a copy that was due in the evening but not sent waits too', async () => {
    vi.setSystemTime(new Date('2027-01-05T02:59:00Z')); // 20:59
    await add(await mkSession(), u.teen);
    vi.setSystemTime(new Date('2027-01-05T03:01:00Z'));
    expect(to(await deliver())).toEqual([PARENT]);
    vi.setSystemTime(new Date(SEVEN));
    expect(to(await deliver())).toEqual(['teen@example.com']);
  });

  it('what is no longer true in the morning is not sent', async () => {
    vi.setSystemTime(new Date(NIGHT));
    const session = await mkSession();
    await send(u.coach, 'post', `/api/sessions/${session.id}/bookings/${await add(session, u.teen)}/remove`, {});
    await add(session, u.teen);
    await deliver();
    vi.setSystemTime(new Date(SEVEN));
    const mails = await deliver();
    expect(mails.map((m) => m.subject)).toEqual(['Signed up: Acceleration, Jan 7']);
  });
});

describe('changes (M7)', () => {
  it('a new date, time or location is sent to booked families with before and after', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    const [other] = await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Round Rock', address: '9 Hill St' }).returning();
    await clearQueue();
    await edit(session, { sessionDate: '2027-01-08', locationId: other.id });
    const mails = await deliver();
    expect(to(mails)).toEqual([PARENT, 'teen@example.com']);
    expect(mails[0].text).toContain('Friday, January 8, 5:00 PM to 6:00 PM (Central Time)\n9 Hill St');
    expect(mails[0].text).toContain('Before: Thursday, January 7, 5:00 PM to 6:00 PM (Central Time), 1 Track Rd');
  });

  it('other edits send nothing', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await clearQueue();
    await edit(session, { name: 'Speed', focus: 'New', spots: 1, bookingMode: 'coach_assigned', hidden: true });
    expect(await queued()).toEqual([]);
  });

  it("only the end time is edited, but the organization's new zone moves the start: the email says so", async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await clearQueue();
    await setSettings({ timeZone: 'America/Denver' });
    await edit(session, { endTime: '18:30' });
    const [mail] = await deliver();
    expect(mail.text).toContain('Thursday, January 7, 5:00 PM to 6:30 PM (Mountain Time)');
    expect(mail.text).toContain('Before: Thursday, January 7, 4:00 PM to 5:00 PM (Mountain Time)');
  });

  it('a change that was undone before it was sent is not sent', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await clearQueue();
    await edit(session, { startTime: '16:00' });
    await db.delete(sessionEmailOutbox).where(eq(sessionEmailOutbox.recipientEmail, PARENT));
    await db.update(trainingSessions).set({ startTime: '17:00' }).where(eq(trainingSessions.id, session.id));
    expect(await deliver()).toEqual([]);
  });

  it("a new address of a saved location: one email per athlete, listing the coming sessions", async () => {
    const [first, second, draft, past] = [
      await mkSession(), await mkSession({ name: 'Speed', sessionDate: '2027-01-08' }), await mkSession({ status: 'draft' }),
      await mkSession({ sessionDate: '2027-01-04', startTime: '07:00', endTime: '08:00' }),
    ];
    for (const session of [first, second, draft, past]) await add(session, u.teen);
    await clearQueue();
    const save = (body: object) => send(u.coach, 'put', `/api/session-locations/${location}`, body);
    await save({ publicArea: 'North Austin', address: '1 Track Rd', mapUrl: null });
    expect(await queued()).toEqual([]);
    await save({ publicArea: 'North Austin', address: '2 Gate Rd', mapUrl: null });
    const mails = await deliver();
    expect(to(mails)).toEqual([PARENT, 'teen@example.com']);
    expect(mails[0].subject).toBe('Changed: 2 sessions');
    expect(mails[0].text).toMatch(/Acceleration\n.*January 7.*\n2 Gate Rd\n\[Add Thursday, January 7, 5:00 PM to Google Calendar\]\nSpeed\n.*January 8.*\n2 Gate Rd\n\[Add Friday, January 8, 5:00 PM to Google Calendar\]\nBefore: 1 Track Rd/);
    expect(mails[0].text).toContain(OLD_ENTRY);
    expect(inCalendar(mails[0], 'Add Friday, January 8, 5:00 PM to Google Calendar')).toMatchObject({ text: 'Speed', location: '2 Gate Rd', dates: '20270108T230000Z/20270109T000000Z' });
  });

  describe('the map link of a location', () => {
    const [MAP, NEW_MAP] = ['https://maps.app.goo.gl/AbC123', 'https://maps.app.goo.gl/XyZ789'];
    const save = async (address: string | null, mapUrl: string | null) => {
      vi.setSystemTime(Date.now() + 60_000); // the version of the email is the time of the save
      expect((await send(u.coach, 'put', `/api/session-locations/${location}`, { publicArea: 'Austin', address, mapUrl })).status).toBe(200);
    };
    const changed = async () => (await deliver()).find((m) => m.to === PARENT)!;

    it('is in the confirmation, with or without an address', async () => {
      for (const [address, place] of [['1 Track Rd', '1 Track Rd\n[Map]'], [null, '[Map]']] as const) {
        await db.update(sessionLocations).set({ address, mapUrl: MAP }).where(eq(sessionLocations.id, location));
        await clearQueue();
        await add(await mkSession(), await mkAthlete('mapped'));
        const mail = await changed();
        expect(mail.text).toContain(`(Central Time)\n${place}\n`);
        expect(mail.text).not.toContain('null');
        expect(mail.links.Map).toBe(MAP);
      }
    });

    it('a new, changed or removed link is sent to booked families; saving the same is not', async () => {
      await add(await mkSession(), u.teen);
      await clearQueue();

      await save('1 Track Rd', MAP); // nothing was replaced, so there is no "Before"
      let mail = await changed();
      expect(mail.text).toContain(`(Central Time)\n1 Track Rd\n[Map]\n[${GOOGLE}]\n${OLD_ENTRY}\nIs your athlete attending?\n[Answer]\nSent for`);
      expect(mail.links.Map).toBe(MAP);

      await save('1 Track Rd', MAP);
      expect(await deliver()).toEqual([]);

      await save('1 Track Rd', NEW_MAP);
      mail = await changed();
      expect(mail.text).toContain(`1 Track Rd\n[Map]\n[${GOOGLE}]\n[Map before the change]\n${OLD_ENTRY}\nIs your athlete attending?\n[Answer]\nSent for`);
      expect(mail.links).toMatchObject({ Map: NEW_MAP, 'Map before the change': MAP });

      await save(null, NEW_MAP);
      mail = await changed();
      expect(mail.text).toContain(`(Central Time)\n[Map]\n[${GOOGLE}]\nBefore: 1 Track Rd\n${OLD_ENTRY}\nIs your athlete attending?\n[Answer]\nSent for`);

      await save('2 Gate Rd', null);
      mail = await changed();
      expect(mail.text).toContain(`(Central Time)\n2 Gate Rd\n[${GOOGLE}]\n[Map before the change]\n${OLD_ENTRY}\nIs your athlete attending?\n[Answer]\nSent for`);
      expect(mail.links.Map).toBeUndefined();
    });

    it('is compared when a session moves to another location', async () => {
      const session = await mkSession();
      await add(session, u.teen);
      await clearQueue();
      const [other] = await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Round Rock', mapUrl: MAP }).returning();
      await edit(session, { locationId: other.id });
      const mail = await changed();
      expect(mail.text).toContain(`(Central Time)\n[Map]\n[${GOOGLE}]\nBefore: 1 Track Rd\n${OLD_ENTRY}\nIs your athlete attending?\n[Answer]\nSent for`);
      expect(mail.links.Map).toBe(MAP);
    });
  });
});

describe('cancelled and removed (E1, E4)', () => {
  it('a cancelled session tells every booked family, with the optional line of the coach', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await clearQueue();
    expect((await cancel(session, { note: 'Rain. The track is closed.' })).status).toBe(200);
    const mails = await deliver();
    expect(to(mails)).toEqual([PARENT, 'teen@example.com']);
    expect(mails[0].text).toContain('This session is cancelled:\nAcceleration\nThursday, January 7, 5:00 PM');
    expect(mails[0].text).toContain('From the coach: Rain. The track is closed.');
    for (const mail of mails) expect(mail.links['See other sessions']).toMatch(/^https?:\/\/[^/]+\/my-sessions\/schedule$/);
    expect(JSON.stringify(await db.select().from(sessionHistory).where(eq(sessionHistory.sessionId, session.id)))).not.toContain('Rain');
  });

  it('refuses a line that is too long, and cancels nothing', async () => {
    const session = await mkSession();
    expect((await cancel(session, { note: 'x'.repeat(201) })).status).toBe(400);
    expect((await db.select().from(trainingSessions).where(eq(trainingSessions.id, session.id)))[0].status).toBe('published');
  });

  it('a cancelled draft tells nobody', async () => {
    const session = await mkSession({ status: 'draft' });
    await add(session, u.teen);
    await cancel(session);
    expect(await queued()).toEqual([]);
  });

  it('removal by the coach is sent, but not from a draft or after the start', async () => {
    const remove = async (session: any) => send(u.coach, 'post', `/api/sessions/${session.id}/bookings/${await add(session, u.teen)}/remove`, {});
    await remove(await mkSession({ status: 'draft' }));
    await remove(await mkSession({ sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:30' }));
    expect(await queued()).toEqual([]);
    await remove(await mkSession());
    const mails = (await deliver()).filter((m) => m.to === PARENT);
    expect(mails.map((m) => m.subject)).toEqual(['No longer signed up: Acceleration, Jan 7']);
    expect(mails[0].text).toContain('Your athlete is no longer signed up:');
  });

  it('leaving the organization: one email that lists the sessions', async () => {
    const athlete = await mkAthlete('leaver');
    await add(await mkSession(), athlete);
    await add(await mkSession({ name: 'Speed', sessionDate: '2027-01-08' }), athlete);
    await add(await mkSession({ name: 'Secret draft', status: 'draft' }), athlete);
    await clearQueue();
    await storage.removeUserFromOrganization(athlete.id, org);
    const mails = await deliver();
    expect(to(mails)).toEqual(['leaver@example.com', PARENT]);
    expect(mails[0].subject).toBe('No longer signed up: 2 sessions');
    expect(mails[0].text).toMatch(/Acceleration[\s\S]*Speed/);
    expect(mails[0].text).not.toContain('Secret draft');
  });

  it('B5: revoked consent tells the parent only, also for an athlete who is 13 or older', async () => {
    const athlete = await mkAthlete('revoked', { coppaStatus: 'consented' });
    await add(await mkSession(), athlete);
    await clearQueue();
    await db.transaction(async (tx) => {
      await tx.update(users).set({ coppaStatus: 'consent_revoked' }).where(eq(users.id, athlete.id));
      await endFutureBookings(tx, athlete.id, 'consent_revoked');
    });
    expect(to(await deliver())).toEqual([PARENT]);
  });

  it('a deleted user gets nothing: not what was queued, and not that the bookings ended', async () => {
    vi.setSystemTime(new Date(NIGHT));
    const [deleted, erased] = [await mkAthlete('deleted'), await mkAthlete('erased')];
    const session = await mkSession();
    for (const athlete of [deleted, erased]) await add(session, athlete);
    await storage.deleteUser(deleted.id);
    await db.transaction((tx) => deleteAthleteSessionData(tx, [erased.id]));
    expect(await queued()).toEqual([]);
    // Queued by a change that was in progress during the deletion
    await db.insert(sessionEmailOutbox).values({
      organizationId: org, athleteId: deleted.id, recipientEmail: PARENT, kind: 'removed', payload: { to: 'parent', bookingIds: [] }, sendAt: new Date(), dedupeKey: `${PREFIX}${uid()}`,
    });
    expect(await deliver()).toEqual([]);
    expect(await queued()).toEqual([]);
  });
});

describe('coaches (R5)', () => {
  const familyCancel = async (over: object) => {
    const session = await mkSession(over);
    const id = await add(session, u.teen);
    await clearQueue();
    await db.transaction((tx) => endBooking(tx, { sessionId: session.id, bookingId: id, reason: 'cancelled_by_family', actor: { type: 'family', id: u.teen.id } }));
    return deliver();
  };
  it("a family cancels on the day of the session: every coach and org admin of this organization", async () => {
    const mails = await familyCancel({ sessionDate: '2027-01-04' });
    expect(to(mails)).toEqual(['coach@example.com', 'orgadmin@example.com']);
    expect(mails[0].text).toContain('Firstteen Lastteen');
    expect(mails[0].subject).not.toContain('teen');
  });
  it('not to an invented address', async () => {
    const imported = await mkUser('imported', { emails: ['coach@temp.local'] });
    await join(imported.id, org, 'coach');
    try {
      expect(to(await familyCancel({ sessionDate: '2027-01-04' }))).toEqual(['coach@example.com', 'orgadmin@example.com']);
    } finally {
      await db.delete(userOrganizations).where(eq(userOrganizations.userId, imported.id));
    }
  });
  it('not on an earlier day', async () => {
    expect(await familyCancel({})).toEqual([]);
  });

  describe('cancelled and booked again on the day', () => {
    const TODAY = { sessionDate: '2027-01-04' };
    const familyEnds = (session: any, bookingId: string) =>
      db.transaction((tx) => endBooking(tx, { sessionId: session.id, bookingId, reason: 'cancelled_by_family', actor: { type: 'family', id: u.teen.id } }));
    const toCoaches = (mails: Mail[]) => mails.filter((m) => m.subject.startsWith('Cancelled by family')).map((m) => m.to).sort();
    const COACHES = ['coach@example.com', 'orgadmin@example.com'];

    it('an email that is not true any more is dropped, and the next cancellation is still told', async () => {
      const session = await mkSession(TODAY);
      await familyEnds(session, await add(session, u.teen));
      const again = await add(session, u.teen);
      expect(toCoaches(await deliver())).toEqual([]);
      await familyEnds(session, again);
      expect(toCoaches(await deliver())).toEqual(COACHES);
    });
    it('every cancellation that stands is told, also after an earlier one was sent', async () => {
      const session = await mkSession(TODAY);
      for (let i = 0; i < 2; i++) {
        await familyEnds(session, await add(session, u.teen));
        expect(toCoaches(await deliver())).toEqual(COACHES);
      }
    });
    it('cancelled, booked and cancelled before anything was sent: the emails that stand say the same', async () => {
      const session = await mkSession(TODAY);
      for (let i = 0; i < 2; i++) await familyEnds(session, await add(session, u.teen));
      expect(new Set(toCoaches(await deliver()))).toEqual(new Set(COACHES));
    });
  });
});

describe('reminder the day before (E9)', () => {
  const EVE = '2027-01-03T18:00:00Z'; // Sunday noon in Chicago
  const TOMORROW = { sessionDate: '2027-01-05' };
  const remind = async (at = NOW) => {
    vi.setSystemTime(new Date(at));
    await queueReminderEmails();
    return deliver();
  };
  /** Booked at `at`, and its "Signed up" email is out of the way */
  const booked = async (over: object = TOMORROW, athlete = u.teen, at = EVE) => {
    vi.setSystemTime(new Date(at));
    const session = await mkSession(over);
    // Not with the API: the coach's login would be over months later
    await db.transaction((tx) => bookAthlete(tx, { sessionId: session.id, athleteId: athlete.id, actor: { type: 'coach', id: u.coach.id } }));
    await clearQueue();
    return session;
  };

  it('goes out once, at 9:00, with session, time, address, map, waiver and a link that can cancel the spot', async () => {
    await db.update(sessionLocations).set({ mapUrl: 'https://maps.example.com/1' }).where(eq(sessionLocations.id, location));
    await booked();
    expect(await remind('2027-01-04T14:59:59Z')).toEqual([]);
    const mails = await remind();
    expect(to(mails)).toEqual([PARENT, 'teen@example.com']);
    const parent = mails.find((m) => m.to === PARENT)!;
    expect(parent.subject).toBe('Reminder: Acceleration, Jan 5');
    expect(parent.text).toContain('Your athlete has a session tomorrow:\nAcceleration\nTuesday, January 5, 5:00 PM to 6:00 PM (Central Time)\n1 Track Rd\n[Map]');
    expect(parent.links.Map).toBe('https://maps.example.com/1');
    expect(parent.links['Sign the waiver']).toBe('https://waiver.example.com/sign');
    expect(mails.find((m) => m.to === 'teen@example.com')!.text).toContain('You have a session tomorrow:');
    expect(await remind('2027-01-04T15:01:00Z')).toEqual([]);
    expect(await queued()).toHaveLength(2);
    expect((await useLink(tokenIn(parent, 'Answer'))).status).toBe(200);
    expect((await bookingsOf(u.teen)).at(-1)!.status).toBe('ended');
  });

  it('two servers at once queue it once', async () => {
    await booked();
    vi.setSystemTime(new Date(NOW));
    await Promise.all([queueReminderEmails(), queueReminderEmails(), queueReminderEmails()]);
    expect(await deliver()).toHaveLength(2);
  });

  it('no waiver line when one is on file', async () => {
    await db.insert(waiverRecords).values({
      organizationId: org, athleteId: u.teen.id, signerName: 'Pat', signedOn: '2026-12-01', waiverVersion: 1, copyLocation: 'Binder', signedByGuardian: true,
    });
    await booked();
    for (const mail of await remind()) expect(mail.text).not.toMatch(/waiver/i);
  });

  it.each([
    ['the zone of the session, not of the organization', { ...TOMORROW, timeZone: 'America/New_York' }, EVE, '2027-01-04T13:59:59Z', '2027-01-04T14:00:00Z'],
    ['the clocks go forward that night', { sessionDate: '2027-03-14' }, '2027-03-12T18:00:00Z', '2027-03-13T14:59:59Z', '2027-03-13T15:00:00Z'],
    ['the clocks went forward this morning', { sessionDate: '2027-03-15' }, '2027-03-12T18:00:00Z', '2027-03-14T13:59:59Z', '2027-03-14T14:00:00Z'],
    ['the clocks went back this morning', { sessionDate: '2027-11-08' }, '2027-11-05T18:00:00Z', '2027-11-07T14:59:59Z', '2027-11-07T15:00:00Z'],
  ])('9:00 is %s', async (_name, over, bookedAt, before, nine) => {
    await booked(over, u.teen, bookedAt);
    expect(await remind(before)).toEqual([]);
    expect(await remind(nine)).toHaveLength(2);
  });

  it('when the server was down at 9:00: later that day, but not from 21:00 or on the day itself', async () => {
    await booked();
    expect(await remind('2027-01-05T03:00:00Z')).toEqual([]);
    expect(await remind('2027-01-05T15:00:00Z')).toEqual([]);
    expect(await remind('2027-01-05T02:59:00Z')).toHaveLength(2);
  });

  it('two sessions tomorrow: one email each, and none for the day after', async () => {
    await booked();
    await booked({ ...TOMORROW, name: 'Speed', startTime: '19:00', endTime: '20:00' });
    await booked({ sessionDate: '2027-01-06', name: 'Later' });
    const mails = (await remind()).filter((m) => m.to === PARENT);
    expect(mails.map((m) => m.subject).sort()).toEqual(['Reminder: Acceleration, Jan 5', 'Reminder: Speed, Jan 5']);
  });

  it('booked at 9:00 or later: the confirmation is enough', async () => {
    await booked(TOMORROW, u.teen, NOW);
    expect(await remind('2027-01-04T16:00:00Z')).toEqual([]);
  });

  it('published or moved to tomorrow after 9:00: the email about that is enough', async () => {
    const draft = await booked({ ...TOMORROW, status: 'draft' });
    const moved = await booked({ sessionDate: '2027-01-07' }, await mkAthlete('mover'));
    vi.setSystemTime(new Date('2027-01-04T15:30:00Z'));
    await edit(draft, { publish: true });
    await edit(moved, TOMORROW);
    await clearQueue();
    expect(await remind('2027-01-04T16:00:00Z')).toEqual([]);
  });

  it('a cancelled session, an ended booking or a draft: none, also when it was queued before', async () => {
    const [cancelled, removed] = [await booked(), await booked({ ...TOMORROW, name: 'Speed' })];
    await booked({ ...TOMORROW, status: 'draft' });
    vi.setSystemTime(new Date(NOW));
    await queueReminderEmails();
    expect(await queued()).toHaveLength(4);
    await cancel(cancelled);
    const [booking] = await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, removed.id));
    expect((await send(u.coach, 'post', `/api/sessions/${removed.id}/bookings/${booking.id}/remove`, {})).status).toBe(200);
    expect((await deliver()).filter((m) => m.subject.startsWith('Reminder'))).toEqual([]);
    await clearQueue();
    expect(await remind()).toEqual([]);
  });

  it('a moved session: only for the new day, also when the old one was queued or sent', async () => {
    const session = await booked();
    vi.setSystemTime(new Date(NOW));
    await queueReminderEmails();
    await edit(session, { sessionDate: '2027-01-07' });
    expect((await deliver()).map((m) => m.subject)).toEqual(['Changed: Acceleration, Jan 7', 'Changed: Acceleration, Jan 7']);
    expect(await remind('2027-01-05T15:00:00Z')).toEqual([]);
    expect((await remind('2027-01-06T15:00:00Z')).map((m) => m.subject)).toEqual(['Reminder: Acceleration, Jan 7', 'Reminder: Acceleration, Jan 7']);
  });

  it('a refused reminder is not sent any more on the day of the session', async () => {
    await booked();
    sender.mockResolvedValue(false);
    expect(await remind()).toHaveLength(2);
    sender.mockResolvedValue(true);
    vi.setSystemTime(new Date('2027-01-05T13:00:00Z'));
    expect(await deliver()).toEqual([]);
  });

  it('under 13: the parent only; without a verified address: nobody', async () => {
    await booked(TOMORROW, await mkAthlete('small', { birthDate: '2017-03-01', coppaStatus: 'consented' }));
    await booked(TOMORROW, await mkAthlete('nomail', { proven: false, parentEmail: 'unproven_parent@example.com' }));
    expect(to(await remind())).toEqual([PARENT]);
  });

  it('a paused athlete with an evaluation is reminded, and the waiver line does not speak of training', async () => {
    vi.setSystemTime(new Date(EVE));
    const session = await mkSession({ ...TOMORROW, bookingMode: 'request' });
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: u.teen.id, pausedAt: new Date() });
    await db.insert(sessionBookings).values({ organizationId: org, sessionId: session.id, athleteId: u.teen.id, bookedAt: new Date() });
    const mails = await remind();
    expect(mails).toHaveLength(2);
    for (const mail of mails) {
      expect(mail.links['Sign the waiver']).toBeTruthy();
      expect(mail.text).not.toMatch(/training/i);
    }
  });

  it('Sessions off or a deactivated organization: nothing is queued', async () => {
    await booked();
    await setSettings({ sessionsEnabled: false });
    expect(await remind()).toEqual([]);
    await setSettings({ sessionsEnabled: true });
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, org));
    try {
      expect(await remind()).toEqual([]);
    } finally {
      await db.update(organizations).set({ isActive: true }).where(eq(organizations.id, org));
    }
    expect(await queued()).toEqual([]);
    expect(await remind()).toHaveLength(2);
  });

  it('a program date is reminded like any other session', async () => {
    const [program] = await db.insert(trainingPrograms).values({ organizationId: org, name: '8-Week', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
    await booked({ ...TOMORROW, programId: program.id, bookingMode: 'coach_assigned' });
    const mails = await remind();
    expect(mails.map((m) => m.subject)).toEqual(['Reminder: Acceleration, Jan 5', 'Reminder: Acceleration, Jan 5']);
    for (const mail of mails) {
      expect(mail.links.Answer).toMatch(/^https:\/\/app\.example\.com\/session-reply\?token=[0-9a-f]{64}$/);
      expect(mail.links['Cancel here']).toBeUndefined();
    }
  });

  it('after a Yes it has a link to change the answer; after a No there is none, also when it was queued before', async () => {
    const [yes, no, later] = [await programDate({ ...TOMORROW, name: 'Yes' }), await programDate({ ...TOMORROW, name: 'No' }), await programDate({ ...TOMORROW, name: 'Later' })];
    await answered(yes, 'yes');
    await answered(no, 'no');
    vi.setSystemTime(new Date(NOW));
    await queueReminderEmails();
    expect(await queued()).toHaveLength(4);
    await answered(later, 'no');
    const mails = await deliver();
    expect(mails.map((m) => m.subject)).toEqual(['Reminder: Yes, Jan 5', 'Reminder: Yes, Jan 5']);
    for (const mail of mails) expect(Object.keys(mail.links)).toContain('Change your answer');
  });

  it('a single session: without an answer it asks, with Yes or cancel on the page; after a Yes it can be cancelled', async () => {
    const [open, yes] = [await booked({ ...TOMORROW, name: 'Open' }), await booked({ ...TOMORROW, name: 'Yes' })];
    await answered(yes, 'yes');
    const mails = await remind();
    expect(mails).toHaveLength(4);
    for (const mail of mails.filter((m) => m.subject.includes('Open'))) expect([mail.links['Cancel here'], mail.links.Answer]).toEqual([undefined, expect.stringContaining('/session-reply?token=')]);
    for (const mail of mails.filter((m) => m.subject.includes('Yes'))) expect([mail.links['Cancel here'], mail.links.Answer]).toEqual([expect.stringContaining('/cancel-booking?token='), undefined]);
    const token = tokenIn(mails.find((m) => m.subject.includes('Open'))!, 'Answer');
    const { bookingId, startsAt, programDate: isProgram } = (await lookUp(token)).body.dates[0];
    expect(isProgram).toBe(false);
    expect((await answerLink(token, bookingId, 'yes', startsAt)).status).toBe(200);
    expect((await useLink(token, bookingId)).status).toBe(200);
    expect((await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, open.id)))[0].endReason).toBe('cancelled_by_family');
  });

  it('a session that cannot be queued does not stop the later ones, and only the error name is logged', async () => {
    await booked();
    // Earlier that day, so it is queued first; its organization has a zone that does not exist
    const [place] = await db.insert(sessionLocations).values({ organizationId: otherOrg, publicArea: 'Austin', address: '2 Track Rd' }).returning();
    const [bad] = await db.insert(trainingSessions).values({
      organizationId: otherOrg, name: 'Broken', levels: ['middle_school', 'high_school'], locationId: place.id, sessionDate: '2027-01-05', startTime: '08:00',
      endTime: '09:00', timeZone: 'America/Chicago', spots: 9, bookingMode: 'open', status: 'published', updatedAt: new Date(EVE),
    } as any).returning();
    await db.insert(sessionBookings).values({ organizationId: otherOrg, sessionId: bad.id, athleteId: u.teen.id, bookedAt: new Date(EVE) });
    await db.update(sessionSettings).set({ timeZone: 'Not/AZone' }).where(eq(sessionSettings.organizationId, otherOrg));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await remind()).toHaveLength(2);
    expect(log.mock.calls).toEqual([[`Session reminder for session ${bad.id} failed:`, 'RangeError']]);
    log.mockRestore();
  });

  it('other emails that are due go first', async () => {
    await booked();
    vi.setSystemTime(new Date(NOW));
    await queueReminderEmails();
    vi.setSystemTime(new Date('2027-01-04T15:00:30Z'));
    await add(await mkSession({ levels: ['adult'] }), u.adult);
    expect((await deliver()).map((m) => m.subject.split(':')[0])).toEqual(['Signed up', 'Reminder', 'Reminder']);
  });
});

/** A date of a program with the athlete on it, placed by the coach on the Sunday before; no email is queued */
const programDate = async (over: object = {}, athlete = u.teen) => {
  const [program] = await db.insert(trainingPrograms).values({ organizationId: org, name: '8-Week', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
  const at = new Date('2026-12-30T18:00:00Z');
  const session = await mkSession({ programId: program.id, bookingMode: 'coach_assigned', updatedAt: at, ...over });
  await db.insert(sessionBookings).values({ organizationId: org, sessionId: session.id, athleteId: athlete.id, bookedBy: u.coach.id, bookedAt: at });
  return session;
};
const answered = async (session: any, reply: 'yes' | 'no') => {
  const [b] = await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, session.id));
  await db.transaction((tx) => setReply(tx, { sessionId: session.id, bookingId: b.id, athleteIds: [b.athleteId], reply, startsAt: session.startsAt.toISOString(), actor: { type: 'family', id: b.athleteId } }));
  return b.id;
};
const tokenIn = (mail: Mail, label: string) => new URL(mail.links[label]).searchParams.get('token')!;

describe('the weekly question', () => {
  const FOUR = '2027-01-03T22:00:00Z'; // Sunday 16:00 in Chicago
  const [MON, WED, NEXT] = [{ sessionDate: '2027-01-04' }, { sessionDate: '2027-01-06', name: 'Speed' }, { sessionDate: '2027-01-11', name: 'Next' }];
  const LABEL = 'Answer for this week';
  /** What one run of the job does */
  const run = async (at = FOUR) => {
    vi.setSystemTime(new Date(at));
    await queueWeeklyEmails();
    await queueReminderEmails();
    return deliver();
  };
  const weekly = (mails: Mail[]) => mails.filter((m) => m.subject.startsWith('Please answer'));
  const reminders = (mails: Mail[]) => mails.filter((m) => m.subject.startsWith('Reminder')).map((m) => m.to).sort();
  const both = [PARENT, 'teen@example.com'];
  beforeEach(() => { vi.stubEnv('SESSION_WEEKLY_EMAIL_ENABLED', 'true'); });

  it('Sunday 16:00: one email per recipient with every unanswered date of the week from Monday, once, without a name', async () => {
    await db.update(sessionLocations).set({ mapUrl: 'https://maps.example.com/1' }).where(eq(sessionLocations.id, location));
    for (const over of [MON, WED, NEXT]) await programDate(over);
    await answered(await programDate({ sessionDate: '2027-01-07', name: 'Done' }), 'no');
    expect(await run('2027-01-03T21:59:59Z')).toEqual([]);
    const mails = await run();
    expect(to(mails)).toEqual(both);
    const mail = mails.find((m) => m.to === PARENT)!;
    expect(mail.subject).toBe('Please answer: 2 sessions');
    expect(mail.text).toContain('Acceleration\nMonday, January 4, 5:00 PM to 6:00 PM (Central Time)\n1 Track Rd\n[Map]\nSpeed\nWednesday, January 6, 5:00 PM to 6:00 PM (Central Time)\n1 Track Rd\n[Map]');
    expect(mail.text).not.toMatch(/Next|Done|Firstteen|Lastteen/);
    expect(Object.keys(mail.links)).toEqual(['Map', 'Sign the waiver', LABEL]);
    expect(mail.links[LABEL]).toMatch(/^https:\/\/app\.example\.com\/session-reply\?token=[0-9a-f]{64}$/);
    expect((await queued()).map((m) => m.dedupeKey).sort()).toEqual([`weekly:${org}:${u.teen.id}:2027-01-04:athlete`, `weekly:${org}:${u.teen.id}:2027-01-04:parent`]);
    expect(await run('2027-01-03T22:01:00Z')).toEqual([]);
  });

  it('one date: its name and day are in the subject', async () => {
    await programDate(WED);
    expect((await run())[0].subject).toBe('Please answer: Speed, Jan 6');
  });

  it('not on another day, not from 21:00, not without the switch, and not when everything is answered', async () => {
    const session = await programDate(WED);
    expect(await run('2027-01-04T03:00:00Z')).toEqual([]);
    expect(await run('2027-01-02T22:00:00Z')).toEqual([]);
    vi.stubEnv('SESSION_WEEKLY_EMAIL_ENABLED', '');
    expect(await run()).toEqual([]);
    vi.stubEnv('SESSION_WEEKLY_EMAIL_ENABLED', 'true');
    await answered(session, 'yes');
    expect(await run()).toEqual([]);
    expect(await queued()).toEqual([]);
  });

  it('switched off after it was queued or refused: not sent any more, and the reminder of Monday goes out', async () => {
    await programDate(MON);
    sender.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    expect(weekly(await run())).toHaveLength(2);
    vi.stubEnv('SESSION_WEEKLY_EMAIL_ENABLED', '');
    const mails = await run('2027-01-03T22:05:00Z');
    expect([weekly(mails), reminders(mails)]).toEqual([[], both]);
  });

  it('two servers at once queue it once', async () => {
    await programDate(WED);
    vi.setSystemTime(new Date(FOUR));
    await Promise.all([queueWeeklyEmails(), queueWeeklyEmails(), queueWeeklyEmails()]);
    expect(await deliver()).toHaveLength(2);
  });

  it('a draft, a cancelled session, an ended booking, Sessions off or a deactivated organization: nothing', async () => {
    await programDate({ ...WED, status: 'draft' });
    const [gone, ended] = [await programDate(WED), await programDate(WED)];
    await db.update(trainingSessions).set({ status: 'cancelled', cancelledAt: new Date() }).where(eq(trainingSessions.id, gone.id));
    await db.update(sessionBookings).set({ status: 'ended', endedAt: new Date(), endReason: 'removed_by_coach' }).where(eq(sessionBookings.sessionId, ended.id));
    expect(await run()).toEqual([]);
    await programDate(WED);
    await setSettings({ sessionsEnabled: false });
    expect(await run()).toEqual([]);
    await setSettings({ sessionsEnabled: true });
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, org));
    try { expect(await run()).toEqual([]); } finally { await db.update(organizations).set({ isActive: true }).where(eq(organizations.id, org)); }
    expect(await queued()).toEqual([]);
  });

  it('what was answered, or moved out of the week, before it is sent is left out; nothing left: dropped', async () => {
    const [mon, wed] = [await programDate(MON), await programDate(WED)];
    vi.setSystemTime(new Date(FOUR));
    await queueWeeklyEmails();
    await answered(wed, 'no');
    sender.mockResolvedValueOnce(false);
    expect((await deliver())[0]).toMatchObject({ subject: 'Please answer: Acceleration, Jan 4' });
    await db.update(trainingSessions).set({ sessionDate: '2027-01-12' }).where(eq(trainingSessions.id, mon.id));
    vi.setSystemTime(new Date('2027-01-03T22:05:00Z'));
    expect(await deliver()).toEqual([]);
    expect((await queued()).map((m) => m.lastError)).toEqual(expect.arrayContaining([null, 'No longer true']));
  });

  it('under 13: the parent only; without a verified address: nobody', async () => {
    await programDate(WED, await mkAthlete('small', { birthDate: '2017-03-01', coppaStatus: 'consented' }));
    await programDate(WED, await mkAthlete('nomail', { proven: false, parentEmail: 'unproven_parent@example.com' }));
    expect(to(await run())).toEqual([PARENT]);
  });

  it('goes out after everything else, reminders included', async () => {
    const child = await mkAthlete('order', { birthDate: '2017-03-01', coppaStatus: 'consented' });
    await programDate(WED, child);
    await mkSession(MON).then((s) => db.insert(sessionBookings).values({ organizationId: org, sessionId: s.id, athleteId: child.id, bookedAt: new Date('2026-12-30') }).then(() =>
      db.update(trainingSessions).set({ updatedAt: new Date('2026-12-30') }).where(eq(trainingSessions.id, s.id))));
    expect((await run()).map((m) => m.subject.split(':')[0])).toEqual(['Reminder', 'Please answer']);
  });

  describe('an unanswered Monday program date', () => {
    it('no reminder at 9:00, the weekly email at 16:00, and no reminder after it', async () => {
      await programDate(MON);
      expect(await run('2027-01-03T15:00:00Z')).toEqual([]);
      const mails = await run();
      expect([to(weekly(mails)), reminders(mails)]).toEqual([both, []]);
      expect(await run('2027-01-04T01:30:00Z')).toEqual([]); // 19:30
    });
    it('answered Yes before the weekly email: the reminder goes out at 9:00', async () => {
      await answered(await programDate(MON), 'yes');
      expect(reminders(await run('2027-01-03T15:00:00Z'))).toEqual(both);
    });
    it('a single session on Monday without an answer: the reminder goes out at 9:00', async () => {
      await programDate({ ...MON, programId: null });
      expect(reminders(await run('2027-01-03T15:00:00Z'))).toEqual(both);
    });
    it.each(['2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-09', '2027-01-10'])('a program date on %s without an answer: the reminder goes out at 9:00 the day before', async (sessionDate) => {
      await programDate({ sessionDate });
      expect(reminders(await run(new Date(Date.parse(`${sessionDate}T15:00:00Z`) - 24 * 60 * 60 * 1000).toISOString()))).toEqual(both);
    });
    it('answered Yes from the weekly email: no reminder after it, also when the switch is off by then', async () => {
      const session = await programDate(MON);
      expect(weekly(await run())).toHaveLength(2);
      await answered(session, 'yes');
      expect(await run('2027-01-03T22:01:00Z')).toEqual([]);
      vi.stubEnv('SESSION_WEEKLY_EMAIL_ENABLED', '');
      expect(await run('2027-01-04T01:30:00Z')).toEqual([]);
    });
    it('answered Yes before the weekly email was sent: that email does not have the date, so the reminder goes out', async () => {
      const session = await programDate(MON);
      await programDate(WED);
      vi.setSystemTime(new Date(FOUR));
      await queueWeeklyEmails();
      await answered(session, 'yes');
      const mails = await run();
      expect(weekly(mails).map((m) => m.subject)).toEqual(Array(2).fill('Please answer: Speed, Jan 6'));
      expect(reminders(mails)).toEqual(both);
      expect(await run('2027-01-03T22:01:00Z')).toEqual([]);
    });
    it('the address was corrected after the weekly email: the reminder goes to the new one, once it is verified', async () => {
      const kid = await mkAthlete('fixed', { birthDate: '2017-03-01', coppaStatus: 'consented' });
      await programDate(MON, kid);
      expect(to(await run())).toEqual([PARENT]);
      const parent = await mkUser('newparent', { proven: false });
      await db.update(users).set({ parentEmail: 'newparent@example.com' }).where(eq(users.id, kid.id));
      expect(await run('2027-01-03T22:01:00Z')).toEqual([]);
      await prove(parent.id, 'newparent@example.com');
      expect(reminders(await run('2027-01-03T22:02:00Z'))).toEqual(['newparent@example.com']);
      expect(await run('2027-01-03T22:03:00Z')).toEqual([]);
    });
    it('weekly switched off: the reminder goes out at 9:00', async () => {
      vi.stubEnv('SESSION_WEEKLY_EMAIL_ENABLED', '');
      await programDate(MON);
      expect(reminders(await run('2027-01-03T15:00:00Z'))).toEqual(both);
    });
    it('no weekly row, such as for a date added after it: the reminder', async () => {
      await programDate(WED);
      expect(weekly(await run())).toHaveLength(2);
      await programDate(MON);
      expect(reminders(await run('2027-01-03T22:01:00Z'))).toEqual(both);
    });
    it('dropped for one recipient: the reminder for that one, and not for the other', async () => {
      await programDate(MON);
      await run();
      await db.update(sessionEmailOutbox).set({ sentAt: null, gaveUpAt: new Date(), lastError: 'No verified address' }).where(eq(sessionEmailOutbox.recipientEmail, PARENT));
      expect(reminders(await run('2027-01-03T22:01:00Z'))).toEqual([PARENT]);
      expect(await run('2027-01-03T22:02:00Z')).toEqual([]);
    });
    it('waiting or being sent: no reminder until 19:00, then the reminder', async () => {
      await programDate(MON);
      sender.mockResolvedValue(false);
      await run();
      await db.update(sessionEmailOutbox).set({ sendAt: new Date('2027-01-04T04:00:00Z') });
      await db.update(sessionEmailOutbox).set({ gaveUpAt: new Date('2027-01-04T00:59:00Z'), lastError: 'Sending was interrupted' }).where(eq(sessionEmailOutbox.recipientEmail, PARENT));
      sender.mockResolvedValue(true);
      expect(await run('2027-01-04T00:59:59Z')).toEqual([]);
      expect(reminders(await run('2027-01-04T01:00:00Z'))).toEqual(both);
    });
  });

  describe('its page', () => {
    const open = async () => {
      const [mon, wed] = [await programDate(MON), await programDate(WED)];
      const mails = await run();
      const ids = await Promise.all([mon, wed].map(async (s) => (await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, s.id)))[0].id));
      return { mon, wed, ids, token: tokenIn(mails.find((m) => m.to === PARENT)!, LABEL) };
    };
    const at = { mon: '2027-01-04T23:00:00.000Z', wed: '2027-01-06T23:00:00.000Z' };

    it('shows every date of the email, without an address; an answer saves one date and changes nothing else', async () => {
      const { ids, token } = await open();
      const page = await lookUp(token);
      expect(page.status).toBe(200);
      expect(page.headers['cache-control']).toContain('no-store');
      expect(page.body).toEqual({
        athlete: 'Firstteen',
        dates: [
          { bookingId: ids[0], session: 'Acceleration', when: 'Monday, January 4, 5:00 PM to 6:00 PM (Central Time)', startsAt: at.mon, programDate: true, reply: null, canReply: true, ended: null },
          { bookingId: ids[1], session: 'Speed', when: 'Wednesday, January 6, 5:00 PM to 6:00 PM (Central Time)', startsAt: at.wed, programDate: true, reply: null, canReply: true, ended: null },
        ],
      });
      expect((await answerLink(token, ids[1], 'no', at.wed)).body).toEqual({ reply: 'no' });
      expect((await lookUp(token)).body.dates.map((d: any) => d.reply)).toEqual([null, 'no']);
      expect((await db.select().from(sessionHistory).where(eq(sessionHistory.entityId, ids[1]))).at(-1)).toMatchObject({ action: 'replied', actorType: 'email_link', actorId: null, athleteId: u.teen.id });
      expect((await useLink(token, ids[0])).status).toBe(404); // a program date cannot be cancelled
    });

    it('a booking that is not in the email is 404, also one of the same athlete', async () => {
      const { token } = await open();
      const other = await programDate({ sessionDate: '2027-01-08' });
      const [b] = await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, other.id));
      expect((await answerLink(token, b.id, 'yes', '2027-01-08T23:00:00.000Z')).status).toBe(404);
      expect((await useLink(token, b.id)).status).toBe(404);
    });

    it.each(['removed_by_coach', 'times_changed', 'left_organization', 'consent_revoked'])('a date the athlete was taken off (%s) is gone, also what happens to it later; none left: 404', async (endReason) => {
      const { mon, wed, ids, token } = await open();
      const end = (id: string) => db.update(sessionBookings).set({ status: 'ended', endedAt: new Date(), endReason } as any).where(eq(sessionBookings.id, id));
      await end(ids[0]);
      await db.update(trainingSessions).set({ name: 'Secret', startTime: '15:00', levels: ['adult'] }).where(eq(trainingSessions.id, mon.id));
      const page = await lookUp(token);
      expect(page.body.dates.map((d: any) => d.bookingId)).toEqual([ids[1]]);
      expect(JSON.stringify(page.body)).not.toMatch(/Secret|3:00 PM|January 4/);
      expect((await answerLink(token, ids[0], 'yes', '2027-01-04T21:00:00.000Z')).status).toBe(404);
      await end(ids[1]);
      await db.update(trainingSessions).set({ name: 'Secret' }).where(eq(trainingSessions.id, wed.id));
      const { status, body } = await lookUp(token);
      expect({ status, body }).toEqual({ status: 404, body: { message: 'Not found' } });
    });

    it('a cancelled session, or a spot the family cancelled, is still shown as such', async () => {
      const { ids, token } = await open();
      for (const [i, endReason] of (['session_cancelled', 'cancelled_by_family'] as const).entries()) await db.update(sessionBookings).set({ status: 'ended', endedAt: new Date(), endReason }).where(eq(sessionBookings.id, ids[i]));
      expect((await lookUp(token)).body.dates).toMatchObject([{ canReply: false, ended: 'session_cancelled' }, { canReply: false, ended: 'cancelled_by_family' }]);
    });

    it('opens only the dates that were in the email as it was sent, whatever was queued', async () => {
      const [mon, wed] = [await programDate(MON), await programDate(WED)];
      vi.setSystemTime(new Date(FOUR));
      await queueWeeklyEmails();
      const id = await answered(mon, 'yes');
      const token = tokenIn((await deliver()).find((m) => m.to === PARENT)!, LABEL);
      const page = await lookUp(token);
      expect(page.body.dates.map((d: any) => d.session)).toEqual([wed.name]);
      expect((await answerLink(token, id, 'no', at.mon)).status).toBe(404);
    });

    it('a refused try may have arrived: its dates stay open when a later try has fewer', async () => {
      const [mon] = [await programDate(MON), await programDate(WED)];
      sender.mockResolvedValue(false);
      await run();
      await answered(mon, 'yes');
      sender.mockResolvedValue(true);
      const token = tokenIn(weekly(await run('2027-01-03T22:05:00Z')).find((m) => m.to === PARENT)!, LABEL);
      expect((await lookUp(token)).body.dates.map((d: any) => d.reply)).toEqual(['yes', null]);
    });

    it('cancelling without naming a date is refused', async () => {
      const { token } = await open();
      expect((await request(app).post('/api/public/session-cancel').send({ token })).status).toBe(404);
    });

    it('works for the other dates after the first one started or ended', async () => {
      const { mon, ids, token } = await open();
      vi.setSystemTime(mon.startsAt);
      expect((await lookUp(token)).body.dates).toMatchObject([{ canReply: false, ended: null }, { canReply: true }]);
      expect((await answerLink(token, ids[0], 'yes', at.mon)).status).toBe(404);
      expect((await answerLink(token, ids[1], 'yes', at.wed)).status).toBe(200);
      vi.setSystemTime(new Date('2027-01-07T01:00:00Z'));
      expect((await lookUp(token)).status).toBe(404); // the last date is over
    });

    it('a moved date: 409 with the reason, then the new time', async () => {
      const { wed, ids, token } = await open();
      await db.update(trainingSessions).set({ startTime: '16:00' }).where(eq(trainingSessions.id, wed.id));
      const res = await answerLink(token, ids[1], 'yes', at.wed);
      expect([res.status, res.body.code]).toEqual([409, 'time_changed']);
      expect((await answerLink(token, ids[1], 'yes', '2027-01-06T22:00:00.000Z')).status).toBe(200);
    });

    it('404 when the address was removed, is no longer verified, or belongs to another role now', async () => {
      const kid = await mkAthlete('role');
      const session = await programDate(WED, kid);
      const mails = await run();
      const [own, parent] = ['role@example.com', PARENT].map((address) => tokenIn(mails.find((m) => m.to === address)!, LABEL));
      const [{ id }] = await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, session.id));
      const works = async (token: string) => [(await lookUp(token)).status, (await answerLink(token, id, 'yes', at.wed)).status];
      const change = (values: object) => db.update(users).set(values).where(eq(users.id, kid.id));
      expect([await works(own), await works(parent)]).toEqual([[200, 200], [200, 200]]);
      await change({ birthDate: '1995-01-01' }); // an adult now: the parent is no recipient
      expect([await works(own), await works(parent)]).toEqual([[200, 200], [404, 404]]);
      await change({ birthDate: '2017-03-01', coppaStatus: 'consented' });
      expect([await works(own), await works(parent)]).toEqual([[404, 404], [200, 200]]);
      await change({ birthDate: '2011-05-01', parentEmail: 'role@example.com', emails: [PARENT] }); // swapped
      expect([await works(own), await works(parent)]).toEqual([[404, 404], [404, 404]]);
      await change({ parentEmail: PARENT, emails: ['role@example.com'] });
      await db.delete(emailVerificationTokens).where(eq(emailVerificationTokens.userId, kid.id));
      expect([await works(own), await works(parent)]).toEqual([[404, 404], [200, 200]]);
    });
  });
});

describe('No on the day of the session (R5)', () => {
  const at = { sessionDate: '2027-01-04' };
  const COACHES = ['coach@example.com', 'orgadmin@example.com'];

  it('tells every coach who is not coming, and points to the roster; once per start time', async () => {
    const session = await programDate(at);
    await answered(session, 'no');
    const mails = await deliver();
    expect(to(mails)).toEqual(COACHES);
    expect(mails[0].subject).toBe('Not attending today: Acceleration, Jan 4');
    expect(mails[0].text).toContain('Firstteen Lastteen is not attending today.');
    expect(mails[0].links['Open the roster']).toBe(`https://app.example.com/sessions/${session.id}`);
    await answered(session, 'yes');
    await answered(session, 'no');
    expect(await deliver()).toEqual([]);
  });

  it('changed to Yes before it was sent: nothing; a later No is still told', async () => {
    const session = await programDate(at);
    await answered(session, 'no');
    await answered(session, 'yes');
    expect(await deliver()).toEqual([]);
    await answered(session, 'no');
    expect(to(await deliver())).toEqual(COACHES);
  });

  it('answered for a start time that is not the current one any more: only the No for the new time is told', async () => {
    const session = await programDate(at);
    await answered(session, 'no');
    const [moved] = await db.update(trainingSessions).set({ startTime: '18:00', endTime: '19:00' }).where(eq(trainingSessions.id, session.id)).returning();
    await answered(moved, 'no');
    expect(await queued()).toHaveLength(4);
    const mails = await deliver();
    expect(to(mails)).toEqual(COACHES);
    expect(mails[0].text).toContain('6:00 PM to 7:00 PM');
  });

  it('No again while the job drops the earlier one: still told', async () => {
    const session = await programDate(at);
    await answered(session, 'no');
    await answered(session, 'yes');
    // The job has claimed both rows and found them untrue
    await db.update(sessionEmailOutbox).set({ gaveUpAt: new Date(), attempts: 1, lastError: 'Sending was interrupted' }).where(eq(sessionEmailOutbox.organizationId, org));
    await answered(session, 'no');
    expect(to(await deliver())).toEqual(COACHES);
  });

  it('nothing for another day, or when the session was cancelled since', async () => {
    await answered(await programDate({ sessionDate: '2027-01-05' }), 'no');
    expect(await queued()).toEqual([]);
    const session = await programDate(at);
    await answered(session, 'no');
    await db.update(trainingSessions).set({ status: 'cancelled', cancelledAt: new Date() }).where(eq(trainingSessions.id, session.id));
    expect(await deliver()).toEqual([]);
  });
});

describe('answer links in the other emails', () => {
  it('a program date: "Answer" instead of cancelling; the old cancel page shows it too', async () => {
    const [program] = await db.insert(trainingPrograms).values({ organizationId: org, name: '8-Week', weeks: 8, levels: ['middle_school', 'high_school'], status: 'published' }).returning();
    await add(await mkSession({ programId: program.id, bookingMode: 'coach_assigned' }), u.teen);
    const mail = (await deliver())[0];
    expect(Object.keys(mail.links)).not.toContain('Cancel here');
    const page = await lookUp(tokenIn(mail, 'Answer'));
    expect(page.body.dates).toMatchObject([{ programDate: true, canReply: true }]);
  });

  it('"Changed" asks again, for a program date and for a single session', async () => {
    const [single, program] = [await mkSession(), await programDate({ name: 'Program' })];
    await add(single, u.teen);
    await clearQueue();
    for (const session of [single, program]) await edit(session, { startTime: '16:00' });
    const mails = (await deliver()).filter((m) => m.to === PARENT);
    expect(mails).toHaveLength(2);
    for (const mail of mails) expect(mail.links.Answer).toContain('/session-reply?token=');
  });

  it('a single session: Yes with the link, never No', async () => {
    const token = await tokenFor(await mkSession(), u.teen);
    const id = (await bookingOfLink(token))!;
    expect((await answerLink(token, id, 'no', '2027-01-07T23:00:00.000Z')).status).toBe(404);
    expect((await answerLink(token, id, 'yes', '2027-01-07T23:00:00.000Z')).status).toBe(200);
    expect((await answerLink(token, id, 'maybe', '2027-01-07T23:00:00.000Z')).status).toBe(404);
    expect((await bookingsOf(u.teen))[0].reply).toBe('yes');
  });
});

describe('add to calendar', () => {
  it('a booking has one link with the session, its place and its zone, and no name of the athlete', async () => {
    await add(await mkSession({ focus: 'First steps' }), u.teen);
    for (const mail of await deliver()) {
      expect(calendarLabels(mail)).toEqual([GOOGLE]);
      expect(inCalendar(mail)).toEqual({ action: 'TEMPLATE', text: 'Acceleration', dates: '20270107T230000Z/20270108T000000Z', ctz: 'America/Chicago', location: '1 Track Rd', details: 'First steps' });
      expect(mail.links[GOOGLE]).not.toMatch(/teen/i);
      expect(mail.text).not.toContain(OLD_ENTRY);
    }
  });

  it('the reminder has it', async () => {
    vi.setSystemTime(new Date('2027-01-03T18:00:00Z'));
    const session = await mkSession({ sessionDate: '2027-01-05' });
    await db.transaction((tx) => bookAthlete(tx, { sessionId: session.id, athleteId: u.teen.id, actor: { type: 'coach', id: u.coach.id } }));
    await clearQueue();
    vi.setSystemTime(new Date(NOW));
    await queueReminderEmails();
    const mails = await deliver();
    expect(mails).toHaveLength(2);
    for (const mail of mails) expect(calendarLabels(mail)).toEqual([GOOGLE]);
  });

  it('a cancellation has none', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await clearQueue();
    await cancel(session);
    const mails = await deliver();
    expect(mails).toHaveLength(2);
    for (const mail of mails) {
      expect(calendarLabels(mail)).toEqual([]);
      expect(mail.text).not.toContain(OLD_ENTRY);
    }
  });

  it('a removal, a cancellation with the email link and the notice to the coaches have none', async () => {
    const none = (mails: Mail[], subject: string) => {
      const found = mails.filter((m) => m.subject.startsWith(subject));
      expect(found.length, subject).toBeGreaterThan(0);
      for (const mail of found) {
        expect(calendarLabels(mail)).toEqual([]);
        expect(mail.text).not.toContain(OLD_ENTRY);
      }
    };
    const removed = await mkSession();
    const booking = await add(removed, u.teen);
    await clearQueue();
    expect((await send(u.coach, 'post', `/api/sessions/${removed.id}/bookings/${booking}/remove`, {})).status).toBe(200);
    none(await deliver(), 'No longer signed up');
    const token = await tokenFor(await mkSession({ sessionDate: '2027-01-04' }), u.teen);
    expect((await useLink(token)).status).toBe(200);
    const mails = await deliver();
    none(mails, 'Spot cancelled');
    none(mails, 'Cancelled by family');
  });

  it('a change that arrives after the start has no link and says nothing about the calendar', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await clearQueue();
    await edit(session, { startTime: '16:00' });
    vi.setSystemTime(new Date('2027-01-07T22:30:00Z')); // during the session
    const mails = await deliver();
    expect(mails.length).toBeGreaterThan(0);
    for (const mail of mails) {
      expect(calendarLabels(mail)).toEqual([]);
      expect(mail.text).not.toContain(OLD_ENTRY);
    }
  });

  it.each([[30, 30, false], [31, 0, true]])('with %i dates there are %i links, or one to My sessions', async (count, links, overflow) => {
    for (let i = 0; i < count; i++) {
      const session = await mkSession({ name: `Speed ${i}`, sessionDate: addDays('2027-01-07', i) });
      await db.transaction((tx) => bookAthlete(tx, { sessionId: session.id, athleteId: u.teen.id, actor: { type: 'coach', id: u.coach.id } }));
    }
    await clearQueue();
    expect((await send(u.coach, 'put', `/api/session-locations/${location}`, { publicArea: 'Austin', address: '2 Gate Rd', mapUrl: null })).status).toBe(200);
    const mail = (await deliver()).find((m) => m.to === PARENT)!;
    expect(calendarLabels(mail)).toHaveLength(links);
    expect(mail.links['Add dates to your calendar']).toBe(overflow ? 'https://app.example.com/my-sessions' : undefined);
    expect(mail.text).toContain(OLD_ENTRY);
  });
});

describe('a message from the coach (E10)', () => {
  const adult = { birthDate: '1995-01-01' };
  const TEXT = 'Bring spikes.\nPark behind the gym.';
  const message = (session: any, over: object = {}, who = u.coach) =>
    send(who, 'post', `/api/sessions/${session.id}/messages`, { messageId: crypto.randomUUID(), message: TEXT, ...over });
  const later = (minutes: number) => vi.setSystemTime(new Date(Date.now() + minutes * 60_000));
  /** The athlete's copy waits a minute when it comes up before the parent's */
  const deliverAll = async () => { const first = await deliver(); later(1.1); return [...first, ...await deliver()]; };
  /** A session with these athletes, without the emails about the bookings */
  const booked = async (athletes: any[], over: object = {}) => {
    const session = await mkSession({ levels: ['middle_school', 'high_school', 'adult'], ...over });
    for (const athlete of athletes) await add(session, athlete, { accept: ['no_parent_email'] });
    await clearQueue();
    return session;
  };
  const history = (session: any) => db.select().from(sessionHistory).where(and(eq(sessionHistory.sessionId, session.id), eq(sessionHistory.action, 'message_sent')));

  it('goes to the adult, the parent and the teen; under 13 to the parent only; replies go to the coach, never from a minor', async () => {
    const child = await mkAthlete('kid', { birthDate: '2017-03-01', coppaStatus: 'consented', parentEmail: 'kidparent@example.com' });
    await mkUser('kidparent');
    const session = await booked([u.adult, u.teen, child]);
    const res = await message(session);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({ athletes: 3, unreachable: [] });
    const mails = await deliverAll();
    expect(to(mails)).toEqual(['adult@example.com', 'kidparent@example.com', PARENT, 'teen@example.com']);
    for (const mail of mails) {
      expect(mail.subject).toBe('Message about Acceleration, Jan 7');
      expect(mail.text).toContain('Firstcoach Lastcoach');
      expect(mail.text).toContain('Acceleration\nThursday, January 7, 5:00 PM to 6:00 PM (Central Time)\n');
      // Last and with a label, so the coach's words do not look like ours
      expect(mail.text).toMatch(/\.\nFrom the coach:\nBring spikes\.\nPark behind the gym\.\nSent for smail_org_/);
      expect(mail.text).toMatch(/Sent for smail_org_\w+ by AthleteMetrics\.$/);
      expect(mail.text).not.toMatch(/Firstteen|Firstadult|Firstkid/);
      expect(mail.links).toEqual({});
      expect(mail.from).toMatch(/^smail_org_/);
      expect(mail.replyTo).toBe(mail.to === 'teen@example.com' ? undefined : 'coach@example.com');
    }
    expect(mails.find((m) => m.to === 'teen@example.com')!.text).toMatch(/ask a parent/i);
    expect(mails.find((m) => m.to === PARENT)!.text).toMatch(/Reply to this email/);
  });

  it('only a coach or org admin of the organization or a site admin, with Sessions on; everyone else gets 404', async () => {
    const session = await booked([u.teen]);
    for (const who of [u.othercoach, u.teen, u.parent]) expect((await message(session, {}, who)).status).toBe(404);
    expect((await message({ id: crypto.randomUUID() })).status).toBe(404);
    expect((await request(app).post(`/api/sessions/${session.id}/messages`).send({})).status).toBe(401);
    expect(await queued()).toEqual([]);
    expect((await message(session, {}, u.orgadmin)).status).toBe(201);
    await clearQueue();
    await setSettings({ sessionsEnabled: false });
    for (const who of [u.coach, u.orgadmin]) expect((await message(session, {}, who)).status).toBe(404);
    expect(await queued()).toEqual([]);
  });

  it('a site admin without a role there can send one, and gets the replies', async () => {
    const admin = await mkUser('siteadmin', { isSiteAdmin: true });
    expect((await message(await booked([u.adult]), {}, admin)).status).toBe(201);
    expect((await deliver()).map((m) => [m.to, m.replyTo])).toEqual([['adult@example.com', 'siteadmin@example.com']]);
  });

  it.each([['blank', { message: ' \n ' }], ['too long', { message: 'x'.repeat(1001) }], ['no id', { messageId: 'x' }], ['more fields', { to: 'all' }]])('refuses bad input: %s', async (_name, over) => {
    expect((await message(await booked([u.adult]), over)).status).toBe(400);
    expect(await queued()).toEqual([]);
  });

  it('not about a draft, a cancelled or an ended session; about one that is running it goes out', async () => {
    const TODAY = { sessionDate: '2027-01-04' };
    for (const over of [{ status: 'draft' }, { ...TODAY, startTime: '07:00', endTime: '08:00' }]) expect((await message(await booked([u.adult], over))).status).toBe(409);
    const cancelled = await booked([u.adult]);
    await cancel(cancelled);
    await clearQueue();
    expect((await message(cancelled)).status).toBe(409);
    expect(await queued()).toEqual([]);
    expect((await message(await booked([u.adult], { ...TODAY, startTime: '08:30', endTime: '10:00' }))).status).toBe(201);
    expect(await deliver()).toHaveLength(1);
  });

  it('needs a verified address of the sender', async () => {
    const sender = await mkUser('unverified', { proven: false });
    await join(sender.id, org, 'coach');
    const session = await booked([u.adult]);
    const refused = await message(session, {}, sender);
    expect([refused.status, refused.body.code]).toEqual([409, 'sender_unverified']);
    expect(await queued()).toEqual([]);
    await prove(sender.id, 'unverified@example.com');
    expect((await message(session, {}, sender)).status).toBe(201);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, sender.id));
  });

  it('names who cannot be reached; when that is everyone, nothing is written and the limit is not used', async () => {
    const lost = await mkAthlete('lost', { parentEmail: 'nobody@example.com' });
    const left = await mkAthlete('left', adult);
    const session = await booked([lost, left]);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, left.id));
    for (let i = 0; i < 6; i++) {
      const res = await message(session);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'nobody_reachable', unreachable: ['Firstleft Lastleft', 'Firstlost Lastlost'] });
    }
    expect(await queued()).toEqual([]);
    expect(await history(session)).toEqual([]);
    await add(session, u.adult);
    await clearQueue();
    expect((await message(session)).body).toEqual({ athletes: 1, unreachable: ['Firstleft Lastleft', 'Firstlost Lastlost'] });
    expect(to(await deliverAll())).toEqual(['adult@example.com']);
  });

  it("the athlete's own account is no proof of the parent address; the parent's consent is", async () => {
    const own = 'onemailbox@example.com';
    const teen = await mkAthlete('onemailbox', { emails: [own], parentEmail: own });
    const session = await booked([teen]);
    expect((await message(session)).status).toBe(409);
    await db.insert(parentalConsents).values({ athleteUserId: teen.id, parentEmail: own, tokenHash: crypto.randomUUID(), status: 'confirmed', confirmedAt: new Date(), expiresAt: new Date('2028-01-01') });
    expect((await message(session)).status).toBe(201);
    expect((await deliver()).map((m) => [m.to, m.replyTo])).toEqual([[own, 'coach@example.com']]);
  });

  it.each<[string, Record<string, unknown>, 'athlete' | 'coach' | null, 201 | 409]>([
    ['a minor sibling or teammate', { birthDate: '2012-01-01' }, 'athlete', 409],
    ['a minor in no organization', { birthDate: '2012-01-01' }, null, 409],
    ['an athlete of unknown age', { birthDate: null }, 'athlete', 409],
    ['someone of unknown age with a parent on file', { birthDate: null, parentEmail: 'grandma@example.com' }, null, 409],
    ['an account whose birth year shows a minor', { birthDate: null, birthYear: 2012 }, null, 409],
    ['an account with only the minor flag', { birthDate: null, isMinor: true }, null, 409],
    ['an athlete who is an adult', { birthDate: '1995-01-01' }, 'athlete', 201],
    ['an adult by birth year', { birthDate: null, birthYear: 1985 }, 'athlete', 201],
    ['a parent account, which has no birth date', { birthDate: null }, null, 201],
    ['a coach without a birth date', { birthDate: null }, 'coach', 201],
  ])('whose account proves the parent address: %s', async (_name, extra, role, status) => {
    const shared = `family_${uid()}@example.com`;
    const other = await mkUser('other', { emails: [shared], ...extra });
    if (role) await join(other.id, org, role);
    expect((await message(await booked([await mkAthlete('sib', { parentEmail: shared })]))).status).toBe(status);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, other.id));
  });

  /** An account of unknown age and an athlete role, so only a link can make it count; with the family address of the teen */
  const family = async (extra: object = {}) => {
    const shared = `family_${uid()}@example.com`;
    const parent = await mkUser('linked', { emails: [shared], birthDate: null, ...extra });
    await join(parent.id, org, 'athlete');
    const teen = await mkAthlete('child', { parentEmail: shared });
    const link = (over: object = {}) => db.insert(parentAthleteLinks).values({ parentEmail: `${uid()}@example.com`, parentUserId: parent.id, athleteUserId: teen.id, ...over });
    return { parent, teen, link, session: await booked([teen]) };
  };

  it('an ended parent link does not count, nor one to another child', async () => {
    const { teen, link, session } = await family();
    await link({ isActive: false });
    await link({ athleteUserId: u.teen.id });
    expect((await message(session)).status).toBe(409);
    await db.update(parentAthleteLinks).set({ isActive: true }).where(eq(parentAthleteLinks.athleteUserId, teen.id));
    expect((await message(session)).status).toBe(201);
    await db.delete(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, u.teen.id));
  });

  it('a linked account with the minor flag does not count', async () => {
    const { link, session } = await family({ isMinor: true });
    await link();
    expect((await message(session)).status).toBe(409);
  });

  it.each([['active', true], ['ended', false]])('an account that is a child itself does not count, also with a parent link and an adult age: %s', async (_name, isActive) => {
    const { parent, link, session } = await family({ birthDate: '1995-01-01' });
    await link();
    expect((await message(session)).status).toBe(201);
    await link({ athleteUserId: parent.id, parentUserId: null, isActive });
    expect((await message(session)).status).toBe(409);
  });

  it("the athlete's own account does not count when its birth year is an adult's but the coach says youth", async () => {
    const own = `family_${uid()}@example.com`;
    const athlete = await mkAthlete('ownyear', { emails: [own], parentEmail: own, birthDate: null, birthYear: 1995 });
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id, coachSetGroup: 'youth' });
    expect((await message(await booked([athlete]))).status).toBe(409);
  });

  it.each([['birth year', { birthYear: 2012 }], ['minor flag', { isMinor: true }]])("the group adult set by a coach does not make a known minor an adult: %s", async (_name, known) => {
    const athlete = await mkAthlete('grouped', { birthDate: null, birthYear: 1995, ...known, parentEmail: 'nobody@example.com' });
    await db.insert(sessionAthleteSettings).values({ organizationId: org, athleteId: athlete.id, coachSetGroup: 'adult' });
    const session = await booked([athlete]);
    expect((await message(session)).body).toMatchObject({ code: 'nobody_reachable' });
    await db.update(users).set({ parentEmail: PARENT }).where(eq(users.id, athlete.id));
    vi.setSystemTime(new Date(NIGHT));
    expect((await message(session)).status).toBe(201);
    expect((await deliverAll()).map((m) => [m.to, m.replyTo])).toEqual([[PARENT, 'coach@example.com']]);
    vi.setSystemTime(new Date(SEVEN));
    const [copy, ...more] = await deliver();
    expect(more).toEqual([]);
    expect(copy).toMatchObject({ to: 'grouped@example.com', replyTo: undefined });
    expect(copy.text).toMatch(/ask a parent/i);
  });

  it('is dropped when Sessions was switched off since', async () => {
    await message(await booked([u.adult]));
    await setSettings({ sessionsEnabled: false });
    expect(await deliver()).toEqual([]);
    expect((await queued())[0]).toMatchObject({ sentAt: null, gaveUpAt: expect.any(Date) });
  });

  it('checked again when it is sent; an account linked as the parent of this athlete counts, without a birth date', async () => {
    const shared = `family_${uid()}@example.com`;
    const [parent, teen] = [await mkUser('linked', { emails: [shared], birthDate: null }), await mkAthlete('child', { parentEmail: shared })];
    const session = await booked([teen]);
    expect((await message(session)).status).toBe(201);
    await join(parent.id, org, 'athlete'); // a parent who trains: not known to be one any more
    expect(await deliverAll()).toEqual([]);
    expect((await message(session)).status).toBe(409);
    await db.insert(parentAthleteLinks).values({ parentEmail: shared, parentUserId: parent.id, athleteUserId: teen.id });
    expect((await message(session)).status).toBe(201);
    expect(to(await deliverAll())).toEqual(['child@example.com', shared].sort());
    await db.update(users).set({ birthDate: '2012-01-01' }).where(eq(users.id, parent.id));
    expect((await message(session)).status).toBe(409); // a child cannot be the parent
  });

  it("an evaluation request proves the parent address when a parent made it, not the athlete", async () => {
    const shared = `family_${uid()}@example.com`;
    const teen = await mkAthlete('asked', { parentEmail: shared });
    const session = await booked([teen]);
    const [asked] = await db.insert(evaluationRequests).values({
      organizationId: org, sessionId: session.id, athleteId: teen.id, status: 'booked', confirmedAt: new Date(), contactEmail: shared, contactPhone: '555-0100',
      athleteFirstName: 'A', athleteLastName: 'B', birthDate: '2005-01-01', sport: 'Soccer', injuryAnswer: 'no', confirmTokenHash: uid(),
    } as any).returning({ id: evaluationRequests.id });
    expect((await message(session)).status).toBe(409);
    await db.update(evaluationRequests).set({ parentFirstName: 'Pat', parentLastName: 'Lee' }).where(eq(evaluationRequests.id, asked.id));
    expect((await message(session)).status).toBe(201);
    await db.delete(evaluationRequests).where(eq(evaluationRequests.id, asked.id));
  });

  it('a teen without a parent address gets nothing', async () => {
    expect((await message(await booked([await mkAthlete('alone', { parentEmail: null })]))).body).toMatchObject({ code: 'nobody_reachable' });
  });

  it("the teen's copy waits until the parent's copy was accepted, also through retries", async () => {
    await message(await booked([u.teen]));
    sender.mockResolvedValue(false);
    expect(to(await deliverAll())).toEqual([PARENT, PARENT]);
    sender.mockResolvedValue(true);
    later(5);
    expect(to(await deliverAll())).toEqual([PARENT, 'teen@example.com']);
    expect((await queued()).every((m) => m.sentAt)).toBe(true);
  });

  it("the teen's copy waits while a server is sending the parent's", async () => {
    await message(await booked([u.teen]));
    const parentRow = (await queued()).find((m) => m.dedupeKey.endsWith(':parent'))!;
    await db.update(sessionEmailOutbox).set({ gaveUpAt: new Date(), lastError: 'Sending was interrupted', attempts: 1 }).where(eq(sessionEmailOutbox.id, parentRow.id));
    expect(await deliverAll()).toEqual([]);
    expect((await queued()).find((m) => m.id !== parentRow.id)).toMatchObject({ attempts: 0, gaveUpAt: null, sentAt: null });
  });

  it("the teen's copy is dropped when the parent's was given up or is gone", async () => {
    const session = await booked([u.teen]);
    const parentRow = async () => (await queued()).find((m) => m.dedupeKey.endsWith(':parent') && !m.sentAt)!.id;
    await message(session);
    await db.update(sessionEmailOutbox).set({ gaveUpAt: new Date(), lastError: 'Not accepted' }).where(eq(sessionEmailOutbox.id, await parentRow()));
    expect(await deliverAll()).toEqual([]);
    expect((await queued()).every((m) => m.gaveUpAt)).toBe(true);
    await clearQueue();
    await message(session);
    await db.delete(sessionEmailOutbox).where(eq(sessionEmailOutbox.id, await parentRow()));
    expect(await deliverAll()).toEqual([]);
    expect((await queued())[0].gaveUpAt).toBeTruthy();
  });

  it("at night only a minor's own copy waits until 7:00, unless the session starts within 12 hours", async () => {
    const session = await booked([u.teen, u.adult]);
    const soon = await booked([u.teen], { sessionDate: '2027-01-05', startTime: '08:00', endTime: '09:00' });
    vi.setSystemTime(new Date(NIGHT));
    await message(session);
    expect(to(await deliverAll())).toEqual(['adult@example.com', PARENT]);
    await message(soon);
    expect(to(await deliverAll())).toEqual([PARENT, 'teen@example.com']);
    vi.setSystemTime(new Date(SEVEN));
    expect(to(await deliver())).toEqual(['teen@example.com']);
  });

  it('is dropped when the booking ended, the session was cancelled or the sender lost the role or the account', async () => {
    const session = await booked([]);
    const bookingId = await add(session, u.adult);
    await clearQueue();
    await message(session);
    await send(u.coach, 'post', `/api/sessions/${session.id}/bookings/${bookingId}/remove`, {});
    expect((await deliver()).map((m) => m.subject)).toEqual(['No longer signed up: Acceleration, Jan 7']);

    const other = await booked([u.adult]);
    await message(other);
    await cancel(other);
    expect((await deliver()).map((m) => m.subject)).toEqual(['Cancelled: Acceleration, Jan 7']);

    const helper = await mkUser('helper');
    await join(helper.id, org, 'coach');
    const third = await booked([u.adult]);
    for (const lose of [
      () => db.update(userOrganizations).set({ role: 'athlete' }).where(eq(userOrganizations.userId, helper.id)),
      () => db.update(users).set({ isActive: false }).where(eq(users.id, helper.id)),
    ]) {
      await db.update(userOrganizations).set({ role: 'coach' }).where(eq(userOrganizations.userId, helper.id));
      expect((await message(third, {}, helper)).status).toBe(201);
      await lose();
      expect(await deliver()).toEqual([]);
    }
  });

  it('5 per session in 24 hours; a repeat of a sent one gets the first answer and sends nothing, also after the limit and the end', async () => {
    const lost = await mkAthlete('unreached', { ...adult, proven: false });
    const session = await booked([u.adult, lost]);
    const messageId = crypto.randomUUID();
    const answer = { athletes: 1, unreachable: ['Firstunreached Lastunreached'] };
    const both = await Promise.all([message(session, { messageId }), message(session, { messageId })]);
    for (const res of both) expect([res.status, res.body]).toEqual([201, answer]);
    expect(await deliver()).toHaveLength(1);
    for (let i = 0; i < 4; i++) expect((await message(session)).status).toBe(201);
    expect((await message(session)).body).toMatchObject({ code: 'message_limit' });
    expect((await message(await booked([u.adult]))).status).toBe(201); // counted per session
    await clearQueue();
    later(1);
    await add(session, u.teen); // after the message, so not part of its answer
    await clearQueue();
    const again = await message(session, { messageId });
    expect(again.status).toBe(201);
    expect(again.body.athletes).toBe(1);
    expect(again.body.unreachable).not.toContain('Firstteen Lastteen');
    expect(await queued()).toEqual([]);
    later(24 * 60 + 1);
    delete cookies[u.coach.id]; // the login has ended by then
    expect((await message(session)).status).toBe(201);
    vi.setSystemTime(new Date('2027-01-08T15:00:00Z'));
    delete cookies[u.coach.id];
    expect((await message(session, { messageId })).status).toBe(201);
    expect((await message(session)).status).toBe(409);
  });

  it('is rate limited per coach', async () => {
    const session = await booked([u.adult]);
    limits.on = true;
    const answers = [];
    for (let i = 0; i < 21; i++) answers.push((await message(session, { message: '' })).status);
    expect(answers.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(answers[20]).toBe(429);
    expect((await message(session, { message: '' }, u.orgadmin)).status).toBe(400); // not counted per address or session
  });

  it('the history has the count but no text and no names; the data export has the text, and a deletion removes it', async () => {
    const athlete = await mkAthlete('exported');
    const session = await booked([athlete]);
    const messageId = crypto.randomUUID();
    await message(session, { messageId });
    const [entry, ...more] = await history(session);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ entityType: 'session', entityId: session.id, athleteId: null, actorId: u.coach.id, newValues: { messageId, recipients: 1 } });
    expect(JSON.stringify(entry)).not.toMatch(/spikes|exported/);
    await add(await mkSession(), athlete);
    const { emails } = await exportAthleteSessionData([athlete.id]);
    expect(emails.filter((e) => e.kind === 'message').map((e) => e.message)).toEqual([TEXT, TEXT]);
    expect(emails.filter((e) => e.kind !== 'message').every((e) => e.message === null)).toBe(true);
    await db.transaction((tx) => deleteAthleteSessionData(tx, [athlete.id]));
    expect(await queued()).toEqual([]);
  });
});

describe('sending', () => {
  it('two servers at once send every email once', async () => {
    const session = await mkSession();
    for (const tag of ['s1', 's2', 's3']) await add(session, await mkAthlete(tag));
    sender.mockClear();
    sender.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(true), 30)));
    const server = async () => { while (await sendNextSessionEmail()); };
    await Promise.all([server(), server(), server()]);
    expect(sender).toHaveBeenCalledTimes(6);
    expect(new Set(sender.mock.calls.map((c) => c[2])).size).toBe(6);
  });

  /** One email whose server stopped while sending; returns the key it used */
  const interrupted = async () => {
    await add(await mkSession({ levels: ['adult'] }), u.adult);
    let claimed: Partial<typeof sessionEmailOutbox.$inferSelect>;
    let during: boolean | undefined;
    sender.mockImplementationOnce(async () => {
      const [{ attempts, gaveUpAt, lastError }] = await queued();
      claimed = { attempts, gaveUpAt, lastError };
      during = await sendNextSessionEmail();
      return true;
    });
    await sendNextSessionEmail();
    expect(during).toBe(false);
    await db.update(sessionEmailOutbox).set({ sentAt: null, ...claimed! }).where(inArray(sessionEmailOutbox.organizationId, orgIds));
    return sender.mock.calls[0][2];
  };
  const after = (minutes: number) => vi.setSystemTime(new Date(Date.parse(NOW) + minutes * 60_000));

  it('an email whose server stopped while sending is taken over after 10 minutes, with the same key', async () => {
    const key = await interrupted();
    after(9);
    expect(await deliver()).toEqual([]);
    after(11);
    expect((await deliver()).map((m) => m.key)).toEqual([key]);
    expect((await queued())[0]).toMatchObject({ attempts: 2, sentAt: expect.any(Date), gaveUpAt: null, lastError: null });
    after(30);
    expect(await deliver()).toEqual([]);
  });

  it('but not when the provider may have forgotten the key', async () => {
    await interrupted();
    after(23 * 60 + 1);
    expect(await deliver()).toEqual([]);
    expect((await queued())[0]).toMatchObject({ sentAt: null, gaveUpAt: expect.any(Date) });
  });

  it('an email that stops the server every time is given up', async () => {
    await interrupted();
    await db.update(sessionEmailOutbox).set({ attempts: 6 }).where(inArray(sessionEmailOutbox.organizationId, orgIds));
    after(11);
    expect(await deliver()).toEqual([]);
    after(60);
    expect(await deliver()).toEqual([]);
  });

  it('a server that was slow does not overwrite the result of the one that took over', async () => {
    await add(await mkSession({ levels: ['adult'] }), u.adult);
    sender.mockImplementationOnce(async () => {
      after(11);
      expect(await sendNextSessionEmail()).toBe(true);
      return false;
    });
    await sendNextSessionEmail();
    expect((await queued())[0]).toMatchObject({ sentAt: expect.any(Date), gaveUpAt: null, lastError: null });
  });

  it('a refused email is tried again later with the same key, and given up in the end', async () => {
    await add(await mkSession({ levels: ['adult'] }), u.adult);
    sender.mockResolvedValueOnce(false);
    const [first] = await deliver();
    expect(await deliver()).toEqual([]);
    vi.setSystemTime(new Date(Date.parse(NOW) + 61_000));
    const [second] = await deliver();
    expect(second.key).toBe(first.key);
    expect((await queued())[0]).toMatchObject({ attempts: 2, gaveUpAt: null, lastError: null });

    await add(await mkSession({ levels: ['adult'] }), u.adult);
    sender.mockResolvedValue(false);
    let tries = 0;
    for (let hour = 1; hour <= 24; hour++) {
      vi.setSystemTime(new Date(Date.parse(NOW) + hour * 3_600_000));
      tries += (await deliver()).length;
    }
    expect(tries).toBe(6);
    expect((await queued())[1]).toMatchObject({ attempts: 6, sentAt: null, gaveUpAt: expect.any(Date) });
  });

  it('every try has the same cancel link: one per email, and the one in an email that did arrive works', async () => {
    const bookingId = await add(await mkSession(), u.teen);
    sender.mockResolvedValue(false);
    const tokens = (mails: Mail[]) => mails.map((m) => [m.to, new URL(m.links['Cancel here']).searchParams.get('token')]).sort();
    const first = tokens(await deliver());
    vi.setSystemTime(new Date(Date.parse(NOW) + 61_000));
    expect(tokens(await deliver())).toEqual(first);
    expect(new Set(first.map(([, token]) => token)).size).toBe(2); // parent and athlete: a link of their own
    expect(await db.select().from(sessionCancelTokens).where(eq(sessionCancelTokens.bookingId, bookingId))).toHaveLength(2);
    expect((await useLink(first[0][1])).status).toBe(200);
  });

  it('an error while an email is made does not stop the others, and stores no personal data', async () => {
    const session = await mkSession({ levels: ['adult'] });
    await add(session, u.adult);
    await add(session, await mkAthlete('adult2', { birthDate: '1995-01-01' }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sender.mockRejectedValueOnce(new Error('adult@example.com exploded'));
    expect(await deliver()).toHaveLength(2);
    expect(JSON.stringify((await queued()).map((m) => m.lastError))).not.toContain('@');
  });

  it('is not sent to an address that is no longer the right one, or while Sessions is off', async () => {
    const athlete = await mkAthlete('corrected');
    await add(await mkSession(), athlete);
    await db.update(users).set({ parentEmail: 'right@example.com' }).where(eq(users.id, athlete.id));
    expect(to(await deliver())).toEqual(['corrected@example.com']);
    await add(await mkSession(), athlete);
    await setSettings({ sessionsEnabled: false });
    expect(await deliver()).toEqual([]);
  });

  it('a cancellation is sent also after Sessions was switched off and its time zone cleared', async () => {
    const session = await mkSession();
    await add(session, u.teen);
    await cancel(session);
    await setSettings({ sessionsEnabled: false, timeZone: null });
    const mails = await deliver();
    expect(mails.map((m) => m.subject)).toEqual(['Cancelled: Acceleration, Jan 7', 'Cancelled: Acceleration, Jan 7']);
    expect(mails[0].text).toContain('5:00 PM to 6:00 PM (Central Time)');
    expect(mails[0].links).toEqual({}); // the schedule is off too
  });

  it("R8: no email or queued row holds an emergency contact or, to a family, the athlete's name", async () => {
    await db.insert(athleteSafetyInfo).values({ organizationId: org, athleteId: u.teen.id, emergencyContactName: 'GranX', emergencyContactPhone: '512-555-0199' });
    const session = await mkSession();
    await add(session, u.teen);
    await edit(session, { startTime: '16:00' });
    await cancel(session);
    const mails = await deliver();
    expect(mails.length).toBeGreaterThan(0);
    const everything = JSON.stringify([mails, await queued()]);
    for (const secret of ['GranX', '555-0199', 'Firstteen', 'Lastteen']) expect(everything).not.toContain(secret);
  });
});

describe('cancel link (F3)', () => {
  it('opening it changes nothing; the button cancels only that booking, signed out, and the parent is told', async () => {
    const [session, other] = [await mkSession(), await mkSession({ name: 'Speed' })];
    await add(other, u.teen);
    const token = await tokenFor(session, u.teen);
    const page = await lookUp(token);
    expect(page.status).toBe(200);
    expect(page.headers['cache-control']).toContain('no-store');
    expect(page.body).toEqual({
      athlete: 'Firstteen',
      dates: [{
        bookingId: await bookingOfLink(token), session: 'Acceleration', when: 'Thursday, January 7, 5:00 PM to 6:00 PM (Central Time)', startsAt: '2027-01-07T23:00:00.000Z',
        programDate: false, reply: null, canReply: true, ended: null,
      }],
    });
    expect((await bookingsOf(u.teen)).map((b) => b.status)).toEqual(['active', 'active']);

    expect((await useLink(token)).status).toBe(200);
    const mine = await bookingsOf(u.teen);
    expect(mine.find((b) => b.sessionId === session.id)).toMatchObject({ status: 'ended', endReason: 'cancelled_by_family', endedBy: null });
    expect(mine.find((b) => b.sessionId === other.id)!.status).toBe('active');
    const [entry] = await db.select().from(sessionHistory).where(eq(sessionHistory.actorType, 'email_link'));
    expect(entry).toMatchObject({ action: 'ended', actorId: null, sessionId: session.id });
    const mails = await deliver();
    expect(to(mails)).toEqual([PARENT, 'teen@example.com']);
    expect(mails[0].text).toContain('cancelled with the link in the email');
  });

  it('on the day of the session the coaches are told too', async () => {
    await useLink(await tokenFor(await mkSession({ sessionDate: '2027-01-04' }), u.teen));
    expect(to(await deliver())).toEqual(['coach@example.com', 'orgadmin@example.com', PARENT, 'teen@example.com']);
  });

  it('only the hash is stored', async () => {
    const token = await tokenFor(await mkSession(), u.teen);
    const stored = JSON.stringify([await db.select().from(sessionCancelTokens), await queued()]);
    expect(stored).not.toContain(token);
    expect(stored).toContain(crypto.createHash('sha256').update(token).digest('hex'));
  });

  it('every link that does not work gives the same answer: unknown, malformed, used, started, cancelled, checked in, Sessions off', async () => {
    const answer = { status: 404, body: { message: 'Not found' } };
    const expectDead = async (token: unknown) => {
      for (const call of [lookUp, useLink]) {
        const { status, body } = await call(token);
        expect({ status, body }).toEqual(answer);
      }
    };
    for (const bad of [crypto.randomBytes(32).toString('hex'), 'nope', '', undefined, 5, { a: 1 }]) await expectDead(bad);

    const used = await tokenFor(await mkSession(), u.teen);
    await useLink(used);
    await expectDead(used);
    // Booked again: the old link does not cancel the new booking
    const again = await mkSession();
    const old = await tokenFor(again, u.teen);
    await useLink(old);
    await add(again, u.teen);
    await expectDead(old);

    const off = await mkSession();
    const offToken = await tokenFor(off, u.teen);
    await cancel(off);
    await expectDead(offToken);

    const today = await mkSession({ sessionDate: '2027-01-04', startTime: '09:30', endTime: '10:30' });
    const checkedIn = await tokenFor(today, u.teen);
    await db.update(sessionBookings).set({ checkedInAt: new Date() }).where(eq(sessionBookings.sessionId, today.id));
    await expectDead(checkedIn);
    await db.update(sessionBookings).set({ checkedInAt: null }).where(eq(sessionBookings.sessionId, today.id));
    expect((await lookUp(checkedIn)).status).toBe(200);
    vi.setSystemTime(today.startsAt);
    await expectDead(checkedIn);
    expect((await bookingsOf(u.teen)).find((b) => b.sessionId === today.id)!.status).toBe('active');

    vi.setSystemTime(new Date(NOW));
    await setSettings({ sessionsEnabled: false });
    await expectDead(checkedIn);
  });

  it('stops working when the address it was sent to is no longer on file', async () => {
    const athlete = await mkAthlete('moved');
    const token = await tokenFor(await mkSession(), athlete);
    await db.update(users).set({ parentEmail: ' Parent@Example.com' }).where(eq(users.id, athlete.id));
    expect((await lookUp(token)).status).toBe(200);
    await db.update(users).set({ parentEmail: 'new@example.com' }).where(eq(users.id, athlete.id));
    for (const call of [lookUp, useLink]) {
      const { status, body } = await call(token);
      expect({ status, body }).toEqual({ status: 404, body: { message: 'Not found' } });
    }
    expect((await bookingsOf(athlete))[0].status).toBe('active');
  });

  it('two taps at once cancel once', async () => {
    const token = await tokenFor(await mkSession(), u.teen);
    expect((await Promise.all([useLink(token), useLink(token)])).map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await deliver()).toHaveLength(2);
  });

  it('a page from before the deploy sends no booking: its own spot is cancelled', async () => {
    const token = await tokenFor(await mkSession(), u.teen);
    expect((await request(app).post('/api/public/session-cancel').send({ token })).status).toBe(200);
    expect((await bookingsOf(u.teen)).at(-1)!.endReason).toBe('cancelled_by_family');
  });

  it('is rate limited: 30 per link and address, and 300 per address for every link together', async () => {
    limits.on = true;
    const newToken = () => crypto.randomBytes(32).toString('hex');
    const call = (ip: string, token: unknown = newToken(), path = '') => request(app).post(`/api/public/session-cancel${path}`).set('X-Forwarded-For', ip).send({ token });
    const token = newToken();
    const answers = [];
    for (let i = 0; i < 31; i++) answers.push((await call('203.0.113.7', token, ['', '/lookup', '/reply'][i % 3])).status);
    expect(answers).toEqual([...Array(30).fill(404), 429]);
    expect((await call('203.0.113.7')).status).toBe(404); // another family on the same network
    expect((await call('203.0.113.8', token)).status).toBe(404);
    expect((await call('203.0.113.8', { not: 'text' })).status).toBe(404);
    const many = [];
    for (let i = 0; i < 301; i++) many.push((await call('203.0.113.9')).status);
    expect(many).toEqual([...Array(300).fill(404), 429]);
  });

  it('the link goes with its booking when the athlete is erased', async () => {
    const athlete = await mkAthlete('gone');
    const token = await tokenFor(await mkSession(), athlete);
    await db.transaction((tx) => deleteAthleteSessionData(tx, [athlete.id]));
    expect(await db.select().from(sessionCancelTokens).where(eq(sessionCancelTokens.tokenHash, crypto.createHash('sha256').update(token).digest('hex')))).toEqual([]);
  });
});
