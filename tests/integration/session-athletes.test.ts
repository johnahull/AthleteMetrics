/**
 * Integration tests: pause, coach-set group, waiver marks and safety info of one athlete (AM-FEAT-038, PR 6).
 *
 * Coaches and org admins of the row's organization (getOrgRole, never the session role) pause and mark waivers. The
 * safety info is for them, the athlete and a linked parent with a verified email; everyone else gets 404.
 *
 * Run: npm run test:run -- tests/integration/session-athletes.test.ts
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
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import {
  athleteSafetyInfo, auditLogs, organizations, parentAthleteLinks, sessionAthleteSettings, sessionBookings, sessionHistory,
  sessionLocations, sessionSettings, trainingSessions, userOrganizations, users, waiverRecords,
} from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'sath_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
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
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const link = (parentUserId: string, athleteUserId: string, isActive = true) =>
  db.insert(parentAthleteLinks).values({ parentUserId, athleteUserId, parentEmail: `${uid()}@example.com`, isActive });
const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed for ${who.username} (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const url = (org: string, athlete: string, rest: string) => `/api/organizations/${org}/athletes/${athlete}/${rest}`;
const read = async (who: any, athlete: any) => request(app).get(`/api/athletes/${athlete.id}/session-info`).set('Cookie', await as(who));
/** What the viewer sees for one organization */
const view = async (who: any, athlete: any, org = orgB) => (await read(who, athlete)).body.organizations?.find((o: any) => o.organizationId === org);
const patchStatus = async (who: any, athlete: any, body: object, org = orgB) =>
  request(app).patch(url(org, athlete.id, 'session-status')).set('Cookie', await as(who)).send(body);
const WAIVER = { signerName: 'Pat Parent', signedOn: '2026-01-10', waiverVersion: 1, copyLocation: 'Drive/Pat', signedByGuardian: true };
const mark = async (who: any, athlete: any, over: object = {}, org = orgB) =>
  request(app).post(url(org, athlete.id, 'waivers')).set('Cookie', await as(who)).send({ ...WAIVER, ...over });
const voidWaiver = async (who: any, athlete: any, id: string, org = orgB) =>
  request(app).post(url(org, athlete.id, `waivers/${id}/void`)).set('Cookie', await as(who)).send({});
const SAFETY = { emergencyContactName: 'Gran Example', emergencyContactPhone: '512-555-0100' };
const saveSafety = async (who: any, athlete: any, over: object = {}, org = orgB) =>
  request(app).put(url(org, athlete.id, 'safety-info')).set('Cookie', await as(who)).send({ ...SAFETY, updatedAt: null, ...over });
const history = (athlete: any) => db.select().from(sessionHistory).where(eq(sessionHistory.athleteId, athlete.id)).orderBy(asc(sessionHistory.createdAt));
const setSettings = (org: string, over: object = {}) => {
  const values = { organizationId: org, sessionsEnabled: true, timeZone: 'America/Chicago', waiverRequired: true, waiverCurrentVersion: 1, waiverOldestAcceptedVersion: 1, ...over };
  return db.insert(sessionSettings).values(values).onConflictDoUpdate({ target: sessionSettings.organizationId, set: values });
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'orgadmin', 'mixed', 'mixedReverse', 'outsider', 'parent', 'unverified', 'exparent', 'coachparent', 'adult', 'teammate']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  u.minor = await mkUser('minor', { birthDate: '2011-05-01' });
  u.nodob = await mkUser('nodob', { birthDate: null });
  u.gone = await mkUser('gone', { deletedAt: new Date() });
  await db.update(users).set({ isEmailVerified: false }).where(eq(users.id, u.unverified.id));

  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.outsider.id, orgA, 'org_admin');
  // The session role is the role in a_org, the first by name; these two prove it is not used
  await join(u.mixed.id, orgA, 'org_admin');
  await join(u.mixed.id, orgB, 'athlete');
  await join(u.mixedReverse.id, orgA, 'athlete');
  await join(u.mixedReverse.id, orgB, 'coach');
  // A parent of the minor who coaches somewhere else
  await join(u.coachparent.id, orgA, 'coach');
  for (const tag of ['adult', 'minor', 'nodob', 'teammate', 'gone']) await join(u[tag].id, orgB, 'athlete');
  await join(u.minor.id, orgA, 'athlete');
  await link(u.parent.id, u.minor.id);
  await link(u.unverified.id, u.minor.id);
  await link(u.exparent.id, u.minor.id, false);
  await link(u.coachparent.id, u.minor.id);
});

beforeEach(async () => {
  for (const table of [sessionHistory, sessionBookings, sessionAthleteSettings, athleteSafetyInfo, waiverRecords, sessionSettings]) {
    await db.delete(table).where(inArray(table.organizationId, orgIds));
  }
  await setSettings(orgB);
});

afterAll(async () => {
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

const NOBODY = ['mixed', 'outsider', 'teammate', 'unverified', 'exparent'];

describe('access', () => {
  it('401 when signed out', async () => {
    expect((await request(app).get(`/api/athletes/${u.minor.id}/session-info`)).status).toBe(401);
    expect((await request(app).put(url(orgB, u.minor.id, 'safety-info')).send(SAFETY)).status).toBe(401);
  });

  it.each(NOBODY)('404 for %s on every route, and nothing is written', async (tag) => {
    const [waiver] = await db.insert(waiverRecords).values({ organizationId: orgB, athleteId: u.minor.id, signerName: 'P', signedOn: '2026-01-01', waiverVersion: 1, copyLocation: 'x' }).returning();
    expect((await read(u[tag], u.minor)).status).toBe(404);
    expect((await patchStatus(u[tag], u.minor, { paused: true })).status).toBe(404);
    expect((await mark(u[tag], u.minor)).status).toBe(404);
    expect((await voidWaiver(u[tag], u.minor, waiver.id)).status).toBe(404);
    expect((await saveSafety(u[tag], u.minor)).status).toBe(404);
    expect((await request(app).get(`/api/organizations/${orgB}/session-clearance`).set('Cookie', await as(u[tag]))).status).toBe(404);
    expect(await history(u.minor)).toEqual([]);
    expect(await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.athleteId, u.minor.id))).toEqual([]);
  });

  it.each(['minor', 'parent', 'adult'])('the family (%s) cannot pause, set a group, or mark or void a waiver', async (tag) => {
    const athlete = tag === 'adult' ? u.adult : u.minor;
    const [waiver] = await db.insert(waiverRecords).values({ organizationId: orgB, athleteId: athlete.id, signerName: 'P', signedOn: '2026-01-01', waiverVersion: 1, copyLocation: 'x' }).returning();
    expect((await patchStatus(u[tag], athlete, { paused: false })).status).toBe(404);
    expect((await mark(u[tag], athlete)).status).toBe(404);
    expect((await voidWaiver(u[tag], athlete, waiver.id)).status).toBe(404);
  });

  it.each(['coach', 'orgadmin', 'mixedReverse', 'siteadmin'])('%s can pause and mark a waiver', async (tag) => {
    expect((await patchStatus(u[tag], u.minor, { paused: true })).status).toBe(200);
    expect((await mark(u[tag], u.minor)).status).toBe(201);
  });

  it('404 with Sessions off, also for reading', async () => {
    await setSettings(orgB, { sessionsEnabled: false });
    expect((await read(u.coach, u.minor)).status).toBe(404);
    expect((await patchStatus(u.coach, u.minor, { paused: true })).status).toBe(404);
    expect((await mark(u.coach, u.minor)).status).toBe(404);
    expect((await saveSafety(u.coach, u.minor)).status).toBe(404);
  });

  it('404 for someone who is not a member of the organization, a deleted athlete and malformed ids', async () => {
    for (const athlete of [u.outsider, u.gone, { id: crypto.randomUUID() }, { id: 'nope' }]) {
      expect((await read(u.coach, athlete)).status).toBe(404);
      expect((await patchStatus(u.coach, athlete, { paused: true })).status).toBe(404);
      expect((await saveSafety(u.coach, athlete)).status).toBe(404);
    }
    expect((await patchStatus(u.coach, u.minor, { paused: true }, 'nope')).status).toBe(404);
  });
});

describe('pause and group', () => {
  it('pauses and resumes, keeps bookings, and records who and when with the earlier values', async () => {
    const [location] = await db.insert(sessionLocations).values({ organizationId: orgB, publicArea: 'Austin', address: '1 Track Rd' }).returning();
    const [session] = await db.insert(trainingSessions).values({
      organizationId: orgB, name: 'Speed', ageGroup: 'youth', locationId: location.id, sessionDate: '2027-01-05', startTime: '17:00', endTime: '18:00',
      timeZone: 'America/Chicago', spots: 6, bookingMode: 'open',
    } as any).returning();
    await db.insert(sessionBookings).values({ organizationId: orgB, sessionId: session.id, athleteId: u.minor.id });

    expect((await patchStatus(u.coach, u.minor, { paused: true })).status).toBe(200);
    expect((await view(u.coach, u.minor)).coach).toMatchObject({ status: 'paused', pausedAt: expect.any(String) });
    expect((await db.select().from(sessionBookings).where(eq(sessionBookings.sessionId, session.id)))[0].status).toBe('active');
    // Pausing again changes nothing and writes no history
    expect((await patchStatus(u.orgadmin, u.minor, { paused: true })).status).toBe(200);
    expect((await patchStatus(u.orgadmin, u.minor, { paused: false })).status).toBe(200);
    expect((await view(u.coach, u.minor)).coach).toMatchObject({ status: 'cleared', pausedAt: null });

    const rows = await history(u.minor);
    expect(rows.map((r) => [r.entityType, r.action, r.actorType, r.actorId])).toEqual([
      ['athlete_settings', 'paused', 'coach', u.coach.id], ['athlete_settings', 'resumed', 'coach', u.orgadmin.id],
    ]);
    expect(rows[1].earlierValues).toEqual({ pausedAt: (rows[0].newValues as any).pausedAt, pausedBy: u.coach.id });
    expect(rows[1].newValues).toEqual({ pausedAt: null, pausedBy: null });
    await db.delete(sessionBookings).where(eq(sessionBookings.sessionId, session.id));
    await db.delete(trainingSessions).where(eq(trainingSessions.id, session.id));
  });

  it('sets the group only for an athlete with no date of birth', async () => {
    expect((await patchStatus(u.coach, u.nodob, { coachSetGroup: 'adult' })).status).toBe(200);
    expect((await view(u.coach, u.nodob)).coach).toMatchObject({ birthDate: null, coachSetGroup: 'adult' });
    expect((await patchStatus(u.coach, u.nodob, { coachSetGroup: null })).status).toBe(200);
    expect((await history(u.nodob)).map((r) => [r.action, r.earlierValues, r.newValues])).toEqual([
      ['group_set', { coachSetGroup: null }, { coachSetGroup: 'adult' }], ['group_set', { coachSetGroup: 'adult' }, { coachSetGroup: null }],
    ]);
    expect((await patchStatus(u.coach, u.minor, { coachSetGroup: 'adult' })).status).toBe(400);
    expect(await history(u.minor)).toEqual([]);
  });

  it('400 on an empty or unknown body', async () => {
    for (const body of [{}, { paused: 'yes' }, { coachSetGroup: 'teen' }, { paused: true, extra: 1 }]) {
      expect((await patchStatus(u.coach, u.nodob, body)).status).toBe(400);
    }
  });

  it('lists the clearance of every member of the organization, also coaches and admins, for its coaches only', async () => {
    await patchStatus(u.coach, u.minor, { paused: true });
    const list = async (who: any) => request(app).get(`/api/organizations/${orgB}/session-clearance`).set('Cookie', await as(who));
    const res = await list(u.coach);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.athletes.map((a: any) => [a.athleteId, a.status]));
    expect(byId).toEqual({
      [u.minor.id]: 'paused', [u.adult.id]: 'cleared', [u.nodob.id]: 'needs_age_group', [u.teammate.id]: 'cleared', [u.mixed.id]: 'cleared',
      [u.coach.id]: 'cleared', [u.orgadmin.id]: 'cleared', [u.mixedReverse.id]: 'cleared',
    });
    for (const tag of ['minor', 'parent']) expect((await list(u[tag])).status).toBe(404);
  });
});

describe('waivers', () => {
  it('marks a waiver on file and shows who marked it; the history holds no names or copy location', async () => {
    expect((await view(u.coach, u.minor)).coach.waiver).toEqual({ required: true, currentVersion: 1, oldestAcceptedVersion: 1, onFile: false, records: [] });
    expect((await mark(u.coach, u.minor)).status).toBe(201);
    const { waiver } = (await view(u.orgadmin, u.minor)).coach;
    expect(waiver.onFile).toBe(true);
    expect(waiver.records).toEqual([{
      id: expect.any(String), signerName: 'Pat Parent', signedOn: '2026-01-10', waiverVersion: 1, copyLocation: 'Drive/Pat', signedByGuardian: true,
      markedByName: 'Test coach', createdAt: expect.any(String), voidedAt: null, voidedByName: null,
    }]);
    const [row] = await history(u.minor);
    expect(row).toMatchObject({ entityType: 'waiver', entityId: waiver.records[0].id, action: 'marked', actorId: u.coach.id });
    expect(row.newValues).toEqual({ waiverVersion: 1, signedOn: '2026-01-10', signedBy: 'guardian' });
  });

  it('the signer must be confirmed as a parent or guardian when the athlete was a minor on the date signed', async () => {
    expect((await mark(u.coach, u.minor, { signedByGuardian: false })).status).toBe(400);
    expect((await mark(u.coach, u.nodob, { signedByGuardian: false })).status).toBe(400);
    expect((await mark(u.coach, u.adult, { signedByGuardian: true })).status).toBe(400);
    expect((await mark(u.coach, u.adult, { signedByGuardian: false })).status).toBe(201);
    expect((await history(u.adult))[0].newValues).toMatchObject({ signedBy: 'athlete' });
    await patchStatus(u.coach, u.nodob, { coachSetGroup: 'adult' });
    expect((await mark(u.coach, u.nodob, { signedByGuardian: false })).status).toBe(201);
  });

  it('counts versions from the oldest accepted one to the current one', async () => {
    await mark(u.coach, u.minor);
    await setSettings(orgB, { waiverCurrentVersion: 3, waiverOldestAcceptedVersion: 1 });
    expect((await view(u.coach, u.minor)).coach.waiver.onFile).toBe(true);
    await setSettings(orgB, { waiverCurrentVersion: 3, waiverOldestAcceptedVersion: 2 });
    expect((await view(u.coach, u.minor)).coach.waiver.onFile).toBe(false);
    expect((await mark(u.coach, u.minor, { waiverVersion: 1 })).status).toBe(400);
    expect((await mark(u.coach, u.minor, { waiverVersion: 4 })).status).toBe(400);
    expect((await mark(u.coach, u.minor, { waiverVersion: 2 })).status).toBe(201);
    expect((await view(u.coach, u.minor)).coach.waiver.onFile).toBe(true);
  });

  it('400 on a missing field, an impossible date or a date in the future', async () => {
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    for (const bad of [{ signerName: ' ' }, { copyLocation: '' }, { signedOn: '2026-02-30' }, { signedOn: future }, { signedOn: '2011-04-30' }, { signedOn: '0202-01-10' }, { waiverVersion: 0 }, { extra: 1 }]) {
      expect((await mark(u.coach, u.minor, bad)).status).toBe(400);
    }
    expect(await db.select().from(waiverRecords).where(eq(waiverRecords.athleteId, u.minor.id))).toEqual([]);
  });

  it('refuses the same waiver twice, also at once; a different or voided one is no duplicate', async () => {
    const both = await Promise.all([mark(u.coach, u.minor), mark(u.orgadmin, u.minor)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await mark(u.coach, u.minor)).status).toBe(409);
    expect((await mark(u.coach, u.minor, { signedOn: '2026-01-11' })).status).toBe(201);
    await voidWaiver(u.coach, u.minor, both.find((r) => r.status === 201)!.body.id);
    expect((await mark(u.coach, u.minor)).status).toBe(201);
  });

  it('an own signature stops counting when the birth date turns out to be a minor\'s', async () => {
    await mark(u.coach, u.adult, { signedByGuardian: false });
    expect((await view(u.coach, u.adult)).coach.waiver.onFile).toBe(true);
    await db.update(users).set({ birthDate: '2012-01-01' }).where(eq(users.id, u.adult.id));
    try {
      expect((await view(u.coach, u.adult)).coach.waiver.onFile).toBe(false);
    } finally {
      await db.update(users).set({ birthDate: '1990-01-01' }).where(eq(users.id, u.adult.id));
    }
  });

  it('voids once, keeps the record, and refuses the record of another athlete', async () => {
    const { body: { id } } = await mark(u.coach, u.minor);
    expect((await voidWaiver(u.coach, u.adult, id)).status).toBe(404);
    expect((await voidWaiver(u.orgadmin, u.minor, id)).status).toBe(200);
    expect((await voidWaiver(u.coach, u.minor, id)).status).toBe(404);
    const { waiver } = (await view(u.coach, u.minor)).coach;
    expect(waiver.onFile).toBe(false);
    expect(waiver.records[0]).toMatchObject({ id, signerName: 'Pat Parent', voidedAt: expect.any(String), voidedByName: 'Test orgadmin' });
    const rows = await history(u.minor);
    expect(rows.map((r) => [r.action, r.actorId])).toEqual([['marked', u.coach.id], ['voided', u.orgadmin.id]]);
    expect(rows[1].earlierValues).toEqual({ voidedAt: null });
  });
});

describe('safety info', () => {
  it.each(['coach', 'orgadmin', 'mixedReverse', 'parent', 'coachparent'])('%s can write and read it', async (tag) => {
    expect((await view(u[tag], u.minor)).safety).toEqual({ emergencyContactName: null, emergencyContactPhone: null, updatedAt: null, canEdit: true });
    expect((await saveSafety(u[tag], u.minor)).status).toBe(200);
    expect((await view(u[tag], u.minor)).safety).toEqual({ ...SAFETY, updatedAt: expect.any(String), canEdit: true });
    expect((await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.athleteId, u.minor.id)))[0].updatedBy).toBe(u[tag].id);
  });

  it('an adult athlete writes their own; a minor only reads it', async () => {
    expect((await saveSafety(u.adult, u.adult)).status).toBe(200);
    expect((await saveSafety(u.minor, u.minor)).status).toBe(404);
    expect((await saveSafety(u.coach, u.minor)).status).toBe(200);
    expect((await view(u.minor, u.minor)).safety).toMatchObject({ ...SAFETY, canEdit: false });
  });

  it('of a coach or admin: they and the other coaches and admins see and write it, nobody else', async () => {
    for (const member of [u.coach, u.orgadmin]) {
      expect((await saveSafety(member, member)).status).toBe(200);
      for (const who of [u.coach, u.orgadmin, u.mixedReverse]) expect((await view(who, member)).safety).toMatchObject({ ...SAFETY, canEdit: true });
      for (const tag of [...NOBODY, 'minor', 'parent']) {
        expect((await read(u[tag], member)).status, tag).toBe(404);
        expect((await saveSafety(u[tag], member)).status, tag).toBe(404);
      }
      expect((await view(u.siteadmin, member)).safety).toBeNull();
    }
  });

  it.each([
    ['a minor coach', 'coach', { birthDate: '2011-05-01' }], ['a minor org admin', 'org_admin', { birthDate: '2011-05-01' }],
    ['a coach with no date of birth', 'coach', { birthDate: null }], ['a site admin with no date of birth', 'coach', { birthDate: null, isSiteAdmin: true }],
  ])('%s changes nothing about themself, but may about others and others about them', async (_label, role, extra) => {
    const self = await mkUser('selfstaff', extra);
    await join(self.id, orgB, role);
    const byCoach = await mark(u.coach, self);
    expect(byCoach.status).toBe(201);
    expect((await saveSafety(self, self)).status).toBe(404);
    expect((await mark(self, self, { signerName: 'Made Up' })).status).toBe(404);
    expect((await voidWaiver(self, self, byCoach.body.id)).status).toBe(404);
    expect((await patchStatus(self, self, { paused: true })).status).toBe(404);
    expect((await patchStatus(self, self, { coachSetGroup: 'adult' })).status).toBe(404);
    expect(await view(self, self)).toMatchObject({ coach: { canEdit: false }, safety: { canEdit: false } });
    expect((await mark(self, u.minor)).status).toBe(201);
    expect((await saveSafety(self, u.minor)).status).toBe(200);
    expect(await view(self, u.minor)).toMatchObject({ coach: { canEdit: true }, safety: { canEdit: true } });
    if (extra.birthDate === null) {
      // Someone else sets the group; then they are an adult like any other
      expect((await patchStatus(u.orgadmin, self, { coachSetGroup: 'adult' })).status).toBe(200);
      expect((await mark(self, self, { signedByGuardian: false })).status).toBe(201);
      expect((await saveSafety(self, self)).status).toBe(200);
    }
  });

  it('a site admin who is not a coach or admin of the organization neither sees nor writes it', async () => {
    await saveSafety(u.coach, u.minor);
    const seen = await view(u.siteadmin, u.minor);
    expect(seen.coach).not.toBeNull();
    expect(seen.safety).toBeNull();
    expect((await saveSafety(u.siteadmin, u.minor)).status).toBe(404);
  });

  it('the family never sees pause, waivers or the coach-only part', async () => {
    await patchStatus(u.coach, u.minor, { paused: true });
    await mark(u.coach, u.minor);
    for (const who of [u.minor, u.parent]) {
      const res = await read(who, u.minor);
      expect(res.body.organizations[0].coach).toBeNull();
      expect(JSON.stringify(res.body)).not.toMatch(/paus|waiver|Pat Parent/i);
      expect(res.headers['cache-control']).toContain('no-store');
    }
  });

  it('is held per organization: a coach of one never sees or changes the other', async () => {
    await setSettings(orgA);
    await saveSafety(u.coach, u.minor);
    await saveSafety(u.outsider, u.minor, { emergencyContactName: 'Aunt Example' }, orgA);
    expect((await read(u.outsider, u.minor)).body.organizations.map((o: any) => [o.organizationId, o.safety.emergencyContactName])).toEqual([[orgA, 'Aunt Example']]);
    expect((await read(u.parent, u.minor)).body.organizations.map((o: any) => o.safety.emergencyContactName)).toEqual(['Aunt Example', 'Gran Example']);
    // A coach of orgA who is also the parent: coach there, family in orgB
    const both = await read(u.coachparent, u.minor);
    expect(both.body.organizations.map((o: any) => [o.organizationId, o.coach === null])).toEqual([[orgA, false], [orgB, true]]);
  });

  it('refuses a save based on old values, so one writer never silently replaces another', async () => {
    await saveSafety(u.coach, u.minor);
    expect((await saveSafety(u.parent, u.minor, { emergencyContactName: 'Other' })).status).toBe(409);
    const { updatedAt } = (await view(u.parent, u.minor)).safety;
    expect((await saveSafety(u.parent, u.minor, { emergencyContactName: 'Uncle Example', updatedAt })).status).toBe(200);
    expect((await saveSafety(u.coach, u.minor, { emergencyContactName: 'Old', updatedAt })).status).toBe(409);
    expect((await view(u.coach, u.minor)).safety.emergencyContactName).toBe('Uncle Example');
  });

  it('two first saves at once: one wins, the other gets 409', async () => {
    const statuses = (await Promise.all([saveSafety(u.coach, u.minor), saveSafety(u.parent, u.minor)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
  });

  it('audits who edited it and when, without values, and only when it was saved', async () => {
    const audits = () => db.select().from(auditLogs).where(and(eq(auditLogs.userId, u.parent.id), eq(auditLogs.resourceId, u.minor.id)));
    await db.delete(auditLogs).where(eq(auditLogs.resourceId, u.minor.id));
    await saveSafety(u.parent, u.minor);
    await saveSafety(u.parent, u.minor); // stale
    const [row, ...rest] = await audits();
    expect(rest).toEqual([]);
    // An action the audit_logs CHECK already allows
    expect(row).toMatchObject({ action: 'user_updated', resourceType: 'user', createdAt: expect.any(Date) });
    expect(JSON.parse(row.details!)).toEqual({ section: 'safety_info', organizationId: orgB });
    expect(await history(u.minor)).toEqual([]);
  });

  it('saving the same values again changes nothing and is not audited; an old form is still refused', async () => {
    const stored = async () => (await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.athleteId, u.minor.id)))[0];
    const audits = async () => (await db.select().from(auditLogs).where(eq(auditLogs.resourceId, u.minor.id))).length;
    await saveSafety(u.coach, u.minor);
    const [before, count] = [await stored(), await audits()];
    const { updatedAt } = (await view(u.parent, u.minor)).safety;
    expect((await saveSafety(u.parent, u.minor, { updatedAt })).status).toBe(200);
    expect(await stored()).toEqual(before);
    expect(await audits()).toBe(count);
    expect((await saveSafety(u.parent, u.minor, { updatedAt: new Date(0).toISOString() })).status).toBe(409);
    expect((await saveSafety(u.parent, u.minor, { emergencyContactName: 'Aunt Example', updatedAt })).status).toBe(200);
    expect(await audits()).toBe(count + 1);
  });

  it('403 for every writer once consent is revoked or denied; it can still be read', async () => {
    await saveSafety(u.coach, u.minor);
    await db.update(users).set({ coppaStatus: 'consent_revoked' }).where(eq(users.id, u.minor.id));
    try {
      for (const who of [u.coach, u.parent]) {
        const { safety } = await view(who, u.minor);
        expect(safety).toMatchObject({ ...SAFETY, canEdit: false });
        expect((await saveSafety(who, u.minor, { emergencyContactName: 'New', updatedAt: safety.updatedAt })).status).toBe(403);
      }
      expect((await saveSafety(u.outsider, u.minor)).status).toBe(404);
    } finally {
      await db.update(users).set({ coppaStatus: 'not_applicable' }).where(eq(users.id, u.minor.id));
    }
    expect((await view(u.coach, u.minor)).safety.emergencyContactName).toBe('Gran Example');
  });

  it('a failed save never logs what was entered', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Drizzle puts the query parameters in its error message
    const failing = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('Failed query: params: 512-555-0100, Gran Example'));
    try {
      expect((await saveSafety(u.coach, u.minor)).status).toBe(500);
      expect(logged).toHaveBeenCalled();
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/555-0100|Gran/);
      expect(logged.mock.calls.flat().map(String).join()).not.toMatch(/555-0100|Gran/);
    } finally {
      failing.mockRestore();
      logged.mockRestore();
    }
  });
});

describe('an athlete who is deleted or leaves while a write is under way', () => {
  const writes = {
    status: (a: any) => patchStatus(u.coach, a, { paused: true }),
    waiver: (a: any) => mark(u.coach, a, { signedByGuardian: false }),
    safety: (a: any) => saveSafety(u.coach, a),
  };
  const removals = {
    deleted: (tx: any, id: string) => tx.update(users).set({ deletedAt: new Date() }).where(eq(users.id, id)),
    removed: (tx: any, id: string) => tx.delete(userOrganizations).where(eq(userOrganizations.userId, id)),
  };
  const pause = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

  it.each(Object.keys(writes).flatMap((w) => Object.keys(removals).map((r) => [w, r])) as Array<[keyof typeof writes, keyof typeof removals]>)(
    '%s, %s: 404 and nothing is written', async (write, removal) => {
      const athlete = await mkUser('leaving');
      await join(athlete.id, orgB, 'athlete');
      await as(u.coach);
      let response!: Promise<any>;
      await db.transaction(async (tx) => {
        await removals[removal](tx, athlete.id);
        response = writes[write](athlete).then((r) => r); // starts now, before the removal commits
        await pause();
      });
      expect((await response).status).toBe(404);
      for (const table of [sessionAthleteSettings, waiverRecords, athleteSafetyInfo, sessionHistory]) {
        expect(await db.select().from(table).where(eq(table.athleteId, athlete.id))).toEqual([]);
      }
    });

  it('a safety save that commits during deleteUser does not outlive it', async () => {
    const athlete = await mkUser('deleting');
    await join(athlete.id, orgB, 'athlete');
    let deletion!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, athlete.id)).for('share');
      await tx.insert(athleteSafetyInfo).values({ organizationId: orgB, athleteId: athlete.id, emergencyContactName: 'Gran Example' });
      deletion = storage.deleteUser(athlete.id);
      await pause();
    });
    await deletion;
    expect(await db.select().from(athleteSafetyInfo).where(eq(athleteSafetyInfo.athleteId, athlete.id))).toEqual([]);
  });
});

describe('Sessions settings or the organization change while a request is under way', () => {
  const pause = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

  it.each([
    ['everyone must sign a new version', { waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 2 }, 400],
    ['Sessions is turned off', { sessionsEnabled: false, timeZone: null }, 404],
  ])('a waiver mark is checked again: %s', async (_, change, status) => {
    await as(u.coach);
    let response!: Promise<any>;
    await db.transaction(async (tx) => {
      await tx.update(sessionSettings).set(change).where(eq(sessionSettings.organizationId, orgB));
      response = mark(u.coach, u.minor).then((r) => r);
      await pause();
    });
    expect((await response).status).toBe(status);
    expect(await db.select().from(waiverRecords).where(eq(waiverRecords.athleteId, u.minor.id))).toEqual([]);
  });

  // Reading the parent link comes after the first checks, so locking that table holds the request between them
  it.each([
    ['the organization is deleted', 'self', async (tx: any, org: string) => {
      await tx.delete(userOrganizations).where(eq(userOrganizations.organizationId, org));
      await tx.delete(organizations).where(eq(organizations.id, org));
    }],
    ['the settings are deleted', 'siteadmin', (tx: any, org: string) => tx.delete(sessionSettings).where(eq(sessionSettings.organizationId, org))],
  ])('session-info skips the organization when %s', async (_, viewer, remove) => {
    const org = await mkOrg('gone');
    const athlete = await mkUser('gone', { birthDate: '1990-01-01' });
    await join(athlete.id, org, 'athlete');
    await setSettings(org);
    const who = viewer === 'self' ? athlete : u.siteadmin;
    await as(who);
    let response!: Promise<any>;
    await db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE parent_athlete_links IN ACCESS EXCLUSIVE MODE`);
      response = read(who, athlete).then((r) => r);
      await pause();
      await remove(tx, org);
    });
    expect((await response).status).toBe(404);
  });
});
