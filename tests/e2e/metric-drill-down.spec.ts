import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { dashrFlying20Csv } from './helpers/dashr';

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
          file: { name: `drill-${i}-${firstName}.csv`, mimeType: 'text/csv', buffer: Buffer.from(dashrFlying20Csv(firstName, lastName, runs)) },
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
    // The first Flying 20 card, not a 10-yard fly with a 20 yd run-in
    const open = page.getByRole('button', { name: /^View (20-Yard Fly|Flying 20).* history$/i }).first();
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
