import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * METRIC DRILL-DOWN: the history panel behind a metric card's graph, on the coach's athlete profile.
 * The athlete's Flying 20 runs (two on one day) come in through the DashR device import, as in flying-runs.spec.ts.
 * The athlete's own dashboard is not covered here: CI's "athlete" login is the admin account.
 */

const STAGING_URL = process.env.STAGING_URL || 'http://localhost:5000';

function dashrDay(daysBack: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysBack);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

/** A DashR export with one Flying 20 row per run: 20 yd run-in, a gate at 10, Final Time over the 20 yd */
function csv(firstName: string, lastName: string, runs: Array<{ at: string; split: number; final: number }>): string {
  const header =
    'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';
  const lines = runs.map(({ at, split, final }) => {
    const cols = Array<string>(57).fill('');
    Object.assign(cols, {
      0: at, 1: firstName, 3: lastName, 4: 'Flying', 6: 'Imperial',
      7: '20', 8: split.toFixed(6), 9: '10', 26: final.toFixed(6), 27: '20',
    });
    return cols.join(',');
  });
  return `${header}\n${lines.join('\n')}\n`;
}

test.describe('Metric card history panel', () => {
  let orgId: string;
  let athleteId = '';
  let batchIds: string[] = [];

  test.beforeEach(async ({ page }) => {
    await loginAsDefaultUser(page);
    athleteId = '';
    batchIds = [];
    const mine = await page.request.get(`${STAGING_URL}/api/auth/me/organizations`);
    const memberships: Array<{ organizationId: string }> = mine.ok() ? await mine.json() : [];
    const stored = await page.evaluate(() => {
      const auth = localStorage.getItem('auth');
      return auth ? JSON.parse(auth).organizationContext || null : null;
    });
    orgId = stored ?? memberships[0]?.organizationId;
    expect(orgId, 'an organization is required').toBeTruthy();

    const firstName = `Drill_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const lastName = 'History';
    const athlete = await page.request.post(`${STAGING_URL}/api/athletes`, {
      data: { firstName, lastName, birthDate: '2000-01-01', emails: [], organizationId: orgId },
    });
    expect(athlete.status(), await athlete.text()).toBe(201);
    athleteId = (await athlete.json()).id;

    // One file per day: the DashR import takes a single session date
    const days = [
      [{ at: `${dashrDay(20)} 10:00:00`, split: 1.1, final: 2.2 }],
      [
        { at: `${dashrDay(3)} 10:00:00`, split: 1.04, final: 2.08 },
        { at: `${dashrDay(3)} 10:05:00`, split: 1.02, final: 2.04 },
      ],
    ];
    for (const [i, runs] of days.entries()) {
      const parse = await page.request.post(`${STAGING_URL}/api/import/device/parse`, {
        multipart: {
          source: 'dashr',
          organizationId: orgId,
          file: { name: `drill-${i}-${firstName}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv(firstName, lastName, runs)) },
        },
      });
      expect(parse.status(), await parse.text()).toBe(200);
      const { batchId } = await parse.json();
      batchIds.push(batchId);
      const commit = await page.request.post(`${STAGING_URL}/api/import/device/commit`, {
        data: {
          batchId,
          organizationId: orgId,
          duplicateStrategy: 'skip',
          addMissingEventMetrics: false,
          athletes: [{ csvName: `${firstName} ${lastName}`, matchedAthleteId: athleteId, included: true }],
        },
      });
      expect(commit.status(), await commit.text()).toBe(200);
    }
  });

  test.afterEach(async ({ page }) => {
    for (const batchId of batchIds) {
      await page.request
        .post(`${STAGING_URL}/api/import/device/batches/${batchId}/rollback`, { data: { organizationId: orgId } })
        .catch(() => undefined);
    }
    if (athleteId) await page.request.delete(`${STAGING_URL}/api/athletes/${athleteId}`).catch(() => undefined);
  });

  test('opens from the graph, changes day and closes', async ({ page }) => {
    await page.goto(`${STAGING_URL}/athletes/${athleteId}`);
    // The first Flying 20 card
    const open = page.getByRole('button', { name: /^View .*20.* history$/i }).first();
    await open.click({ timeout: 30000 });

    const dialog = page.getByRole('dialog');
    const day = dialog.getByTestId('history-day');
    await expect(dialog.getByTestId('history-summary')).toContainText(/Personal record \(PR\) 2\.04/);
    await expect(day).toContainText('Best of 2');
    await expect(day).toContainText('faster than');
    await expect(day).not.toContainText('Imported from');
    await expect(dialog.getByRole('table')).toBeVisible();

    await dialog.getByRole('button', { name: 'Previous test day' }).click();
    await expect(day).not.toContainText('Best of');
    await expect(dialog.getByRole('button', { name: 'Previous test day' })).toHaveAttribute('aria-disabled', 'true');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
