import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * FLYING RUNS: End-to-End Tests
 *
 * Verifies the "Flying runs" card:
 *  1. The athlete profile shows the card for an athlete with fly drill rows: tiles per run-in and for the 20 yd fly,
 *     the fly drill history with the Flying 20 row, and the card collapses to a one-line summary and stays
 *     collapsed after a reload.
 *  2. An individual report with config.charts.flyRuns = true shows the tiles (no history table); with
 *     flyRuns = false the card is absent.
 *
 * The Flying 20 comes in through the DashR device import (parse + commit), so it is stored as the importer stores
 * it: a FLY20_TIME drill plus two split legs under one run id. The single flies go through the batch API, which
 * stores no import source: a plain one counts as a typed-in (manual) entry, one whose note starts with
 * "OCR Import" as a photo fly. All of them count in reports.
 *
 * Screenshots go to test-results/flying-runs-profile-{desktop,mobile}.png (not committed).
 */

const STAGING_URL = process.env.STAGING_URL || 'http://localhost:5000';

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2);
}

/** A local calendar date a few days back: inside every range, and the same day the card's local "today" uses */
function recentLocalDate(daysBack = 3): { iso: string; dashr: string } {
  const d = new Date();
  d.setDate(d.getDate() - daysBack);
  const [y, m, day] = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')];
  return { iso: `${y}-${m}-${day}`, dashr: `${m}/${day}/${y}` };
}

/** A DashR export with one Flying 20 row: 20 yd run-in, a gate at 10, Final Time over the 20 yd */
function dashrFlying20Csv(dashrDate: string, firstName: string, lastName: string, split: number, final: number): string {
  const header =
    'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';
  const cols = Array<string>(57).fill('');
  Object.assign(cols, {
    0: `${dashrDate} 10:00:00`, 1: firstName, 3: lastName, 4: 'Flying', 6: 'Imperial',
    7: '20', 8: split.toFixed(6), 9: '10', 26: final.toFixed(6), 27: '20',
  });
  return `${header}\n${cols.join(',')}\n`;
}

/**
 * The organization everything in this spec is created in, picked like report-sprint-runs.spec.ts: the app's
 * organization context, else the user's first membership (the one the batch endpoint checks athletes against).
 */
async function resolveOrgId(page: any): Promise<string | null> {
  const lsOrg = await page.evaluate(() => {
    const auth = localStorage.getItem('auth');
    return auth ? JSON.parse(auth).organizationContext || null : null;
  });
  if (lsOrg) return lsOrg;
  const mine = await page.request.get(`${STAGING_URL}/api/auth/me/organizations`);
  if (!mine.ok()) return null;
  const memberships: Array<{ organizationId: string }> = await mine.json();
  return memberships[0]?.organizationId ?? null;
}

test.describe('Flying runs card (athlete profile + report)', () => {
  let orgId: string | null;
  let athleteId: string;
  let teamId: string;
  let batchId: string;
  let athleteFirstName: string;
  let createdReportIds: string[] = [];
  const runDate = recentLocalDate();
  const lastName = 'Flies';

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
    batchId = '';
    // One organization for the athlete, the device import, the batch rows and the report
    orgId = await resolveOrgId(page);
    expect(orgId, 'an organization is required').toBeTruthy();

    const suffix = uid();
    athleteFirstName = `FlyAthlete_${suffix}`;
    const teamRes = await page.request.post(`${STAGING_URL}/api/teams`, {
      data: { name: `FlyTeam_${suffix}`, organizationId: orgId, level: 'Club' },
    });
    teamId = (await teamRes.json()).id;

    const athleteRes = await page.request.post(`${STAGING_URL}/api/athletes`, {
      data: { firstName: athleteFirstName, lastName, birthDate: '2000-01-01', emails: [], organizationId: orgId },
    });
    expect(athleteRes.status(), 'athlete was created').toBe(201);
    athleteId = (await athleteRes.json()).id;
    await page.request.post(`${STAGING_URL}/api/teams/${teamId}/members`, { data: { userId: athleteId } });

    // A DashR Flying 20 through the device import: 1.03 s to the gate at 10, 2.03 s over the 20 yd
    const parse = await page.request.post(`${STAGING_URL}/api/import/device/parse`, {
      multipart: {
        source: 'dashr',
        organizationId: orgId!,
        file: {
          name: `flying20-${suffix}.csv`,
          mimeType: 'text/csv',
          buffer: Buffer.from(dashrFlying20Csv(runDate.dashr, athleteFirstName, lastName, 1.03, 2.03)),
        },
      },
    });
    expect(parse.status(), `DashR file was parsed (HTTP ${parse.status()})`).toBe(200);
    batchId = (await parse.json()).batchId;
    const commit = await page.request.post(`${STAGING_URL}/api/import/device/commit`, {
      data: {
        batchId,
        organizationId: orgId,
        duplicateStrategy: 'skip',
        addMissingEventMetrics: false,
        athletes: [{ csvName: `${athleteFirstName} ${lastName}`, matchedAthleteId: athleteId, included: true }],
      },
    });
    expect(commit.status(), `DashR import was committed (HTTP ${commit.status()})`).toBe(200);
    // The drill and its two splits
    expect((await commit.json()).measurementsCreated).toBe(3);

    // Single flies through the batch endpoint, which has its own rate-limit bucket
    const fly = (metric: string, value: number, notes?: string) => ({ userId: athleteId, metric, value, date: runDate.iso, teamId, ...(notes ? { notes } : {}) });
    const m = await page.request.post(`${STAGING_URL}/api/measurements/batch`, {
      data: {
        measurements: [
          fly('FLY10_TIME_RI30', 0.99, 'OCR Import (e2e)'),
          fly('FLY10_TIME_RI10', 1.1),
        ],
      },
    });
    // 201 only when every row was created (207 is a partial success)
    expect(m.status(), `fly measurements were created (HTTP ${m.status()})`).toBe(201);

    // Every row (3 imported + 2 batch) must be in the report's organization
    const rows = await page.request.get(`${STAGING_URL}/api/measurements?athleteId=${athleteId}`);
    expect(rows.ok(), 'measurements were read back').toBeTruthy();
    const body = await rows.json();
    const list: Array<{ organizationId: string | null }> = Array.isArray(body) ? body : body?.measurements ?? body?.data ?? [];
    expect(list).toHaveLength(5);
    expect(new Set(list.map(row => row.organizationId))).toEqual(new Set([orgId]));
  });

  test.afterEach(async ({ page }) => {
    for (const id of createdReportIds) {
      await page.request.delete(`${STAGING_URL}/api/reports/${id}`).catch(() => undefined);
    }
    // Roll the import back first: it owns the drill and split rows
    if (batchId) {
      await page.request
        .post(`${STAGING_URL}/api/import/device/batches/${batchId}/rollback`, { data: { organizationId: orgId } })
        .catch(() => undefined);
    }
    if (athleteId) await page.request.delete(`${STAGING_URL}/api/athletes/${athleteId}`).catch(() => undefined);
    if (teamId) await page.request.delete(`${STAGING_URL}/api/teams/${teamId}`).catch(() => undefined);
  });

  test('shows the card on the athlete profile and remembers collapse', async ({ page }) => {
    await page.goto(`${STAGING_URL}/athletes/${athleteId}`);
    await expect(page.getByRole('heading', { name: 'Flying runs' })).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('group', { name: '20 yd fly' })).toBeVisible();
    await expect(page.getByRole('group', { name: '20 yd run-in' })).toBeVisible();
    await expect(page.getByRole('group', { name: '30 yd run-in' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Fly drill history' })).toBeVisible();
    await expect(page.getByText('20 yd fly · 2.03 s')).toBeVisible();
    await expect(page.getByText('Manual entry')).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('heading', { name: 'Flying runs' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/flying-runs-profile-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 375, height: 667 });
    await page.screenshot({ path: 'test-results/flying-runs-profile-mobile.png', fullPage: true });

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

  test('shows the tiles on a report with flying runs on, typed-in flies included, without the history', async ({ page }) => {
    const reportId = await createReport(page, true);
    await page.goto(`${STAGING_URL}/reports/${reportId}`);
    await expect(page.getByRole('heading', { name: 'Flying runs' })).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[data-report-chart="flyRuns:YD:tiles"]')).toBeVisible();
    await expect(page.getByRole('group', { name: '20 yd fly' })).toBeVisible();
    await expect(page.getByRole('group', { name: '20 yd run-in' })).toBeVisible();
    // The 10 yd run-in fly is typed in (manual): it counts in reports too
    await expect(page.getByRole('group', { name: '10 yd run-in' })).toBeVisible();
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
