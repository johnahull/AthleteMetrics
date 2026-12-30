/**
 * Integration tests — COPPA AI consent gate in report-routes.ts (GAP 5)
 *
 * Source: packages/api/routes/report-routes.ts
 *   POST /api/reports/:id/generate-insights
 *   Lines around the COPPA canAccessAI / getAthletesBlockedFromAI check.
 *
 * Covers:
 *  1. Individual report — minor athlete WITHOUT AI consent → 403 ai_consent_required
 *  2. Individual report — minor athlete WITH AI consent → passes COPPA gate
 *     (AI call itself may fail due to missing API key — that is expected & acceptable)
 *  3. Team report — at least one minor WITHOUT AI consent → 403 with count in message
 *  4. Team report — all minors HAVE AI consent → passes COPPA gate
 *
 * The tests intentionally stop at the COPPA gate boundary. If the org has
 * aiEnabled=false the request will be blocked by requireAIEnabled before
 * reaching COPPA logic, so the test org is created with both AI flags enabled.
 * The AI generation itself will fail (no API key in test env) — that is fine;
 * any non-403 response for COPPA reasons is a pass.
 *
 * Run:
 *   export $(cat .env | xargs) && npm run test:run -- tests/integration/report-coppa-ai-gate.test.ts
 */

// Set env vars before any imports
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
import { db } from '../../packages/api/db';
import { users, organizations } from '@shared/schema/tables/core';
import { userOrganizations } from '@shared/schema/tables/membership';
import { parentalConsents, parentAthleteLinks } from '@shared/schema/tables/coppa';
import { reports } from '@shared/schema/tables/reports';
import { measurements } from '@shared/schema/tables/measurements';
import { eq, and, like, sql } from 'drizzle-orm';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { purgeTestRows } from '../helpers/purge-test-rows';

// ============================================================================
// Mocks — must be declared before registerRoutes import
// ============================================================================

vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn(),
}));

vi.mock('../../packages/api/services/email-service', () => ({
  emailService: {
    sendParentalConsentRequest: vi.fn().mockResolvedValue(true),
    sendConsentConfirmedNotification: vi.fn().mockResolvedValue(true),
    sendEmailVerification: vi.fn().mockResolvedValue(true),
    sendInvitation: vi.fn().mockResolvedValue(true),
    sendWelcome: vi.fn().mockResolvedValue(true),
    sendPasswordReset: vi.fn().mockResolvedValue(true),
  },
  EmailService: vi.fn().mockImplementation(function () { return {
    sendParentalConsentRequest: vi.fn().mockResolvedValue(true),
    sendConsentConfirmedNotification: vi.fn().mockResolvedValue(true),
    sendEmailVerification: vi.fn().mockResolvedValue(true),
  }; }),
}));

// The AI call itself is stubbed so "allowed" means a real 200
vi.mock('../../packages/api/services/ai-insights-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../packages/api/services/ai-insights-service')>()),
  generateCoachingInsights: vi.fn().mockResolvedValue('stub insights'),
  isModelAvailable: () => ({ available: true, provider: 'test', envVar: 'TEST' }),
}));

// This file calls the 10-per-window AI generation limiter more often than that
vi.mock('express-rate-limit', async (importOriginal) => {
  const passthrough = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<Record<string, unknown>>()), default: passthrough, rateLimit: passthrough };
});

import { registerRoutes } from '../../packages/api/routes';

// ============================================================================
// Helpers
// ============================================================================

const TEST_PREFIX = 'rpt_coppa_ai_';
const COACH_PASSWORD = 'CoachPassword1!';

function uid() {
  return crypto.randomBytes(4).toString('hex');
}

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/** Insert a confirmed parental consent record granting (or withholding) AI consent */
async function insertConfirmedConsent(athleteUserId: string, parentEmail: string, aiConsentGranted: boolean) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const [consent] = await db.insert(parentalConsents).values({
    athleteUserId,
    parentEmail,
    tokenHash: hashToken(rawToken),
    status: 'confirmed',
    aiConsentGranted,
    confirmedAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  }).returning();
  return consent;
}

/** Create a test user (coach by default) */
async function createUser(suffix: string, opts: {
  coppaStatus?: string;
  isMinor?: boolean;
  parentEmail?: string;
  /** Defaults to an adult DOB so the age rule lets the athlete through; pass null for "unknown" */
  birthDate?: string | null;
  birthYear?: number | null;
} = {}) {
  const id = uid();
  const [user] = await db.insert(users).values({
    username: `${TEST_PREFIX}${suffix}_${id}`,
    firstName: 'Test',
    lastName: 'User',
    fullName: 'Test User',
    emails: [`${TEST_PREFIX}${suffix}_${id}@example.com`],
    password: await bcrypt.hash(COACH_PASSWORD, BCRYPT_SALT_ROUNDS),
    isEmailVerified: true,
    isSiteAdmin: false,
    coppaStatus: (opts.coppaStatus ?? 'not_applicable') as any,
    isMinor: opts.isMinor ?? false,
    parentEmail: opts.parentEmail,
    birthDate: opts.birthDate === undefined ? '2000-01-01' : opts.birthDate,
    birthYear: opts.birthYear ?? null,
  }).returning();
  return user;
}

/** Create an org with both AI flags enabled.
 *
 * Uses raw SQL to avoid Drizzle referencing schema columns (e.g. ai_prompt_context)
 * that may not yet exist in the test database.
 *
 * The requireAIEnabled middleware checks:
 *   organization.aiEnabledBySiteAdmin === true AND organization.aiEnabled === true
 * Both must be set so the middleware passes control to the COPPA gate check.
 */
async function createOrgWithAI(ts: number) {
  const name = `${TEST_PREFIX}org_${ts}`;
  const result = await db.execute(
    sql`INSERT INTO organizations (name, is_active, ai_enabled_by_site_admin, ai_enabled)
        VALUES (${name}, true, true, true)
        RETURNING id, name, ai_enabled_by_site_admin, ai_enabled, coppa_enabled`
  );
  const row = (result as any)[0];
  if (!row?.id) throw new Error(`Failed to create test org: ${name}`);
  return row;
}

/** Link a user to an org */
async function addToOrg(userId: string, orgId: string, role: string) {
  await db.insert(userOrganizations).values({
    userId,
    organizationId: orgId,
    role,
  }).onConflictDoNothing();
}

/** Give an athlete one FLY10_TIME measurement in an org, so a team report covers them */
async function addMeasurement(userId: string, orgId: string, submittedBy: string) {
  await db.insert(measurements).values({
    userId,
    submittedBy,
    organizationId: orgId,
    date: new Date().toISOString().split('T')[0],
    age: 15,
    metric: 'FLY10_TIME',
    value: '1.500',
    units: 's',
    isVerified: true, // reports read verified results only
  });
}

/** Insert a report row directly */
async function insertReport(opts: {
  orgId: string;
  createdBy: string;
  reportType: 'individual' | 'team';
  athleteId?: string;
  /** Differs from athleteId on purpose in the mismatch test; defaults to the same athlete */
  configAthleteId?: string;
}) {
  const config: Record<string, unknown> = {
    timeframe: { type: 'preset', preset: 'all_time' },
    metrics: ['FLY10_TIME'],
  };
  if (opts.athleteId) {
    config.filters = { athleteId: opts.athleteId };
    config.athleteId = opts.configAthleteId ?? opts.athleteId; // the report builder reads this one
  }
  const [report] = await db.insert(reports).values({
    name: `${TEST_PREFIX}report_${uid()}`,
    organizationId: opts.orgId,
    createdBy: opts.createdBy,
    reportType: opts.reportType,
    config,
  }).returning();
  return report;
}

// ============================================================================
// Setup / Teardown
// ============================================================================

let app: Express;
let adminCookie: string;
let adminUserId: string;

// Test entities — created once, cleaned up in afterAll
let testOrg: any;

const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];
const createdReportIds: string[] = [];
const createdConsentIds: string[] = [];

beforeAll(async () => {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL must be set to run integration tests.');
  }

  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  await registerRoutes(app);

  // ----------------------------------------------------------------
  // Get / login as site admin (env admin).
  //
  // Site admins bypass requireRole() and canAccessOrganization(), so we
  // use the admin cookie throughout to avoid the "coach login" path which
  // triggers getUserOrganizations → fails in test DBs missing ai_prompt_context.
  // ----------------------------------------------------------------
  const adminRows = await db.select().from(users)
    .where(eq(users.username, process.env.ADMIN_USER || 'admin'))
    .limit(1);
  if (adminRows.length === 0) {
    throw new Error('Admin user not found — ensure admin is initialized by registerRoutes()');
  }
  adminUserId = adminRows[0].id;

  const adminLogin = await request(app)
    .post('/api/auth/login')
    .send({
      username: process.env.ADMIN_USER || 'admin',
      password: process.env.ADMIN_PASSWORD || 'TestPassword123!',
    });
  if (adminLogin.status !== 200 || !adminLogin.headers['set-cookie']) {
    throw new Error(`Admin login failed (${adminLogin.status})`);
  }
  adminCookie = adminLogin.headers['set-cookie'][0];

  // ----------------------------------------------------------------
  // Create a shared org for this test suite (raw SQL to avoid missing columns)
  // ----------------------------------------------------------------
  const ts = Date.now();
  testOrg = await createOrgWithAI(ts);
  createdOrgIds.push(testOrg.id);
});

afterAll(async () => {
  // Clean up in reverse FK order
  for (const id of createdReportIds) {
    await db.delete(reports).where(eq(reports.id, id)).catch(() => {});
  }
  for (const id of createdConsentIds) {
    await db.delete(parentalConsents).where(eq(parentalConsents.id, id)).catch(() => {});
  }
  for (const userId of createdUserIds) {
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, userId)).catch(() => {});
    await db.delete(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, userId)).catch(() => {});
    await db.delete(parentalConsents).where(eq(parentalConsents.athleteUserId, userId)).catch(() => {});
    await db.delete(users).where(eq(users.id, userId)).catch(() => {});
  }
  for (const orgId of createdOrgIds) {
    await db.delete(organizations).where(eq(organizations.id, orgId)).catch(() => {});
  }
  // measurements have no FKs, so deleting users/orgs leaves them behind (issue #539)
  await purgeTestRows({ usernameLike: [`${TEST_PREFIX}%`], userIds: createdUserIds, orgIds: createdOrgIds });
  // Sweep by username prefix to catch any stragglers
  await db.delete(users).where(like(users.username, `${TEST_PREFIX}%`)).catch(() => {});
});

// ============================================================================
// GAP 5a — Individual report, minor WITHOUT AI consent → 403
// ============================================================================

describe('POST /api/reports/:id/generate-insights — individual report, minor WITHOUT AI consent', () => {
  it('returns 403 with code ai_consent_required when minor athlete lacks AI consent', async () => {
    // Create a minor athlete in the org with coppaStatus='consented' but
    // aiConsentGranted=false on the consent record (i.e., parent opted out of AI).
    const minorUser = await createUser('minor_noai', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}parent_noai_${uid()}@example.com`,
    });
    createdUserIds.push(minorUser.id);
    await addToOrg(minorUser.id, testOrg.id, 'athlete');

    // Consent record with aiConsentGranted=false
    const consent = await insertConfirmedConsent(
      minorUser.id,
      minorUser.parentEmail!,
      false,
    );
    createdConsentIds.push(consent.id);

    // Create an individual report targeting this minor
    const report = await insertReport({
      orgId: testOrg.id,
      createdBy: adminUserId,
      reportType: 'individual',
      athleteId: minorUser.id,
    });
    createdReportIds.push(report.id);

    const res = await request(app)
      .post(`/api/reports/${report.id}/generate-insights`)
      .set('Cookie', adminCookie)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ai_consent_required');
    expect(res.body.featureDisabled).toBe(true);
    expect(res.body.reason).toBe('minor_without_ai_consent');
  });
});

// ============================================================================
// GAP 5b — Individual report, minor WITH AI consent → passes COPPA gate
// ============================================================================

describe('POST /api/reports/:id/generate-insights — individual report, minor WITH AI consent', () => {
  it('does NOT return 403 for COPPA reasons when minor has granted AI consent', async () => {
    // Create a minor athlete with a confirmed consent record where
    // aiConsentGranted=true.
    const minorUser = await createUser('minor_hasai', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}parent_hasai_${uid()}@example.com`,
    });
    createdUserIds.push(minorUser.id);
    await addToOrg(minorUser.id, testOrg.id, 'athlete');

    const consent = await insertConfirmedConsent(
      minorUser.id,
      minorUser.parentEmail!,
      true, // AI consent granted
    );
    createdConsentIds.push(consent.id);

    const report = await insertReport({
      orgId: testOrg.id,
      createdBy: adminUserId,
      reportType: 'individual',
      athleteId: minorUser.id,
    });
    createdReportIds.push(report.id);

    const res = await request(app)
      .post(`/api/reports/${report.id}/generate-insights`)
      .set('Cookie', adminCookie)
      .send({});

    expect(res.status).toBe(200);
  });
});

// ============================================================================
// GAP 5c — Team report, at least one minor WITHOUT AI consent → 403 with count
// ============================================================================

describe('POST /api/reports/:id/generate-insights — team report, minor WITHOUT AI consent', () => {
  it('returns 403 with count when at least one org minor lacks AI consent', async () => {
    // Create two minors in the org:
    //   - minor1: consented WITH AI consent
    //   - minor2: consented WITHOUT AI consent
    const minor1 = await createUser('team_minor_ok', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}par_ok_${uid()}@example.com`,
    });
    const minor2 = await createUser('team_minor_no', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}par_no_${uid()}@example.com`,
    });
    createdUserIds.push(minor1.id, minor2.id);
    await addToOrg(minor1.id, testOrg.id, 'athlete');
    await addToOrg(minor2.id, testOrg.id, 'athlete');

    const consent1 = await insertConfirmedConsent(minor1.id, minor1.parentEmail!, true);
    const consent2 = await insertConfirmedConsent(minor2.id, minor2.parentEmail!, false);
    createdConsentIds.push(consent1.id, consent2.id);
    await addMeasurement(minor1.id, testOrg.id, adminUserId);
    await addMeasurement(minor2.id, testOrg.id, adminUserId);

    // Team report (no specific athleteId — covers every athlete with a measurement in it)
    const report = await insertReport({
      orgId: testOrg.id,
      createdBy: adminUserId,
      reportType: 'team',
    });
    createdReportIds.push(report.id);

    const res = await request(app)
      .post(`/api/reports/${report.id}/generate-insights`)
      .set('Cookie', adminCookie)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ai_consent_required');
    expect(res.body.featureDisabled).toBe(true);
    // Only report athletes (those with measurements in it) are counted, so both minors are in scope;
    // we assert the pattern here and the exact count in the scoping tests below.
    expect(res.body.message).toMatch(/Parental AI consent needed for: Test User/);
    expect(res.body.blocked).toEqual([{ id: minor2.id, name: 'Test User', reason: 'consent_required' }]);
  });
});

// ============================================================================
// GAP 5d — Team report, ALL minors have AI consent → passes COPPA gate
// ============================================================================

describe('POST /api/reports/:id/generate-insights — team report, all minors have AI consent', () => {
  it('does NOT return 403 for COPPA reasons when all org minors have AI consent', async () => {
    // Build a FRESH isolated org so only the 2 minors created here are in it.
    // This avoids contamination from minors created in other test cases.
    // Admin is a site admin — bypasses requireRole and canAccessOrganization so
    // no coach login is needed here.
    const ts2 = Date.now() + 1;
    const isolatedOrg = await createOrgWithAI(ts2);
    createdOrgIds.push(isolatedOrg.id);

    // Create two minors, both with AI consent granted
    const minorA = await createUser('iso_minorA', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}parA_${uid()}@example.com`,
    });
    const minorB = await createUser('iso_minorB', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}parB_${uid()}@example.com`,
    });
    createdUserIds.push(minorA.id, minorB.id);
    await addToOrg(minorA.id, isolatedOrg.id, 'athlete');
    await addToOrg(minorB.id, isolatedOrg.id, 'athlete');

    const consentA = await insertConfirmedConsent(minorA.id, minorA.parentEmail!, true);
    const consentB = await insertConfirmedConsent(minorB.id, minorB.parentEmail!, true);
    createdConsentIds.push(consentA.id, consentB.id);
    await addMeasurement(minorA.id, isolatedOrg.id, adminUserId);
    await addMeasurement(minorB.id, isolatedOrg.id, adminUserId);

    const report = await insertReport({
      orgId: isolatedOrg.id,
      createdBy: adminUserId,
      reportType: 'team',
    });
    createdReportIds.push(report.id);

    const res = await request(app)
      .post(`/api/reports/${report.id}/generate-insights`)
      .set('Cookie', adminCookie)
      .send({});

    expect(res.status).toBe(200);
  });
});

// ============================================================================
// Regression — team report only gates on athletes IN the report, not the whole org
// ============================================================================

describe('POST /api/reports/:id/generate-insights — team report, minor without consent outside the report', () => {
  it('does NOT block when the unconsented minor has no measurements in the report', async () => {
    const org = await createOrgWithAI(Date.now() + 2);
    createdOrgIds.push(org.id);

    const inReport = await createUser('scoped_in', {
      coppaStatus: 'consented',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}par_in_${uid()}@example.com`,
    });
    // No consent row on purpose: this minor must not matter because the report doesn't cover them
    const outside = await createUser('scoped_out', {
      coppaStatus: 'pending',
      isMinor: true,
      parentEmail: `${TEST_PREFIX}par_out_${uid()}@example.com`,
    });
    createdUserIds.push(inReport.id, outside.id);
    await addToOrg(inReport.id, org.id, 'athlete');
    await addToOrg(outside.id, org.id, 'athlete');

    const consent = await insertConfirmedConsent(inReport.id, inReport.parentEmail!, true);
    createdConsentIds.push(consent.id);
    await addMeasurement(inReport.id, org.id, adminUserId);

    const report = await insertReport({ orgId: org.id, createdBy: adminUserId, reportType: 'team' });
    createdReportIds.push(report.id);

    const res = await request(app)
      .post(`/api/reports/${report.id}/generate-insights`)
      .set('Cookie', adminCookie)
      .send({});

    expect(res.status).toBe(200);
  });

  it('counts only the report athletes without consent', async () => {
    const org = await createOrgWithAI(Date.now() + 3);
    createdOrgIds.push(org.id);

    // No parentEmail: the gate keys on coppaStatus, and these minors never reach a consent row
    const tested = await createUser('count_tested', { coppaStatus: 'pending', isMinor: true });
    const bystander = await createUser('count_bystander', { coppaStatus: 'pending', isMinor: true });
    createdUserIds.push(tested.id, bystander.id);
    await addToOrg(tested.id, org.id, 'athlete');
    await addToOrg(bystander.id, org.id, 'athlete');
    await addMeasurement(tested.id, org.id, adminUserId);

    const report = await insertReport({ orgId: org.id, createdBy: adminUserId, reportType: 'team' });
    createdReportIds.push(report.id);

    const res = await request(app)
      .post(`/api/reports/${report.id}/generate-insights`)
      .set('Cookie', adminCookie)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.blocked.map((b: any) => b.id)).toEqual([tested.id]);
  });
});

// ============================================================================
// Unknown / default-status athletes (coppaStatus 'not_applicable' is the default for coach-created athletes)
// ============================================================================

const generate = (reportId: string) =>
  request(app).post(`/api/reports/${reportId}/generate-insights`).set('Cookie', adminCookie).send({});

async function individualFor(athlete: { id: string }) {
  await addToOrg(athlete.id, testOrg.id, 'athlete');
  const report = await insertReport({ orgId: testOrg.id, createdBy: adminUserId, reportType: 'individual', athleteId: athlete.id });
  createdReportIds.push(report.id);
  return report;
}

describe('generate-insights — default coppaStatus, age decides', () => {
  const thisYear = new Date().getFullYear();

  it('403 consent_required for a coach-created 10-year-old with a real birth date (isMinor=false, not_applicable)', async () => {
    const kid = await createUser('kid10', { birthDate: `${thisYear - 10}-01-01`, birthYear: thisYear - 10 });
    createdUserIds.push(kid.id);
    const res = await generate((await individualFor(kid)).id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ai_consent_required');
    expect(res.body.featureDisabled).toBe(true);
    expect(res.body.blocked).toEqual([{ id: kid.id, name: 'Test User', reason: 'consent_required' }]);
    expect(res.body.reason).toBe('minor_without_ai_consent');
    expect(res.body.message).toMatch(/Parental AI consent needed for: Test User/);
  });

  it('403 age_unknown with no birth date and no birth year', async () => {
    const a = await createUser('nodob', { birthDate: null });
    createdUserIds.push(a.id);
    const res = await generate((await individualFor(a)).id);
    expect(res.status).toBe(403);
    expect(res.body.blocked[0].reason).toBe('age_unknown');
  });

  it('403 when the birth year alone does not prove 13+ (borderline year)', async () => {
    const a = await createUser('borderyear', { birthDate: null, birthYear: thisYear - 13 });
    createdUserIds.push(a.id);
    expect((await generate((await individualFor(a)).id)).status).toBe(403);
  });

  it('allowed when the birth year alone proves 13+', async () => {
    const a = await createUser('year14', { birthDate: null, birthYear: thisYear - 14 });
    createdUserIds.push(a.id);
    const res = await generate((await individualFor(a)).id);
    expect(res.status).toBe(200);
  });

  it('allowed for an adult DOB', async () => {
    const a = await createUser('adult');
    createdUserIds.push(a.id);
    const res = await generate((await individualFor(a)).id);
    expect(res.status).toBe(200);
  });

  it('allowed for a 15-year-old flagged minor with no consent record (individual)', async () => {
    const a = await createUser('teen', { isMinor: true, birthDate: `${thisYear - 15}-01-01` });
    createdUserIds.push(a.id);
    const res = await generate((await individualFor(a)).id);
    expect(res.status).toBe(200);
  });

  it('403 for a teen whose parent consented but refused AI', async () => {
    const a = await createUser('teenrefused', {
      coppaStatus: 'consented', isMinor: true, birthDate: `${thisYear - 15}-01-01`,
      parentEmail: `${TEST_PREFIX}par_ref_${uid()}@example.com`,
    });
    createdUserIds.push(a.id);
    createdConsentIds.push((await insertConfirmedConsent(a.id, a.parentEmail!, false)).id);
    const res = await generate((await individualFor(a)).id);
    expect(res.status).toBe(403);
    expect(res.body.blocked[0].reason).toBe('consent_required');
  });

  it('allowed for an under-13 with parental AI consent', async () => {
    const a = await createUser('kidconsent', {
      coppaStatus: 'consented', isMinor: true, birthDate: `${thisYear - 10}-01-01`,
      parentEmail: `${TEST_PREFIX}par_kc_${uid()}@example.com`,
    });
    createdUserIds.push(a.id);
    createdConsentIds.push((await insertConfirmedConsent(a.id, a.parentEmail!, true)).id);
    const res = await generate((await individualFor(a)).id);
    expect(res.status).toBe(200);
  });

  it('team report: teen with no consent row passes; an unknown-age athlete is named in the 403', async () => {
    const org = await createOrgWithAI(Date.now() + 10);
    createdOrgIds.push(org.id);
    const teen = await createUser('team_teen', { isMinor: true, birthDate: `${thisYear - 15}-01-01` });
    const unknown = await createUser('team_unknown', { birthDate: null });
    createdUserIds.push(teen.id, unknown.id);
    await addToOrg(teen.id, org.id, 'athlete');
    await addMeasurement(teen.id, org.id, adminUserId);
    const report = await insertReport({ orgId: org.id, createdBy: adminUserId, reportType: 'team' });
    createdReportIds.push(report.id);
    expect((await generate(report.id)).status).toBe(200);

    await addToOrg(unknown.id, org.id, 'athlete');
    await addMeasurement(unknown.id, org.id, adminUserId);
    const res = await generate(report.id);
    expect(res.status).toBe(403);
    expect(res.body.blocked).toEqual([{ id: unknown.id, name: 'Test User', reason: 'age_unknown' }]);
    expect(res.body.message).toMatch(/Add birth dates for: Test User/);
  });
});

describe('generate-insights — report type and message shape', () => {
  it('gates every athlete id in the config (filters.athleteId and athleteId differ)', async () => {
    const ok = await createUser('mm_ok');
    const kid = await createUser('mm_kid', { birthDate: `${new Date().getFullYear() - 9}-01-01` });
    createdUserIds.push(ok.id, kid.id);
    await addToOrg(ok.id, testOrg.id, 'athlete');
    await addToOrg(kid.id, testOrg.id, 'athlete');
    for (const [filterId, cfgId] of [[ok.id, kid.id], [kid.id, ok.id]]) {
      const report = await insertReport({ orgId: testOrg.id, createdBy: adminUserId, reportType: 'individual', athleteId: filterId, configAthleteId: cfgId });
      createdReportIds.push(report.id);
      const res = await generate(report.id);
      expect(res.status).toBe(403);
      expect(res.body.blocked.map((b: any) => b.id)).toEqual([kid.id]);
    }
  });

  it('400 for a report type that is neither individual nor team (never fails open)', async () => {
    const [report] = await db.insert(reports).values({
      name: `${TEST_PREFIX}other_${uid()}`, organizationId: testOrg.id, createdBy: adminUserId, reportType: 'other',
      config: { timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME'] },
    }).returning();
    createdReportIds.push(report.id);
    expect((await generate(report.id)).status).toBe(400);
  });

  it('caps the names in the message at 5 and keeps the full list in blocked; reason priority is fixed', async () => {
    const org = await createOrgWithAI(Date.now() + 20);
    createdOrgIds.push(org.id);
    for (let i = 0; i < 7; i++) {
      const a = await createUser(`cap${i}`, { birthDate: null });
      createdUserIds.push(a.id);
      await addToOrg(a.id, org.id, 'athlete');
      await addMeasurement(a.id, org.id, adminUserId);
    }
    const kid = await createUser('capkid', { birthDate: `${new Date().getFullYear() - 9}-01-01` });
    createdUserIds.push(kid.id);
    await addToOrg(kid.id, org.id, 'athlete');
    await addMeasurement(kid.id, org.id, adminUserId);
    const report = await insertReport({ orgId: org.id, createdBy: adminUserId, reportType: 'team' });
    createdReportIds.push(report.id);
    const res = await generate(report.id);
    expect(res.status).toBe(403);
    expect(res.body.blocked).toHaveLength(8);
    expect(res.body.message).toMatch(/and 2 more/);
    expect(res.body.message.match(/Test User/g)!.length).toBeLessThanOrEqual(6);
    // consent_required outranks age_unknown whatever the order
    expect(res.body.reason).toBe('minor_without_ai_consent');
  });
});
