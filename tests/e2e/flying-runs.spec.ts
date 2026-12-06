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

/** A local calendar date a few days back: inside every range, and the same day the card's local "today" uses */
function recentLocalDate(daysBack = 3): string {
  const d = new Date();
  d.setDate(d.getDate() - daysBack);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** An organization the logged-in user can add athletes to (org admin or coach there) */
async function writableOrgId(page: any): Promise<string | null> {
  const mine = await page.request.get(`${STAGING_URL}/api/auth/me/organizations`);
  if (!mine.ok()) return null;
  const memberships: Array<{ organizationId: string; role: string }> = await mine.json();
  return memberships.find(m => m.role === 'org_admin' || m.role === 'coach')?.organizationId ?? null;
}

test.describe('Flying runs card (athlete profile + report)', () => {
  let orgId: string | null;
  let athleteId: string;
  let teamId: string;
  let athleteFirstName: string;
  let createdReportIds: string[] = [];
  const runDate = recentLocalDate();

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
    athleteId = '';
    teamId = '';
    const homeOrg = await writableOrgId(page);
    expect(homeOrg, 'an organization the user coaches in is required').toBeTruthy();

    const suffix = uid();
    athleteFirstName = `FlyAthlete_${suffix}`;
    const teamRes = await page.request.post(`${STAGING_URL}/api/teams`, {
      data: { name: `FlyTeam_${suffix}`, organizationId: homeOrg, level: 'Club' },
    });
    teamId = (await teamRes.json()).id;

    const athleteRes = await page.request.post(`${STAGING_URL}/api/athletes`, {
      data: { firstName: athleteFirstName, lastName: 'Flies', birthDate: '2000-01-01', emails: [], organizationId: homeOrg },
    });
    expect(athleteRes.status(), 'athlete was created').toBe(201);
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
    // 201 only when every row was created (207 is a partial success)
    expect(m.status(), `fly measurements were created (HTTP ${m.status()})`).toBe(201);

    // The report must be in the organization the measurements landed in
    const rows = await page.request.get(`${STAGING_URL}/api/measurements?athleteId=${athleteId}`);
    expect(rows.ok(), 'measurements were read back').toBeTruthy();
    const body = await rows.json();
    const list: Array<{ organizationId: string | null }> = Array.isArray(body) ? body : body?.measurements ?? body?.data ?? [];
    orgId = list[0]?.organizationId ?? null;
    expect(orgId, 'the measurements belong to an organization').toBeTruthy();
  });

  test.afterEach(async ({ page }) => {
    for (const id of createdReportIds) {
      await page.request.delete(`${STAGING_URL}/api/reports/${id}`).catch(() => undefined);
    }
    if (athleteId) await page.request.delete(`${STAGING_URL}/api/athletes/${athleteId}`).catch(() => undefined);
    if (teamId) await page.request.delete(`${STAGING_URL}/api/teams/${teamId}`).catch(() => undefined);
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

    const toggle = page.getByRole('button', { name: 'Flying runs' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(page.getByRole('table', { name: 'Fly drill history' })).toHaveCount(0);
    await expect(page.getByText(/^Best 20\.7 mph · 3 reps \(all time\)$/)).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Flying runs' })).toHaveAttribute('aria-expanded', 'false', { timeout: 30000 });
    await page.getByRole('button', { name: 'Flying runs' }).click();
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
    // Reports never collapse: the title is plain text, not a button
    await expect(page.getByRole('button', { name: 'Flying runs' })).toHaveCount(0);
  });

  test('omits the card from a report with flying runs off', async ({ page }) => {
    const reportId = await createReport(page, false);
    await page.goto(`${STAGING_URL}/reports/${reportId}`);
    await expect(page.getByText(athleteFirstName).first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('heading', { name: 'Flying runs' })).toHaveCount(0);
  });
});
