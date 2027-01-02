/**
 * E2E: compare runs across athletes (AM-FEAT-040). Creates its own athletes and runs.
 * Needs a user who can manage an organization and the DASH_40YD / DASH_10YD metrics; the CI E2E suite is red (#490),
 * so run this spec locally. Set RUN_SCREENSHOTS=1 to refresh screenshots/compare-runs-*.png.
 */
import { test, expect, type Page } from '@playwright/test';
import { loginAsDefaultUser, setCsrfHeader } from './helpers/auth';

const BASE_URL = process.env.TESTING_URL || process.env.STAGING_URL || 'http://localhost:5000';
const unique = Date.now().toString(36);

async function shot(page: Page, name: string) {
  if (!process.env.RUN_SCREENSHOTS) return;
  for (const [suffix, size] of [['desktop', { width: 1280, height: 720 }], ['mobile', { width: 375, height: 667 }]] as const) {
    await page.setViewportSize(size);
    await page.screenshot({ path: `screenshots/compare-runs-${name}-${suffix}.png`, fullPage: true, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
}

test.describe('Compare runs', () => {
  test('a coach picks two athletes and sees their splits', async ({ page }) => {
    await loginAsDefaultUser(page);
    await setCsrfHeader(page);
    const api = page.request;
    // Its own organization: the shared ones may be deactivated by other specs
    const created = await api.post(`${BASE_URL}/api/organizations`, { data: { name: `Compare Org ${unique}` } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const organization = await created.json();
    const organizationId = organization.id;
    const team = await (await api.post(`${BASE_URL}/api/teams`, { data: { name: `Compare ${unique}`, organizationId } })).json();

    for (const [i, name] of ['Alpha', 'Bravo'].entries()) {
      const response = await api.post(`${BASE_URL}/api/athletes`, {
        data: {
          firstName: name, lastName: `Run${unique}`, fullName: `${name} Run${unique}`,
          emails: [`${name}.${unique}@example.com`.toLowerCase()], birthDate: '2008-02-10', birthYear: 2008, sports: ['Soccer'],
          organizationId,
        },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      const athlete = await response.json();
      const joined = await api.post(`${BASE_URL}/api/teams/${team.id}/athletes`, { data: { athleteId: athlete.id } });
      expect(joined.ok(), await joined.text()).toBeTruthy();
      const run = await api.post(`${BASE_URL}/api/measurements/runs`, {
        data: {
          runId: crypto.randomUUID(), athleteId: athlete.id, organizationId, drillMetric: 'DASH_40YD',
          date: new Date().toLocaleDateString('en-CA'), finalTime: 5 + i / 10, splits: [{ distance: 10, time: 1.7 + i / 10 }],
        },
      });
      expect(run.ok(), await run.text()).toBeTruthy();
    }

    await page.goto(`${BASE_URL}/compare-runs`);
    await expect(page.getByRole('button', { name: 'Add athlete' })).toBeVisible();
    // Other organizations exist, so the picker shows
    await page.getByRole('combobox', { name: 'Organization' }).click();
    await page.getByRole('option', { name: organization.name, exact: true }).click();
    for (const name of ['Alpha', 'Bravo']) {
      await page.getByRole('button', { name: 'Add athlete' }).click();
      await page.getByPlaceholder('Search athletes').fill(`${name} Run${unique}`);
      await page.getByRole('option', { name: `${name} Run${unique}` }).click();
    }
    const table = page.getByRole('table', { name: 'Split times by athlete' });
    await expect(table.getByRole('row', { name: new RegExp(`Alpha Run${unique}`) })).toContainText('5.00');
    await expect(table.getByRole('row', { name: new RegExp(`Bravo Run${unique}`) })).toContainText('5.10');
    await shot(page, 'splits');

    await page.getByRole('radio', { name: 'mph' }).click();
    await expect(table.getByRole('columnheader', { name: '0–10 yd (mph)' })).toBeVisible();
    await shot(page, 'splits-mph');
  });
});
