/**
 * Integration Tests for Report Trends + PDF Embedding
 *
 * Verifies two pieces of the trends feature against a real test database:
 *   1. generateIndividualReport (via POST /api/reports/:id/generate) includes a
 *      top-level `trends` field ONLY when the report config has showTrends: true.
 *      When off/absent, `trends` is undefined and the existing single-value
 *      fields (athlete.measurements) are still present.
 *   2. POST /api/reports/:id/pdf accepts `chartImages` and returns a non-empty
 *      application/pdf response.
 *
 * Modeled on tests/integration/report-routes.test.ts (same harness/bootstrap).
 */

// Set environment variables BEFORE any imports
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-key-for-integration-tests-only-at-least-32-characters-long';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';
process.env.BYPASS_GENERAL_RATE_LIMIT = 'true'; // Bypass rate limits for these tests

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { db } from '../../packages/api/db';
import { organizations, users, userOrganizations, reports, measurements, siteMetrics, customOrgMetrics } from '@shared/schema';
import { eq, and } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';

// Mock vite module before importing registerRoutes
vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn()
}));

import { registerRoutes } from '../../packages/api/routes';
import { ReportService } from '../../packages/api/services/report-service';

// A tiny but valid 1x1 PNG, encoded as a data URL (what the client captures).
// NOTE: jsPDF parses and CRC-validates the PNG when embedding it, so the data
// URL must be byte-correct. This is a genuine 1x1 RGB PNG with a valid IDAT CRC.
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

// Helper function for password hashing
async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
}

// Test data
let app: Express;
let testOrg: any;
let testCoach: any;
let testAthlete: any;
let coachAuthCookie: string;
let createdReportIds: string[] = [];

beforeAll(async () => {
  // Create Express app and register routes.
  // Mirror packages/api/index.ts: the global JSON parser uses the small default
  // (100kb) limit, but POST /pdf routes are skipped here so their own
  // route-level express.json({ limit: '15mb' }) parser can accept large
  // chart-image payloads. This keeps the test faithful to production.
  app = express();
  const defaultJsonParser = express.json();
  const isLargePdfUpload = (req: express.Request) =>
    req.method === 'POST' &&
    req.path.endsWith('/pdf') &&
    (req.path.startsWith('/api/reports/') || req.path.startsWith('/api/public/reports/'));
  app.use((req, res, next) =>
    isLargePdfUpload(req) ? next() : defaultJsonParser(req, res, next),
  );
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);
});

afterAll(async () => {
  if (testCoach) {
    await db.delete(users).where(eq(users.id, testCoach.id));
  }
});

beforeEach(async () => {
  // Create fresh test organization
  [testOrg] = await db.insert(organizations).values({
    name: `Trends Org ${Date.now()}`,
    description: 'Test organization for report trends integration tests',
    isActive: true,
  }).returning();

  // Create test coach user
  const coachPassword = await hashPassword('TestCoach123!');
  [testCoach] = await db.insert(users).values({
    username: `trendscoach_${Date.now()}`,
    emails: [`trendscoach_${Date.now()}@test.com`],
    password: coachPassword,
    firstName: 'Trends',
    lastName: 'Coach',
    fullName: 'Trends Coach',
  }).returning();

  await db.insert(userOrganizations).values({
    userId: testCoach.id,
    organizationId: testOrg.id,
    role: 'coach',
  });

  // Create test athlete user
  const athletePassword = await hashPassword('AthletePass123!');
  [testAthlete] = await db.insert(users).values({
    username: `trendsathlete_${Date.now()}`,
    emails: [`trendsathlete_${Date.now()}@test.com`],
    password: athletePassword,
    firstName: 'Trends',
    lastName: 'Athlete',
    fullName: 'Trends Athlete',
  }).returning();

  await db.insert(userOrganizations).values({
    userId: testAthlete.id,
    organizationId: testOrg.id,
    role: 'athlete',
  });

  // Seed two VERTICAL_JUMP measurements on different dates within an all_time window
  await db.insert(measurements).values({
    userId: testAthlete.id,
    submittedBy: testCoach.id,
    date: '2024-01-15',
    age: 17,
    metric: 'VERTICAL_JUMP',
    value: '24.000',
    units: 'in',
    organizationId: testOrg.id,
    isVerified: true,
  });
  await db.insert(measurements).values({
    userId: testAthlete.id,
    submittedBy: testCoach.id,
    date: '2024-03-15',
    age: 17,
    metric: 'VERTICAL_JUMP',
    value: '27.500',
    units: 'in',
    organizationId: testOrg.id,
    isVerified: true,
  });

  // Login as coach and get session cookie
  const coachLogin = await request(app)
    .post('/api/auth/login')
    .send({
      username: testCoach.username,
      password: 'TestCoach123!',
    });

  coachAuthCookie = coachLogin.headers['set-cookie'][0];
});

afterEach(async () => {
  // Cleanup in reverse dependency order
  for (const reportId of createdReportIds) {
    await db.delete(reports).where(eq(reports.id, reportId));
  }
  createdReportIds = [];

  if (testAthlete) {
    await db.delete(measurements).where(eq(measurements.userId, testAthlete.id));
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, testAthlete.id));
    await db.delete(users).where(eq(users.id, testAthlete.id));
    testAthlete = null;
  }
  if (testCoach && testOrg) {
    await db.delete(userOrganizations).where(
      and(
        eq(userOrganizations.userId, testCoach.id),
        eq(userOrganizations.organizationId, testOrg.id)
      )
    );
  }
  // Delete the coach here (each test creates a fresh timestamped coach in
  // beforeEach); otherwise intermediate coaches orphan and only the last one
  // gets cleaned up in afterAll.
  if (testCoach) {
    await db.delete(users).where(eq(users.id, testCoach.id));
    testCoach = null;
  }
  if (testOrg) {
    await db.delete(organizations).where(eq(organizations.id, testOrg.id));
  }
});

async function createIndividualReport(showTrends: boolean) {
  const [report] = await db.insert(reports).values({
    name: `Individual Trends Report (${showTrends ? 'on' : 'off'})`,
    organizationId: testOrg.id,
    reportType: 'individual',
    config: {
      timeframe: { type: 'preset', preset: 'all_time' },
      metrics: ['VERTICAL_JUMP'],
      ...(showTrends ? { showTrends: true } : {}),
    },
    createdBy: testCoach.id,
  }).returning();
  createdReportIds.push(report.id);
  return report;
}

describe('POST /api/reports/:id/generate — trends payload', () => {
  it('includes top-level trends when config.showTrends is true', async () => {
    const report = await createIndividualReport(true);

    const response = await request(app)
      .post(`/api/reports/${report.id}/generate`)
      .set('Cookie', coachAuthCookie)
      .send({ athleteId: testAthlete.id });

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('reportType', 'individual');

    // Existing single-value fields remain present alongside trends
    expect(response.body).toHaveProperty('athlete');
    expect(response.body.athlete).toHaveProperty('measurements');
    expect(response.body.athlete.measurements).toHaveProperty('VERTICAL_JUMP');

    // Trends present with >= 2 points in the series
    expect(response.body.trends).toBeDefined();
    expect(response.body.trends).toHaveProperty('VERTICAL_JUMP');
    expect(Array.isArray(response.body.trends.VERTICAL_JUMP.series)).toBe(true);
    expect(response.body.trends.VERTICAL_JUMP.series.length).toBeGreaterThanOrEqual(2);
  });

  it('never mixes FLY10 run-in variants in one metric trend (AM-FEAT-017)', async () => {
    const fly = (metric: string, date: string, value: string) => ({
      userId: testAthlete.id,
      submittedBy: testCoach.id,
      date,
      age: 17,
      metric,
      value,
      units: 's',
      organizationId: testOrg.id,
      isVerified: true,
    });
    await db.insert(measurements).values([
      fly('FLY10_TIME', '2024-01-15', '1.200'),
      fly('FLY10_TIME', '2024-03-15', '1.100'),
      fly('FLY10_TIME_RI10', '2024-01-15', '1.700'),
      fly('FLY10_TIME_RI10', '2024-03-15', '1.600'),
    ]);
    const [report] = await db.insert(reports).values({
      name: 'Run-in trends report',
      organizationId: testOrg.id,
      reportType: 'individual',
      config: {
        timeframe: { type: 'preset', preset: 'all_time' },
        metrics: ['FLY10_TIME', 'FLY10_TIME_RI10'],
        showTrends: true,
      },
      createdBy: testCoach.id,
    }).returning();
    createdReportIds.push(report.id);

    const response = await request(app)
      .post(`/api/reports/${report.id}/generate`)
      .set('Cookie', coachAuthCookie)
      .send({ athleteId: testAthlete.id });

    expect(response.status).toBe(200);
    const values = (code: string) =>
      response.body.trends[code].series.map((p: any) => Number(p.value ?? p.y)).sort();
    expect(values('FLY10_TIME')).toEqual([1.1, 1.2]);
    expect(values('FLY10_TIME_RI10')).toEqual([1.6, 1.7]);
  });

  it('omits trends when config.showTrends is absent, keeping single-value fields', async () => {
    const report = await createIndividualReport(false);

    const response = await request(app)
      .post(`/api/reports/${report.id}/generate`)
      .set('Cookie', coachAuthCookie)
      .send({ athleteId: testAthlete.id });

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('reportType', 'individual');

    // Single-value fields still present
    expect(response.body).toHaveProperty('athlete');
    expect(response.body.athlete).toHaveProperty('measurements');
    expect(response.body.athlete.measurements).toHaveProperty('VERTICAL_JUMP');

    // No trends field
    expect(response.body.trends).toBeUndefined();
  });
});

describe('POST /api/reports/:id/pdf — chart image embedding', () => {
  it('accepts chartImages and returns a non-empty application/pdf response', async () => {
    const report = await createIndividualReport(true);

    const response = await request(app)
      .post(`/api/reports/${report.id}/pdf`)
      .set('Cookie', coachAuthCookie)
      .send({
        athleteId: testAthlete.id,
        format: 'visual',
        chartImages: [
          { metricCode: 'VERTICAL_JUMP', dataUrl: TINY_PNG_DATA_URL },
        ],
      })
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(Buffer.isBuffer(response.body)).toBe(true);
    // A real PDF is well over 1KB; assert the body is non-trivial.
    expect(response.body.length).toBeGreaterThan(1000);
  });

  it('accepts a chart-image payload larger than the default 100kb body limit', async () => {
    const report = await createIndividualReport(true);

    // Pad the JSON body well past the default express.json() 100kb limit so the
    // global parser would 413 without the route-level 15mb override. The PDF
    // generator only reads `chartImages`, so the padding is harmlessly ignored
    // while still producing a valid (single tiny PNG) PDF.
    const padding = 'a'.repeat(200 * 1024); // ~200kb

    const response = await request(app)
      .post(`/api/reports/${report.id}/pdf`)
      .set('Cookie', coachAuthCookie)
      .send({
        athleteId: testAthlete.id,
        format: 'visual',
        chartImages: [
          { metricCode: 'VERTICAL_JUMP', dataUrl: TINY_PNG_DATA_URL },
        ],
        _padding: padding,
      })
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    // The key assertion: the large body is NOT rejected with 413 Payload Too Large.
    expect(response.status).not.toBe(413);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
  });

  it('requires authentication', async () => {
    const report = await createIndividualReport(true);

    const response = await request(app)
      .post(`/api/reports/${report.id}/pdf`)
      .send({
        athleteId: testAthlete.id,
        chartImages: [{ metricCode: 'VERTICAL_JUMP', dataUrl: TINY_PNG_DATA_URL }],
      });

    expect(response.status).toBe(401);
  });

  it('degrades to a chart-less PDF (not a 500) when chartImages is malformed', async () => {
    const report = await createIndividualReport(true);

    // A client sending a non-array chartImages (null/string/object) must not
    // crash the PDF generator. The route normalizes it to [] and still returns
    // a valid PDF — just without trend chart pages.
    const response = await request(app)
      .post(`/api/reports/${report.id}/pdf`)
      .set('Cookie', coachAuthCookie)
      .send({
        athleteId: testAthlete.id,
        format: 'visual',
        chartImages: null,
      })
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(response.body.length).toBeGreaterThan(1000);
  });
});

describe("tracking metrics have no better direction (#805)", () => {
  const SITE_TRACK = `ZTRK_SITE_${Date.now()}`;
  const ORG_TRACK = `ZTRK_ORG_${Date.now()}`;

  beforeEach(async () => {
    await db.insert(siteMetrics).values({ code: SITE_TRACK, label: 'Site Track', unit: 'in', metricType: 'tracking', displayOrder: 99 } as any).onConflictDoNothing();
    await db.insert(customOrgMetrics).values({ organizationId: testOrg.id, code: ORG_TRACK, label: 'Org Track', unit: 'lb', metricType: 'tracking' } as any);
    const row = (metric: string, date: string, value: string) => ({
      userId: testAthlete.id, submittedBy: testCoach.id, date, age: 17, metric, value,
      units: 'in', organizationId: testOrg.id, isVerified: true,
    });
    await db.insert(measurements).values([
      row(SITE_TRACK, '2024-01-15', '57.700'), row(SITE_TRACK, '2024-03-15', '58.600'),
      row(ORG_TRACK, '2024-01-15', '96.000'), row(ORG_TRACK, '2024-03-15', '101.500'),
    ]);
  });

  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, testAthlete.id));
    await db.delete(customOrgMetrics).where(eq(customOrgMetrics.organizationId, testOrg.id));
    await db.delete(siteMetrics).where(eq(siteMetrics.code, SITE_TRACK));
  });

  const metrics = () => ['VERTICAL_JUMP', SITE_TRACK, ORG_TRACK];

  it('an individual report gives a site and a custom tracking metric direction none, and a normal metric higher', async () => {
    const [report] = await db.insert(reports).values({
      name: 'Tracking individual', organizationId: testOrg.id, reportType: 'individual',
      config: { timeframe: { type: 'preset', preset: 'all_time' }, metrics: metrics(), showTrends: true },
      createdBy: testCoach.id,
    }).returning();
    createdReportIds.push(report.id);

    const response = await request(app).post(`/api/reports/${report.id}/generate`).set('Cookie', coachAuthCookie).send({ athleteId: testAthlete.id });

    expect(response.status).toBe(200);
    expect(response.body.trends[SITE_TRACK].direction).toBe('none');
    expect(response.body.trends[ORG_TRACK].direction).toBe('none');
    expect(response.body.trends.VERTICAL_JUMP.direction).toBe('higher');
  });

  it('a Movement Quality metric (unranked, but not tracking) keeps its direction', async () => {
    const mq = (date: string, value: string) => ({ userId: testAthlete.id, submittedBy: testCoach.id, date, age: 17, metric: 'MQI_TOTAL', value, units: 'pts', organizationId: testOrg.id, isVerified: true });
    await db.insert(measurements).values([mq('2024-01-15', '60.000'), mq('2024-03-15', '70.000')]);
    const [report] = await db.insert(reports).values({
      name: 'MQ individual', organizationId: testOrg.id, reportType: 'individual',
      config: { timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['MQI_TOTAL'], showTrends: true },
      createdBy: testCoach.id,
    }).returning();
    createdReportIds.push(report.id);

    const response = await request(app).post(`/api/reports/${report.id}/generate`).set('Cookie', coachAuthCookie).send({ athleteId: testAthlete.id });

    expect(response.status).toBe(200);
    expect(response.body.trends.MQI_TOTAL.direction).toBe('higher');
  });

  it('a team report gives a tracking metric direction none and keeps metricDirections to higher/lower', async () => {
    const [report] = await db.insert(reports).values({
      name: 'Tracking team', organizationId: testOrg.id, reportType: 'team',
      config: { timeframe: { type: 'preset', preset: 'all_time' }, metrics: metrics(), charts: { trends: true } },
      createdBy: testCoach.id,
    }).returning();
    createdReportIds.push(report.id);

    const response = await request(app).post(`/api/reports/${report.id}/generate`).set('Cookie', coachAuthCookie).send({});

    expect(response.status).toBe(200);
    expect(response.body.teamTrends[SITE_TRACK].direction).toBe('none');
    expect(response.body.teamTrends[ORG_TRACK].direction).toBe('none');
    expect(response.body.teamTrends.VERTICAL_JUMP.direction).toBe('higher');
    // metricDirections reaches the client and drives tier standing: it never carries 'none'
    expect(response.body.metricDirections[SITE_TRACK]).toBe('higher');
  });

  it('a snapshot stored before the fix is served with direction none on a tracking metric', async () => {
    const stored = {
      reportType: 'individual',
      reportConfig: { metrics: ['VERTICAL_JUMP', SITE_TRACK] },
      athlete: { measurements: { VERTICAL_JUMP: 27.5, [SITE_TRACK]: 58.6 } },
      trends: {
        VERTICAL_JUMP: { series: [], direction: 'higher', delta: { from: 1, to: 2, pct: 100 }, benchmark: { kind: 'none' } },
        [SITE_TRACK]: { series: [], direction: 'higher', delta: { from: 57.7, to: 58.6, pct: 1.6 }, benchmark: { kind: 'none' } },
      },
      teamTrends: {
        [SITE_TRACK]: { teamSeries: [], athleteSeries: [], direction: 'higher', delta: { from: 1, to: 2, pct: 100 }, benchmark: { kind: 'none' } },
        VERTICAL_JUMP: { teamSeries: [], athleteSeries: [], direction: 'higher', delta: { from: 1, to: 2, pct: 100 }, benchmark: { kind: 'none' } },
      },
    };
    const served: any = await new ReportService().orderForResponse(stored, testOrg.id);

    expect(served.trends[SITE_TRACK].direction).toBe('none');
    expect(served.teamTrends[SITE_TRACK].direction).toBe('none');
    expect(served.teamTrends.VERTICAL_JUMP.direction).toBe('higher');
    expect(served.trends.VERTICAL_JUMP.direction).toBe('higher');
  });
});
