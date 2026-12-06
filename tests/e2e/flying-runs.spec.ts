import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * FLYING RUNS: End-to-End Tests
 *
 * Verifies the "Flying runs" card:
 *  1. The athlete profile shows the card for an athlete with fly drill rows: tiles per run-in and the fly drill
 *     history, and the card collapses to a one-line summary and stays collapsed after a reload.
 *  2. An individual report with config.charts.flyRuns = true shows the tiles (no history table); with
 *     flyRuns = false the card is absent.
 *
 * Fly rows entered through the API have no import source: plain ones count as manual entries (left out of reports),
 * ones whose note starts with "OCR Import" as photo flies (kept in reports). Session grouping of device imports is
 * covered by the unit tests.
 *
 * Screenshots go to screenshots/flying-runs-{desktop,mobile}.png.
 */

const STAGING_URL = process.env.STAGING_URL || 'http://localhost:5000';

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2);
}

async function resolveOrgId(page: any): Promise<string | null> {
  const lsOrg = await page.evaluate(() => {
    const auth = localStorage.getItem('auth');
    return auth ? JSON.parse(auth).organizationContext || null : null;
  });
  if (lsOrg) return lsOrg;
  // The org POST /api/athletes puts a new athlete in (the user's first membership)
  const mine = await page.request.get(`${STAGING_URL}/api/auth/me/organizations`);
  if (mine.ok()) {
    const memberships = await mine.json();
    if (memberships?.[0]?.organizationId) return memberships[0].organizationId;
  }
  const res = await page.request.get(`${STAGING_URL}/api/organizations`);
  if (!res.ok()) return null;
  const body = await res.json();
  const orgs = Array.isArray(body) ? body : body?.organizations;
  return orgs?.[0]?.id || null;
}

test.describe('Flying runs card (athlete profile + report)', () => {
  let orgId: string | null;
  let athleteId: string;
  let athleteFirstName: string;
  let createdReportIds: string[] = [];
  const runDate = new Date().toISOString().split('T')[0];

  async function createReport(page: any, flyRuns: boolean): Promise<string> {
    const res = await page.request.post(`${STAGING_URL}/api/reports`, {
      data: {
        name: `FlyingRuns Report ${uid()}`,
        reportType: 'individual',
        organizationId: orgId,
        config: {
          athleteId,
          athleteIds: [athleteId],
          timeframe: { type: 'preset', preset: 'all_time' },
          metrics: ['FLY10_TIME'],
          charts: { flyRuns },
        },
      },
    });
    expect(res.ok(), 'report was created').toBeTruthy();
    const created = await res.json();
    const id = created.id || created.reports?.[0]?.id;
    expect(id, 'report id returned').toBeTruthy();
    createdReportIds.push(id);
    return id;
  }

  test.beforeEach(async ({ page }) => {
    await loginAsDefaultUser(page);
    createdReportIds = [];
    orgId = await resolveOrgId(page);
    expect(orgId, 'an organization is required').toBeTruthy();

    const suffix = uid();
    athleteFirstName = `FlyAthlete_${suffix}`;
    const teamRes = await page.request.post(`${STAGING_URL}/api/teams`, {
      data: { name: `FlyTeam_${suffix}`, organizationId: orgId, level: 'Club' },
    });
    const teamId = (await teamRes.json()).id;

    const athleteRes = await page.request.post(`${STAGING_URL}/api/athletes`, {
      data: { firstName: athleteFirstName, lastName: 'Flies', birthDate: '2000-01-01', emails: [] },
    });
    athleteId = (await athleteRes.json()).id;
    await page.request.post(`${STAGING_URL}/api/teams/${teamId}/members`, { data: { userId: athleteId } });

    // The batch endpoint has its own rate-limit bucket (the single-create one is used up by the time this runs)
    const fly = (metric: string, value: number, notes?: string) => ({ userId: athleteId, metric, value, date: runDate, teamId, ...(notes ? { notes } : {}) });
    const m = await page.request.post(`${STAGING_URL}/api/measurements/batch`, {
      data: {
        measurements: [
          fly('FLY10_TIME', 1.02, 'OCR Import (e2e)'),
          fly('FLY10_TIME_RI30', 0.99, 'OCR Import (e2e)'),
          fly('FLY10_TIME_RI10', 1.1),
        ],
      },
    });
    expect(m.ok(), `fly measurements were created (HTTP ${m.status()})`).toBeTruthy();
  });

  test.afterEach(async ({ page }) => {
    for (const id of createdReportIds) {
      await page.request.delete(`${STAGING_URL}/api/reports/${id}`).catch(() => undefined);
    }
  });

  test('shows the card on the athlete profile and remembers collapse', async ({ page }) => {
    await page.goto(`${STAGING_URL}/athletes/${athleteId}`);
    await expect(page.getByRole('heading', { name: 'Flying runs' })).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('group', { name: '20 yd run-in' })).toBeVisible();
    await expect(page.getByRole('group', { name: '30 yd run-in' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Fly drill history' })).toBeVisible();
    await expect(page.getByText('Manual entry')).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('heading', { name: 'Flying runs' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'screenshots/flying-runs-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 375, height: 667 });
    await page.screenshot({ path: 'screenshots/flying-runs-mobile.png', fullPage: true });

    await page.getByRole('button', { name: 'Collapse Flying runs' }).click();
    await expect(page.getByRole('table', { name: 'Fly drill history' })).toHaveCount(0);
    await expect(page.getByText(/^Best 20\.7 mph · 3 reps$/)).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Expand Flying runs' })).toHaveAttribute('aria-expanded', 'false', { timeout: 30000 });
    await page.getByRole('button', { name: 'Expand Flying runs' }).click();
    await expect(page.getByRole('table', { name: 'Fly drill history' })).toBeVisible();
  });

  test('shows the tiles on a report with flying runs on, without the history or manual flies', async ({ page }) => {
    const reportId = await createReport(page, true);
    await page.goto(`${STAGING_URL}/reports/${reportId}`);
    await expect(page.getByRole('heading', { name: 'Flying runs' })).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[data-report-chart="flyRuns:YD:tiles"]')).toBeVisible();
    await expect(page.getByRole('group', { name: '20 yd run-in' })).toBeVisible();
    // The 10 yd run-in fly is a manual entry: family-facing reports leave it out
    await expect(page.getByRole('group', { name: '10 yd run-in' })).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'Fly drill history' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Flying runs/ })).toHaveCount(0);
  });

  test('omits the card from a report with flying runs off', async ({ page }) => {
    const reportId = await createReport(page, false);
    await page.goto(`${STAGING_URL}/reports/${reportId}`);
    await expect(page.getByText(athleteFirstName).first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('heading', { name: 'Flying runs' })).toHaveCount(0);
  });
});
