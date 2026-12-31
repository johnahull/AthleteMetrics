import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';

/**
 * Publish Results with several metrics from one session: one row per athlete, best value per metric.
 * Signs in as a site admin, creates its own athletes, and filters to a date no other data uses.
 */
test.describe('Publish Page - multi-metric grid', () => {
  test('shows the best value of each metric and exports a PDF', async ({ page }) => {
    await loginAsDefaultUser(page);
    const stamp = Date.now();
    const day = `19${80 + (stamp % 10)}-0${1 + (stamp % 9)}-1${stamp % 10}`;

    const post = async (path: string, data: object) => {
      const response = await page.request.post(`${BASE_URL}${path}`, { data });
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    };

    // The page lists the metrics of the admin's first organization. Reuse an organization (the whole suite
    // shares a small limit on creating them) and enable the three this test picks.
    const get = async (path: string) => (await page.request.get(`${BASE_URL}${path}`)).json();
    const mine = (await get('/api/auth/me/organizations'))[0];
    const org = mine
      ? { id: mine.organizationId }
      : ((await get('/api/organizations'))[0] ?? (await post('/api/organizations', { name: `Grid ${stamp}` })));
    for (const code of ['DASH_50YD', 'DASH_40YD', 'VERTICAL_JUMP']) {
      // Refused when already enabled, which is fine
      await page.request.post(`${BASE_URL}/api/organizations/${org.id}/metrics/${code}/enable`);
    }
    const athlete = async (firstName: string) =>
      post('/api/athletes', { firstName, lastName: `Grid${stamp}`, birthDate: '1960-05-01', organizationId: org.id });
    const alice = await athlete('Alice');
    const bob = await athlete('Bob');

    // A result takes its organization from its team; without one it is outside the organization's list
    const team = await post('/api/teams', { name: `Grid ${stamp}`, organizationId: org.id });
    for (const [userId, metric, value] of [
      [alice.id, 'DASH_50YD', 6.5],
      [alice.id, 'DASH_50YD', 6.4],
      [alice.id, 'DASH_40YD', 5.22],
      [bob.id, 'DASH_50YD', 6.2],
      [bob.id, 'DASH_40YD', 5.05],
      [alice.id, 'VERTICAL_JUMP', 24],
    ] as const) {
      await post('/api/measurements', { userId, metric, value, date: day, teamId: team.id, organizationId: org.id });
    }

    await page.goto(`${BASE_URL}/publish`);
    // Metrics from the default seed, matched on the whole label: several others contain "40" or "Yard"
    const pick = async (testId: string, name: string) => {
      await page.getByTestId(testId).click();
      await page.getByRole('option', { name, exact: true }).click();
    };
    await pick('select-metric', '50-Yard Dash');
    await page.getByTestId('input-date-from').fill(day);
    await page.getByTestId('input-date-to').fill(day);
    await pick('select-add-metric', '40-Yard Dash');
    await pick('select-add-metric', 'Vertical Jump');

    const grid = page.getByTestId('metric-grid');
    const row = (name: string) => grid.locator('tbody tr', { hasText: `${name} Grid${stamp}` });
    await expect(row('Alice').locator('td').nth(2)).toHaveText('5.22 s');
    await expect(row('Alice').locator('td').nth(3)).toHaveText('6.40 s');
    await expect(row('Alice').locator('td').nth(4)).toHaveText('24.0 in');
    await expect(row('Bob').locator('td').nth(4)).toHaveText('—');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-pdf-button').click(),
    ]);
    expect(download.suggestedFilename()).toBe(`Results_${day}.pdf`);
  });
});
