/**
 * Integration tests for the report's run media payload (AM-FEAT-035 PR 3).
 *
 * generateIndividualReport (via POST /api/reports/:id/generate) adds `runMedia`: the athlete's form reviews of the report
 * organization the coach opted in (include_on_reports), whose session date is in the window, slimmed to what a family
 * sees (title, focus cue, phase, link), newest first, capped. It is present only when the sprint runs or flying runs
 * section is selected. A public snapshot carries the video items only, never kinograms.
 * Own file because the generate route allows 20 requests per window per process.
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, reports, reportSnapshots, athleteFormReviews, parentalConsents } from '@shared/schema';
import { eq } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));

import { registerRoutes } from '../../packages/api/routes';
import { coppaService } from '../../packages/api/services/coppa-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { REPORT_RUN_MEDIA_CAP, loadReportRunMedia } from '../../packages/api/services/report-run-media';

let app: Express;
const extraUserIds: string[] = [];
let testOrg: any;
let otherOrg: any;
let testCoach: any;
let testAthlete: any;
let coachAuthCookie: string;
const SECRET_SUMMARY = 'SECRET-SUMMARY-NEVER-IN-REPORTS';

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
});

beforeEach(async () => {
  const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  [testOrg] = await db.insert(organizations).values({ name: `RunMedia Org ${stamp}`, isActive: true }).returning();
  [otherOrg] = await db.insert(organizations).values({ name: `RunMedia Other ${stamp}`, isActive: true }).returning();
  [testCoach] = await db.insert(users).values({
    username: `rmcoach_${stamp}`, emails: [`rmcoach_${stamp}@test.com`], password: await bcrypt.hash('TestCoach123!', BCRYPT_SALT_ROUNDS),
    firstName: 'RM', lastName: 'Coach', fullName: 'RM Coach',
  }).returning();
  [testAthlete] = await db.insert(users).values({
    username: `rmathlete_${stamp}`, emails: [`rmathlete_${stamp}@test.com`], password: await bcrypt.hash('AthletePass123!', BCRYPT_SALT_ROUNDS),
    firstName: 'RM', lastName: 'Athlete', fullName: 'RM Athlete', birthDate: '1995-01-01',
  }).returning();
  await db.insert(userOrganizations).values([
    { userId: testCoach.id, organizationId: testOrg.id, role: 'coach' },
    { userId: testAthlete.id, organizationId: testOrg.id, role: 'athlete' },
  ]);
  const login = await request(app).post('/api/auth/login').send({ username: testCoach.username, password: 'TestCoach123!' });
  coachAuthCookie = login.headers['set-cookie'][0];
});

afterEach(async () => {
  await db.delete(reports).where(eq(reports.organizationId, testOrg.id));
  await db.delete(athleteFormReviews).where(eq(athleteFormReviews.athleteId, testAthlete.id));
  await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, testOrg.id));
  await db.delete(users).where(eq(users.id, testAthlete.id));
  await db.delete(users).where(eq(users.id, testCoach.id));
  await db.delete(organizations).where(eq(organizations.id, testOrg.id));
  await db.delete(organizations).where(eq(organizations.id, otherOrg.id));
  await purgeTestRows({ userIds: extraUserIds.splice(0) });
});

const config = (extra: Record<string, any> = {}) => ({
  metrics: ['FLY10_TIME'],
  charts: { sprintRuns: true },
  timeframe: { type: 'custom', customStart: '2026-10-01', customEnd: '2026-10-31' },
  ...extra,
});

async function createReport(extra: Record<string, any> = {}) {
  const [report] = await db.insert(reports).values({
    name: 'Run media report', organizationId: testOrg.id, reportType: 'individual', config: config({ athleteId: testAthlete.id, ...extra }), createdBy: testCoach.id,
  }).returning();
  return report;
}
const generate = (reportId: string) =>
  request(app).post(`/api/reports/${reportId}/generate`).set('Cookie', coachAuthCookie).send({ athleteId: testAthlete.id });

let n = 0;
async function review(over: Partial<typeof athleteFormReviews.$inferInsert> = {}) {
  n += 1;
  const videoId = `vid${String(n).padStart(8, '0')}`; // 11 chars
  const [row] = await db.insert(athleteFormReviews).values({
    athleteId: testAthlete.id, organizationId: testOrg.id, authorId: testCoach.id, videoId, videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
    title: `Review ${n}`, cue: 'Tall hips', drill: 'Wall drill', summary: SECRET_SUMMARY, sprintPhase: 'acceleration',
    mediaReleaseConfirmed: true, reviewedOn: '2026-10-20', sessionDate: '2026-10-15', includeOnReports: true, ...over,
  }).returning();
  return row;
}

describe('POST /api/reports/:id/generate: runMedia', () => {
  it('carries only opted-in reviews of this athlete and organization with a session date in the window, slimmed, newest first', async () => {
    const runId = crypto.randomUUID();
    const a = await review({ sessionDate: '2026-10-05' });
    const b = await review({ sessionDate: '2026-10-25', runId });
    await review({ includeOnReports: false });
    await review({ sessionDate: '2026-09-30' });
    await review({ sessionDate: '2026-11-01' });
    await review({ sessionDate: null });
    await review({ organizationId: otherOrg.id });

    const response = await generate((await createReport()).id);

    expect(response.status).toBe(200);
    expect(response.body.runMedia).toEqual([
      { id: b.id, sessionDate: '2026-10-25', runLinked: true, title: b.title, cue: 'Tall hips', sprintPhase: 'acceleration', videoUrl: b.videoUrl, hasImage: false, updatedAt: b.updatedAt.toISOString() },
      { id: a.id, sessionDate: '2026-10-05', runLinked: false, title: a.title, cue: 'Tall hips', sprintPhase: 'acceleration', videoUrl: a.videoUrl, hasImage: false, updatedAt: a.updatedAt.toISOString() },
    ]);
    const text = JSON.stringify(response.body.runMedia);
    for (const leaked of [SECRET_SUMMARY, 'Wall drill', testCoach.id, testOrg.id, runId]) expect(text).not.toContain(leaked);
  });

  it('is present when only the flying runs section is selected, and absent without either section', async () => {
    await review();
    const fly = await generate((await createReport({ charts: { flyRuns: true } })).id);
    expect(fly.body.runMedia).toHaveLength(1);
    const neither = await generate((await createReport({ charts: {} })).id);
    expect(neither.status).toBe(200);
    expect(neither.body.runMedia).toBeUndefined();
  });

  it('is absent when nothing is opted in', async () => {
    await review({ includeOnReports: false });
    const response = await generate((await createReport()).id);
    expect(response.body.runMedia).toBeUndefined();
  });

  it(`keeps the newest ${REPORT_RUN_MEDIA_CAP}`, async () => {
    for (let i = 0; i < REPORT_RUN_MEDIA_CAP + 2; i++) await review({ sessionDate: `2026-10-${String(i + 1).padStart(2, '0')}` });
    const response = await generate((await createReport()).id);
    expect(response.body.runMedia).toHaveLength(REPORT_RUN_MEDIA_CAP);
    expect(response.body.runMedia[0].sessionDate).toBe(`2026-10-${String(REPORT_RUN_MEDIA_CAP + 2).padStart(2, '0')}`);
  });
});

describe('who gets runMedia (same read gate as the reviews)', () => {
  const load = (viewer: { id: string; isSiteAdmin: boolean }) =>
    loadReportRunMedia(viewer, testAthlete.id, testOrg.id, '2026-10-01', '2026-10-31');

  it('the athlete themself, a coach of the organization and a site admin get the items; a teammate, a coach of another organization and a non-member get none', async () => {
    await review();
    const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const mk = async (tag: string) => (await db.insert(users).values({
      username: `rm${tag}_${stamp}`, emails: [`rm${tag}_${stamp}@test.com`], password: 'x',
      firstName: 'RM', lastName: tag, fullName: `RM ${tag}`,
    }).returning())[0];
    const mate = await mk('mate');
    const otherCoach = await mk('other');
    const outsider = await mk('out');
    await db.insert(userOrganizations).values([
      { userId: mate.id, organizationId: testOrg.id, role: 'athlete' },
      { userId: otherCoach.id, organizationId: otherOrg.id, role: 'coach' },
    ]);
    try {
      expect(await load({ id: testAthlete.id, isSiteAdmin: false })).toHaveLength(1);
      expect(await load({ id: testCoach.id, isSiteAdmin: false })).toHaveLength(1);
      expect(await load({ id: outsider.id, isSiteAdmin: true })).toHaveLength(1);
      expect(await load({ id: mate.id, isSiteAdmin: false })).toEqual([]);
      expect(await load({ id: otherCoach.id, isSiteAdmin: false })).toEqual([]);
      expect(await load({ id: outsider.id, isSiteAdmin: false })).toEqual([]);
    } finally {
      await db.delete(userOrganizations).where(eq(userOrganizations.userId, mate.id));
      await db.delete(userOrganizations).where(eq(userOrganizations.userId, otherCoach.id));
      for (const u of [mate, otherCoach, outsider]) await db.delete(users).where(eq(users.id, u.id));
    }
  });

  it('includes a review dated on the end of the window', async () => {
    await review({ sessionDate: '2026-10-31' });
    const response = await generate((await createReport()).id);
    expect(response.body.runMedia).toHaveLength(1);
  });
});

describe('public snapshots carry video links, never kinograms', () => {
  it('freezes the video items with hasImage false and drops image-only items', async () => {
    const r = await review({ hasImage: true });
    const imageOnly = await review({ videoId: null, videoUrl: null, hasImage: true });
    const report = await createReport();
    expect((await generate(report.id)).body.runMedia).toHaveLength(2);

    const created = await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({});
    expect(created.status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    const expected = [expect.objectContaining({ id: r.id, videoUrl: r.videoUrl, hasImage: false })];
    expect((snapshot.snapshotData as any).runMedia).toEqual(expected);
    expect(JSON.stringify(snapshot.snapshotData)).not.toContain(imageOnly.id);
    const served = await request(app).get(`/api/public/reports/${snapshot.publicToken}`);
    expect(served.status).toBe(200);
    const text = JSON.stringify(served.body);
    expect(served.body.snapshotData.runMedia).toEqual(expected);
    expect(text).not.toContain(SECRET_SUMMARY);
  });

  const publicRunMedia = async () => {
    const report = await createReport();
    expect((await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({})).status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    return { snapshot, runMedia: (snapshot.snapshotData as any).runMedia };
  };

  it.each([['an unflagged minor', '2015-01-01'], ['no birth date', null]])('an open link keeps the videos for %s (media release on file)', async (_n, birthDate) => {
    await db.update(users).set({ birthDate }).where(eq(users.id, testAthlete.id));
    const r = await review();
    const { snapshot, runMedia } = await publicRunMedia();
    expect(runMedia).toEqual([expect.objectContaining({ id: r.id, videoUrl: r.videoUrl, hasImage: false })]);
    expect((await request(app).get(`/api/public/reports/${snapshot.publicToken}`)).status).toBe(200);
  });

  it.each(['deny', 'revoke'] as const)('parental consent %s makes an existing open link sign-in only', async (action) => {
    await db.update(users).set({ birthDate: '2015-01-01' }).where(eq(users.id, testAthlete.id));
    await review();
    const { snapshot } = await publicRunMedia();
    const [consent] = await db.insert(parentalConsents).values({
      athleteUserId: testAthlete.id, parentEmail: 'parent@test.com', tokenHash: crypto.randomUUID(),
      status: action === 'deny' ? 'pending' : 'confirmed', expiresAt: new Date(Date.now() + 86_400_000),
    }).returning();
    const result = action === 'deny' ? await coppaService.denyConsent(consent.id) : await coppaService.revokeConsent(testAthlete.id, false, testCoach.id);
    expect(result.success).toBe(true);
    expect((await request(app).get(`/api/public/reports/${snapshot.publicToken}`)).status).toBe(403);
  });

  const openLinkStatus = async (token: string) => (await request(app).get(`/api/public/reports/${token}`)).status;

  it('starting parental consent makes an existing open link sign-in only', async () => {
    await review();
    const { snapshot } = await publicRunMedia();
    await coppaService.initiateConsent({ athleteUserId: testAthlete.id, parentEmail: 'parent@test.com' });
    expect(await openLinkStatus(snapshot.publicToken)).toBe(403);
  });

  it('revoking only AI consent leaves the link open', async () => {
    await review();
    const { snapshot } = await publicRunMedia();
    await db.insert(parentalConsents).values({
      athleteUserId: testAthlete.id, parentEmail: 'parent@test.com', tokenHash: crypto.randomUUID(), status: 'confirmed', expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect((await coppaService.revokeConsent(testAthlete.id, true, testCoach.id)).success).toBe(true);
    expect(await openLinkStatus(snapshot.publicToken)).toBe(200);
  });

  it('merging an open link into a flagged minor makes it sign-in only', async () => {
    await db.update(users).set({ birthDate: null, birthYear: null }).where(eq(users.id, testAthlete.id)); // an adult cannot be merged into a minor
    await review();
    const { snapshot } = await publicRunMedia();
    const stamp = `${Date.now()}`;
    const [admin, target] = await db.insert(users).values([
      { username: `rmadmin_${stamp}`, emails: [], password: 'x', firstName: 'RM', lastName: 'Admin', fullName: 'RM Admin', isSiteAdmin: true },
      { username: `rmtarget_${stamp}`, emails: [], password: 'x', firstName: 'RM', lastName: 'Target', fullName: 'RM Target', isMinor: true },
    ]).returning();
    extraUserIds.push(admin.id, target.id);
    await db.insert(userOrganizations).values({ userId: target.id, organizationId: testOrg.id, role: 'athlete' });
    await new ProfileMergeService().mergeProfiles(testOrg.id, testAthlete.id, target.id, admin.id);
    expect(await openLinkStatus(snapshot.publicToken)).toBe(403);
  });

  it('a flagged minor keeps the videos on a link that refuses a signed-out reader', async () => {
    await db.update(users).set({ birthDate: '2015-01-01', isMinor: true }).where(eq(users.id, testAthlete.id));
    await review();
    const { snapshot, runMedia } = await publicRunMedia();
    expect(runMedia).toHaveLength(1);
    expect((await request(app).get(`/api/public/reports/${snapshot.publicToken}`)).status).toBe(403);
  });

  it('a kinogram review leaves no image URL or review id in the snapshot or the public response (AM-FEAT-035)', async () => {
    const r = await review({ videoId: null, videoUrl: null, hasImage: true });
    const report = await createReport();
    expect((await generate(report.id)).body.runMedia).toEqual([expect.objectContaining({ id: r.id, hasImage: true })]);

    expect((await request(app).post(`/api/reports/${report.id}/snapshots`).set('Cookie', coachAuthCookie).send({})).status).toBe(201);
    const [snapshot] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, report.id));
    const frozen = JSON.stringify(snapshot.snapshotData);
    expect(frozen).not.toContain(r.id);
    expect(frozen).not.toContain('/image');
    const served = await request(app).get(`/api/public/reports/${snapshot.publicToken}`);
    expect(served.status).toBe(200);
    const text = JSON.stringify(served.body);
    expect(text).not.toContain(r.id);
    expect(text).not.toContain('/image');
    expect(text).not.toContain(r.title);
  });
});
