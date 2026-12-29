/**
 * Integration tests: sprint form reviews (AM-FEAT-028, backend).
 *
 * Visibility: the athlete (user.id === athleteId) reads own rows; writers of the ROW's organization read and write.
 * Everyone else (parent, teammate, other-org coach) gets 404. Roles come from getOrgRole(row org), never the session role.
 *
 * Run: npx vitest run --config vitest.integration.config.ts tests/integration/athlete-form-reviews.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { athleteFormReviews, measurements, events, coppaAuditLog, dataDeletionRequests, notificationPreferences, parentAthleteLinks } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { CoppaExportService } from '../../packages/api/services/coppa-export-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { buildAthleteLlmExport } from '../../packages/api/services/llm-export-service';
import { createFormReview, resetFormReviewNotificationThrottle } from '../../packages/api/services/athlete-form-review-service';
import { purgeTestRows } from '../helpers/purge-test-rows';

const mocks = vi.hoisted(() => ({
  sendToUser: vi.fn(),
  sendFormReviewNotification: vi.fn(),
}));

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/push-notification-service', async (orig) => ({
  ...(await orig<any>()),
  getPushNotificationService: () => ({ sendToUser: mocks.sendToUser }),
}));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {
    sendFormReviewNotification: mocks.sendFormReviewNotification,
    sendParentalConsentRequest: vi.fn().mockResolvedValue(true),
    sendConsentConfirmedNotification: vi.fn().mockResolvedValue(true),
    sendEmailVerification: vi.fn().mockResolvedValue(true),
    sendInvitation: vi.fn().mockResolvedValue(true),
    sendWelcome: vi.fn().mockResolvedValue(true),
    sendPasswordReset: vi.fn().mockResolvedValue(true),
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  },
  EmailService: vi.fn().mockImplementation(function () { return {
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  }; }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'afr_';
const PASSWORD = 'CoachPassword1!';
const SECRET = 'SECRET-FORM-REVIEW-SUMMARY';
const uid = () => crypto.randomBytes(4).toString('hex');
const vid = () => crypto.randomBytes(9).toString('base64url').slice(0, 11).replace(/[^A-Za-z0-9_-]/g, 'a').padEnd(11, 'a');
const ytUrl = (id: string) => `https://youtu.be/${id}`;
const ts = Date.now();

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
const eventIds: string[] = [];
let orgA: string;
let orgB: string;
const u: Record<string, any> = {};
const cookies: Record<string, string> = {};

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '2008-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const mkOrg = async (label: string) => {
  const [row] = await db.insert(organizations).values({ name: `${PREFIX}${label}_${ts}_${uid()}`, isActive: true } as any).returning({ id: organizations.id });
  orgIds.push(row.id);
  return row.id;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const mkEvent = async (organizationId: string | null) => {
  const [row] = await db.insert(events).values({
    name: `${PREFIX}event_${uid()}`, organizationId, startDate: new Date('2026-10-01T00:00:00Z'), createdBy: u.coach.id,
  } as any).returning({ id: events.id });
  eventIds.push(row.id);
  return row.id;
};
const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const get = async (who: any, athleteId: string) => request(app).get(`/api/athletes/${athleteId}/form-reviews`).set('Cookie', await as(who));
const post = async (who: any, athleteId: string, body: unknown) =>
  request(app).post(`/api/athletes/${athleteId}/form-reviews`).set('Cookie', await as(who)).send(body as any);
const patch = async (who: any, id: string, body: unknown) =>
  request(app).patch(`/api/athlete-form-reviews/${id}`).set('Cookie', await as(who)).send(body as any);
const del = async (who: any, id: string) => request(app).delete(`/api/athlete-form-reviews/${id}`).set('Cookie', await as(who));
const stored = async (id: string) => (await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id)))[0];
const mkReview = async (organizationId: string, athleteId: string, authorId: string | null, extra: Record<string, unknown> = {}) => {
  const videoId = vid();
  return (await db.insert(athleteFormReviews).values({
    organizationId, athleteId, authorId, videoId, videoUrl: `https://www.youtube.com/watch?v=${videoId}`, title: `${PREFIX}review`,
    summary: SECRET, mediaReleaseConfirmed: true, reviewedOn: '2026-11-01', ...extra,
  } as any).returning())[0];
};
const valid = (extra: Record<string, unknown> = {}) => ({
  organizationId: orgB, videoUrl: ytUrl(vid()), title: `${PREFIX}Start drive`, reviewedOn: '2026-11-01', mediaReleaseConfirmed: true, ...extra,
});

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  // "a" sorts first: it is the session (primary) organization of mixed
  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'coach2', 'orgadmin', 'athlete', 'athlete2', 'otherCoach', 'mixed', 'demoted', 'parent']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.coach2.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.athlete2.id, orgB, 'athlete');
  await join(u.otherCoach.id, orgA, 'coach');
  await join(u.mixed.id, orgA, 'coach'); // coach in the primary org ...
  await join(u.mixed.id, orgB, 'athlete'); // ... but an athlete in the review's org
  await join(u.demoted.id, orgB, 'coach');
  await db.insert(parentAthleteLinks).values({
    parentEmail: u.parent.emails[0], parentUserId: u.parent.id, athleteUserId: u.athlete.id, organizationId: orgB, isActive: true,
  } as any);
});

beforeEach(() => {
  resetFormReviewNotificationThrottle();
  mocks.sendToUser.mockReset().mockResolvedValue({ successful: 1, failed: 0 });
  mocks.sendFormReviewNotification.mockReset().mockResolvedValue(true);
});

afterAll(async () => {
  await db.delete(events).where(inArray(events.id, eventIds)).catch(() => {});
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('POST /api/athletes/:athleteId/form-reviews and GET', () => {
  it('a coach of the org creates, reads, edits and deletes a review; the url is rebuilt from the id', async () => {
    const eventId = await mkEvent(orgB);
    const id11 = vid();
    const created = await post(u.coach, u.athlete.id, valid({
      videoUrl: `https://www.youtube.com/watch?v=${id11}&list=PL1&t=3`, sprintPhase: 'start', cue: 'Push the floor', drill: 'Wall drill', summary: SECRET, eventId,
    }));
    expect(created.status).toBe(201);
    expect(created.body.review).toMatchObject({
      athleteId: u.athlete.id, organizationId: orgB, authorId: u.coach.id, videoId: id11, videoUrl: `https://www.youtube.com/watch?v=${id11}`,
      source: 'manual', sprintPhase: 'start', mediaReleaseConfirmed: true, eventId, reviewedOn: '2026-11-01',
    });
    const id = created.body.review.id;

    const list = await get(u.coach, u.athlete.id);
    expect(list.status).toBe(200);
    expect(list.body.reviews.find((r: any) => r.id === id)).toMatchObject({
      organizationName: expect.stringContaining(PREFIX), authorName: 'Test coach', eventName: expect.stringContaining(`${PREFIX}event_`),
    });
    expect(list.body.writableOrganizations).toEqual([{ id: orgB, name: expect.any(String) }]);

    const newId = vid();
    const edited = await patch(u.coach, id, { title: 'edited', cue: null, videoUrl: `https://youtube.com/shorts/${newId}` });
    expect(edited.status).toBe(200);
    expect(await stored(id)).toMatchObject({ title: 'edited', cue: null, videoId: newId, videoUrl: `https://www.youtube.com/watch?v=${newId}` });

    expect((await del(u.coach, id)).status).toBe(204);
    expect(await stored(id)).toBeUndefined();
  });

  it('rejects invalid bodies with 400: no release, bad host, client videoId, unknown key, empty patch', async () => {
    expect((await post(u.coach, u.athlete.id, valid({ mediaReleaseConfirmed: false }))).status).toBe(400);
    expect((await post(u.coach, u.athlete.id, valid({ mediaReleaseConfirmed: undefined }))).status).toBe(400);
    expect((await post(u.coach, u.athlete.id, valid({ videoUrl: 'https://vimeo.com/123' }))).status).toBe(400);
    expect((await post(u.coach, u.athlete.id, valid({ videoId: vid() }))).status).toBe(400);
    expect((await post(u.coach, u.athlete.id, valid({ authorId: u.coach2.id }))).status).toBe(400);
    expect((await patch(u.coach, (await mkReview(orgB, u.athlete.id, u.coach.id)).id, {})).status).toBe(400);
  });

  it('the athlete reads own rows (all orgs) and cannot write', async () => {
    const me = await mkUser('selfread');
    await join(me.id, orgB, 'athlete');
    const own = await mkReview(orgB, me.id, u.coach.id);
    const inA = await mkReview(orgA, me.id, u.otherCoach.id);
    const res = await get(me, me.id);
    expect(res.status).toBe(200);
    expect(res.body.reviews.map((r: any) => r.id)).toEqual(expect.arrayContaining([own.id, inA.id]));
    expect(res.body.writableOrganizations).toEqual([]);
    expect((await post(me, me.id, valid())).status).toBe(404);
    expect((await patch(me, own.id, { title: 'x' })).status).toBe(404);
    expect((await del(me, own.id)).status).toBe(404);
    expect(await stored(own.id)).toBeDefined();
  });

  it('an athlete who is a coach in another org reads own rows by user id (not by session role) and writes nowhere else', async () => {
    const own = await mkReview(orgB, u.mixed.id, u.coach.id);
    const self = await get(u.mixed, u.mixed.id);
    expect(self.status).toBe(200);
    expect(self.body.reviews.map((r: any) => r.id)).toContain(own.id);
    // as a coach of orgA they may not read a teammate's orgB rows
    const other = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await get(u.mixed, u.athlete.id)).status).toBe(404);
    expect((await patch(u.mixed, other.id, { title: 'x' })).status).toBe(404);
    expect((await post(u.mixed, u.athlete.id, valid())).status).toBe(404);
  });

  it('linked parent, teammate athlete and coach of another org all get 404 on GET and POST and never see the body', async () => {
    await mkReview(orgB, u.athlete.id, u.coach.id);
    for (const who of [u.parent, u.athlete2, u.otherCoach]) {
      const res = await get(who, u.athlete.id);
      expect(res.status, who.username).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain(SECRET);
      expect((await post(who, u.athlete.id, valid())).status, who.username).toBe(404);
    }
  });

  it('POST rejects an athlete who is not a member of the organization', async () => {
    expect((await post(u.otherCoach, u.athlete.id, valid({ organizationId: orgA }))).status).toBe(404);
  });

  it('a non-uuid athlete id, an unknown athlete (site admin) and no session', async () => {
    expect((await get(u.siteadmin, 'not-a-uuid')).status).toBe(404);
    expect((await get(u.siteadmin, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await request(app).get(`/api/athletes/${u.athlete.id}/form-reviews`)).status).toBe(401);
  });

  it('GET returns only rows of orgs where the viewer is a writer; the site admin sees all', async () => {
    const athlete = await mkUser('multi');
    await join(athlete.id, orgA, 'athlete');
    await join(athlete.id, orgB, 'athlete');
    const inA = await mkReview(orgA, athlete.id, u.otherCoach.id);
    const inB = await mkReview(orgB, athlete.id, u.coach.id);
    const ids = async (who: any) => (await get(who, athlete.id)).body.reviews.map((r: any) => r.id);
    expect(await ids(u.coach)).toEqual([inB.id]);
    expect(await ids(u.otherCoach)).toEqual([inA.id]);
    expect((await ids(u.siteadmin)).sort()).toEqual([inA.id, inB.id].sort());
  });

  it('orders newest review date first, then newest created', async () => {
    const athlete = await mkUser('order');
    await join(athlete.id, orgB, 'athlete');
    const old = await mkReview(orgB, athlete.id, u.coach.id, { reviewedOn: '2026-01-01' });
    const newer = await mkReview(orgB, athlete.id, u.coach.id, { reviewedOn: '2026-03-01' });
    const sameFirst = await mkReview(orgB, athlete.id, u.coach.id, { reviewedOn: '2026-02-01', createdAt: new Date('2026-02-01T10:00:00Z') });
    const sameLast = await mkReview(orgB, athlete.id, u.coach.id, { reviewedOn: '2026-02-01', createdAt: new Date('2026-02-01T11:00:00Z') });
    const ids = (await get(u.coach, athlete.id)).body.reviews.map((r: any) => r.id);
    expect(ids).toEqual([newer.id, sameLast.id, sameFirst.id, old.id]);
  });

  it('history stays readable after the athlete leaves the organization, but nothing can be added', async () => {
    const athlete = await mkUser('left');
    await join(athlete.id, orgB, 'athlete');
    const review = await mkReview(orgB, athlete.id, u.coach.id);
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, athlete.id));
    const res = await get(u.coach, athlete.id);
    expect(res.status).toBe(200);
    expect(res.body.reviews.map((r: any) => r.id)).toEqual([review.id]);
    expect(res.body.writableOrganizations).toEqual([]);
  });
});

describe('duplicates and the event link', () => {
  it('a second create of the same video for the same athlete and org is 409; a different athlete or org is fine', async () => {
    const url = ytUrl(vid());
    expect((await post(u.coach, u.athlete.id, valid({ videoUrl: url }))).status).toBe(201);
    const dup = await post(u.coach, u.athlete.id, valid({ videoUrl: url.replace('youtu.be/', 'www.youtube.com/watch?v=') }));
    expect(dup.status).toBe(409);
    expect((await post(u.coach, u.athlete2.id, valid({ videoUrl: url }))).status).toBe(201);
  });

  it('PATCH to a url that collides with another review of the same athlete is 409 and leaves the row unchanged', async () => {
    const a = await mkReview(orgB, u.athlete.id, u.coach.id);
    const b = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.coach, b.id, { videoUrl: ytUrl(a.videoId) })).status).toBe(409);
    expect((await stored(b.id)).videoId).toBe(b.videoId);
  });

  it('rejects an event of another org or with no org on POST and PATCH with 400; accepts one of the same org', async () => {
    const other = await mkEvent(orgA);
    const noOrg = await mkEvent(null);
    for (const eventId of [other, noOrg]) {
      expect((await post(u.coach, u.athlete.id, valid({ eventId }))).status).toBe(400);
      const review = await mkReview(orgB, u.athlete.id, u.coach.id);
      expect((await patch(u.coach, review.id, { eventId })).status).toBe(400);
      expect((await stored(review.id)).eventId).toBeNull();
    }
    const same = await mkEvent(orgB);
    const review = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.coach, review.id, { eventId: same })).status).toBe(200);
    expect((await stored(review.id)).eventId).toBe(same);
  });
});

describe('PATCH and DELETE /api/athlete-form-reviews/:id', () => {
  it('a non-author coach: PATCH 403 and DELETE 403, row unchanged', async () => {
    const r = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.coach2, r.id, { title: 'hijack' })).status).toBe(403);
    expect((await del(u.coach2, r.id)).status).toBe(403);
    expect((await stored(r.id)).title).toBe(r.title);
  });

  it('a non-author org admin: PATCH 403, DELETE 204', async () => {
    const r = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.orgadmin, r.id, { title: 'x' })).status).toBe(403);
    expect((await del(u.orgadmin, r.id)).status).toBe(204);
    expect(await stored(r.id)).toBeUndefined();
  });

  it('a site admin deletes but cannot edit someone else\'s review', async () => {
    const r = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.siteadmin, r.id, { title: 'x' })).status).toBe(403);
    expect((await del(u.siteadmin, r.id)).status).toBe(204);
  });

  it('an author demoted to athlete can neither edit nor delete (404)', async () => {
    const r = await mkReview(orgB, u.athlete.id, u.demoted.id);
    await db.update(userOrganizations).set({ role: 'athlete' } as any).where(eq(userOrganizations.userId, u.demoted.id));
    expect((await patch(u.demoted, r.id, { title: 'x' })).status).toBe(404);
    expect((await del(u.demoted, r.id)).status).toBe(404);
    expect(await stored(r.id)).toBeDefined();
    await db.update(userOrganizations).set({ role: 'coach' } as any).where(eq(userOrganizations.userId, u.demoted.id));
  });

  it('other-org coach, coach-here/athlete-there user, parent and unknown ids all get 404', async () => {
    const r = await mkReview(orgB, u.athlete.id, u.coach.id);
    for (const who of [u.otherCoach, u.mixed, u.parent]) {
      expect((await patch(who, r.id, { title: 'x' })).status, who.username).toBe(404);
      expect((await del(who, r.id)).status, who.username).toBe(404);
    }
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await patch(u.coach, missing, { title: 'x' })).status).toBe(404);
    expect((await del(u.coach, missing)).status).toBe(404);
    expect((await del(u.coach, 'not-a-uuid')).status).toBe(404);
  });

  it('a review whose author is gone (null) can be deleted by an org admin, not edited by anyone', async () => {
    const r = await mkReview(orgB, u.athlete.id, null);
    expect((await patch(u.coach, r.id, { title: 'x' })).status).toBe(403);
    expect((await del(u.coach, r.id)).status).toBe(403);
    expect((await del(u.orgadmin, r.id)).status).toBe(204);
  });
});

describe('createFormReview service: items[]', () => {
  const actorOf = (who: any) => ({ id: who.id, isSiteAdmin: !!who.isSiteAdmin, role: 'coach' });
  const item = (athleteId: string, extra: Record<string, unknown> = {}) => ({ athleteId, ...valid(extra) });

  it('partial duplicates: new rows are created, the duplicate is skipped, one notification per athlete', async () => {
    const dupUrl = ytUrl(vid());
    await createFormReview([item(u.athlete.id, { videoUrl: dupUrl })] as any, actorOf(u.coach));
    resetFormReviewNotificationThrottle();
    mocks.sendToUser.mockClear();
    mocks.sendFormReviewNotification.mockClear();

    const out = await createFormReview([
      item(u.athlete.id, { videoUrl: dupUrl }),
      item(u.athlete.id),
      item(u.athlete.id),
      item(u.athlete2.id, { videoUrl: dupUrl }),
    ] as any, actorOf(u.coach));
    expect(out.results.map((r) => r.status)).toEqual(['duplicate', 'created', 'created', 'created']);
    expect(mocks.sendToUser).toHaveBeenCalledTimes(2); // athlete (2 new rows -> ONE) + athlete2
    const targets = mocks.sendToUser.mock.calls.map((c) => c[0]).sort();
    expect(targets).toEqual([u.athlete.id, u.athlete2.id].sort());
  });

  it('one athlete in two orgs in one call: one push, with the FIRST created row\'s organization (input order)', async () => {
    const dualCoach = await mkUser('dualcoach');
    const dualAthlete = await mkUser('dualathlete');
    for (const org of [orgA, orgB]) {
      await join(dualCoach.id, org, 'coach');
      await join(dualAthlete.id, org, 'athlete');
    }
    for (const [first, second] of [[orgA, orgB], [orgB, orgA]]) {
      resetFormReviewNotificationThrottle();
      mocks.sendToUser.mockClear();
      const out = await createFormReview([
        item(dualAthlete.id, { organizationId: first }),
        item(dualAthlete.id, { organizationId: second }),
      ] as any, actorOf(dualCoach));
      expect(out.results.map((r) => r.status)).toEqual(['created', 'created']);
      expect(mocks.sendToUser).toHaveBeenCalledTimes(1);
      expect(mocks.sendToUser.mock.calls[0][2]).toBe(first);
    }
  });

  it('mixed orgs: the actor writes in orgB only,the orgA item is rejected, the rest saved', async () => {
    const out = await createFormReview([
      item(u.athlete.id),
      item(u.athlete.id, { organizationId: orgA }),
    ] as any, actorOf(u.coach));
    expect(out.results.map((r) => r.status)).toEqual(['created', 'rejected']);
    expect((out.results[1] as any).reason).toBe('not_found');
  });

  it('an actor without a writer role in the row org gets every item rejected and nothing sent', async () => {
    for (const who of [u.athlete2, u.otherCoach, u.parent]) {
      const out = await createFormReview([item(u.athlete.id)] as any, actorOf(who));
      expect(out.results.map((r) => r.status), who.username).toEqual(['rejected']);
    }
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();
  });

  it('an event of another org is rejected with reason invalid_event', async () => {
    const out = await createFormReview([item(u.athlete.id, { eventId: await mkEvent(orgA) })] as any, actorOf(u.coach));
    expect(out.results[0]).toMatchObject({ status: 'rejected', reason: 'invalid_event' });
  });

  it('invalid input (bad host, no release) is rejected with reason invalid and nothing is written', async () => {
    const out = await createFormReview([
      item(u.athlete.id, { videoUrl: 'https://vimeo.com/1' }),
      item(u.athlete.id, { mediaReleaseConfirmed: false }),
    ] as any, actorOf(u.coach));
    expect(out.results).toMatchObject([{ status: 'rejected', reason: 'invalid' }, { status: 'rejected', reason: 'invalid' }]);
  });
});

describe('notifications to the athlete', () => {
  it('sends exactly one push and one email to the athlete, with no title, summary, cue or name', async () => {
    const res = await post(u.coach, u.athlete.id, valid({ title: 'TITLE-LEAK', summary: 'SUMMARY-LEAK', cue: 'CUE-LEAK' }));
    expect(res.status).toBe(201);
    expect(mocks.sendToUser).toHaveBeenCalledTimes(1);
    const [target, payload, orgId] = mocks.sendToUser.mock.calls[0];
    expect(target).toBe(u.athlete.id);
    expect(orgId).toBe(orgB);
    expect(payload).toMatchObject({ type: 'form_review', title: 'New form review', body: 'Your coach posted a form review', url: '/my-dashboard' });
    expect(mocks.sendFormReviewNotification).toHaveBeenCalledTimes(1);
    expect(mocks.sendFormReviewNotification.mock.calls[0][0]).toBe(u.athlete.emails[0]);
    const everything = JSON.stringify([mocks.sendToUser.mock.calls, mocks.sendFormReviewNotification.mock.calls]);
    for (const leak of ['TITLE-LEAK', 'SUMMARY-LEAK', 'CUE-LEAK', 'Test coach', 'Test athlete', u.coach.id]) expect(everything).not.toContain(leak);
  });

  it('nothing goes to anyone but the athlete', async () => {
    await post(u.coach, u.athlete.id, valid());
    expect(mocks.sendToUser.mock.calls.map((c) => c[0])).toEqual([u.athlete.id]);
    expect(mocks.sendFormReviewNotification.mock.calls.map((c) => c[0])).toEqual([u.athlete.emails[0]]);
  });

  it('turning the preference off suppresses that channel only', async () => {
    const athlete = await mkUser('prefs');
    await join(athlete.id, orgB, 'athlete');
    await db.insert(notificationPreferences).values({ userId: athlete.id, pushFormReviews: false, emailFormReviews: true } as any);
    await post(u.coach, athlete.id, valid());
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect(mocks.sendFormReviewNotification).toHaveBeenCalledTimes(1);

    mocks.sendFormReviewNotification.mockClear();
    resetFormReviewNotificationThrottle();
    await db.update(notificationPreferences).set({ pushFormReviews: true, emailFormReviews: false } as any).where(eq(notificationPreferences.userId, athlete.id));
    await post(u.coach, athlete.id, valid());
    expect(mocks.sendToUser).toHaveBeenCalledTimes(1);
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();

    mocks.sendToUser.mockClear();
    resetFormReviewNotificationThrottle();
    await db.update(notificationPreferences).set({ pushEnabled: false, emailEnabled: false, pushFormReviews: true, emailFormReviews: true } as any).where(eq(notificationPreferences.userId, athlete.id));
    await post(u.coach, athlete.id, valid());
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();
  });

  it('a push or email failure (throw or reject) still saves and returns 201', async () => {
    mocks.sendToUser.mockRejectedValue(new Error('push down'));
    mocks.sendFormReviewNotification.mockRejectedValue(new Error('smtp down'));
    const res = await post(u.coach, u.athlete.id, valid());
    expect(res.status).toBe(201);
    expect(await stored(res.body.review.id)).toBeDefined();
    mocks.sendFormReviewNotification.mockResolvedValue(false);
    expect((await post(u.coach, u.athlete.id, valid())).status).toBe(201);
  });

  it('a skipped duplicate sends nothing', async () => {
    const url = ytUrl(vid());
    await post(u.coach, u.athlete.id, valid({ videoUrl: url }));
    mocks.sendToUser.mockClear();
    mocks.sendFormReviewNotification.mockClear();
    expect((await post(u.coach, u.athlete.id, valid({ videoUrl: url }))).status).toBe(409);
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();
  });

  it('an edit or a delete sends nothing', async () => {
    const r = await mkReview(orgB, u.athlete.id, u.coach.id);
    await patch(u.coach, r.id, { title: 'again' });
    await del(u.coach, r.id);
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();
  });

  it('an under-13 or no-date-of-birth athlete is saved but not notified; an athlete with no email gets push only', async () => {
    const child = await mkUser('kid', { birthDate: '2016-03-01' });
    const noDob = await mkUser('nodob', { birthDate: null });
    const noEmail = await mkUser('noemail', { emails: [] });
    for (const a of [child, noDob, noEmail]) await join(a.id, orgB, 'athlete');
    for (const a of [child, noDob]) expect((await post(u.coach, a.id, valid())).status).toBe(201);
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();
    expect((await post(u.coach, noEmail.id, valid())).status).toBe(201);
    expect(mocks.sendToUser).toHaveBeenCalledTimes(1);
    expect(mocks.sendFormReviewNotification).not.toHaveBeenCalled();
  });
});

describe('notification throttle: one per athlete per 10 minutes', () => {
  const sent = () => [mocks.sendToUser.mock.calls.length, mocks.sendFormReviewNotification.mock.calls.length];
  afterEach(() => vi.restoreAllMocks());

  it('a second create inside the window saves but sends nothing; after the window it sends again', async () => {
    const t0 = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
    expect((await post(u.coach, u.athlete.id, valid())).status).toBe(201);
    expect(sent()).toEqual([1, 1]);

    now.mockReturnValue(t0 + 9 * 60_000);
    const second = await post(u.coach, u.athlete.id, valid());
    expect(second.status).toBe(201);
    expect(await stored(second.body.review.id)).toBeDefined();
    expect(sent()).toEqual([1, 1]);

    now.mockReturnValue(t0 + 10 * 60_000 + 1);
    expect((await post(u.coach, u.athlete.id, valid())).status).toBe(201);
    expect(sent()).toEqual([2, 2]);
  });

  it('athletes are throttled independently', async () => {
    await post(u.coach, u.athlete.id, valid());
    await post(u.coach, u.athlete2.id, valid());
    expect(mocks.sendToUser.mock.calls.map((c) => c[0]).sort()).toEqual([u.athlete.id, u.athlete2.id].sort());
  });

  it('delete then recreate inside the window sends nothing', async () => {
    const url = ytUrl(vid());
    const first = await post(u.coach, u.athlete.id, valid({ videoUrl: url }));
    expect((await del(u.coach, first.body.review.id)).status).toBe(204);
    expect((await post(u.coach, u.athlete.id, valid({ videoUrl: url }))).status).toBe(201);
    expect(sent()).toEqual([1, 1]);
  });

  it('several items for one athlete in one call still send one notification', async () => {
    await createFormReview([{ athleteId: u.athlete.id, ...valid() }, { athleteId: u.athlete.id, ...valid() }] as any, { id: u.coach.id, isSiteAdmin: false, role: 'coach' });
    expect(sent()).toEqual([1, 1]);
  });
});

describe('the target must be an athlete in the row organization', () => {
  it('a coach, an org_admin and a non-member are rejected identically; an athlete works', async () => {
    const actor = { id: u.coach.id, isSiteAdmin: false, role: 'coach' };
    const outs = [];
    for (const target of [u.coach2, u.orgadmin, u.otherCoach, u.parent]) {
      outs.push((await createFormReview([{ athleteId: target.id, ...valid() }] as any, actor)).results[0]);
    }
    for (const o of outs) expect(o).toEqual({ status: 'rejected', reason: 'not_found' });
    expect(mocks.sendToUser).not.toHaveBeenCalled();
    expect((await createFormReview([{ athleteId: u.athlete.id, ...valid() }] as any, actor)).results[0].status).toBe('created');
  });

  it('the route answers 404 for a coach target', async () => {
    expect((await post(u.coach, u.coach2.id, valid())).status).toBe(404);
  });
});

describe('deleting people and organizations with reviews present', () => {
  it('storage.deleteAthlete and storage.hardDeleteUser succeed and remove the reviews', async () => {
    for (const fn of ['deleteAthlete', 'hardDeleteUser'] as const) {
      const athlete = await mkUser(`del${fn}`);
      await join(athlete.id, orgB, 'athlete');
      await mkReview(orgB, athlete.id, u.coach.id);
      await mkReview(orgA, athlete.id, u.otherCoach.id);
      await (storage as any)[fn](athlete.id);
      expect(await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.athleteId, athlete.id))).toEqual([]);
    }
  });

  it('deleting the author keeps the review and nulls authorId', async () => {
    const author = await mkUser('author');
    const r = await mkReview(orgB, u.athlete.id, author.id);
    await (storage as any).hardDeleteUser(author.id);
    expect((await stored(r.id)).authorId).toBeNull();
  });

  it('storage.deleteOrganization succeeds and removes the reviews', async () => {
    const org = await mkOrg('doomed');
    const athlete = await mkUser('doomedath');
    const r = await mkReview(org, athlete.id, u.coach.id);
    await storage.deleteOrganization(org);
    expect(await stored(r.id)).toBeUndefined();
  });
});

describe('child privacy: COPPA deletion, export, merge, LLM export', () => {
  const child = async (tag: string) => mkUser(tag, { birthDate: '2016-03-01' });

  it('COPPA export includes the form reviews (every org) and none of another athlete', async () => {
    const x = await child('cx');
    const y = await child('cy');
    await join(x.id, orgA, 'athlete');
    await join(x.id, orgB, 'athlete');
    const r1 = await mkReview(orgA, x.id, u.otherCoach.id);
    const r2 = await mkReview(orgB, x.id, u.coach.id);
    const other = await mkReview(orgB, y.id, u.coach.id);
    const bundle = await (new CoppaExportService() as any).buildExportBundle(x.id);
    expect(bundle.formReviews.map((r: any) => r.id).sort()).toEqual([r1.id, r2.id].sort());
    expect(bundle.formReviews[0]).toMatchObject({ organizationId: expect.any(String), videoUrl: expect.stringContaining('youtube.com'), title: expect.any(String), reviewedOn: expect.any(String) });
    expect(bundle.formReviews.map((r: any) => r.id)).not.toContain(other.id);
  });

  it('COPPA deletion removes the reviews in every org (the user row is only soft-deleted) and no one else\'s', async () => {
    const x = await child('dx');
    const y = await child('dy');
    await join(x.id, orgB, 'athlete');
    await mkReview(orgA, x.id, u.otherCoach.id);
    await mkReview(orgB, x.id, u.coach.id);
    const keep = await mkReview(orgB, y.id, u.coach.id);
    const [req] = await db.insert(dataDeletionRequests).values({
      athleteUserId: x.id, requestedByEmail: `parent-${uid()}@test.local`, status: 'pending',
    } as any).returning({ id: dataDeletionRequests.id });
    const result = await new CoppaDeletionService().processDeletion(req.id, u.siteadmin.id);
    expect(result.success).toBe(true);
    expect(result.deletedCategories).toContain('athlete_form_reviews (2)');
    expect(await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.athleteId, x.id))).toEqual([]);
    expect(await stored(keep.id)).toBeDefined();
    await db.delete(coppaAuditLog).where(eq(coppaAuditLog.athleteUserId, x.id));
    await db.delete(dataDeletionRequests).where(eq(dataDeletionRequests.athleteUserId, x.id));
  });

  it('merge re-points the source\'s reviews in EVERY org to the target and nothing else', async () => {
    const src = await mkUser('msrc');
    const dst = await mkUser('mdst');
    const bystander = await mkUser('mby');
    for (const a of [src, dst, bystander]) await join(a.id, orgA, 'athlete');
    await join(src.id, orgB, 'athlete');
    const inA = await mkReview(orgA, src.id, u.otherCoach.id);
    const inB = await mkReview(orgB, src.id, u.coach.id);
    const existing = await mkReview(orgA, dst.id, u.otherCoach.id);
    const by = await mkReview(orgA, bystander.id, u.otherCoach.id);
    const merge = await new ProfileMergeService().mergeProfiles(orgA, src.id, dst.id, u.siteadmin.id);
    expect(merge.summary.formReviewsTransferred).toBe(2);
    for (const id of [inA.id, inB.id, existing.id]) expect((await stored(id)).athleteId).toBe(dst.id);
    expect((await stored(by.id)).athleteId).toBe(bystander.id);
    expect((await stored(inB.id)).organizationId).toBe(orgB);
  });

  it('merge does not violate the unique index: a source review of a video the target already has in that org is dropped', async () => {
    const src = await mkUser('csrc');
    const dst = await mkUser('cdst');
    for (const a of [src, dst]) await join(a.id, orgA, 'athlete');
    const shared = vid();
    const srcDup = await mkReview(orgA, src.id, u.otherCoach.id, { videoId: shared, videoUrl: `https://www.youtube.com/watch?v=${shared}` });
    const dstDup = await mkReview(orgA, dst.id, u.otherCoach.id, { videoId: shared, videoUrl: `https://www.youtube.com/watch?v=${shared}` });
    const srcOnly = await mkReview(orgA, src.id, u.otherCoach.id);
    // same video in ANOTHER org does not collide
    const srcOtherOrg = await mkReview(orgB, src.id, u.coach.id, { videoId: shared, videoUrl: `https://www.youtube.com/watch?v=${shared}` });
    const merge = await new ProfileMergeService().mergeProfiles(orgA, src.id, dst.id, u.siteadmin.id);
    expect(merge.summary.formReviewsTransferred).toBe(2);
    expect(await stored(srcDup.id)).toBeUndefined();
    expect((await stored(dstDup.id)).athleteId).toBe(dst.id);
    expect((await stored(srcOnly.id)).athleteId).toBe(dst.id);
    expect((await stored(srcOtherOrg.id)).athleteId).toBe(dst.id);
  });

  it('the LLM export never includes form reviews', async () => {
    const athlete = await mkUser('llm');
    await join(athlete.id, orgB, 'athlete');
    await mkReview(orgB, athlete.id, u.coach.id, { title: 'LLM-LEAK-CHECK', summary: SECRET });
    for (const format of ['markdown', 'json'] as const) {
      const out = await buildAthleteLlmExport(athlete.id, format, { organizationId: orgB });
      expect(out.content).not.toContain('LLM-LEAK-CHECK');
      expect(out.content).not.toContain(SECRET);
    }
  });
});

describe('session and run link (AM-FEAT-035)', () => {
  const SESSION = '2026-10-30';
  const mkRun = async (opts: { athleteId?: string; organizationId?: string; date?: string; isVerified?: boolean; runId?: string } = {}) => {
    const runId = opts.runId ?? crypto.randomUUID();
    await db.insert(measurements).values({
      userId: opts.athleteId ?? u.athlete.id, submittedBy: u.coach.id, isVerified: opts.isVerified ?? true, date: opts.date ?? SESSION, age: 17,
      metric: 'DASH_40YD', value: '5.100', units: 's', organizationId: opts.organizationId ?? orgB, calculationMetadata: { runId },
    } as any);
    return runId;
  };
  afterEach(async () => {
    await db.delete(measurements).where(inArray(measurements.userId, [u.athlete.id, u.athlete2.id]));
  });

  it('creates with a session date and a device run of this athlete; includeOnReports defaults to false', async () => {
    const runId = await mkRun();
    const res = await post(u.coach, u.athlete.id, valid({ sessionDate: SESSION, runId }));
    expect(res.status).toBe(201);
    expect(res.body.review).toMatchObject({ sessionDate: SESSION, runId, includeOnReports: false });
    const list = await get(u.coach, u.athlete.id);
    expect(list.body.reviews.find((r: any) => r.id === res.body.review.id)).toMatchObject({ sessionDate: SESSION, runId, includeOnReports: false });
  });

  it('a session-only link (manual rows) needs no measurement; includeOnReports can be set on create', async () => {
    const res = await post(u.coach, u.athlete.id, valid({ sessionDate: SESSION, includeOnReports: true }));
    expect(res.status).toBe(201);
    expect(res.body.review).toMatchObject({ sessionDate: SESSION, runId: null, includeOnReports: true });
  });

  it('rejects a run without a session date (400)', async () => {
    const runId = await mkRun();
    expect((await post(u.coach, u.athlete.id, valid({ runId }))).status).toBe(400);
  });

  it.each([
    ['another athlete', () => mkRun({ athleteId: u.athlete2.id })],
    ['another organization', () => mkRun({ organizationId: orgA })],
    ['another date', () => mkRun({ date: '2026-10-29' })],
    ['an unverified row', () => mkRun({ isVerified: false })],
    ['no row at all', async () => crypto.randomUUID()],
  ])('rejects a run id that belongs to %s (400, nothing stored)', async (_label, make) => {
    const runId = await make();
    const before = await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.athleteId, u.athlete.id));
    const res = await post(u.coach, u.athlete.id, valid({ sessionDate: SESSION, runId }));
    expect(res.status).toBe(400);
    expect(await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.athleteId, u.athlete.id))).toHaveLength(before.length);
  });

  it('PATCH: links a run, toggles includeOnReports, and clears the link', async () => {
    const runId = await mkRun();
    const r = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.coach, r.id, { sessionDate: SESSION, runId, includeOnReports: true })).status).toBe(200);
    expect(await stored(r.id)).toMatchObject({ sessionDate: SESSION, runId, includeOnReports: true });
    expect((await patch(u.coach, r.id, { includeOnReports: false })).status).toBe(200);
    expect((await stored(r.id)).includeOnReports).toBe(false);
    expect((await patch(u.coach, r.id, { sessionDate: null, runId: null })).status).toBe(200);
    expect(await stored(r.id)).toMatchObject({ sessionDate: null, runId: null });
  });

  it('PATCH: the merged row is validated (run without a date, date moved off the run, clearing the date under a run)', async () => {
    const runId = await mkRun();
    const noDate = await mkReview(orgB, u.athlete.id, u.coach.id);
    expect((await patch(u.coach, noDate.id, { runId })).status).toBe(400);

    const linked = await mkReview(orgB, u.athlete.id, u.coach.id, { sessionDate: SESSION, runId });
    expect((await patch(u.coach, linked.id, { sessionDate: '2026-10-29' })).status).toBe(400);
    expect((await patch(u.coach, linked.id, { sessionDate: null })).status).toBe(400);
    expect(await stored(linked.id)).toMatchObject({ sessionDate: SESSION, runId });
  });

  it('the database refuses a run id without a session date', async () => {
    await expect(mkReview(orgB, u.athlete.id, u.coach.id, { runId: crypto.randomUUID(), sessionDate: null })).rejects.toThrow();
  });

  it('PATCH: an unchanged link is not re-checked (a form posts every field), a changed one is', async () => {
    const runId = await mkRun();
    const r = await mkReview(orgB, u.athlete.id, u.coach.id, { sessionDate: SESSION, runId });
    await db.update(measurements).set({ isVerified: false } as any).where(eq(measurements.userId, u.athlete.id));
    expect((await patch(u.coach, r.id, { title: 'renamed', sessionDate: SESSION, runId })).status).toBe(200);
    expect((await patch(u.coach, r.id, { sessionDate: '2026-10-29' })).status).toBe(400);
  });

  it('PATCH: a run id alone is checked against the stored date (another organization is refused)', async () => {
    const foreign = await mkRun({ organizationId: orgA });
    const r = await mkReview(orgB, u.athlete.id, u.coach.id, { sessionDate: SESSION });
    expect((await patch(u.coach, r.id, { runId: foreign })).status).toBe(400);
    expect((await stored(r.id)).runId).toBeNull();
  });

  it('PATCH: two concurrent edits cannot save a run on a date it was never checked against', async () => {
    const runId = await mkRun();
    for (let i = 0; i < 5; i++) {
      const r = await mkReview(orgB, u.athlete.id, u.coach.id, { sessionDate: SESSION });
      const [a, b] = await Promise.all([patch(u.coach, r.id, { runId }), patch(u.coach, r.id, { sessionDate: '2026-10-29' })]);
      expect([a.status, b.status].sort()).toEqual([200, 400]);
      const final = await stored(r.id);
      expect(final.runId === null || final.sessionDate === SESSION).toBe(true);
    }
  });
});
