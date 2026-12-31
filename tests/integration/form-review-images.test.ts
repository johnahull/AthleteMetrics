/**
 * Integration tests: kinogram images on sprint form reviews (AM-FEAT-035 PR 4).
 *
 * Upload / read / remove through auth-checked routes; the image is re-encoded (EXIF/GPS stripped) and stored in the
 * private bucket (an in-memory fake here). Every row-delete path removes the object. Roles come from getOrgRole(row org).
 *
 * Run: npx vitest run --config vitest.integration.config.ts tests/integration/form-review-images.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';
process.env.UPLOAD_RATE_LIMIT = '1000';
process.env.MAX_KINOGRAM_FILE_SIZE = String(2 * 1024 * 1024);

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { athleteFormReviews, coppaAuditLog, dataDeletionRequests, membershipRequests } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { CoppaDeletionService } from '../../packages/api/services/coppa-deletion-service';
import { CoppaExportService } from '../../packages/api/services/coppa-export-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { loadReportRunMedia } from '../../packages/api/services/report-run-media';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';
import { emailService } from '../../packages/api/services/email-service';
import { resetFormReviewNotificationThrottle } from '../../packages/api/services/athlete-form-review-service';
import { fakeBucket } from '../helpers/fake-media-storage';

vi.mock('../../packages/api/services/media-storage', async () => (await import('../helpers/fake-media-storage')).fakeMediaStorageModule());
vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/push-notification-service', async (orig) => ({
  ...(await orig<any>()),
  getPushNotificationService: () => ({ sendToUser: vi.fn().mockResolvedValue({ successful: 1, failed: 0 }) }),
}));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {
    sendFormReviewNotification: vi.fn().mockResolvedValue(true),
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  },
  EmailService: vi.fn().mockImplementation(function () { return {
    sendDeletionRequestConfirmation: vi.fn().mockResolvedValue(true),
    sendDeletionCompletedNotification: vi.fn().mockResolvedValue(true),
  }; }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'frimg_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');
const vid = () => crypto.randomBytes(9).toString('base64url').slice(0, 11).replace(/[^A-Za-z0-9_-]/g, 'a').padEnd(11, 'a');
const ts = Date.now();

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
const join = (userId: string, organizationId: string, role: string) => db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const as = async (who: any) => {
  if (!cookies[who.id]) {
    const res = await request(app).post('/api/auth/login').send({ username: who.username, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed (${res.status})`);
    cookies[who.id] = res.headers['set-cookie'][0] as string;
  }
  return cookies[who.id];
};
const stored = async (id: string) => (await db.select().from(athleteFormReviews).where(eq(athleteFormReviews.id, id)))[0];
const keyOf = (r: { id: string; organizationId: string }) => `form-reviews/${r.organizationId}/${r.id}.jpg`;
const mkReview = async (organizationId: string, athleteId: string, extra: Record<string, unknown> = {}) => {
  const videoId = vid();
  return (await db.insert(athleteFormReviews).values({
    organizationId, athleteId, authorId: u.coach.id, videoId, videoUrl: `https://www.youtube.com/watch?v=${videoId}`, title: `${PREFIX}review`,
    mediaReleaseConfirmed: true, reviewedOn: '2026-11-01', ...extra,
  } as any).returning())[0];
};
/** A review whose image is already in the bucket */
const mkImaged = async (organizationId: string, athleteId: string, extra: Record<string, unknown> = {}) => {
  const r = await mkReview(organizationId, athleteId, { hasImage: true, ...extra });
  fakeBucket.objects.set(keyOf(r), { body: Buffer.from('jpeg'), contentType: 'image/jpeg' });
  return r;
};

const imageUrl = (id: string) => `/api/athlete-form-reviews/${id}/image`;
const upload = async (who: any, id: string, body: Buffer, opts: { filename?: string; contentType?: string; field?: string } = {}) =>
  request(app).post(imageUrl(id)).set('Cookie', await as(who))
    .attach(opts.field ?? 'file', body, { filename: opts.filename ?? 'kinogram.jpg', contentType: opts.contentType ?? 'image/jpeg' });
const getImage = async (who: any, id: string) => request(app).get(imageUrl(id)).set('Cookie', await as(who)).buffer(true);
const delImage = async (who: any, id: string) => request(app).delete(imageUrl(id)).set('Cookie', await as(who));

let exifJpeg: Buffer;

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  orgA = await mkOrg('a_org');
  orgB = await mkOrg('b_org');
  for (const tag of ['coach', 'orgadmin', 'athlete', 'athlete2', 'otherCoach', 'parent']) u[tag] = await mkUser(tag);
  u.siteadmin = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.athlete2.id, orgB, 'athlete');
  await join(u.otherCoach.id, orgA, 'coach');

  // 3000x200 with EXIF orientation 6 (rotate 90), a copyright tag and a GPS position
  exifJpeg = await sharp({ create: { width: 3000, height: 200, channels: 3, background: 'red' } })
    .withExif({ IFD0: { Copyright: 'EXIF-LEAK' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 0/1 0/1' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
});

beforeEach(() => fakeBucket.reset());

afterAll(async () => {
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
});

describe('creating and editing image reviews', () => {
  it('POST without a video needs withImage; with it the review is created image-less (has_image false)', async () => {
    const body = { organizationId: orgB, title: `${PREFIX}k`, reviewedOn: '2026-11-01', mediaReleaseConfirmed: true };
    const none = await request(app).post(`/api/athletes/${u.athlete.id}/form-reviews`).set('Cookie', await as(u.coach)).send(body);
    expect(none.status).toBe(400);
    expect(JSON.stringify(none.body)).toContain('Add a YouTube link or an image');
    const ok = await request(app).post(`/api/athletes/${u.athlete.id}/form-reviews`).set('Cookie', await as(u.coach)).send({ ...body, withImage: true });
    expect(ok.status).toBe(201);
    expect(ok.body.review).toMatchObject({ videoId: null, videoUrl: null, hasImage: false });
    // two image-only reviews of one athlete do not collide on the (org, athlete, video) unique index
    const again = await request(app).post(`/api/athletes/${u.athlete.id}/form-reviews`).set('Cookie', await as(u.coach)).send({ ...body, withImage: true });
    expect(again.status).toBe(201);
  });

  it('PATCH videoUrl null removes the video only when an image is left', async () => {
    const plain = await mkReview(orgB, u.athlete.id);
    const res = await request(app).patch(`/api/athlete-form-reviews/${plain.id}`).set('Cookie', await as(u.coach)).send({ videoUrl: null });
    expect(res.status).toBe(400);
    expect((await stored(plain.id)).videoId).not.toBeNull();
    const imaged = await mkImaged(orgB, u.athlete.id);
    const ok = await request(app).patch(`/api/athlete-form-reviews/${imaged.id}`).set('Cookie', await as(u.coach)).send({ videoUrl: null });
    expect(ok.status).toBe(200);
    expect(await stored(imaged.id)).toMatchObject({ videoId: null, videoUrl: null, hasImage: true });
  });

  it('the list returns hasImage and nullable video fields', async () => {
    const imageOnly = await mkImaged(orgB, u.athlete.id, { videoId: null, videoUrl: null });
    const res = await request(app).get(`/api/athletes/${u.athlete.id}/form-reviews`).set('Cookie', await as(u.coach));
    expect(res.status).toBe(200);
    expect(res.body.reviews.find((r: any) => r.id === imageOnly.id)).toMatchObject({ hasImage: true, videoId: null, videoUrl: null });
  });
});

describe('notifying the athlete about an image-only review (sent once the image is on file)', () => {
  const sent = () => vi.mocked(emailService.sendFormReviewNotification).mock.calls.length;
  const createImageOnly = async (athleteId: string) =>
    (await request(app).post(`/api/athletes/${athleteId}/form-reviews`).set('Cookie', await as(u.coach))
      .send({ organizationId: orgB, title: `${PREFIX}n`, reviewedOn: '2026-11-01', mediaReleaseConfirmed: true, withImage: true })).body.review;
  const freshAthlete = async () => {
    const a = await mkUser('notify');
    await join(a.id, orgB, 'athlete');
    return a;
  };
  beforeEach(() => {
    resetFormReviewNotificationThrottle();
    vi.mocked(emailService.sendFormReviewNotification).mockClear();
  });

  it('creating does not notify; the first successful upload does, once; a replacement does not', async () => {
    const athlete = await freshAthlete();
    const review = await createImageOnly(athlete.id);
    expect(sent()).toBe(0);
    expect((await upload(u.coach, review.id, exifJpeg)).status).toBe(200);
    expect(sent()).toBe(1);
    resetFormReviewNotificationThrottle();
    expect((await upload(u.coach, review.id, exifJpeg)).status).toBe(200);
    expect(sent()).toBe(1);
  });

  it('a failed upload followed by the rollback delete never notifies; a successful retry notifies once', async () => {
    const athlete = await freshAthlete();
    const review = await createImageOnly(athlete.id);
    expect((await upload(u.coach, review.id, Buffer.from('not an image'))).status).toBe(400);
    expect(sent()).toBe(0);
    expect((await request(app).delete(`/api/athlete-form-reviews/${review.id}`).set('Cookie', await as(u.coach))).status).toBe(204);
    expect(sent()).toBe(0);

    const retry = await createImageOnly(athlete.id);
    expect((await upload(u.coach, retry.id, Buffer.from('still not'))).status).toBe(400);
    expect((await upload(u.coach, retry.id, exifJpeg)).status).toBe(200);
    expect(sent()).toBe(1);
  });

  it('adding an image to a review that has a video does not notify again', async () => {
    const athlete = await freshAthlete();
    const r = await mkReview(orgB, athlete.id);
    expect((await upload(u.coach, r.id, exifJpeg)).status).toBe(200);
    expect(sent()).toBe(0);
  });
});

describe('POST /api/athlete-form-reviews/:id/image', () => {
  it('re-encodes to JPEG: EXIF and GPS are gone, orientation applied, longest side 2400', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    const res = await upload(u.coach, r.id, exifJpeg);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hasImage: true });
    const obj = fakeBucket.objects.get(keyOf(r))!;
    expect(obj.contentType).toBe('image/jpeg');
    const meta = await sharp(obj.body).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([160, 2400]);
    expect(obj.body.includes('EXIF-LEAK')).toBe(false);
    expect((await stored(r.id)).hasImage).toBe(true);
  });

  it('accepts PNG and WebP and a re-upload replaces the object', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    const png = await sharp({ create: { width: 10, height: 20, channels: 3, background: 'blue' } }).png().toBuffer();
    expect((await upload(u.coach, r.id, png, { filename: 'k.png', contentType: 'image/png' })).status).toBe(200);
    const webp = await sharp({ create: { width: 30, height: 20, channels: 3, background: 'blue' } }).webp().toBuffer();
    expect((await upload(u.orgadmin, r.id, webp, { filename: 'k.webp', contentType: 'image/webp' })).status).toBe(200);
    expect((await sharp(fakeBucket.objects.get(keyOf(r))!.body).metadata()).width).toBe(30);
    expect(fakeBucket.objects.size).toBe(1);
  });

  it('rejects a non-image with 400 and stores nothing: text/plain, HTML renamed .jpg, an image type it does not take', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    for (const [body, contentType] of [[html, 'text/plain'], [html, 'image/jpeg'], [await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).gif().toBuffer(), 'image/gif']] as const) {
      const res = await upload(u.coach, r.id, body, { contentType });
      expect(res.status, contentType).toBe(400);
      expect(res.body.message, contentType).toBe('That file is not a usable image');
    }
    expect(fakeBucket.objects.size).toBe(0);
    expect((await stored(r.id)).hasImage).toBe(false);
  });

  it('checks the real format, not the claimed type: SVG and GIF sent as image/png are rejected', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>');
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).gif().toBuffer();
    for (const body of [svg, gif]) {
      const res = await upload(u.coach, r.id, body, { filename: 'k.png', contentType: 'image/png' });
      expect(res.status).toBe(400);
    }
    expect(fakeBucket.objects.size).toBe(0);
  });

  it('413 for an oversize file, 400 for a wrong field or no file, both as JSON', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    const big = await upload(u.coach, r.id, Buffer.alloc(3 * 1024 * 1024, 1));
    expect(big.status).toBe(413);
    expect(big.body).toEqual({ message: 'Image is too large' });
    const wrong = await upload(u.coach, r.id, exifJpeg, { field: 'image' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toEqual(expect.any(String));
    const none = await request(app).post(imageUrl(r.id)).set('Cookie', await as(u.coach));
    expect(none.status).toBe(400);
    expect(fakeBucket.objects.size).toBe(0);
  });

  it('503 when storage is not configured', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    fakeBucket.configured = false;
    const res = await upload(u.coach, r.id, exifJpeg);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ message: 'Image storage is not configured' });
  });

  it('only a writer of the review\'s organization: the athlete, a teammate, a parent and another org\'s coach get 404', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    for (const who of [u.athlete, u.athlete2, u.parent, u.otherCoach]) {
      const res = await upload(who, r.id, exifJpeg);
      expect(res.status, who.username).toBe(404);
      expect(res.body).toEqual({ message: 'Form review not found' });
    }
    expect((await upload(u.coach, '00000000-0000-4000-8000-000000000000', exifJpeg)).status).toBe(404);
    expect((await request(app).post(imageUrl(r.id)).attach('file', exifJpeg, 'k.jpg')).status).toBe(401);
    expect(fakeBucket.objects.size).toBe(0);
  });

  it('passes CSRF protection the way the web client sends it (token header), and is refused without it', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    const before = process.env.DISABLE_CSRF;
    process.env.DISABLE_CSRF = 'false';
    try {
      const cookie = await as(u.coach);
      const { body: { csrfToken } } = await request(app).get('/api/csrf-token').set('Cookie', cookie);
      const without = await request(app).post(imageUrl(r.id)).set('Cookie', cookie).attach('file', exifJpeg, { filename: 'k.jpg', contentType: 'image/jpeg' });
      expect(without.status).toBe(403);
      const withToken = await request(app).post(imageUrl(r.id)).set('Cookie', cookie).set('X-CSRF-Token', csrfToken)
        .attach('file', exifJpeg, { filename: 'k.jpg', contentType: 'image/jpeg' });
      expect(withToken.status).toBe(200);
    } finally {
      process.env.DISABLE_CSRF = before;
    }
  });
});

describe('GET /api/athlete-form-reviews/:id/image', () => {
  it('the athlete and writers of the org read it with private, nosniff headers; everyone else gets 404', async () => {
    const r = await mkReview(orgB, u.athlete.id);
    expect((await upload(u.coach, r.id, exifJpeg)).status).toBe(200);
    for (const who of [u.athlete, u.coach, u.orgadmin, u.siteadmin]) {
      const res = await getImage(who, r.id);
      expect(res.status, who.username).toBe(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-disposition']).toBe('inline');
      expect(Buffer.compare(res.body, fakeBucket.objects.get(keyOf(r))!.body)).toBe(0);
    }
    for (const who of [u.athlete2, u.otherCoach, u.parent]) {
      expect((await getImage(who, r.id)).status, who.username).toBe(404);
    }
    expect((await request(app).get(imageUrl(r.id))).status).toBe(401);
  });

  it('404 when the review has no image, or the object is missing, or storage is not configured', async () => {
    const plain = await mkReview(orgB, u.athlete.id);
    expect((await getImage(u.coach, plain.id)).status).toBe(404);
    const missing = await mkReview(orgB, u.athlete.id, { hasImage: true });
    expect((await getImage(u.coach, missing.id)).status).toBe(404);
    const imaged = await mkImaged(orgB, u.athlete.id);
    fakeBucket.configured = false;
    expect((await getImage(u.coach, imaged.id)).status).toBe(404);
  });
});

describe('DELETE /api/athlete-form-reviews/:id/image', () => {
  it('removes the image of a review that keeps its video', async () => {
    const r = await mkImaged(orgB, u.athlete.id);
    expect((await delImage(u.athlete, r.id)).status).toBe(404);
    expect((await delImage(u.coach, r.id)).status).toBe(204);
    expect((await stored(r.id)).hasImage).toBe(false);
    expect(fakeBucket.objects.has(keyOf(r))).toBe(false);
  });

  it('refuses when it would leave the review empty', async () => {
    const r = await mkImaged(orgB, u.athlete.id, { videoId: null, videoUrl: null });
    const res = await delImage(u.coach, r.id);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Delete the review instead' });
    expect(fakeBucket.objects.has(keyOf(r))).toBe(true);
  });
});

describe('every row-delete path removes the object', () => {
  it('DELETE /api/athlete-form-reviews/:id', async () => {
    const r = await mkImaged(orgB, u.athlete.id);
    const keep = await mkImaged(orgB, u.athlete2.id);
    expect((await request(app).delete(`/api/athlete-form-reviews/${r.id}`).set('Cookie', await as(u.coach))).status).toBe(204);
    expect(fakeBucket.objects.has(keyOf(r))).toBe(false);
    expect(fakeBucket.objects.has(keyOf(keep))).toBe(true);
  });

  it('storage.deleteAthlete and storage.hardDeleteUser', async () => {
    for (const fn of ['deleteAthlete', 'hardDeleteUser'] as const) {
      const athlete = await mkUser(`del${fn}`);
      await join(athlete.id, orgB, 'athlete');
      const a = await mkImaged(orgB, athlete.id);
      const b = await mkImaged(orgA, athlete.id);
      const keep = await mkImaged(orgB, u.athlete2.id);
      await (storage as any)[fn](athlete.id);
      expect(fakeBucket.objects.has(keyOf(a)), fn).toBe(false);
      expect(fakeBucket.objects.has(keyOf(b)), fn).toBe(false);
      expect(fakeBucket.objects.has(keyOf(keep)), fn).toBe(true);
    }
  });

  it('storage.deleteOrganization', async () => {
    const org = await mkOrg('doomed');
    const athlete = await mkUser('doomedath');
    const r = await mkImaged(org, athlete.id);
    const keep = await mkImaged(orgB, athlete.id);
    await storage.deleteOrganization(org);
    expect(fakeBucket.objects.has(keyOf(r))).toBe(false);
    expect(fakeBucket.objects.has(keyOf(keep))).toBe(true);
  });

  it('COPPA deletion', async () => {
    const x = await mkUser('dx', { birthDate: '2016-03-01' });
    await join(x.id, orgB, 'athlete');
    const a = await mkImaged(orgA, x.id);
    const b = await mkImaged(orgB, x.id, { videoId: null, videoUrl: null });
    const keep = await mkImaged(orgB, u.athlete2.id);
    const [req] = await db.insert(dataDeletionRequests).values({
      athleteUserId: x.id, requestedByEmail: `parent-${uid()}@test.local`, status: 'pending',
    } as any).returning({ id: dataDeletionRequests.id });
    const result = await new CoppaDeletionService().processDeletion(req.id, u.siteadmin.id);
    expect(result.success).toBe(true);
    expect(fakeBucket.objects.has(keyOf(a))).toBe(false);
    expect(fakeBucket.objects.has(keyOf(b))).toBe(false);
    expect(fakeBucket.objects.has(keyOf(keep))).toBe(true);
    await db.delete(coppaAuditLog).where(eq(coppaAuditLog.athleteUserId, x.id));
    await db.delete(dataDeletionRequests).where(eq(dataDeletionRequests.athleteUserId, x.id));
  });

  it.each(allowsUnlinkedAccounts ? ['profile merge', 'linked join request'] : ['profile merge'])('%s: a clashing source review loses its object, a transferred one keeps it', async (kind) => {
    const src = await mkUser('csrc', kind === 'profile merge' ? {} : { password: null });
    const dst = await mkUser('cdst');
    await join(src.id, orgA, 'athlete');
    const shared = vid();
    const video = { videoId: shared, videoUrl: `https://www.youtube.com/watch?v=${shared}` };
    const srcDup = await mkImaged(orgA, src.id, video);
    const dstDup = await mkImaged(orgA, dst.id, video);
    const moved = await mkImaged(orgA, src.id, { videoId: null, videoUrl: null });
    if (kind === 'profile merge') {
      await join(dst.id, orgA, 'athlete');
      await new ProfileMergeService().mergeProfiles(orgA, src.id, dst.id, u.siteadmin.id);
    } else {
      const [ask] = await db.insert(membershipRequests).values({ userId: dst.id, organizationId: orgA }).returning();
      await storage.approveMembershipRequest(ask.id, u.siteadmin.id, src.id);
    }
    expect(await stored(srcDup.id)).toBeUndefined();
    expect(fakeBucket.objects.has(keyOf(srcDup))).toBe(false);
    expect(fakeBucket.objects.has(keyOf(dstDup))).toBe(true);
    expect((await stored(moved.id)).athleteId).toBe(dst.id);
    expect(fakeBucket.objects.has(keyOf(moved))).toBe(true);
  });
});

describe('child-privacy export and reports', () => {
  it('the COPPA export lists hasImage and the image file name, never the bucket key', async () => {
    const x = await mkUser('cx', { birthDate: '2016-03-01' });
    const imaged = await mkImaged(orgB, x.id, { videoId: null, videoUrl: null });
    const plain = await mkReview(orgB, x.id);
    const bundle = await (new CoppaExportService() as any).buildExportBundle(x.id);
    const byId = Object.fromEntries(bundle.formReviews.map((r: any) => [r.id, r]));
    expect(byId[imaged.id]).toMatchObject({ hasImage: true, imageFile: `form-review-${imaged.id}.jpg`, videoUrl: null });
    expect(byId[plain.id]).toMatchObject({ hasImage: false, imageFile: null });
    expect(JSON.stringify(bundle)).not.toContain('form-reviews/');
  });

  it('report run media lists image-only items and skips rows with neither a video nor an image', async () => {
    const athlete = await mkUser('rep');
    await join(athlete.id, orgB, 'athlete');
    const opt = { includeOnReports: true, sessionDate: '2026-10-30' };
    const imageOnly = await mkImaged(orgB, athlete.id, { ...opt, videoId: null, videoUrl: null });
    const empty = await mkReview(orgB, athlete.id, { ...opt, videoId: null, videoUrl: null });
    const video = await mkReview(orgB, athlete.id, opt);
    const items = await loadReportRunMedia({ id: u.coach.id, isSiteAdmin: false }, athlete.id, orgB, '2026-10-01', '2026-10-31');
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId[imageOnly.id]).toMatchObject({ videoUrl: null, hasImage: true });
    expect(byId[video.id]).toMatchObject({ videoUrl: expect.stringContaining('youtube.com'), hasImage: false });
    expect(byId[empty.id]).toBeUndefined();
  });
});
