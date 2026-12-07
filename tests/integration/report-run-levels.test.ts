/**
 * Run section levels (charts.sprintRunsDetail / charts.flyRunsDetail: 'summary' | 'full') through the real report
 * and report template routes: the keys are stored and returned, a bad value is rejected, and a report or template
 * without them comes back without them (so it still resolves to the legacy level).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import bcrypt from 'bcrypt';
import { inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { organizations, reportTemplates, reports, userOrganizations, users } from '@shared/schema';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

// The per-IP report limiter would trip on this file's writes.
vi.mock('express-rate-limit', async (importOriginal) => {
  const passthrough = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<Record<string, unknown>>()), default: passthrough, rateLimit: passthrough };
});

import { registerRoutes } from '../../packages/api/routes';

const PASSWORD = 'RunLevels123!';
const PREFIX = `runlvl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

describe('report run levels', () => {
  let app: Express;
  let orgId: string;
  let athleteId: string;
  let cookie: string;
  const reportIds: string[] = [];
  const templateIds: string[] = [];

  const config = (charts?: Record<string, unknown>) => ({
    timeframe: { type: 'preset', preset: 'year' },
    metrics: ['DASH_40YD'],
    athleteIds: [athleteId],
    ...(charts && { charts }),
  });
  const createReport = async (charts?: Record<string, unknown>) => {
    const res = await request(app).post('/api/reports').set('Cookie', cookie)
      .send({ name: `${PREFIX}-report`, reportType: 'individual', organizationId: orgId, config: config(charts) });
    // Individual reports come back as a batch, one row per athlete
    const id: string | undefined = res.body.reports?.[0]?.id;
    if (id) reportIds.push(id);
    return { status: res.status, id };
  };
  const getReport = (id: string) => request(app).get(`/api/reports/${id}`).set('Cookie', cookie);

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    await registerRoutes(app);

    const hashed = await bcrypt.hash(PASSWORD, BCRYPT_SALT_ROUNDS);
    [{ id: orgId }] = await db.insert(organizations).values({ name: `${PREFIX}-org` } as any).returning({ id: organizations.id });
    const [coach, athlete] = await db.insert(users).values((['coach', 'athlete'] as const).map((who) => ({
      birthDate: '1990-01-01', // the profile-completion gate requires a birth date to log in; not part of the feature under test
      username: `${PREFIX}-${who}`,
      emails: [`${PREFIX}-${who}@test.com`],
      password: hashed,
      firstName: 'Run',
      lastName: who,
      fullName: `Run ${who}`,
    })) as any).returning();
    athleteId = athlete.id;
    await db.insert(userOrganizations).values([
      { userId: coach.id, organizationId: orgId, role: 'coach' },
      { userId: athlete.id, organizationId: orgId, role: 'athlete' },
    ] as any);
    const login = await request(app).post('/api/auth/login').send({ username: coach.username, password: PASSWORD });
    expect(login.status).toBe(200);
    cookie = login.headers['set-cookie'][0];
  });

  afterAll(async () => {
    if (reportIds.length) await db.delete(reports).where(inArray(reports.id, reportIds));
    // Also removed by the organization cascade; deleted explicitly so cleanup does not depend on it
    if (templateIds.length) await db.delete(reportTemplates).where(inArray(reportTemplates.id, templateIds));
    await purgeTestRows({ usernameLike: [`${PREFIX}-%`], orgNameLike: [`${PREFIX}-%`] });
  });

  it('stores and returns the level keys on create, and changes them on update', async () => {
    const charts = { trends: true, sprintRuns: true, sprintRunsDetail: 'summary', flyRuns: true, flyRunsDetail: 'full' };
    const created = await createReport(charts);
    expect(created.status).toBe(201);
    expect((await getReport(created.id!)).body.config.charts).toEqual(charts);

    const updatedCharts = { ...charts, sprintRunsDetail: 'full', flyRuns: false };
    delete (updatedCharts as Record<string, unknown>).flyRunsDetail;
    const put = await request(app).put(`/api/reports/${created.id!}`).set('Cookie', cookie)
      .send({ config: { ...config(updatedCharts), athleteIds: undefined, athleteId } });
    expect(put.status).toBe(200);
    const after = (await getReport(created.id!)).body.config.charts;
    expect(after).toEqual(updatedCharts);
    expect(after).not.toHaveProperty('flyRunsDetail');
  });

  it('a report without level keys comes back without them', async () => {
    const created = await createReport({ sprintRuns: true, flyRuns: true });
    expect(created.status).toBe(201);
    const charts = (await getReport(created.id!)).body.config.charts;
    expect(charts).toEqual({ sprintRuns: true, flyRuns: true });
  });

  it('rejects a level other than summary or full', async () => {
    expect((await createReport({ sprintRuns: true, sprintRunsDetail: 'every' })).status).toBe(400);
  });

  it('templates store the levels for individual charts and keep a template without them unchanged', async () => {
    const post = async (name: string, charts: Record<string, unknown>) => {
      const res = await request(app).post(`/api/organizations/${orgId}/report-templates`).set('Cookie', cookie)
        .send({ name: `${PREFIX}-${name}`, metrics: ['DASH_40YD'], charts });
      if (res.body?.id) templateIds.push(res.body.id);
      return res;
    };

    const withLevels = await post('levels', { individual: { sprintRuns: true, sprintRunsDetail: 'summary', flyRunsDetail: 'full' } });
    expect(withLevels.status).toBe(201);
    expect(withLevels.body.charts.individual).toEqual({ sprintRuns: true, sprintRunsDetail: 'summary', flyRunsDetail: 'full' });

    const legacy = await post('legacy', { individual: { sprintRuns: true } });
    expect(legacy.status).toBe(201);
    const patched = await request(app).patch(`/api/report-templates/${legacy.body.id}`).set('Cookie', cookie)
      .send({ description: null, charts: { individual: { sprintRuns: true, flyRuns: true } } });
    expect(patched.status).toBe(200);
    expect(patched.body.charts.individual).toEqual({ sprintRuns: true, flyRuns: true });

    expect((await post('bad', { individual: { sprintRunsDetail: 'off' } })).status).toBe(400);
  });
});
