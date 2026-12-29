/**
 * Integration tests: coach edits of the automatic result notes (AM-FEAT-033 PR 2).
 *
 * PATCH /api/reports/:id/result-notes: writer in the REPORT's organization only (getOrgRole, never the session
 * role), everyone else 404; eval rows 400; saved override reaches readers (athlete GET data, public link live,
 * snapshot frozen) and goes stale when the band moves. A metric without a status (no benchmark, body measures) takes a
 * note too: it is served in athlete.unratedNotes, never in athlete.resultNotes.
 *
 * Run: npm run test:run -- tests/integration/result-notes.test.ts
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { eq, inArray, like } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { reports, reportBenchmarks, reportShares, reportSnapshots, measurements, siteMetrics } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({ setupVite: vi.fn().mockResolvedValue(undefined), serveStatic: vi.fn() }));
vi.mock('../../packages/api/services/email-service', () => ({
  emailService: { sendReportSharedNotification: vi.fn().mockResolvedValue(true), sendEmailVerification: vi.fn().mockResolvedValue(true) },
  EmailService: vi.fn().mockImplementation(function () { return {}; }),
}));

import { registerRoutes } from '../../packages/api/routes';

const PREFIX = 'rsn_';
const PASSWORD = 'CoachPassword1!';
const uid = () => crypto.randomBytes(4).toString('hex');

let app: Express;
const orgIds: string[] = [];
const userIds: string[] = [];
let orgA: string;
let orgB: string;
const u: Record<string, any> = {};
let adminOnly: any;
const createdMetrics: string[] = [];

const mkUser = async (tag: string, extra: Record<string, unknown> = {}) => {
  const id = uid();
  const [row] = await db.insert(users).values({
    birthDate: '2000-01-01', username: `${PREFIX}${tag}_${id}`, firstName: 'Test', lastName: tag, fullName: `Test ${tag}`,
    emails: [`${PREFIX}${tag}_${id}@example.com`], password: await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true, isSiteAdmin: false, ...extra,
  } as any).returning();
  userIds.push(row.id);
  return row;
};
const join = (userId: string, organizationId: string, role: string) =>
  db.insert(userOrganizations).values({ userId, organizationId, role } as any);
const login = async (username: string) => {
  const res = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed (${res.status})`);
  return res.headers['set-cookie'][0] as string;
};
// FLY10_TIME 1.2 s against a 1.5 s benchmark (lower is better): well past one typical error, so the band is "ahead"
const mkReport = async (organizationId: string, reportType = 'individual', benchmark = 1.5) => {
  const [r] = await db.insert(reports).values({
    name: `${PREFIX}report_${uid()}`, organizationId, createdBy: u.coach.id, reportType,
    config: { athleteId: u.athlete.id, timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME', 'VERTICAL_JUMP', 'WEIGHT_LBS'] },
  } as any).returning();
  await db.insert(reportBenchmarks).values({
    reportId: r.id, metricCode: 'FLY10_TIME', name: 'Target', benchmarkValue: String(benchmark), comparisonOperator: 'lte',
  } as any);
  return r;
};
const patch = async (who: any, id: string, body: unknown) =>
  request(app).patch(`/api/reports/${id}/result-notes`).set('Cookie', await login(who.username)).send(body as any);
const stored = async (id: string) => (await db.select().from(reports).where(eq(reports.id, id)))[0].resultNotes;
const dataFor = async (who: any, id: string) =>
  request(app).post(`/api/reports/${id}/generate`).set('Cookie', await login(who.username)).send({ athleteId: u.athlete.id });

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set to run integration tests.');
  app = express();
  app.use(express.json());
  await registerRoutes(app);

  const ts = Date.now();
  const mkOrg = async (label: string) =>
    (await db.insert(organizations).values({ name: `${PREFIX}${label}_${ts}`, isActive: true } as any).returning({ id: organizations.id }))[0].id;
  orgA = await mkOrg('a_org'); // sorts first: the session (primary) organization of "mixed"
  orgB = await mkOrg('b_org');
  orgIds.push(orgA, orgB);
  for (const tag of ['coach', 'orgadmin', 'athlete', 'otherCoach', 'mixed', 'athlete2']) u[tag] = await mkUser(tag);
  adminOnly = await mkUser('siteadmin', { isSiteAdmin: true });
  await join(u.coach.id, orgB, 'coach');
  await join(u.orgadmin.id, orgB, 'org_admin');
  await join(u.athlete.id, orgB, 'athlete');
  await join(u.athlete2.id, orgB, 'athlete');
  await join(u.otherCoach.id, orgA, 'coach');
  await join(u.mixed.id, orgA, 'coach'); // coach in the primary org ...
  await join(u.mixed.id, orgB, 'athlete'); // ... but only an athlete in the report org

  // The CI database has no seeded metrics: create the ones this file needs
  const inserted = await db.insert(siteMetrics).values([
    { code: 'FLY10_TIME', label: '10-Yard Fly', unit: 's', metricType: 'lower_is_better' },
    { code: 'VERTICAL_JUMP', label: 'Vertical Jump', unit: 'in', metricType: 'higher_is_better' },
    { code: 'WEIGHT_LBS', label: 'Weight', unit: 'lbs', metricType: 'tracking' },
  ] as any).onConflictDoNothing().returning({ code: siteMetrics.code });
  createdMetrics.push(...inserted.map((m) => m.code));
  // Both athletes have the same results. VERTICAL_JUMP has no benchmark on the reports, so it has no status
  await db.insert(measurements).values([u.athlete, u.athlete2].flatMap((a) => [
    { metric: 'FLY10_TIME', value: '1.200', units: 's' },
    { metric: 'VERTICAL_JUMP', value: '24.000', units: 'in' },
    { metric: 'WEIGHT_LBS', value: '150.000', units: 'lbs' },
  ].map((m) => ({
    userId: a.id, submittedBy: u.coach.id, date: '2024-03-15', age: 24, organizationId: orgB, isVerified: true, ...m,
  }))) as any);
});

afterAll(async () => {
  await db.delete(reports).where(like(reports.name, `${PREFIX}%`)).catch(() => {});
  await purgeTestRows({ usernameLike: [`${PREFIX}%`], userIds, orgIds });
  if (createdMetrics.length) await db.delete(siteMetrics).where(inArray(siteMetrics.code, createdMetrics)).catch(() => {});
});

describe('PATCH /api/reports/:id/result-notes access', () => {
  it('coach, org admin and site admin of the report org may write; the stored status is the current band', async () => {
    const r = await mkReport(orgB);
    const res = await patch(u.coach, r.id, { FLY10_TIME: { text: 'Great day' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const saved = (await stored(r.id)) as any;
    expect(saved.FLY10_TIME).toMatchObject({ text: 'Great day', status: 'ahead', editedBy: u.coach.id });
    expect(res.body.resultNotes.FLY10_TIME).toMatchObject({ band: 'ahead', note: 'Great day' });
    expect((await patch(u.orgadmin, r.id, { FLY10_TIME: { text: 'b' } })).status).toBe(200);
    expect((await patch(adminOnly, r.id, { FLY10_TIME: { text: 'c' } })).status).toBe(200);
  });

  it('404 for the athlete, a coach of another org, a coach-in-primary-org who is only an athlete here, and a missing id', async () => {
    const r = await mkReport(orgB);
    for (const who of [u.athlete, u.otherCoach, u.mixed]) {
      expect((await patch(who, r.id, { FLY10_TIME: { text: 'x' } })).status).toBe(404);
    }
    expect((await patch(u.coach, crypto.randomUUID(), { FLY10_TIME: { text: 'x' } })).status).toBe(404);
    expect(await stored(r.id)).toBeNull();
  });

  it('401 without a session', async () => {
    const r = await mkReport(orgB);
    expect((await request(app).patch(`/api/reports/${r.id}/result-notes`).send({ FLY10_TIME: { hidden: true } })).status).toBe(401);
  });

  it('eval rows: 404 for a non-writer, 400 for a writer', async () => {
    const r = await mkReport(orgB, 'eval');
    expect((await patch(u.otherCoach, r.id, { FLY10_TIME: { text: 'x' } })).status).toBe(404);
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'x' } })).status).toBe(400);
  });

  it('400 for a team report, an unknown metric, an invalid body and meaning violations; nothing is stored', async () => {
    const team = await mkReport(orgB, 'team');
    expect((await patch(u.coach, team.id, { FLY10_TIME: { text: 'x' } })).status).toBe(400);
    const r = await mkReport(orgB);
    expect((await patch(u.coach, r.id, { NOT_A_METRIC: { text: 'x' } })).status).toBe(400);
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'x'.repeat(201) } })).status).toBe(400);
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'Watch the hamstring injury' } })).status).toBe(400);
    expect((await patch(u.coach, r.id, {})).status).toBe(400);
    expect(await stored(r.id)).toBeNull();
  });
});

describe('result note resolution', () => {
  it('null resets, clearing text without hiding removes the entry, hidden is kept', async () => {
    const r = await mkReport(orgB);
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Words' } });
    await patch(u.coach, r.id, { FLY10_TIME: { hidden: true } });
    expect((await stored(r.id) as any).FLY10_TIME).toMatchObject({ text: 'Words', hidden: true });
    await patch(u.coach, r.id, { FLY10_TIME: { text: '', hidden: false } });
    expect(await stored(r.id)).toBeNull();
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Again' } });
    expect((await patch(u.coach, r.id, { FLY10_TIME: null })).status).toBe(200);
    expect(await stored(r.id)).toBeNull();
  });

  it('the athlete reads the coach text; hidden gives the athlete the marker', async () => {
    const r = await mkReport(orgB);
    // An athlete reads a report only once it is shared with them
    await db.insert(reportShares).values({ reportId: r.id, athleteId: u.athlete.id, sharedBy: u.coach.id, organizationId: orgB });
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Coach words' } });
    const read = await dataFor(u.athlete, r.id);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.athlete.resultNotes.FLY10_TIME).toMatchObject({ band: 'ahead', note: 'Coach words' });
    await patch(u.coach, r.id, { FLY10_TIME: { hidden: true } });
    expect((await dataFor(u.athlete, r.id)).body.athlete.resultNotes.FLY10_TIME.hidden).toBe(true);
  });

  it('a note written at another band is stale: the automatic note shows and stale is set', async () => {
    const r = await mkReport(orgB);
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Coach words' } });
    // Move the benchmark so the same 1.2 s is now Behind (the report benchmark row decides the band)
    await db.update(reportBenchmarks).set({ benchmarkValue: '1.0' }).where(eq(reportBenchmarks.reportId, r.id));
    const note = (await dataFor(u.coach, r.id)).body.athlete.resultNotes.FLY10_TIME;
    expect(note).toMatchObject({ band: 'behind', stale: true });
    expect(note.note).not.toBe('Coach words');
  });

  it('a public link reads the override live; a snapshot taken before an edit keeps what it froze for the owner-less view', async () => {
    const r = await mkReport(orgB);
    const cookie = await login(u.coach.username);
    const snap = await request(app).post(`/api/reports/${r.id}/snapshots`).set('Cookie', cookie).send({ athleteId: u.athlete.id });
    expect(snap.status, JSON.stringify(snap.body)).toBe(201);
    const token = snap.body.publicToken as string;
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Live words' } });
    const pub = await request(app).get(`/api/public/reports/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.snapshotData.athlete.resultNotes.FLY10_TIME.note).toBe('Live words');
    await patch(u.coach, r.id, { FLY10_TIME: null });
    const after = await request(app).get(`/api/public/reports/${token}`);
    expect(after.body.snapshotData.athlete.resultNotes.FLY10_TIME.note).not.toBe('Live words');
  });
});

describe('notes on metrics without a status', () => {
  it('saves a note on a metric with no benchmark and on a body measure; reads and the response carry them in unratedNotes only', async () => {
    const r = await mkReport(orgB);
    const res = await patch(u.coach, r.id, { VERTICAL_JUMP: { text: 'Soft landings', band: null }, WEIGHT_LBS: { text: 'Good routine at meals' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.unratedNotes).toEqual({ VERTICAL_JUMP: { note: 'Soft landings' }, WEIGHT_LBS: { note: 'Good routine at meals' } });
    expect(Object.keys(res.body.resultNotes)).toEqual(['FLY10_TIME']);
    expect(((await stored(r.id)) as any).VERTICAL_JUMP).toMatchObject({ text: 'Soft landings', status: null, editedBy: u.coach.id });
    const { athlete } = (await dataFor(u.coach, r.id)).body;
    expect(athlete.unratedNotes).toEqual(res.body.unratedNotes);
    expect(Object.keys(athlete.resultNotes)).toEqual(['FLY10_TIME']);
    expect((await patch(u.coach, r.id, { VERTICAL_JUMP: null, WEIGHT_LBS: null })).body.unratedNotes).toEqual({});
    expect(await stored(r.id)).toBeNull();
  });

  it('400 with a readable message for a code without a result and for blocked wording', async () => {
    const r = await mkReport(orgB);
    const unknown = await patch(u.coach, r.id, { NOT_A_METRIC: { text: 'x' }, constructor: { text: 'x' } });
    expect(unknown.status).toBe(400);
    expect(unknown.body.message).toBe('No result in this report for: NOT_A_METRIC, constructor');
    const weight = await patch(u.coach, r.id, { WEIGHT_LBS: { text: 'Weight is up 4 lbs' } });
    expect(weight.status).toBe(400);
    expect(weight.body.message).toMatch(/^The note must not contain body weight/);
    expect(await stored(r.id)).toBeNull();
  });

  it('409 when the status is not the one the coach saw; nothing is stored', async () => {
    const r = await mkReport(orgB);
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'x', band: 'behind' } })).status).toBe(409);
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'x', band: null } })).status).toBe(409);
    expect((await patch(u.coach, r.id, { VERTICAL_JUMP: { text: 'x', band: 'near' } })).status).toBe(409);
    expect(await stored(r.id)).toBeNull();
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'x', band: 'ahead' } })).status).toBe(200);
  });

  it('a hidden-only change keeps the stored status, so un-hiding cannot revive a stale note; saving the text again does', async () => {
    const r = await mkReport(orgB);
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Coach words' } });
    await db.update(reportBenchmarks).set({ benchmarkValue: '1.0' }).where(eq(reportBenchmarks.reportId, r.id));
    await patch(u.coach, r.id, { FLY10_TIME: { hidden: true } });
    expect((await stored(r.id) as any).FLY10_TIME).toMatchObject({ text: 'Coach words', status: 'ahead', hidden: true });
    expect((await patch(u.coach, r.id, { FLY10_TIME: { hidden: false } })).body.resultNotes.FLY10_TIME).toMatchObject({ band: 'behind', stale: true });
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'Coach words' } })).body.resultNotes.FLY10_TIME.note).toBe('Coach words');
  });

  it('goes stale both ways: a status appears, or the benchmark is removed', async () => {
    const r = await mkReport(orgB);
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Fly words' } });
    await db.delete(reportBenchmarks).where(eq(reportBenchmarks.reportId, r.id));
    const without = (await dataFor(u.coach, r.id)).body.athlete;
    expect(without.resultNotes).toEqual({});
    expect(without.unratedNotes).toEqual({ FLY10_TIME: { note: null, stale: true } });
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'No status words' } });
    await db.insert(reportBenchmarks).values({ reportId: r.id, metricCode: 'FLY10_TIME', name: 'Target', benchmarkValue: '1.5', comparisonOperator: 'lte' } as any);
    const withStatus = (await dataFor(u.coach, r.id)).body.athlete;
    expect(withStatus.resultNotes.FLY10_TIME).toMatchObject({ band: 'ahead', stale: true });
    expect(withStatus.unratedNotes).toEqual({});
  });

  it('404 for non-writers', async () => {
    const r = await mkReport(orgB);
    for (const who of [u.athlete, u.otherCoach, u.mixed]) {
      expect((await patch(who, r.id, { WEIGHT_LBS: { text: 'x' } })).status).toBe(404);
    }
  });
});

describe('who reads the stored notes', () => {
  it('the raw resultNotes column is for writers only (GET one and list)', async () => {
    const r = await mkReport(orgB);
    // The list shows a non-writer only their own report about themselves
    await db.update(reports).set({ createdBy: u.athlete.id }).where(eq(reports.id, r.id));
    expect((await patch(u.coach, r.id, { FLY10_TIME: { text: 'Hidden words', hidden: true } })).status).toBe(200);
    const get = async (who: any, path: string) => (await request(app).get(path).set('Cookie', await login(who.username))).body;
    const listed = async (who: any) => (await get(who, `/api/reports?organizationId=${orgB}&limit=100`)).reports.find((row: any) => row.id === r.id);
    expect((await get(u.coach, `/api/reports/${r.id}`)).resultNotes.FLY10_TIME.text).toBe('Hidden words');
    expect((await listed(u.coach)).resultNotes.FLY10_TIME.text).toBe('Hidden words');
    const one = await get(u.athlete, `/api/reports/${r.id}`);
    expect(one.id).toBe(r.id);
    expect(one).not.toHaveProperty('resultNotes');
    expect(await listed(u.athlete)).toBeDefined();
    expect(await listed(u.athlete)).not.toHaveProperty('resultNotes');
    expect(JSON.stringify((await dataFor(u.athlete, r.id)).body)).not.toContain('Hidden words');
  });

  it("a report about one athlete shared with another never carries the first athlete's notes", async () => {
    const r = await mkReport(orgB);
    await db.insert(reportShares).values({ reportId: r.id, athleteId: u.athlete2.id, sharedBy: u.coach.id, organizationId: orgB });
    for (const code of ['FLY10_TIME', 'WEIGHT_LBS']) await patch(u.coach, r.id, { [code]: { text: 'Private words' } });
    expect((await dataFor(u.coach, r.id)).body.athlete.resultNotes.FLY10_TIME.note).toBe('Private words');
    const read = await dataFor(u.athlete2, r.id); // pinned to athlete2 whatever athleteId is sent
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.athlete.userId).toBe(u.athlete2.id);
    expect(read.body.athlete.resultNotes.FLY10_TIME.band).toBe('ahead');
    expect(JSON.stringify(read.body)).not.toContain('Private words');
  });

  it('a public link shows the notes live, and the snapshot row never holds them', async () => {
    const r = await mkReport(orgB);
    await patch(u.coach, r.id, { FLY10_TIME: { text: 'Linked words' }, WEIGHT_LBS: { text: 'Linked words' } });
    const snap = await request(app).post(`/api/reports/${r.id}/snapshots`).set('Cookie', await login(u.coach.username)).send({ athleteId: u.athlete.id });
    expect(snap.status, JSON.stringify(snap.body)).toBe(201);
    const [row] = await db.select().from(reportSnapshots).where(eq(reportSnapshots.reportId, r.id));
    expect(JSON.stringify(row.snapshotData)).not.toContain('Linked words');
    expect((row.snapshotData as any).athlete).not.toHaveProperty('unratedNotes');
    expect((row.snapshotData as any).athlete.resultNotes.FLY10_TIME.band).toBe('ahead');
    const { athlete } = (await request(app).get(`/api/public/reports/${snap.body.publicToken}`)).body.snapshotData;
    expect(athlete.resultNotes.FLY10_TIME.note).toBe('Linked words');
    expect(athlete.unratedNotes).toEqual({ WEIGHT_LBS: { note: 'Linked words' } });
  });

  it('the coach PDF and the public link PDF print the note of a metric without a status', async () => {
    const r = await mkReport(orgB);
    const cookie = await login(u.coach.username);
    await patch(u.coach, r.id, { WEIGHT_LBS: { text: 'Printed words' } });
    const snap = await request(app).post(`/api/reports/${r.id}/snapshots`).set('Cookie', cookie).send({ athleteId: u.athlete.id });
    for (const path of [`/api/reports/${r.id}/pdf?athleteId=${u.athlete.id}`, `/api/public/reports/${snap.body.publicToken}/pdf`]) {
      const res = await request(app).get(path).set('Cookie', cookie).buffer(true).parse((stream: any, cb: any) => {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect((res.body as Buffer).toString('latin1')).toContain('Printed words');
    }
  });
});
