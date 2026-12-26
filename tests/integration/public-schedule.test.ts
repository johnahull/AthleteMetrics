/**
 * Integration tests: the public schedule page's API (AM-FEAT-038, PR 12). No sign-in: the answer may hold only what P1-P6 allow.
 *
 * Only Date is faked, so the 2027 dates never expire.
 *
 * Run: npm run test:integration -- tests/integration/public-schedule.test.ts
 */
process.env.NODE_ENV = 'test';

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { organizations, sessionBookings, sessionLocations, sessionSettings, trainingPrograms, trainingSessions, users } from '@shared/schema';
import { SESSION_MESSAGE_DEFAULTS } from '@shared/session-settings';
import { registerPublicScheduleRoutes } from '../../packages/api/routes/public-schedule-routes';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PREFIX = 'spub_';
const NOW = '2027-01-04T15:00:00Z'; // a Monday, 9:00 in Chicago
const uid = () => crypto.randomBytes(4).toString('hex');
const slug = `spub-${uid()}`;
const otherSlug = `spub-${uid()}`;

const orgIds: string[] = [];
const userIds: string[] = [];
let app: Express;
let org: string;
let otherOrg: string;
let location: string;

const mkOrg = async (label: string, extra: object = {}) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${uid()}`, isActive: true, ...extra } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const mkAthlete = async (firstName: string) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '2011-05-01', username: `${PREFIX}${id}`, firstName, lastName: 'Secretname', fullName: `${firstName} Secretname`, emails: [`${PREFIX}${id}@example.com`], password: 'x',
  } as any).returning({ id: users.id });
  userIds.push(row.id);
  return row.id;
};
/** Default: tomorrow, 17:00 to 18:00 in Chicago */
const mkSession = async (over: Record<string, unknown> = {}) =>
  (await db.insert(trainingSessions).values({
    organizationId: org, name: 'Acceleration', focus: 'First steps', levels: ['middle_school', 'high_school'], locationId: location, sessionDate: '2027-01-05', startTime: '17:00',
    endTime: '18:00', timeZone: 'America/Chicago', spots: 2, bookingMode: 'open', status: 'published', ...over,
  } as any).returning())[0];
const seat = (session: any, athleteId: string, over: object = {}) =>
  db.insert(sessionBookings).values({ organizationId: session.organizationId, sessionId: session.id, athleteId, bookedBy: athleteId, ...over } as any);
const settings = (values: object) => db.update(sessionSettings).set(values).where(eq(sessionSettings.organizationId, org));
const get = (name = slug) => request(app).get(`/api/public/schedules/${name}`);
const sessions = async () => {
  const res = await get();
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.sessions;
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  registerPublicScheduleRoutes(app);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  org = await mkOrg('org', { brandLogoUrl: 'https://example.com/logo.png' });
  otherOrg = await mkOrg('other');
});

beforeEach(async () => {
  for (const table of [sessionBookings, trainingSessions, trainingPrograms, sessionLocations, sessionSettings]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  await db.update(organizations).set({ isActive: true }).where(eq(organizations.id, org));
  await db.insert(sessionSettings).values([
    { organizationId: org, sessionsEnabled: true, publicPageEnabled: true, publicSlug: slug, timeZone: 'America/Chicago' },
    { organizationId: otherOrg, sessionsEnabled: true, publicPageEnabled: true, publicSlug: otherSlug, timeZone: 'America/Chicago' },
  ]);
  location = (await db.insert(sessionLocations).values({ organizationId: org, publicArea: 'Austin', address: '1 Secret Track Rd', mapUrl: 'https://maps.example.com/secret-track' }).returning())[0].id;
});

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  vi.useRealTimers();
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('what a visitor receives (P1-P4)', () => {
  it('exactly the header, the messages and the sessions, nothing else', async () => {
    await settings({ websiteUrl: 'https://example.com', contactNumber: '512-555-0100', introSentence: 'Speed for field athletes.', evaluationUrl: 'https://example.com/start', waiverUrl: 'https://example.com/secret-waiver',
      messageAfterRequest: 'Secret message', afterRequestUrl: 'https://example.com/secret-form', messageAfterApproval: 'Secret approval', paymentUrl: 'https://example.com/secret-pay' });
    const session = await mkSession();
    await seat(session, await mkAthlete('Ana'));
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      organization: {
        name: expect.stringContaining(`${PREFIX}org`), logoUrl: 'https://example.com/logo.png', introSentence: 'Speed for field athletes.', websiteUrl: 'https://example.com',
        contactNumber: '512-555-0100', evaluationUrl: 'https://example.com/start', evaluationAsksInjury: true, ...SESSION_MESSAGE_DEFAULTS,
      },
      sessions: [{
        id: session.id, name: 'Acceleration', focus: 'First steps', levels: ['middle_school', 'high_school'], sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00', timeZone: 'America/Chicago',
        area: 'Austin', availability: 'open',
      }],
    });
    expect(res.text).not.toMatch(/Secret|spots/i);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('open, full and coach placement in words; a coach-assigned session never reads open or full (P3)', async () => {
    const [a, b] = [await mkAthlete('Ana'), await mkAthlete('Ben')];
    const full = await mkSession({ name: 'full', startTime: '16:00' });
    await seat(full, a);
    await seat(full, b);
    const freed = await mkSession({ name: 'freed', startTime: '16:30' });
    await seat(freed, a);
    await seat(freed, b, { status: 'ended', endedAt: new Date(), endReason: 'cancelled_by_family' });
    const placed = await mkSession({ name: 'placed', bookingMode: 'coach_assigned', spots: 1 });
    await seat(placed, a);
    await mkSession({ name: 'placed, empty', startTime: '17:30', bookingMode: 'coach_assigned' });
    expect((await sessions()).map((s: any) => [s.name, s.availability])).toEqual([
      ['full', 'full'], ['freed', 'open'], ['placed', 'coach_placement'], ['placed, empty', 'coach_placement'],
    ]);
  });

  it('an evaluation slot is open to requests, or unavailable once an athlete is booked; never full', async () => {
    const taken = await mkSession({ name: 'taken', bookingMode: 'request', spots: 1 });
    await seat(taken, await mkAthlete('Ana'));
    await mkSession({ name: 'free', startTime: '17:30', bookingMode: 'request', spots: 1 });
    expect((await sessions()).map((s: any) => [s.name, s.availability])).toEqual([['taken', 'unavailable'], ['free', 'request']]);
  });

  it('in date order, only what has not started', async () => {
    await mkSession({ name: 'later', sessionDate: '2027-02-01' });
    await mkSession({ name: 'under way', sessionDate: '2027-01-04', startTime: '08:30', endTime: '09:30' });
    await mkSession({ name: 'past', sessionDate: '2027-01-03' });
    await mkSession({ name: 'today', sessionDate: '2027-01-04' });
    expect((await sessions()).map((s: any) => s.name)).toEqual(['today', 'later']);
  });

  it('never a hidden session, a draft, a cancelled one or one of another organization (S7, M1)', async () => {
    await mkSession({ hidden: true, bookingMode: 'coach_assigned' });
    await mkSession({ status: 'draft' });
    await mkSession({ status: 'cancelled', cancelledAt: new Date() });
    const [elsewhere] = await db.insert(sessionLocations).values({ organizationId: otherOrg, publicArea: 'Dallas', address: 'x' }).returning();
    await mkSession({ organizationId: otherOrg, locationId: elsewhere.id });
    expect(await sessions()).toEqual([]);
  });

  it("the organization's own messages (P6)", async () => {
    await settings({ messageNewVisitor: 'New?', messageFull: 'No room', messageEmpty: 'Nothing yet' });
    expect((await get()).body.organization).toMatchObject({ messageNewVisitor: 'New?', messageFull: 'No room', messageEmpty: 'Nothing yet' });
  });
});

describe('when there is no page: always the same 404', () => {
  const expectNoPage = async (name?: string) => {
    const res = await get(name);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: 'Not found' });
  };

  it('unknown or malformed link name', async () => {
    for (const name of ['no-such-page', 'x', '%00', "a'--", 'a'.repeat(300)]) await expectNoPage(name);
  });

  it('public page off, Sessions off, organization deactivated (O1)', async () => {
    await settings({ publicPageEnabled: false });
    await expectNoPage();
    await settings({ publicPageEnabled: true, sessionsEnabled: false });
    await expectNoPage();
    await settings({ sessionsEnabled: true });
    expect((await get()).status).toBe(200);
    await db.update(organizations).set({ isActive: false }).where(eq(organizations.id, org));
    await expectNoPage();
  });

  it('a link typed in capitals still works', async () => {
    expect((await get(slug.toUpperCase())).status).toBe(200);
  });
});

describe('search engines and abuse', () => {
  it('the page and its data tell search engines to stay away (P5)', async () => {
    expect((await get()).headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await request(app).get(`/schedule/${slug}`)).headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await request(app).get('/login')).headers['x-robots-tag']).toBeUndefined();
  });

  it('is limited per address', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const limited = express();
    limited.set('trust proxy', 1);
    registerPublicScheduleRoutes(limited);
    const from = (ip: string) => request(limited).get('/api/public/schedules/no-such-page').set('X-Forwarded-For', ip);
    for (let i = 0; i < 120; i += 1) expect((await from('203.0.113.9')).status).toBe(404);
    expect((await from('203.0.113.9')).status).toBe(429);
    expect((await from('203.0.113.10')).status).toBe(404);
  });
});
